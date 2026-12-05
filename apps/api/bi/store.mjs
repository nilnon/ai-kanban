import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';

const projectDir = path.resolve(new URL('../..', import.meta.url).pathname);
const configured = process.env.AI_KANBAN_DATA_DIR || 'data';
export const dataDir = path.resolve(projectDir, configured);
export const biDir = path.join(dataDir, 'bi');
export const sourceDir = path.join(biDir, 'sources');
export const stagingDir = path.join(biDir, 'staging');
export const storePath = path.join(biDir, 'metadata.sqlite3');

for (const dir of [biDir, sourceDir, stagingDir]) fs.mkdirSync(dir, { recursive: true });
const db = new Database(storePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS bi_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS bi_sources (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS bi_datasets (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_id TEXT NOT NULL, schema_name TEXT, table_name TEXT NOT NULL, fields_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(source_id) REFERENCES bi_sources(id));
CREATE TABLE IF NOT EXISTS bi_dashboard_folders (name TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS bi_dashboards (id TEXT PRIMARY KEY, folder TEXT NOT NULL, name TEXT NOT NULL, dataset_id TEXT, widgets_json TEXT NOT NULL DEFAULT '[]', filters_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(dataset_id) REFERENCES bi_datasets(id));
`);
const migrations = db.prepare('SELECT version FROM bi_schema_migrations ORDER BY version').all().map((row) => row.version);
if (!migrations.includes(1)) db.prepare('INSERT INTO bi_schema_migrations(version) VALUES (1)').run();

const parse = (value, fallback) => { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } };
const id = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const withoutJson = (row, key) => { const copy = { ...row }; delete copy[key]; return copy; };

export function newId(prefix) { return id(prefix); }
export function readSource(sourceId) {
  const row = db.prepare('SELECT * FROM bi_sources WHERE id = ?').get(sourceId);
  return row ? { id: row.id, name: row.name, kind: row.kind, config: parse(row.config_json, {}) } : null;
}
export function listSources() {
  return db.prepare('SELECT id,name,kind,config_json,created_at,updated_at FROM bi_sources ORDER BY name COLLATE NOCASE').all().map((row) => ({ ...withoutJson(row, 'config_json'), schema: parse(row.config_json, {}).schema }));
}
export function saveSource(sourceId, name, kind, config) {
  db.prepare('INSERT INTO bi_sources(id,name,kind,config_json) VALUES (?,?,?,?)').run(sourceId, name, kind, JSON.stringify(config));
}
export function listDatasets() {
  return db.prepare('SELECT d.*,s.name source_name,s.kind source_kind FROM bi_datasets d JOIN bi_sources s ON s.id=d.source_id ORDER BY d.name COLLATE NOCASE').all().map((row) => ({ ...withoutJson(row, 'fields_json'), fields: parse(row.fields_json, []) }));
}
export function readDataset(datasetId) {
  const row = db.prepare('SELECT d.*,s.name source_name,s.kind source_kind FROM bi_datasets d JOIN bi_sources s ON s.id=d.source_id WHERE d.id=?').get(datasetId);
  return row ? { ...withoutJson(row, 'fields_json'), fields: parse(row.fields_json, []) } : null;
}
export function saveDataset(datasetId, name, sourceId, schemaName, tableName, fields) {
  db.prepare('INSERT INTO bi_datasets(id,name,source_id,schema_name,table_name,fields_json) VALUES (?,?,?,?,?,?)').run(datasetId, name, sourceId, schemaName || null, tableName, JSON.stringify(fields));
}
export function listDashboardFolders() { return db.prepare('SELECT name FROM bi_dashboard_folders ORDER BY name COLLATE NOCASE').all().map((row) => row.name); }
export function createDashboardFolder(name) { db.prepare('INSERT INTO bi_dashboard_folders(name) VALUES (?)').run(name); }
export function renameDashboardFolder(oldName, newName) {
  const transaction = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM bi_dashboard_folders WHERE name=?').get(oldName)) return false;
    db.prepare('UPDATE bi_dashboard_folders SET name=? WHERE name=?').run(newName, oldName);
    db.prepare('UPDATE bi_dashboards SET folder=?,updated_at=CURRENT_TIMESTAMP WHERE folder=?').run(newName, oldName);
    return true;
  });
  return transaction();
}
export function deleteDashboardFolder(name) {
  if (!db.prepare('SELECT 1 FROM bi_dashboard_folders WHERE name=?').get(name)) return 'missing';
  if (db.prepare('SELECT 1 FROM bi_dashboards WHERE folder=? LIMIT 1').get(name)) return 'not_empty';
  db.prepare('DELETE FROM bi_dashboard_folders WHERE name=?').run(name); return 'deleted';
}
const dashboardRow = (row) => ({ ...row, widgets: parse(row.widgets_json, []), filters: parse(row.filters_json, []) });
export function listDashboards() { return db.prepare('SELECT * FROM bi_dashboards ORDER BY folder,name').all().map(dashboardRow); }
export function createDashboard(dashboardId, folder, name) {
  if (!db.prepare('SELECT 1 FROM bi_dashboard_folders WHERE name=?').get(folder)) throw new Error('看板目录不存在');
  db.prepare('INSERT INTO bi_dashboards(id,folder,name) VALUES (?,?,?)').run(dashboardId, folder, name);
}
export function saveDashboard(dashboardId, folder, name, datasetId, widgets, filters) {
  if (!db.prepare('SELECT 1 FROM bi_dashboard_folders WHERE name=?').get(folder)) throw new Error('看板目录不存在');
  db.prepare(`INSERT INTO bi_dashboards(id,folder,name,dataset_id,widgets_json,filters_json,updated_at) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET folder=excluded.folder,name=excluded.name,dataset_id=excluded.dataset_id,widgets_json=excluded.widgets_json,filters_json=excluded.filters_json,updated_at=CURRENT_TIMESTAMP`)
    .run(dashboardId, folder, name, datasetId || null, JSON.stringify(widgets || []), JSON.stringify(filters || []));
}
export function deleteDashboard(dashboardId) { return db.prepare('DELETE FROM bi_dashboards WHERE id=?').run(dashboardId).changes > 0; }
