import type { DashboardChartType } from '../components/data-dashboard/chartCatalog';
const API_BASE = `${import.meta.env.VITE_API_BASE_URL || '/api'}/bi`;

export type SourceKind = 'local' | 'remote';
export type SemanticFieldType = 'time' | 'dimension' | 'metric';
export type Aggregation = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'distinct_count';

export interface BiSource {
  id: string;
  name: string;
  kind: SourceKind;
  status?: string;
  driver?: string;
  schema?: string | null;
}

export interface BiTable {
  schema: string;
  name: string;
  display_name?: string;
  kind: string;
}

export interface BiColumn {
  name: string;
  type: string;
  nullable: boolean;
}

export interface BiField {
  name: string;
  label: string;
  type: string;
  semantic_type: SemanticFieldType;
  aggregation?: Aggregation | null;
  format: 'number' | 'percent' | 'currency' | 'date' | 'text';
  filterable: boolean;
}

export interface BiDataset {
  id: string;
  name: string;
  source_id: string;
  source_name: string;
  source_kind: SourceKind;
  schema_name: string | null;
  table_name: string;
  fields: BiField[];
  created_at?: string;
  updated_at?: string;
}

export interface BiFilter {
  field: string;
  operator: string;
  value?: unknown;
}

export interface BiWidget {
  id: string;
  type: 'metric' | 'chart' | 'table';
  title: string;
  span?: number;
  height?: number;
  chart_type?: DashboardChartType;
  category_limit?: number;
  columns?: string[];
  dimensions?: string[];
  measures?: Array<{ field: string; aggregation: Aggregation }>;
  filters?: BiFilter[];
  limit?: number;
}

export interface BiDashboard {
  id: string;
  folder: string;
  name: string;
  dataset_id: string | null;
  widgets: BiWidget[];
  filters: BiFilter[];
  updated_at?: string;
}

export interface BiQueryResult {
  data: Record<string, unknown>[];
  columns: string[] | BiColumn[];
  meta: { rows: number; truncated?: boolean; limit: number };
}

export interface DatasetDefinition {
  name: string;
  source_id: string;
  schema: string | null;
  table: string;
  fields: BiField[];
}

class BiService {
  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${API_BASE}${path}`, init);
    const payload = await response.json().catch(() => null) as { ok?: boolean; data?: T; detail?: unknown; error?: { message?: string } } | null;
    if (!response.ok || payload?.ok === false) {
      const detail = payload?.detail;
      const validation = Array.isArray(detail) ? detail.flatMap((item: { loc?: unknown[]; msg?: unknown }) => typeof item?.msg === 'string' ? [`${item.loc?.filter((part) => part !== 'body').join('.') || '参数'}：${item.msg}`] : []).join('；') : '';
      throw new Error((typeof detail === 'string' ? detail : validation) || payload?.error?.message || `请求失败 (${response.status})`);
    }
    if (payload?.ok !== true || !Object.prototype.hasOwnProperty.call(payload, 'data')) throw new Error('响应格式错误');
    return payload.data as T;
  }

  listSources() { return this.request<BiSource[]>('/sources'); }
  listDatasets() { return this.request<BiDataset[]>('/datasets'); }
  listDashboards() { return this.request<BiDashboard[]>('/dashboards'); }
  listDashboardFolders() { return this.request<string[]>('/dashboard-folders'); }
  createDashboardFolder(name: string) { return this.request<string>('/dashboard-folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); }
  renameDashboardFolder(oldName: string, name: string) { return this.request<string>(`/dashboard-folders/${encodeURIComponent(oldName)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); }
  deleteDashboardFolder(name: string) { return this.request<boolean>(`/dashboard-folders/${encodeURIComponent(name)}`, { method: 'DELETE' }); }
  createDashboard(input: { folder: string; name: string }) { return this.request<BiDashboard>('/dashboards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }); }
  deleteDashboard(id: string) { return this.request<boolean>(`/dashboards/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
  listSchemas(sourceId: string) { return this.request<string[]>(`/sources/${encodeURIComponent(sourceId)}/schemas`); }

  listTables(sourceId: string, schema?: string) {
    const query = schema ? `?schema=${encodeURIComponent(schema)}` : '';
    return this.request<BiTable[]>(`/sources/${encodeURIComponent(sourceId)}/tables${query}`);
  }

  getSchema(sourceId: string, table: string, schema?: string) {
    const query = schema ? `?schema=${encodeURIComponent(schema)}` : '';
    return this.request<BiColumn[]>(`/sources/${encodeURIComponent(sourceId)}/tables/${encodeURIComponent(table)}/schema${query}`);
  }

  previewTable(sourceId: string, table: string, schema?: string) {
    const query = schema ? `?schema=${encodeURIComponent(schema)}` : '';
    return this.request<BiQueryResult>(`/sources/${encodeURIComponent(sourceId)}/tables/${encodeURIComponent(table)}/preview${query}`);
  }

  uploadLocalDatabase(file: File) {
    return this.request<{ upload_id: string; driver: 'sqlite' | 'duckdb'; file_name: string; size: number; tables: BiTable[] }>('/sources/uploads', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file,
    });
  }

  testRemoteSource(input: { driver: 'postgresql' | 'mysql'; host: string; port: number; database: string; schema?: string; username: string; password: string }) {
    return this.request<{ connected: boolean; database: string }>('/sources/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  }

  createLocalSource(input: { name: string; upload_id: string }) {
    return this.request<BiSource>('/sources/local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  }

  createRemoteSource(input: { name: string; driver: 'postgresql' | 'mysql'; host: string; port: number; database: string; schema?: string; username: string; password: string }) {
    return this.request<BiSource>('/sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  }

  previewDataset(definition: DatasetDefinition, query: { dimensions: string[]; measures: Array<{ field: string; aggregation: Aggregation }>; limit?: number }) {
    return this.request<{ columns: BiColumn[]; data: Record<string, unknown>[]; meta: { rows: number; limit: number }; query?: BiQueryResult }>('/datasets/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...definition, ...query }),
    });
  }

  createDataset(definition: DatasetDefinition) {
    return this.request<BiDataset>('/datasets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(definition) });
  }

  queryDataset(datasetId: string, query: { columns?: string[]; dimensions: string[]; measures: Array<{ field: string; aggregation: Aggregation }>; filters?: BiFilter[]; limit?: number }) {
    return this.request<BiQueryResult>(`/datasets/${encodeURIComponent(datasetId)}/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query) });
  }

  saveDashboard(dashboard: BiDashboard) {
    return this.request<BiDashboard>(`/dashboards/${encodeURIComponent(dashboard.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dashboard) });
  }
}

export const biService = new BiService();
