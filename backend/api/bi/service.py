from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, AsyncIterator
from uuid import uuid4
from zoneinfo import ZoneInfo

import duckdb
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from sqlalchemy import URL, create_engine, inspect, text
from sqlalchemy.engine import Engine

from api.bi import store

MAX_UPLOAD_BYTES = 512 * 1024 * 1024
MAX_QUERY_ROWS = 5000
AGGREGATIONS = {"sum", "avg", "min", "max", "count", "distinct_count"}


def _cipher() -> Fernet:
    key = os.getenv("AI_KANBAN_ENCRYPTION_KEY", "").strip()
    if not key:
        key_path = store.BI_DIR / "credentials.key"
        store.BI_DIR.mkdir(parents=True, exist_ok=True)
        try:
            with key_path.open("xb") as key_file:
                key_file.write(Fernet.generate_key())
            key_path.chmod(0o600)
        except FileExistsError:
            pass
        try:
            key = key_path.read_text(encoding="ascii").strip()
        except OSError as exc:
            raise HTTPException(503, "BI 凭据加密密钥无法读取") from exc
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError) as exc:
        raise HTTPException(503, "AI_KANBAN_ENCRYPTION_KEY 格式无效") from exc


def encrypt_secret(value: str) -> str:
    return _cipher().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_secret(value: str) -> str:
    try:
        return _cipher().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeEncodeError) as exc:
        raise HTTPException(503, "远程数据源凭据无法解密，请检查 BI 加密密钥") from exc


def _remote_url(config: dict[str, Any]) -> URL:
    driver = config.get("driver")
    if driver == "postgresql":
        dialect = "postgresql+psycopg"
    elif driver == "mysql":
        dialect = "mysql+pymysql"
    else:
        raise HTTPException(400, "不支持的远程数据库类型")
    password = config.get("password") or ""
    if config.get("password_encrypted"):
        password = decrypt_secret(config["password_encrypted"])
    return URL.create(
        dialect,
        username=config.get("username") or None,
        password=password or None,
        host=config.get("host"),
        port=int(config.get("port") or (5432 if driver == "postgresql" else 3306)),
        database=config.get("database"),
    )


def create_engine_for(source: dict[str, Any]) -> Engine:
    config = source["config"]
    if source["kind"] == "remote":
        return create_engine(_remote_url(config), pool_pre_ping=True, pool_recycle=300)
    if source["kind"] == "local" and config.get("driver") == "sqlite":
        path = (store.SOURCE_DIR / config["file_key"]).resolve()
        if not path.is_relative_to(store.SOURCE_DIR.resolve()) or not path.is_file():
            raise HTTPException(404, "本地数据库文件不存在")
        return create_engine(
            f"sqlite:///{path.as_uri()}?mode=ro&uri=true",
            connect_args={"uri": True, "check_same_thread": False, "timeout": 15},
        )
    raise HTTPException(400, "该数据源不支持 SQLAlchemy 连接")


def _driver_error(exc: Exception) -> HTTPException:
    message = str(exc).replace("\n", " ")[:240]
    if "No module named 'psycopg'" in message:
        return HTTPException(503, "缺少 PostgreSQL 驱动，请安装 backend/requirements.txt")
    if "No module named 'pymysql'" in message:
        return HTTPException(503, "缺少 MySQL 驱动，请安装 backend/requirements.txt")
    return HTTPException(400, f"数据库操作失败：{message}")


def test_remote(config: dict[str, Any]) -> dict[str, Any]:
    engine = None
    try:
        engine = create_engine(_remote_url(config), pool_pre_ping=True, connect_args={"connect_timeout": 5})
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            db_name = conn.execute(text("SELECT DATABASE()" if config["driver"] == "mysql" else "SELECT current_database()" )).scalar_one_or_none()
        return {"connected": True, "database": db_name or config.get("database")}
    except HTTPException:
        raise
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        if engine is not None:
            engine.dispose()


