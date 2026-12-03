from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

from config import DATA_DIR

BI_DIR = DATA_DIR / "bi"
SOURCE_DIR = BI_DIR / "sources"
STAGING_DIR = BI_DIR / "staging"
STORE_PATH = BI_DIR / "metadata.sqlite3"
_init_lock = threading.Lock()
_initialized = False


def connection() -> sqlite3.Connection:
    global _initialized
    BI_DIR.mkdir(parents=True, exist_ok=True)
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    if not _initialized:
        with _init_lock:
            if not _initialized:
                with sqlite3.connect(STORE_PATH, timeout=20) as conn:
                    conn.execute(
                        "CREATE TABLE IF NOT EXISTS bi_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
                    )
                    version = conn.execute("SELECT COALESCE(MAX(version), 0) FROM bi_schema_migrations").fetchone()[0]
                    if version < 1:
                        conn.executescript(
                            """
                            PRAGMA journal_mode=WAL;
                            CREATE TABLE IF NOT EXISTS bi_sources (
                                id TEXT PRIMARY KEY,
                                name TEXT NOT NULL,
                                kind TEXT NOT NULL,
                                config_json TEXT NOT NULL,
                                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                            );
                            CREATE TABLE IF NOT EXISTS bi_datasets (
                                id TEXT PRIMARY KEY,
                                name TEXT NOT NULL,
                                source_id TEXT NOT NULL,
                                schema_name TEXT,
                                table_name TEXT NOT NULL,
                                fields_json TEXT NOT NULL,
                                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                FOREIGN KEY(source_id) REFERENCES bi_sources(id)
                            );
                            CREATE TABLE IF NOT EXISTS bi_dashboards (
                                id TEXT PRIMARY KEY,
                                folder TEXT NOT NULL,
                                name TEXT NOT NULL,
                                dataset_id TEXT,
                                widgets_json TEXT NOT NULL DEFAULT '[]',
                                filters_json TEXT NOT NULL DEFAULT '[]',
                                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                FOREIGN KEY(dataset_id) REFERENCES bi_datasets(id)
                            );
                            """
                        )
                        dashboard_columns = {row[1] for row in conn.execute("PRAGMA table_info(bi_dashboards)")}
                        if "filters_json" not in dashboard_columns:
                            conn.execute("ALTER TABLE bi_dashboards ADD COLUMN filters_json TEXT NOT NULL DEFAULT '[]'")
                        conn.execute("INSERT INTO bi_schema_migrations(version) VALUES (1)")
                        version = 1
                    if version < 2:
                        rows = conn.execute("SELECT id, fields_json FROM bi_datasets").fetchall()
                        for row in rows:
                            fields = json.loads(row[1] or "[]")
                            for field in fields:
                                legacy_role = field.pop("role", None)
                                if field.get("semantic_type") in {"time", "dimension", "metric"}:
                                    continue
                                if legacy_role == "time":
                                    field["semantic_type"] = "time"
                                elif legacy_role == "measure":
                                    field["semantic_type"] = "metric"
                                elif legacy_role == "dimension":
                                    field["semantic_type"] = "dimension"
                                else:
                                    raw_type = str(field.get("type", "")).lower()
                                    field_name = str(field.get("name", "")).lower()
                                    if any(token in raw_type for token in ("date", "time")) or any(token in field_name for token in ("date", "time")):
                                        field["semantic_type"] = "time"
                                    elif any(token in raw_type for token in ("int", "real", "float", "double", "decimal", "numeric", "number")):
                                        field["semantic_type"] = "metric"
                                    else:
                                        field["semantic_type"] = "dimension"
                            conn.execute(
                                "UPDATE bi_datasets SET fields_json = ? WHERE id = ?",
                                (json.dumps(fields, ensure_ascii=False), row[0]),
                            )
                        conn.execute("INSERT INTO bi_schema_migrations(version) VALUES (2)")
                        version = 2
                    if version < 3:
                        conn.executescript(
                            """
                            CREATE TABLE IF NOT EXISTS bi_dashboards (
                                id TEXT PRIMARY KEY,
                                folder TEXT NOT NULL,
                                name TEXT NOT NULL,
                                dataset_id TEXT,
                                widgets_json TEXT NOT NULL DEFAULT '[]',
                                filters_json TEXT NOT NULL DEFAULT '[]',
                                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                            );
                            CREATE TABLE IF NOT EXISTS bi_dashboard_folders (
                                name TEXT PRIMARY KEY,
                                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                            );
                            """
                        )
                        conn.execute("INSERT OR IGNORE INTO bi_dashboard_folders(name) SELECT DISTINCT folder FROM bi_dashboards")
                        conn.execute("INSERT INTO bi_schema_migrations(version) VALUES (3)")
                _initialized = True
    conn = sqlite3.connect(STORE_PATH, timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def transaction():
    conn = connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def json_value(value: str | None, fallback: Any) -> Any:
    return fallback if not value else json.loads(value)


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex}"


def read_source(source_id: str) -> dict[str, Any] | None:
    with transaction() as conn:
        row = conn.execute("SELECT * FROM bi_sources WHERE id = ?", (source_id,)).fetchone()
    if row is None:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "kind": row["kind"],
        "config": json_value(row["config_json"], {}),
    }


def list_sources() -> list[dict[str, Any]]:
    with transaction() as conn:
        rows = conn.execute(
            "SELECT id, name, kind, config_json, created_at, updated_at FROM bi_sources ORDER BY name COLLATE NOCASE"
        ).fetchall()
    return [
        {**{key: value for key, value in dict(row).items() if key != "config_json"},
         "schema": json_value(row["config_json"], {}).get("schema")}
        for row in rows
    ]


