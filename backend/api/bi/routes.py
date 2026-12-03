from __future__ import annotations

import sqlite3
from typing import Any, Literal
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from api.bi import service, store

router = APIRouter(prefix="/bi", tags=["bi"])


class SourceTestRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    driver: Literal["postgresql", "mysql"]
    host: str = Field(min_length=1, max_length=255)
    port: int = Field(ge=1, le=65535)
    database: str = Field(min_length=1, max_length=128)
    schema_name: str | None = Field(default=None, alias="schema", max_length=128)
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(default="", max_length=512)


class SourceCreateRequest(SourceTestRequest):
    name: str = Field(min_length=1, max_length=80)


class LocalSourceCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    upload_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class DatasetFieldInput(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=128)
    semantic_type: Literal["time", "dimension", "metric"]
    aggregation: Literal["sum", "avg", "min", "max", "count", "distinct_count"] | None = None
    format: Literal["number", "percent", "currency", "date", "text"] = "text"
    filterable: bool = False


class DatasetCreateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str = Field(min_length=1, max_length=80)
    source_id: str = Field(min_length=1, max_length=128)
    schema_name: str | None = Field(default=None, alias="schema", max_length=128)
    table: str = Field(min_length=1, max_length=128)
    fields: list[DatasetFieldInput] = Field(min_length=1, max_length=300)


class DatasetPreviewRequest(DatasetCreateRequest):
    dimensions: list[str] = Field(default_factory=list, max_length=20)
    measures: list[dict[str, str]] = Field(default_factory=list, max_length=20)
    filters: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    limit: int = Field(default=100, ge=1, le=5000)


class DatasetQueryRequest(BaseModel):
    columns: list[str] = Field(default_factory=list, max_length=50)
    dimensions: list[str] = Field(default_factory=list, max_length=20)
    measures: list[dict[str, str]] = Field(default_factory=list, max_length=20)
    filters: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    limit: int = Field(default=500, ge=1, le=5000)


class DashboardSaveRequest(BaseModel):
    folder: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=100)
    dataset_id: str | None = None
    widgets: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    filters: list[dict[str, Any]] = Field(default_factory=list, max_length=30)


class DashboardFolderRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class DashboardCreateRequest(BaseModel):
    folder: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=100)


@router.get("/sources")
def get_sources():
    return {"ok": True, "data": service.list_sources()}


@router.post("/sources/uploads")
async def upload_source_file(request: Request):
    filename = unquote(request.headers.get("x-file-name", "database.sqlite"))
    return {"ok": True, "data": await service.upload_local_database(filename, request.stream())}


@router.post("/sources/test")
def test_source_connection(request: SourceTestRequest):
    return {"ok": True, "data": service.test_remote(request.model_dump(by_alias=True))}


@router.post("/sources")
def create_remote_source(request: SourceCreateRequest):
    return {"ok": True, "data": service.save_remote_source(request.model_dump(by_alias=True))}


@router.post("/sources/local")
def create_local_source(request: LocalSourceCreateRequest):
    return {"ok": True, "data": service.save_local_source(request.model_dump())}


@router.get("/sources/{source_id}/schemas")
def get_source_schemas(source_id: str):
    source = service.source_from_config({"source_id": source_id})
    return {"ok": True, "data": service.list_schemas(source)}


@router.get("/sources/{source_id}/tables")
def get_source_tables(source_id: str, schema: str | None = Query(default=None)):
    source = service.source_from_config({"source_id": source_id})
    return {"ok": True, "data": service.list_tables(source, schema)}


@router.get("/sources/{source_id}/tables/{table_name}/schema")
def get_source_table_schema(source_id: str, table_name: str, schema: str | None = Query(default=None)):
    source = service.source_from_config({"source_id": source_id})
    return {"ok": True, "data": service.table_schema(source, schema, table_name)}


@router.get("/sources/{source_id}/tables/{table_name}/preview")
def preview_source_table(source_id: str, table_name: str, schema: str | None = Query(default=None), limit: int = Query(default=30, ge=1, le=100)):
    source = service.source_from_config({"source_id": source_id})
    return {"ok": True, "data": service.preview_table(source, schema, table_name, limit)}


@router.get("/datasets")
def get_datasets():
    return {"ok": True, "data": [{key: value for key, value in item.items() if key != "fields_json"} for item in store.list_datasets()]}


@router.get("/datasets/{dataset_id}")
def get_dataset(dataset_id: str):
    dataset = store.read_dataset(dataset_id)
    if dataset is None:
        raise HTTPException(404, "数据集不存在")
    return {"ok": True, "data": {key: value for key, value in dataset.items() if key != "fields_json"}}