async def upload_local_database(filename: str, stream: AsyncIterator[bytes]) -> dict[str, Any]:
    filename = Path(filename).name
    suffix = Path(filename).suffix.lower()
    if suffix not in {".db", ".sqlite", ".sqlite3", ".duckdb"}:
        raise HTTPException(400, "仅支持 SQLite / DuckDB 数据库文件")
    upload_id = uuid4().hex
    target = store.STAGING_DIR / f"{upload_id}{suffix}"
    target.parent.mkdir(parents=True, exist_ok=True)
    size = 0
    try:
        with target.open("wb") as output:
            async for chunk in stream:
                if not chunk:
                    continue
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(413, "数据库文件超过 512 MB")
                output.write(chunk)
        if size == 0:
            raise HTTPException(400, "数据库文件为空")
        driver = "duckdb" if suffix == ".duckdb" else "sqlite"
        tables = _local_tables(target, driver)
        return {"upload_id": upload_id, "driver": driver, "file_name": filename, "size": size, "tables": tables}
    except HTTPException:
        target.unlink(missing_ok=True)
        raise
    except Exception as exc:
        target.unlink(missing_ok=True)
        raise HTTPException(400, f"数据库文件无法读取：{str(exc)[:180]}") from exc


def _local_tables(path: Path, driver: str) -> list[dict[str, Any]]:
    if driver == "duckdb":
        conn = duckdb.connect(str(path), read_only=True)
        try:
            rows = conn.execute(
                "SELECT table_schema, table_name, table_type FROM information_schema.tables "
                "WHERE table_schema NOT IN ('information_schema', 'pg_catalog') ORDER BY table_schema, table_name"
            ).fetchall()
            return [{"schema": row[0], "name": row[1], "kind": row[2].lower()} for row in rows]
        finally:
            conn.close()
    conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        rows = conn.execute(
            "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
        return [{"schema": "main", "name": row[0], "kind": row[1]} for row in rows]
    finally:
        conn.close()


def source_from_config(config: dict[str, Any]) -> dict[str, Any]:
    source = store.read_source(config["source_id"])
    if source is None:
        raise HTTPException(404, "数据源不存在")
    return source


def list_sources() -> list[dict[str, Any]]:
    return [{**source, "status": "ready"} for source in store.list_sources()]


def save_remote_source(payload: dict[str, Any]) -> dict[str, Any]:
    test_remote(payload)
    secret = payload.get("password") or ""
    config = {key: payload.get(key) for key in ("driver", "host", "port", "database", "schema", "username")}
    config["password_encrypted"] = encrypt_secret(secret) if secret else ""
    source_id = store.new_id("src")
    store.save_source(source_id, payload["name"].strip(), "remote", config)
    return {"id": source_id, "name": payload["name"].strip(), "kind": "remote", "status": "ready"}


def save_local_source(payload: dict[str, Any]) -> dict[str, Any]:
    upload_id = payload.get("upload_id", "")
    matches = list(store.STAGING_DIR.glob(f"{upload_id}.*")) if re.fullmatch(r"[0-9a-f]{32}", upload_id) else []
    if len(matches) != 1 or not matches[0].is_file():
        raise HTTPException(404, "本地文件上传已失效，请重新选择文件")
    source_id = store.new_id("src")
    ext = matches[0].suffix
    file_key = f"{source_id}{ext}"
    store.SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    shutil.move(str(matches[0]), str(store.SOURCE_DIR / file_key))
    config = {"driver": "duckdb" if ext == ".duckdb" else "sqlite", "file_key": file_key}
    store.save_source(source_id, payload["name"].strip(), "local", config)
    return {"id": source_id, "name": payload["name"].strip(), "kind": "local", "status": "ready"}




def list_schemas(source: dict[str, Any]) -> list[str]:
    if source["kind"] == "local" and source["config"]["driver"] == "duckdb":
        path = store.SOURCE_DIR / source["config"]["file_key"]
        conn = duckdb.connect(str(path), read_only=True)
        try:
            return [row[0] for row in conn.execute("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema', 'pg_catalog') ORDER BY schema_name").fetchall()]
        finally:
            conn.close()
    engine = create_engine_for(source)
    try:
        schemas = inspect(engine).get_schema_names()
        return [schema for schema in schemas if schema not in {"information_schema", "pg_catalog", "performance_schema", "sys", "temp"}]
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        engine.dispose()


def list_tables(source: dict[str, Any], schema_name: str | None) -> list[dict[str, Any]]:
    if source["kind"] == "local" and source["config"]["driver"] == "duckdb":
        path = store.SOURCE_DIR / source["config"]["file_key"]
        conn = duckdb.connect(str(path), read_only=True)
        try:
            rows = conn.execute(
                "SELECT table_schema, table_name, table_type FROM information_schema.tables "
                "WHERE table_schema NOT IN ('information_schema', 'pg_catalog') "
                "AND (? IS NULL OR table_schema = ?) ORDER BY table_schema, table_name",
                [schema_name, schema_name],
            ).fetchall()
            return [{"schema": row[0], "name": row[1], "kind": row[2].lower()} for row in rows]
        finally:
            conn.close()
    engine = create_engine_for(source)
    try:
        inspector = inspect(engine)
        schemas = [schema_name] if schema_name else inspector.get_schema_names()
        tables: list[dict[str, Any]] = []
        for schema in schemas:
            if schema in {"information_schema", "pg_catalog", "performance_schema", "sys", "temp"}:
                continue
            tables.extend({"schema": schema, "name": name, "kind": "table"} for name in inspector.get_table_names(schema=schema))
            tables.extend({"schema": schema, "name": name, "kind": "view"} for name in inspector.get_view_names(schema=schema))
        return tables
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        engine.dispose()


def table_schema(source: dict[str, Any], schema_name: str | None, table_name: str) -> list[dict[str, Any]]:
    if not any(item["name"] == table_name and item.get("schema") in (schema_name, None, "") for item in list_tables(source, schema_name)):
        raise HTTPException(404, "数据表不存在")
    if source["kind"] == "local" and source["config"]["driver"] == "duckdb":
        path = store.SOURCE_DIR / source["config"]["file_key"]
        conn = duckdb.connect(str(path), read_only=True)
        try:
            rows = conn.execute(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                "WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
                [schema_name, table_name],
            ).fetchall()
            return [{"name": row[0], "type": row[1], "nullable": row[2] == "YES"} for row in rows]
        finally:
            conn.close()
    engine = create_engine_for(source)
    try:
        columns = inspect(engine).get_columns(table_name, schema=schema_name)
        return [{"name": column["name"], "type": str(column["type"]), "nullable": bool(column.get("nullable", True))} for column in columns]
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        engine.dispose()


def _quote(engine: Engine, identifier: str) -> str:
    return engine.dialect.identifier_preparer.quote(identifier)


def _quote_duckdb(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _normalize(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, bytes):
        return value.hex()
    return value


def query_dataset(dataset: dict[str, Any], request: dict[str, Any]) -> dict[str, Any]:
    source = source_from_config({"source_id": dataset["source_id"]})
    fields = {field["name"]: field for field in dataset["fields"]}
    columns = request.get("columns") or []
    dimensions = request.get("dimensions") or []
    measures = request.get("measures") or []
    filters = request.get("filters") or []
    if columns:
        if dimensions or measures:
            raise HTTPException(400, "明细字段不能与分组维度或聚合指标同时使用")
        for name in columns:
            if name not in fields:
                raise HTTPException(400, f"数据集不包含字段：{name}")
        dimensions = columns
    elif not dimensions and not measures:
        raise HTTPException(400, "至少选择一个维度或指标")
    if not columns:
        for name in dimensions:
            if name not in fields or fields[name].get("semantic_type") not in {"time", "dimension"}:
                raise HTTPException(400, f"数据集不包含维度字段：{name}")
    for measure in measures:
        field = fields.get(measure.get("field"))
        if field is None or (
            field.get("semantic_type") != "metric"
            and measure.get("aggregation") != "distinct_count"
        ):
            raise HTTPException(400, f"数据集不包含指标字段：{measure.get('field')}")
        if measure.get("aggregation") not in AGGREGATIONS:
            raise HTTPException(400, "不支持的聚合方式")
    allowed_filter_operators = {"eq", "ne", "gt", "gte", "lt", "lte", "contains", "in", "between", "latest", "last_days"}
    for item in filters:
        field = fields.get(item.get("field"))
        if field is None or not field.get("filterable"):
            raise HTTPException(400, f"字段不可筛选：{item.get('field')}")
        operator = item.get("operator")
        if operator not in allowed_filter_operators:
            raise HTTPException(400, "不支持的筛选操作")
        if operator in {"latest", "last_days"} and field.get("semantic_type") != "time":
            raise HTTPException(400, f"时间筛选仅支持时间字段：{item.get('field')}")
        if operator == "last_days":
            value = item.get("value")
            if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 3650:
                raise HTTPException(400, "近 N 日筛选范围必须为 1–3650 的整数")
    if len(set(columns)) != len(columns):
        raise HTTPException(400, "明细字段重复")
    limit = min(max(int(request.get("limit") or 500), 1), MAX_QUERY_ROWS)

    if source["kind"] == "local" and source["config"]["driver"] == "duckdb":
        return _query_duckdb(source, dataset, dimensions, measures, filters, limit)
    return _query_sqlalchemy(source, dataset, dimensions, measures, filters, limit)


def _build_query_parts(dataset: dict[str, Any], dimensions: list[str], measures: list[dict[str, str]], filters: list[dict[str, Any]], quote) -> tuple[str, list[Any]]:
    field_names = {field["name"] for field in dataset["fields"]}
    if not all(name in field_names for name in dimensions):
        raise HTTPException(400, "数据集字段定义无效")
    selected = [quote(name) for name in dimensions]
    for measure in measures:
        name = measure["field"]
        agg = measure["aggregation"]
        if name not in field_names or agg not in AGGREGATIONS:
            raise HTTPException(400, "数据集指标定义无效")
        column = quote(name)
        expression = "COUNT(DISTINCT " + column + ")" if agg == "distinct_count" else f"{agg.upper()}({column})"
        selected.append(f"{expression} AS {column}")
    source_name = dataset["table_name"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$ -]{0,127}", source_name):
        raise HTTPException(400, "表名无效")
    schema_name = dataset.get("schema_name")
    table_ref = f"{quote(schema_name)}.{quote(source_name)}" if schema_name else quote(source_name)
    clauses: list[str] = []
    latest_fields: list[str] = []
    params: dict[str, Any] = {}
    for index, item in enumerate(filters):
        field_name = item["field"]
        field = quote(field_name)
        operator = item["operator"]
        value = item.get("value")
        if operator == "latest":
            latest_fields.append(field_name)
        elif operator == "last_days":
            today = datetime.now(ZoneInfo(os.getenv("AI_KANBAN_TIMEZONE", "Asia/Shanghai"))).date()
            start_date = today - timedelta(days=int(value) - 1)
            end_date = today + timedelta(days=1)
            params[f"p{index}_0"] = start_date.isoformat()
            params[f"p{index}_1"] = end_date.isoformat()
            clauses.append(f"{field} >= :p{index}_0 AND {field} < :p{index}_1")
        elif operator == "in":
            values = list(value or [])
            if not values:
                clauses.append("1 = 0")
            else:
                names = []
                for sub_index, sub_value in enumerate(values[:100]):
                    param = f"p{index}_{sub_index}"
                    names.append(":" + param)
                    params[param] = sub_value
                clauses.append(f"{field} IN ({', '.join(names)})")
        elif operator == "between":
            values = list(value or [])
            if len(values) != 2:
                raise HTTPException(400, "区间筛选需要两个边界值")
            params[f"p{index}_0"], params[f"p{index}_1"] = values
            clauses.append(f"{field} BETWEEN :p{index}_0 AND :p{index}_1")
        elif operator == "contains":
            params[f"p{index}"] = f"%{value}%"
            clauses.append(f"{field} LIKE :p{index}")
        else:
            sql_operator = {"eq": "=", "ne": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[operator]
            params[f"p{index}"] = value
            clauses.append(f"{field} {sql_operator} :p{index}")
    base_where_sql = " WHERE " + " AND ".join(clauses) if clauses else ""
    latest_clauses = []
    for name in latest_fields:
        latest_field = quote(name)
        subquery_where = f"{base_where_sql} AND {latest_field} IS NOT NULL" if base_where_sql else f" WHERE {latest_field} IS NOT NULL"
        latest_clauses.append(
            f"{latest_field} = (SELECT {latest_field} FROM {table_ref}{subquery_where} ORDER BY {latest_field} DESC LIMIT 1)"
        )
    all_clauses = [*clauses, *latest_clauses]
    where_sql = " WHERE " + " AND ".join(all_clauses) if all_clauses else ""
    group_sql = " GROUP BY " + ", ".join(quote(name) for name in dimensions) if dimensions and measures else ""
    time_dimensions = [field["name"] for field in dataset["fields"] if field.get("semantic_type") == "time" and field["name"] in dimensions]
    order_sql = " ORDER BY " + ", ".join(quote(name) for name in time_dimensions) if time_dimensions else ""
    query = f"SELECT {', '.join(selected)} FROM {table_ref}{where_sql}{group_sql}{order_sql} LIMIT {MAX_QUERY_ROWS + 1}"
    return query, params


def _query_sqlalchemy(source: dict[str, Any], dataset: dict[str, Any], dimensions: list[str], measures: list[dict[str, str]], filters: list[dict[str, Any]], limit: int) -> dict[str, Any]:
    engine = create_engine_for(source)
    try:
        query, params = _build_query_parts(dataset, dimensions, measures, filters, lambda name: _quote(engine, name))
        with engine.connect() as conn:
            if source["kind"] == "remote":
                conn.execute(text("SET TRANSACTION READ ONLY"))
            result = conn.execute(text(query.replace(str(MAX_QUERY_ROWS + 1), str(limit + 1))), params)
            rows = [{key: _normalize(value) for key, value in row.items()} for row in result.mappings()]
        truncated = len(rows) > limit
        return {"data": rows[:limit], "columns": list(rows[0].keys()) if rows else dimensions + [item["field"] for item in measures], "meta": {"rows": min(len(rows), limit), "truncated": truncated, "limit": limit}}
    except HTTPException:
        raise
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        engine.dispose()


def _query_duckdb(source: dict[str, Any], dataset: dict[str, Any], dimensions: list[str], measures: list[dict[str, str]], filters: list[dict[str, Any]], limit: int) -> dict[str, Any]:
    path = store.SOURCE_DIR / source["config"]["file_key"]
    conn = duckdb.connect(str(path), read_only=True)
    try:
        query, params = _build_query_parts(dataset, dimensions, measures, filters, _quote_duckdb)
        values = [params[key] for key in re.findall(r":(p\d+(?:_\d+)?)", query)]
        query = re.sub(r":p\d+(?:_\d+)?", "?", query)
        query = query.replace(str(MAX_QUERY_ROWS + 1), str(limit + 1))
        result = conn.execute(query, values)
        columns = [item[0] for item in result.description]
        rows = [{column: _normalize(value) for column, value in zip(columns, row)} for row in result.fetchall()]
        truncated = len(rows) > limit
        return {"data": rows[:limit], "columns": columns, "meta": {"rows": min(len(rows), limit), "truncated": truncated, "limit": limit}}
    finally:
        conn.close()










def preview_table(source: dict[str, Any], schema_name: str | None, table_name: str, limit: int = 30) -> dict[str, Any]:
    fields = table_schema(source, schema_name, table_name)
    dataset = {"source_id": source["id"], "schema_name": schema_name, "table_name": table_name, "fields": [{"name": item["name"], "semantic_type": "dimension", "filterable": False} for item in fields]}
    if source["kind"] == "local" and source["config"]["driver"] == "duckdb":
        path = store.SOURCE_DIR / source["config"]["file_key"]
        conn = duckdb.connect(str(path), read_only=True)
        try:
            table = f"{_quote_duckdb(schema_name)}.{_quote_duckdb(table_name)}" if schema_name else _quote_duckdb(table_name)
            result = conn.execute(f"SELECT * FROM {table} LIMIT ?", [limit])
            names = [item[0] for item in result.description]
            rows = [{name: _normalize(value) for name, value in zip(names, row)} for row in result.fetchall()]
            return {"columns": fields, "data": rows, "meta": {"rows": len(rows), "limit": limit}}
        finally:
            conn.close()
    engine = create_engine_for(source)
    try:
        q = lambda value: _quote(engine, value)
        table = f"{q(schema_name)}.{q(table_name)}" if schema_name else q(table_name)
        with engine.connect() as conn:
            rows = conn.execute(text(f"SELECT * FROM {table} LIMIT {int(limit)}")).mappings().all()
        data = [{key: _normalize(value) for key, value in row.items()} for row in rows]
        return {"columns": fields, "data": data, "meta": {"rows": len(data), "limit": limit}}
    except Exception as exc:
        raise _driver_error(exc) from exc
    finally:
        engine.dispose()
