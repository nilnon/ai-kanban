import duckdb
from fastapi.testclient import TestClient
from api.bi import store
from app import app


def isolate_store(tmp_path, monkeypatch):
    monkeypatch.setattr(store, 'BI_DIR', tmp_path / 'bi')
    monkeypatch.setattr(store, 'SOURCE_DIR', tmp_path / 'bi' / 'sources')
    monkeypatch.setattr(store, 'STAGING_DIR', tmp_path / 'bi' / 'staging')
    monkeypatch.setattr(store, 'STORE_PATH', tmp_path / 'bi' / 'metadata.sqlite3')
    monkeypatch.setattr(store, '_initialized', False)


def test_duckdb_upload_dataset_query_and_invalid_file(tmp_path, monkeypatch):
    isolate_store(tmp_path, monkeypatch)
    database = tmp_path / 'metrics.duckdb'
    with duckdb.connect(str(database)) as connection:
        connection.execute('CREATE TABLE metrics (trade_date DATE, category VARCHAR, value DOUBLE)')
        connection.execute("INSERT INTO metrics VALUES ('2026-12-01','A',10),('2026-12-01','A',13),('2026-12-01','A',NULL)")
    with TestClient(app) as client:
        assert client.get('/api/health').json()['data']['service'] == 'ai-kanban'
        invalid = client.post('/api/bi/sources/uploads', content=b'bad database', headers={'X-File-Name': 'bad.db'})
        assert invalid.status_code == 400
        assert list(store.STAGING_DIR.iterdir()) == []
        upload = client.post('/api/bi/sources/uploads', content=database.read_bytes(), headers={'X-File-Name': database.name})
        assert upload.status_code == 200, upload.text
        source = client.post('/api/bi/sources/local', json={'name': 'DuckDB', 'upload_id': upload.json()['data']['upload_id']})
        assert source.status_code == 200
        source_id = source.json()['data']['id']
        assert 'main' in client.get(f'/api/bi/sources/{source_id}/schemas').json()['data']
        schema = client.get(f'/api/bi/sources/{source_id}/tables/metrics/schema', params={'schema': 'main'})
        assert schema.status_code == 200
        fields = [
            {'name': 'trade_date', 'label': '日期', 'semantic_type': 'time', 'format': 'date', 'filterable': True},
            {'name': 'category', 'label': '分类', 'semantic_type': 'dimension', 'format': 'text', 'filterable': True},
            {'name': 'value', 'label': '数值', 'semantic_type': 'metric', 'aggregation': 'avg', 'format': 'number'},
        ]
        definition = {'name': '指标', 'source_id': source_id, 'schema': 'main', 'table': 'metrics', 'fields': fields}
        preview = client.post('/api/bi/datasets/preview', json={**definition, 'limit': 8})
        assert preview.status_code == 200, preview.text
        assert preview.json()['data']['meta']['rows'] == 3
        dataset = client.post('/api/bi/datasets', json=definition)
        assert dataset.status_code == 200, dataset.text
        result = client.post(f"/api/bi/datasets/{dataset.json()['data']['id']}/query", json={'dimensions': ['trade_date'], 'measures': [{'field': 'value', 'aggregation': 'avg'}], 'filters': [{'field': 'category', 'operator': 'in', 'value': ['A']}]})
        assert result.status_code == 200, result.text
        assert result.json()['data']['data'] == [{'trade_date': '2026-12-01', 'value': 11.5}]
