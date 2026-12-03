from __future__ import annotations

import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.bi import store
from api.bi.routes import router


def test_local_source_to_dashboard_query_flow(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "BI_DIR", tmp_path / "bi")
    monkeypatch.setattr(store, "SOURCE_DIR", tmp_path / "bi" / "sources")
    monkeypatch.setattr(store, "STAGING_DIR", tmp_path / "bi" / "staging")
    monkeypatch.setattr(store, "STORE_PATH", tmp_path / "bi" / "metadata.sqlite3")
    monkeypatch.setattr(store, "_initialized", False)

    database = tmp_path / "market.sqlite3"
    with sqlite3.connect(database) as conn:
        conn.execute("CREATE TABLE daily_metrics (trade_date TEXT, sector TEXT, close REAL)")
        conn.executemany(
            "INSERT INTO daily_metrics VALUES (?, ?, ?)",
            [("2026-11-20", "计算机", 100.5), ("2026-11-21", "半导体", 102.0)],
        )

    app = FastAPI()
    app.include_router(router, prefix="/api")
    with TestClient(app) as client:
        upload = client.post(
            "/api/bi/sources/uploads",
            content=database.read_bytes(),
            headers={"X-File-Name": "market.sqlite3", "Content-Type": "application/octet-stream"},
        )
        assert upload.status_code == 200, upload.text
        upload_data = upload.json()["data"]
        assert upload_data["tables"] == [{"schema": "main", "name": "daily_metrics", "kind": "table"}]

        source = client.post(
            "/api/bi/sources/local",
            json={"name": "本地行情库", "upload_id": upload_data["upload_id"]},
        )
        assert source.status_code == 200
        source_id = source.json()["data"]["id"]

        tables = client.get(f"/api/bi/sources/{source_id}/tables", params={"schema": "main"})
        assert tables.status_code == 200, tables.text
        assert tables.json()["data"][0]["name"] == "daily_metrics"
        schema = client.get(f"/api/bi/sources/{source_id}/tables/daily_metrics/schema", params={"schema": "main"})
        assert [column["name"] for column in schema.json()["data"]] == ["trade_date", "sector", "close"]

        definition = {
            "name": "日度行业指标",
            "source_id": source_id,
            "schema": "main",
            "table": "daily_metrics",
            "fields": [
                {"name": "trade_date", "label": "日期", "semantic_type": "time", "format": "date", "filterable": True},
                {"name": "sector", "label": "行业", "semantic_type": "dimension", "format": "text", "filterable": True},
                {"name": "close", "label": "收盘值", "semantic_type": "metric", "aggregation": "avg", "format": "number", "filterable": False},
            ],
        }
        preview = client.post(
            "/api/bi/datasets/preview",
            json={**definition, "dimensions": ["trade_date"], "measures": [{"field": "close", "aggregation": "avg"}]},
        )
        assert preview.status_code == 200
        assert preview.json()["data"]["query"]["meta"]["rows"] == 2

        dataset = client.post("/api/bi/datasets", json=definition)
        assert dataset.status_code == 200
        dataset_data = dataset.json()["data"]
        assert dataset_data["source_name"] == "本地行情库"
        detail = client.post(
            f"/api/bi/datasets/{dataset_data['id']}/query",
            json={"columns": ["trade_date", "sector", "close"], "dimensions": [], "measures": [], "limit": 20},
        )
        assert detail.status_code == 200
        assert detail.json()["data"]["meta"]["rows"] == 2
        assert detail.json()["data"]["data"][0]["sector"] == "计算机"

        latest = client.post(
            f"/api/bi/datasets/{dataset_data['id']}/query",
            json={
                "dimensions": ["trade_date"],
                "measures": [{"field": "close", "aggregation": "avg"}],
                "filters": [{"field": "trade_date", "operator": "latest"}],
                "limit": 20,
            },
        )
        assert latest.status_code == 200, latest.text
        assert latest.json()["data"]["meta"]["rows"] == 1
        assert latest.json()["data"]["data"][0]["trade_date"] == "2026-11-21"
        assert latest.json()["data"]["data"][0]["close"] == 102.0

        recent = client.post(
            f"/api/bi/datasets/{dataset_data['id']}/query",
            json={
                "dimensions": ["trade_date"],
                "measures": [{"field": "close", "aggregation": "avg"}],
                "filters": [{"field": "trade_date", "operator": "last_days", "value": 365}],
                "limit": 20,
            },
        )
        assert recent.status_code == 200, recent.text
        assert recent.json()["data"]["meta"]["rows"] == 2
        assert [row["trade_date"] for row in recent.json()["data"]["data"]] == ["2026-11-20", "2026-11-21"]

        invalid_window = client.post(
            f"/api/bi/datasets/{dataset_data['id']}/query",
            json={
                "dimensions": ["trade_date"],
                "measures": [{"field": "close", "aggregation": "avg"}],
                "filters": [{"field": "trade_date", "operator": "last_days", "value": 4000}],
            },
        )
        assert invalid_window.status_code == 400

        assert client.post('/api/bi/dashboard-folders', json={'name': '市场总览'}).status_code == 200
        created = client.post('/api/bi/dashboards', json={'folder': '市场总览', 'name': '大盘指标看板'}).json()['data']
        dashboard = client.put(
            f"/api/bi/dashboards/{created['id']}",
            json={
                "folder": "市场总览",
                "name": "大盘指标看板",
                "dataset_id": dataset_data["id"],
                "widgets": [{"id": "table-1", "type": "table", "title": "明细表", "columns": ["trade_date", "sector", "close"]}],
                "filters": [{"field": "sector", "operator": "eq", "value": "计算机"}],
            },
        )
        assert dashboard.status_code == 200
        assert dashboard.json()["data"]["dataset_id"] == dataset_data["id"]
        assert dashboard.json()["data"]["filters"][0]["field"] == "sector"


