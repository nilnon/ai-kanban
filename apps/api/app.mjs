import path from 'node:path';
import fs from 'node:fs';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { listDatasets, readDataset, saveDataset, listDashboardFolders, createDashboardFolder, renameDashboardFolder, deleteDashboardFolder, listDashboards, createDashboard, saveDashboard, deleteDashboard, newId } from './bi/store.mjs';
import * as service from './bi/service.mjs';

const text = (min, max) => z.string().trim().min(min).max(max);
const sourceTest = z.object({ driver: z.enum(['postgresql', 'mysql']), host: text(1, 255), port: z.coerce.number().int().min(1).max(65535), database: text(1, 128), schema: z.string().max(128).nullable().optional(), username: text(1, 128), password: z.string().max(512).default('') });
const sourceCreate = sourceTest.extend({ name: text(1, 80) });
const datasetField = z.object({ name: text(1, 128), label: text(1, 128), semantic_type: z.enum(['time', 'dimension', 'metric']), aggregation: z.enum(['sum', 'avg', 'min', 'max', 'count', 'distinct_count']).nullable().optional(), format: z.enum(['number', 'percent', 'currency', 'date', 'text']).default('text'), filterable: z.boolean().default(false) });
const datasetCreate = z.object({ name: text(1, 80), source_id: text(1, 128), schema: z.string().max(128).nullable().optional(), table: text(1, 128), fields: z.array(datasetField).min(1).max(300) });
const queryRequest = z.object({ columns: z.array(z.string()).max(50).default([]), dimensions: z.array(z.string()).max(20).default([]), measures: z.array(z.record(z.string(), z.any())).max(20).default([]), filters: z.array(z.record(z.string(), z.any())).max(20).default([]), limit: z.coerce.number().int().min(1).max(5000).default(500) });
const dashboardSave = z.object({ folder: text(1, 80), name: text(1, 100), dataset_id: z.string().nullable().optional(), widgets: z.array(z.record(z.string(), z.any())).max(100).default([]), filters: z.array(z.record(z.string(), z.any())).max(30).default([]) });
const folderRequest = z.object({ name: text(1, 80) });
const dashboardCreate = z.object({ folder: text(1, 80), name: text(1, 100) });
const ok = (data) => ({ ok: true, data });
const noFields = (item) => { const copy = { ...item }; delete copy.fields_json; return copy; };
const parse = (schema, value) => { const result = schema.safeParse(value); if (!result.success) { const error = new Error(result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ')); error.statusCode = 422; throw error; } return result.data; };
const sourceById = (id) => service.sourceFromConfig(id);
async function validatedDataset(payload) { const source = sourceById(payload.source_id); const columns = await service.tableSchema(source, payload.schema || null, payload.table); const available = new Map(columns.map((column) => [column.name, column])); const names = new Set(); const fields = payload.fields.map((field) => { if (!available.has(field.name)) { const error = new Error(`字段不存在：${field.name}`); error.statusCode = 400; throw error; } if (names.has(field.name)) { const error = new Error(`字段重复：${field.name}`); error.statusCode = 400; throw error; } names.add(field.name); const value = { ...field, type: available.get(field.name).type, aggregation: field.semantic_type === 'metric' ? field.aggregation : null, filterable: Boolean(field.filterable) }; if (value.semantic_type === 'metric' && !value.aggregation) { const error = new Error(`指标字段必须设置聚合方式：${value.label}`); error.statusCode = 400; throw error; } return value; }); return { id: 'preview', name: payload.name, source_id: payload.source_id, schema_name: payload.schema || null, table_name: payload.table, fields }; }

export async function createServer() {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  await app.register(cors, { origin: (process.env.AI_KANBAN_CORS_ORIGINS || 'http://localhost:5178,http://127.0.0.1:5178').split(','), methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] });
  await app.register(multipart, { limits: { fileSize: 512 * 1024 * 1024, files: 1 } });
  const dist = path.resolve(new URL('../web/dist', import.meta.url).pathname);
  if (fs.existsSync(path.join(dist, 'assets'))) await app.register(fastifyStatic, { root: dist, prefix: '/assets/' });
  app.get('/api/health', async () => ok({ service: 'ai-kanban', version: '0.2.0', runtime: 'node' }));
  app.get('/api/bi/sources', async () => ok(service.listReadySources()));
  app.post('/api/bi/sources/uploads', async (request) => { const file = await request.file(); if (!file) { const error = new Error('未上传数据库文件'); error.statusCode = 400; throw error; } const buffer = await file.toBuffer(); return ok(await service.uploadLocalDatabase(decodeURIComponent(request.headers['x-file-name'] || file.filename), buffer)); });
  app.post('/api/bi/sources/test', async (request) => ok(await service.testRemote(parse(sourceTest, request.body))));
  app.post('/api/bi/sources', async (request) => ok(await service.saveRemoteSource(parse(sourceCreate, request.body))));
  app.post('/api/bi/sources/local', async (request) => { const body = parse(z.object({ name: text(1, 80), upload_id: z.string().regex(/^[0-9a-f]{32}$/) }), request.body); return ok(await service.saveLocalSource(body.name, body.upload_id)); });
  app.get('/api/bi/sources/:sourceId/schemas', async (request) => ok(await service.schemas(sourceById(request.params.sourceId))));
  app.get('/api/bi/sources/:sourceId/tables', async (request) => ok(await service.tables(sourceById(request.params.sourceId), request.query.schema || null)));
  app.get('/api/bi/sources/:sourceId/tables/:tableName/schema', async (request) => ok(await service.tableSchema(sourceById(request.params.sourceId), request.query.schema || null, request.params.tableName)));
  app.get('/api/bi/sources/:sourceId/tables/:tableName/preview', async (request) => ok(await service.previewTable(sourceById(request.params.sourceId), request.query.schema || null, request.params.tableName, Math.min(Number(request.query.limit || 30), 100))));
  app.get('/api/bi/datasets', async () => ok(listDatasets().map(noFields)));
  app.get('/api/bi/datasets/:datasetId', async (request) => { const dataset = readDataset(request.params.datasetId); if (!dataset) { const error = new Error('数据集不存在'); error.statusCode = 404; throw error; } return ok(noFields(dataset)); });
  app.post('/api/bi/datasets/preview', async (request) => { const body = parse(datasetCreate.extend({ dimensions: z.array(z.string()).default([]), measures: z.array(z.record(z.string(), z.any())).default([]), filters: z.array(z.record(z.string(), z.any())).default([]), limit: z.coerce.number().int().min(1).max(5000).default(100) }), request.body); const dataset = await validatedDataset(body); const result = await service.previewTable(sourceById(body.source_id), body.schema || null, body.table, Math.min(body.limit, 100)); if (body.dimensions.length || body.measures.length) result.query = await service.queryDataset(sourceById(body.source_id), dataset, body, body.limit); return ok(result); });
  app.post('/api/bi/datasets', async (request) => { const body = parse(datasetCreate, request.body); const dataset = await validatedDataset(body); const datasetId = newId('ds'); saveDataset(datasetId, body.name, body.source_id, body.schema || null, body.table, dataset.fields); return ok(noFields(readDataset(datasetId))); });
  app.post('/api/bi/datasets/:datasetId/query', async (request) => { const dataset = readDataset(request.params.datasetId); if (!dataset) { const error = new Error('数据集不存在'); error.statusCode = 404; throw error; } const query = parse(queryRequest, request.body); return ok(await service.queryDataset(sourceById(dataset.source_id), dataset, query, query.limit)); });
  app.get('/api/bi/dashboards', async () => ok(listDashboards()));
  app.get('/api/bi/dashboard-folders', async () => ok(listDashboardFolders()));
  app.post('/api/bi/dashboard-folders', async (request) => { const { name } = parse(folderRequest, request.body); try { createDashboardFolder(name); } catch { const error = new Error('目录名称已存在'); error.statusCode = 409; throw error; } return ok(name); });
  app.patch('/api/bi/dashboard-folders/:folderName', async (request) => { const oldName = decodeURIComponent(request.params.folderName); const { name } = parse(folderRequest, request.body); if (name !== oldName && listDashboardFolders().includes(name)) { const error = new Error('目录名称已存在'); error.statusCode = 409; throw error; } if (!renameDashboardFolder(oldName, name)) { const error = new Error('看板目录不存在'); error.statusCode = 404; throw error; } return ok(name); });
  app.delete('/api/bi/dashboard-folders/:folderName', async (request) => { const result = deleteDashboardFolder(decodeURIComponent(request.params.folderName)); if (result === 'missing') { const error = new Error('看板目录不存在'); error.statusCode = 404; throw error; } if (result === 'not_empty') { const error = new Error('目录中仍有看板'); error.statusCode = 409; throw error; } return ok(true); });
  app.post('/api/bi/dashboards', async (request) => { const body = parse(dashboardCreate, request.body); const dashboardId = newId('board'); try { createDashboard(dashboardId, body.folder, body.name); } catch (error) { error.statusCode = 404; throw error; } return ok(listDashboards().find((item) => item.id === dashboardId)); });
  app.put('/api/bi/dashboards/:dashboardId', async (request) => { const body = parse(dashboardSave, request.body); if (!listDashboards().some((item) => item.id === request.params.dashboardId)) { const error = new Error('看板不存在'); error.statusCode = 404; throw error; } if (body.dataset_id && !readDataset(body.dataset_id)) { const error = new Error('看板引用的数据集不存在'); error.statusCode = 400; throw error; } try { saveDashboard(request.params.dashboardId, body.folder, body.name, body.dataset_id, body.widgets, body.filters); } catch (error) { error.statusCode = 404; throw error; } return ok(listDashboards().find((item) => item.id === request.params.dashboardId)); });
  app.delete('/api/bi/dashboards/:dashboardId', async (request) => { if (!deleteDashboard(request.params.dashboardId)) { const error = new Error('看板不存在'); error.statusCode = 404; throw error; } return ok(true); });
  app.setErrorHandler((error, request, reply) => { request.log?.error?.(error); reply.code(error.statusCode || 500).send({ ok: false, error: error.message || '服务器内部错误' }); });
  app.get('/', async (_, reply) => { const index = path.join(dist, 'index.html'); if (!fs.existsSync(index)) return reply.code(503).send({ ok: false, error: '前端尚未构建' }); return reply.type('text/html').send(fs.createReadStream(index)); });
  app.get('/data-dashboard', async (_, reply) => { const index = path.join(dist, 'index.html'); if (!fs.existsSync(index)) return reply.code(503).send({ ok: false, error: '前端尚未构建' }); return reply.type('text/html').send(fs.createReadStream(index)); });
  return app;
}