def _validated_dataset(payload: DatasetCreateRequest) -> dict[str, Any]:
    source = service.source_from_config({"source_id": payload.source_id})
    columns = service.table_schema(source, payload.schema_name, payload.table)
    available = {column["name"]: column for column in columns}
    fields: list[dict[str, Any]] = []
    names: set[str] = set()
    for field in payload.fields:
        item = field.model_dump()
        if item["name"] not in available:
            raise HTTPException(400, f"字段不存在：{item['name']}")
        if item["name"] in names:
            raise HTTPException(400, f"字段重复：{item['name']}")
        names.add(item["name"])
        item["type"] = available[item["name"]]["type"]
        if item["semantic_type"] == "metric" and not item["aggregation"]:
            raise HTTPException(400, f"指标字段必须设置聚合方式：{item['label']}")
        if item["semantic_type"] != "metric":
            item["aggregation"] = None
        item["filterable"] = bool(item["filterable"])
        fields.append(item)
    if not fields:
        raise HTTPException(400, "数据集至少配置一个字段")
    return {"id": "preview", "name": payload.name.strip(), "source_id": payload.source_id, "schema_name": payload.schema_name, "table_name": payload.table, "fields": fields}


@router.post("/datasets/preview")
def preview_dataset(request: DatasetPreviewRequest):
    dataset = _validated_dataset(request)
    result = service.preview_table(
        service.source_from_config({"source_id": request.source_id}),
        request.schema_name,
        request.table,
        min(request.limit, 100),
    )
    if request.dimensions or request.measures:
        result["query"] = service.query_dataset(dataset, request.model_dump())
    return {"ok": True, "data": result}


@router.post("/datasets")
def create_dataset(request: DatasetCreateRequest):
    dataset = _validated_dataset(request)
    dataset_id = store.new_id("ds")
    store.save_dataset(dataset_id, request.name.strip(), request.source_id, request.schema_name, request.table, dataset["fields"])
    created = store.read_dataset(dataset_id)
    return {"ok": True, "data": {key: value for key, value in (created or {}).items() if key != "fields_json"}}


@router.post("/datasets/{dataset_id}/query")
def query_dataset(dataset_id: str, request: DatasetQueryRequest):
    dataset = store.read_dataset(dataset_id)
    if dataset is None:
        raise HTTPException(404, "数据集不存在")
    return {"ok": True, "data": service.query_dataset(dataset, request.model_dump())}


@router.get("/dashboards")
def get_dashboards():
    return {"ok": True, "data": store.list_dashboards()}


@router.get("/dashboard-folders")
def get_dashboard_folders():
    return {"ok": True, "data": store.list_dashboard_folders()}


@router.post("/dashboard-folders")
def post_dashboard_folder(request: DashboardFolderRequest):
    name = request.name.strip()
    if not name:
        raise HTTPException(422, "目录名称不能为空")
    try:
        store.create_dashboard_folder(name)
    except sqlite3.IntegrityError as error:
        raise HTTPException(409, "目录名称已存在") from error
    return {"ok": True, "data": name}


@router.patch("/dashboard-folders/{folder_name}")
def patch_dashboard_folder(folder_name: str, request: DashboardFolderRequest):
    old_name = unquote(folder_name)
    new_name = request.name.strip()
    if not new_name:
        raise HTTPException(422, "目录名称不能为空")
    if new_name != old_name and new_name in store.list_dashboard_folders():
        raise HTTPException(409, "目录名称已存在")
    if not store.rename_dashboard_folder(old_name, new_name):
        raise HTTPException(404, "看板目录不存在")
    return {"ok": True, "data": new_name}


@router.delete("/dashboard-folders/{folder_name}")
def remove_dashboard_folder(folder_name: str):
    result = store.delete_dashboard_folder(unquote(folder_name))
    if result == "missing":
        raise HTTPException(404, "看板目录不存在")
    if result == "not_empty":
        raise HTTPException(409, "目录中仍有看板")
    return {"ok": True, "data": True}


@router.post("/dashboards")
def post_dashboard(request: DashboardCreateRequest):
    folder, name = request.folder.strip(), request.name.strip()
    if not folder or not name:
        raise HTTPException(422, "目录和看板名称不能为空")
    dashboard_id = store.new_id("board")
    try:
        store.create_dashboard(dashboard_id, folder, name)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    return {"ok": True, "data": next(item for item in store.list_dashboards() if item["id"] == dashboard_id)}


@router.put("/dashboards/{dashboard_id}")
def put_dashboard(dashboard_id: str, request: DashboardSaveRequest):
    if not any(item["id"] == dashboard_id for item in store.list_dashboards()):
        raise HTTPException(404, "看板不存在")
    if request.dataset_id and store.read_dataset(request.dataset_id) is None:
        raise HTTPException(400, "看板引用的数据集不存在")
    folder, name = request.folder.strip(), request.name.strip()
    if not folder or not name:
        raise HTTPException(422, "目录和看板名称不能为空")
    try:
        store.save_dashboard(dashboard_id, folder, name, request.dataset_id, request.widgets, request.filters)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    dashboard = next((item for item in store.list_dashboards() if item["id"] == dashboard_id), None)
    return {"ok": True, "data": dashboard}


@router.delete("/dashboards/{dashboard_id}")
def remove_dashboard(dashboard_id: str):
    if not store.delete_dashboard(dashboard_id):
        raise HTTPException(404, "看板不存在")
    return {"ok": True, "data": True}
