import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import mysql from 'mysql2/promise';
import { biDir, sourceDir, stagingDir, readSource, listSources, saveSource, newId } from './store.mjs';

const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_QUERY_ROWS = 5000;
const AGGREGATIONS = new Set(['sum', 'avg', 'min', 'max', 'count', 'distinct_count']);
const fail = (status, message) => { const error = new Error(message); error.statusCode = status; throw error; };
const safeName = (name) => path.basename(name || 'database.sqlite');
const normalize = (value) => value instanceof Date ? value.toISOString() : typeof value === 'bigint' ? Number(value) : value === undefined ? null : value;
const jsonKey = () => crypto.randomUUID().replaceAll('-', '');

function keyFile() {
  const file = path.join(biDir, 'credentials.key');
  let key = process.env.AI_KANBAN_ENCRYPTION_KEY?.trim();
  if (!key) { if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { mode: 0o600 }); key = fs.readFileSync(file, 'utf8').trim(); }
  return Buffer.from(key, 'base64url');
}
function encrypt(value) { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(keyFile()).digest(), iv); const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.'); }
function decrypt(value) { try { const [iv, tag, data] = value.split('.').map((part) => Buffer.from(part, 'base64url')); const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.createHash('sha256').update(keyFile()).digest(), iv); decipher.setAuthTag(tag); return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'); } catch { fail(503, '远程数据源凭据无法解密，请检查 BI 加密密钥'); } }

function sqlite(pathname, readonly = true) { try { return new Database(pathname, { readonly, fileMustExist: readonly, timeout: 15000 }); } catch (error) { fail(400, `数据库操作失败：${error.message.slice(0, 240)}`); } }
async function duck(pathname) {
  let duckdb;
  try { duckdb = (await import('duckdb')).default; } catch { fail(503, 'DuckDB 运行时不可用，请重新安装 Node 依赖'); }
  return new Promise((resolve, reject) => { const db = new duckdb.Database(pathname, { access_mode: 'READ_ONLY' }, (error) => error ? reject(error) : resolve(db)); });
}
function duckAll(db, sql, params = []) { return new Promise((resolve, reject) => db.connect((connectError, connection) => { if (connectError) return reject(connectError); connection.all(sql, ...params, (error, rows) => { connection.close(); if (error) reject(error); else resolve(rows); }); })); }
function quote(value) { return `"${String(value).replaceAll('"', '""')}"`; }
function tableRef(schemaName, tableName, driver) { return schemaName && driver === 'duckdb' ? `${quote(schemaName)}.${quote(tableName)}` : quote(tableName); }
function sourcePath(source) { const file = path.resolve(sourceDir, source.config.file_key); if (!file.startsWith(`${path.resolve(sourceDir)}${path.sep}`) || !fs.existsSync(file)) fail(404, '本地数据库文件不存在'); return file; }
function sourceConfig(source) { return source?.config || {}; }
function driverFor(source) { return source.kind === 'remote' ? source.config.driver : source.config.driver; }

export function sourceFromConfig(sourceId) { const source = readSource(sourceId); if (!source) fail(404, '数据源不存在'); return source; }
export function listReadySources() { return listSources().map((source) => ({ ...source, status: 'ready' })); }

async function inspectLocal(file, driver) {
  if (driver === 'duckdb') {
    const db = await duck(file); try { return await duckAll(db, "SELECT table_schema AS schema, table_name AS name, lower(table_type) AS kind FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','pg_catalog') ORDER BY table_schema,table_name"); } finally { db.close(); }
  }
  const db = sqlite(file); try { return db.prepare("SELECT 'main' AS schema,name,type AS kind FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all(); } finally { db.close(); }
}
export async function uploadLocalDatabase(filename, buffer) {
  const clean = safeName(filename); const ext = path.extname(clean).toLowerCase(); if (!['.db','.sqlite','.sqlite3','.duckdb'].includes(ext)) fail(400, '仅支持 SQLite / DuckDB 数据库文件'); if (!buffer.length) fail(400, '数据库文件为空'); if (buffer.length > MAX_UPLOAD_BYTES) fail(413, '数据库文件超过 512 MB');
  const uploadId = jsonKey(); const target = path.join(stagingDir, `${uploadId}${ext}`); fs.writeFileSync(target, buffer); try { const driver = ext === '.duckdb' ? 'duckdb' : 'sqlite'; const tables = await inspectLocal(target, driver); return { upload_id: uploadId, driver, file_name: clean, size: buffer.length, tables }; } catch (error) { fs.rmSync(target, { force: true }); fail(400, `数据库文件无法读取：${error.message.slice(0, 180)}`); }
}
export async function saveLocalSource(name, uploadId) {
  if (!/^[0-9a-f]{32}$/.test(uploadId)) fail(404, '本地文件上传已失效，请重新选择文件'); const matches = fs.readdirSync(stagingDir).filter((file) => file.startsWith(`${uploadId}.`)); if (matches.length !== 1) fail(404, '本地文件上传已失效，请重新选择文件');
  const sourceId = newId('src'); const ext = path.extname(matches[0]); const fileKey = `${sourceId}${ext}`; fs.renameSync(path.join(stagingDir, matches[0]), path.join(sourceDir, fileKey)); const config = { driver: ext === '.duckdb' ? 'duckdb' : 'sqlite', file_key: fileKey }; saveSource(sourceId, name.trim(), 'local', config); return { id: sourceId, name: name.trim(), kind: 'local', status: 'ready' };
}
async function remoteClient(source, timeout = 5000) {
  const c = sourceConfig(source); const password = c.password_encrypted ? decrypt(c.password_encrypted) : c.password || '';
  if (c.driver === 'postgresql') { const client = new Client({ host: c.host, port: c.port, database: c.database, user: c.username, password, connectionTimeoutMillis: timeout }); await client.connect(); return { type: 'postgresql', client, close: () => client.end() }; }
  if (c.driver === 'mysql') { const client = await mysql.createConnection({ host: c.host, port: c.port, database: c.database, user: c.username, password, connectTimeout: timeout }); return { type: 'mysql', client, close: () => client.end() }; }
  fail(400, '不支持的远程数据库类型');
}
export async function testRemote(config) { const source = { kind: 'remote', config }; const connection = await remoteClient(source); try { const [rows] = await connection.client.query(config.driver === 'mysql' ? 'SELECT DATABASE() AS database_name' : 'SELECT current_database() AS database_name'); return { connected: true, database: rows[0]?.database_name || config.database }; } catch (error) { fail(400, `数据库操作失败：${error.message.slice(0, 240)}`); } finally { await connection.close(); } }
export async function saveRemoteSource(payload) { await testRemote(payload); const sourceId = newId('src'); const config = { driver: payload.driver, host: payload.host, port: payload.port, database: payload.database, schema: payload.schema || null, username: payload.username, password_encrypted: payload.password ? encrypt(payload.password) : '' }; saveSource(sourceId, payload.name.trim(), 'remote', config); return { id: sourceId, name: payload.name.trim(), kind: 'remote', status: 'ready' }; }

export async function schemas(source) { const driver = driverFor(source); if (source.kind === 'local' && driver === 'sqlite') return ['main']; if (source.kind === 'local') { const db = await duck(sourcePath(source)); try { return (await duckAll(db, "SELECT DISTINCT table_schema FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','pg_catalog') ORDER BY 1")).map((row) => Object.values(row)[0]); } finally { db.close(); } } const c = await remoteClient(source); try { const sql = driver === 'mysql' ? 'SELECT SCHEMA_NAME AS name FROM INFORMATION_SCHEMA.SCHEMATA ORDER BY SCHEMA_NAME' : 'SELECT schema_name AS name FROM information_schema.schemata ORDER BY schema_name'; const [rows] = await c.client.query(sql); return rows.map((row) => row.name); } finally { await c.close(); } }
export async function tables(source, schemaName) { const driver = driverFor(source); if (source.kind === 'local') return inspectLocal(sourcePath(source), driver).then((rows) => rows.filter((row) => !schemaName || row.schema === schemaName)); const c = await remoteClient(source); try { const [rows] = await c.client.query(driver === 'mysql' ? 'SELECT TABLE_SCHEMA AS `schema`,TABLE_NAME AS name,TABLE_TYPE AS kind FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = COALESCE(?,DATABASE()) ORDER BY TABLE_NAME' : 'SELECT table_schema AS schema,table_name AS name,lower(table_type) AS kind FROM information_schema.tables WHERE table_schema = COALESCE($1,current_schema()) ORDER BY table_name', [schemaName || null]); return rows; } finally { await c.close(); } }
function typeName(value) { const text = String(value || '').toLowerCase(); if (/int|real|float|double|decimal|numeric|number/.test(text)) return 'number'; if (/date|time/.test(text)) return 'date'; return 'string'; }
export async function tableSchema(source, schemaName, tableName) { const driver = driverFor(source); if (source.kind === 'local' && driver === 'sqlite') { const db = sqlite(sourcePath(source)); try { return db.prepare(`PRAGMA table_info(${quote(tableName)})`).all().map((row) => ({ name: row.name, type: typeName(row.type), nullable: !row.notnull })); } finally { db.close(); } } if (source.kind === 'local') { const db = await duck(sourcePath(source)); try { const rows = await duckAll(db, 'SELECT column_name AS name,data_type AS type,is_nullable AS nullable FROM information_schema.columns WHERE table_schema=? AND table_name=? ORDER BY ordinal_position', [schemaName || 'main', tableName]); return rows.map((row) => ({ ...row, type: typeName(row.type), nullable: row.nullable === 'YES' })); } finally { db.close(); } } const c = await remoteClient(source); try { const [rows] = await c.client.query(driver === 'mysql' ? 'SELECT COLUMN_NAME AS name,DATA_TYPE AS type,IS_NULLABLE AS nullable FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=COALESCE(?,DATABASE()) AND TABLE_NAME=? ORDER BY ORDINAL_POSITION' : 'SELECT column_name AS name,data_type AS type,is_nullable AS nullable FROM information_schema.columns WHERE table_schema=COALESCE($1,current_schema()) AND table_name=$2 ORDER BY ordinal_position', [schemaName || null, tableName]); return rows.map((row) => ({ ...row, type: typeName(row.type), nullable: row.nullable === true || row.nullable === 'YES' })); } finally { await c.close(); } }
function queryParts(dataset, dimensions, measures, filters, driver) { const fields = new Set((dataset.fields || []).map((field) => field.name)); const valid = (name) => { if (!fields.has(name)) fail(400, `字段不存在：${name}`); return quote(name); }; const clauses = []; const values = []; for (const [index, filter] of filters.entries()) { if (!fields.has(filter.field)) fail(400, `字段不存在：${filter.field}`); const op = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[filter.operator || 'eq']; if (!op) fail(400, '不支持的筛选操作'); clauses.push(`${valid(filter.field)} ${op} ?`); values.push(filter.value); } const select = dimensions.map(valid); for (const measure of measures) { if (!AGGREGATIONS.has(measure.aggregation) || !fields.has(measure.field)) fail(400, '指标配置无效'); const field = valid(measure.field); const expression = measure.aggregation === 'distinct_count' ? `COUNT(DISTINCT ${field})` : `${measure.aggregation.toUpperCase()}(${field})`; select.push(`${expression} AS ${quote(measure.field)}`); } if (!select.length) select.push('*'); const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''; const group = dimensions.length && measures.length ? ` GROUP BY ${dimensions.map(valid).join(',')}` : ''; return { select: select.join(','), where, group, values, dimensions };
}
export async function queryDataset(source, dataset, request, limit = 500) { const dimensions = request.dimensions || []; const measures = request.measures || []; const parts = queryParts(dataset, dimensions, measures, request.filters || [], driverFor(source)); const table = tableRef(dataset.schema_name, dataset.table_name, driverFor(source)); const sql = `SELECT ${parts.select} FROM ${table}${parts.where}${parts.group} LIMIT ${Math.min(Number(limit) || 500, MAX_QUERY_ROWS) + 1}`; let rows; let columns;
  if (source.kind === 'local' && driverFor(source) === 'sqlite') { const db = sqlite(sourcePath(source)); try { const result = db.prepare(sql.replaceAll('?', '?')).all(...parts.values); rows = result.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalize(value)]))); columns = result.length ? Object.keys(result[0]) : dimensions.concat(measures.map((item) => item.field)); } finally { db.close(); } }
  else if (source.kind === 'local') { const db = await duck(sourcePath(source)); try { const result = await duckAll(db, sql, parts.values); rows = result.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalize(value)]))); columns = result.length ? Object.keys(result[0]) : dimensions.concat(measures.map((item) => item.field)); } finally { db.close(); } }
  else { const c = await remoteClient(source); try { let placeholder = 0; const remoteSql = source.config.driver === 'postgresql' ? sql.replace(/\?/g, () => `$${++placeholder}`) : sql; const [result] = await c.client.query(remoteSql, parts.values); rows = result.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalize(value)]))); columns = result.length ? Object.keys(result[0]) : dimensions.concat(measures.map((item) => item.field)); } finally { await c.close(); } }
  const max = Math.min(Number(limit) || 500, MAX_QUERY_ROWS); return { data: rows.slice(0, max), columns, meta: { rows: Math.min(rows.length, max), truncated: rows.length > max, limit: max } };
}
export async function previewTable(source, schemaName, tableName, limit = 30) { const fields = await tableSchema(source, schemaName, tableName); const dataset = { schema_name: schemaName, table_name: tableName, fields: fields.map((field) => ({ name: field.name })) }; const result = await queryDataset(source, dataset, { dimensions: fields.map((field) => field.name), measures: [], filters: [] }, limit); return { columns: fields, data: result.data, meta: { rows: result.data.length, limit } }; }