def test_v1_dataset_roles_migrate_to_three_semantic_types(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "BI_DIR", tmp_path / "bi")
    monkeypatch.setattr(store, "SOURCE_DIR", tmp_path / "bi" / "sources")
    monkeypatch.setattr(store, "STAGING_DIR", tmp_path / "bi" / "staging")
    monkeypatch.setattr(store, "STORE_PATH", tmp_path / "bi" / "metadata.sqlite3")
    monkeypatch.setattr(store, "_initialized", False)
    store.BI_DIR.mkdir(parents=True)
    with sqlite3.connect(store.STORE_PATH) as conn:
        conn.executescript(
            """
            CREATE TABLE bi_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
            INSERT INTO bi_schema_migrations(version) VALUES (1);
            CREATE TABLE bi_sources (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL);
            INSERT INTO bi_sources VALUES ('src_old', 'Old source', 'local', '{}');
            CREATE TABLE bi_datasets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, source_id TEXT NOT NULL, schema_name TEXT,
                table_name TEXT NOT NULL, fields_json TEXT NOT NULL
            );
            INSERT INTO bi_datasets VALUES (
                'ds_old', 'Old dataset', 'src_old', 'main', 'metrics',
                '[{"name":"date","type":"TIMESTAMP","role":"time"},{"name":"close","type":"DOUBLE","role":"measure","aggregation":"avg"},{"name":"sector","type":"VARCHAR","role":"filter","filterable":true},{"name":"hidden","type":"VARCHAR","role":"exclude"}]'
            );
            """
        )

    dataset = store.read_dataset("ds_old")
    assert dataset is not None
    assert [field["semantic_type"] for field in dataset["fields"]] == ["time", "metric", "dimension", "dimension"]
    assert dataset["fields"][2]["filterable"] is True
    assert all("role" not in field for field in dataset["fields"])


def test_dashboard_folder_and_file_crud(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "BI_DIR", tmp_path / "bi")
    monkeypatch.setattr(store, "SOURCE_DIR", tmp_path / "bi" / "sources")
    monkeypatch.setattr(store, "STAGING_DIR", tmp_path / "bi" / "staging")
    monkeypatch.setattr(store, "STORE_PATH", tmp_path / "bi" / "metadata.sqlite3")
    monkeypatch.setattr(store, "_initialized", False)

    app = FastAPI()
    app.include_router(router, prefix="/api")
    with TestClient(app) as client:
        folders = client.get("/api/bi/dashboard-folders")
        assert folders.status_code == 200
        assert folders.json()["data"] == []
        assert client.get('/api/bi/sources').json()['data'] == []
        assert client.post('/api/bi/dashboard-folders', json={'name': '行业研究'}).status_code == 200

        created_folder = client.post("/api/bi/dashboard-folders", json={"name": "量化研究"})
        assert created_folder.status_code == 200
        assert client.post("/api/bi/dashboard-folders", json={"name": "量化研究"}).status_code == 409

        board_response = client.post("/api/bi/dashboards", json={"folder": "量化研究", "name": "因子表现"})
        assert board_response.status_code == 200, board_response.text
        board = board_response.json()["data"]
        assert board["folder"] == "量化研究"
        assert board["widgets"] == []

        blocked = client.delete("/api/bi/dashboard-folders/量化研究")
        assert blocked.status_code == 409

        renamed = client.patch("/api/bi/dashboard-folders/量化研究", json={"name": "策略研究"})
        assert renamed.status_code == 200
        assert next(item for item in client.get("/api/bi/dashboards").json()["data"] if item["id"] == board["id"])["folder"] == "策略研究"

        layout_widgets = [
            {"id": "second", "type": "metric", "title": "B", "span": 7, "height": 420},
            {"id": "first", "type": "table", "title": "A", "span": 5, "height": 260},
        ]
        edited = client.put(f"/api/bi/dashboards/{board['id']}", json={"folder": "行业研究", "name": "因子表现 V2", "widgets": layout_widgets, "filters": []})
        assert edited.status_code == 200
        assert edited.json()["data"]["folder"] == "行业研究"
        assert edited.json()["data"]["name"] == "因子表现 V2"
        assert edited.json()["data"]["widgets"] == layout_widgets
        reloaded = next(item for item in client.get("/api/bi/dashboards").json()["data"] if item["id"] == board["id"])
        assert reloaded["widgets"] == layout_widgets

        assert "策略研究" in client.get("/api/bi/dashboard-folders").json()["data"]

        assert client.delete(f"/api/bi/dashboards/{board['id']}").status_code == 200
        assert client.delete("/api/bi/dashboard-folders/策略研究").status_code == 200
        assert "策略研究" not in client.get("/api/bi/dashboard-folders").json()["data"]

        for dashboard in client.get("/api/bi/dashboards").json()["data"]:
            assert client.delete(f"/api/bi/dashboards/{dashboard['id']}").status_code == 200
        assert client.get("/api/bi/dashboards").json()["data"] == []