def save_source(source_id: str, name: str, kind: str, config: dict[str, Any]) -> None:
    with transaction() as conn:
        conn.execute(
            "INSERT INTO bi_sources(id, name, kind, config_json) VALUES (?, ?, ?, ?)",
            (source_id, name, kind, json.dumps(config, ensure_ascii=False)),
        )


def list_datasets() -> list[dict[str, Any]]:
    with transaction() as conn:
        rows = conn.execute(
            """SELECT d.*, s.name AS source_name, s.kind AS source_kind
               FROM bi_datasets d JOIN bi_sources s ON s.id = d.source_id
               ORDER BY d.name COLLATE NOCASE"""
        ).fetchall()
    return [{**dict(row), "fields": json_value(row["fields_json"], [])} for row in rows]


def read_dataset(dataset_id: str) -> dict[str, Any] | None:
    with transaction() as conn:
        row = conn.execute(
            """SELECT d.*, s.name AS source_name, s.kind AS source_kind
               FROM bi_datasets d JOIN bi_sources s ON s.id = d.source_id WHERE d.id = ?""",
            (dataset_id,),
        ).fetchone()
    if row is None:
        return None
    return {**dict(row), "fields": json_value(row["fields_json"], [])}


def save_dataset(dataset_id: str, name: str, source_id: str, schema_name: str | None, table_name: str, fields: list[dict[str, Any]]) -> None:
    with transaction() as conn:
        conn.execute(
            """INSERT INTO bi_datasets(id, name, source_id, schema_name, table_name, fields_json)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (dataset_id, name, source_id, schema_name, table_name, json.dumps(fields, ensure_ascii=False)),
        )


def update_dataset(dataset_id: str, name: str, source_id: str, schema_name: str | None, table_name: str, fields: list[dict[str, Any]]) -> bool:
    with transaction() as conn:
        cursor = conn.execute(
            """UPDATE bi_datasets
               SET name = ?, source_id = ?, schema_name = ?, table_name = ?, fields_json = ?, updated_at = CURRENT_TIMESTAMP
               WHERE id = ?""",
            (name, source_id, schema_name, table_name, json.dumps(fields, ensure_ascii=False), dataset_id),
        )
    return cursor.rowcount > 0


def list_dashboard_folders() -> list[str]:
    with transaction() as conn:
        rows = conn.execute("SELECT name FROM bi_dashboard_folders ORDER BY name COLLATE NOCASE").fetchall()
    return [row["name"] for row in rows]


def create_dashboard_folder(name: str) -> None:
    with transaction() as conn:
        conn.execute("INSERT INTO bi_dashboard_folders(name) VALUES (?)", (name,))


def rename_dashboard_folder(old_name: str, new_name: str) -> bool:
    with transaction() as conn:
        if conn.execute("SELECT 1 FROM bi_dashboard_folders WHERE name = ?", (old_name,)).fetchone() is None:
            return False
        conn.execute("UPDATE bi_dashboard_folders SET name = ? WHERE name = ?", (new_name, old_name))
        conn.execute("UPDATE bi_dashboards SET folder = ?, updated_at = CURRENT_TIMESTAMP WHERE folder = ?", (new_name, old_name))
    return True


def delete_dashboard_folder(name: str) -> str:
    with transaction() as conn:
        if conn.execute("SELECT 1 FROM bi_dashboard_folders WHERE name = ?", (name,)).fetchone() is None:
            return "missing"
        if conn.execute("SELECT 1 FROM bi_dashboards WHERE folder = ? LIMIT 1", (name,)).fetchone():
            return "not_empty"
        conn.execute("DELETE FROM bi_dashboard_folders WHERE name = ?", (name,))
    return "deleted"


def list_dashboards() -> list[dict[str, Any]]:
    with transaction() as conn:
        rows = conn.execute("SELECT * FROM bi_dashboards ORDER BY folder, name").fetchall()
    return [{**dict(row), "widgets": json_value(row["widgets_json"], []), "filters": json_value(row["filters_json"], [])} for row in rows]


def save_dashboard(dashboard_id: str, folder: str, name: str, dataset_id: str | None, widgets: list[dict[str, Any]], filters: list[dict[str, Any]]) -> None:
    with transaction() as conn:
        if conn.execute("SELECT 1 FROM bi_dashboard_folders WHERE name = ?", (folder,)).fetchone() is None:
            raise ValueError("看板目录不存在")
        conn.execute(
            """INSERT INTO bi_dashboards(id, folder, name, dataset_id, widgets_json, filters_json, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(id) DO UPDATE SET folder=excluded.folder, name=excluded.name,
               dataset_id=excluded.dataset_id, widgets_json=excluded.widgets_json,
               filters_json=excluded.filters_json,
               updated_at=CURRENT_TIMESTAMP""",
            (dashboard_id, folder, name, dataset_id, json.dumps(widgets, ensure_ascii=False), json.dumps(filters, ensure_ascii=False)),
        )


def create_dashboard(dashboard_id: str, folder: str, name: str) -> None:
    with transaction() as conn:
        if conn.execute("SELECT 1 FROM bi_dashboard_folders WHERE name = ?", (folder,)).fetchone() is None:
            raise ValueError("看板目录不存在")
        conn.execute("INSERT INTO bi_dashboards(id, folder, name) VALUES (?, ?, ?)", (dashboard_id, folder, name))


def delete_dashboard(dashboard_id: str) -> bool:
    with transaction() as conn:
        cursor = conn.execute("DELETE FROM bi_dashboards WHERE id = ?", (dashboard_id,))
    return cursor.rowcount > 0
