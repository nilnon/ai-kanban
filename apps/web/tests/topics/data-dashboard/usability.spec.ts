import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { BiDataset, DatasetDefinition } from '../../../src/services/biService';

const columns = [{ name: 'date', type: 'timestamp[ns]', nullable: false }, { name: 'close', type: 'double', nullable: true }, { name: 'symbol', type: 'string', nullable: false }];
const raw = [{ date: '2026-11-27', close: 12.5, symbol: '000001' }];
async function setup(page: Page, wide = false) {
  const fields: BiDataset['fields'] = Array.from({ length: wide ? 51 : 3 }, (_, index) => ({ name: wide ? `f${index}` : columns[index].name, label: wide ? `字段${index}` : columns[index].name, type: 'string', semantic_type: 'dimension', format: 'text', filterable: true }));
  const datasets: BiDataset[] = [{ id: 'existing', name: '已有数据集', source_id: 'demo-source', source_name: '演示数据源', source_kind: 'local', schema_name: 'main', table_name: 'prices', fields }];
  const state = { previewGate: null as Promise<void> | null, saveGate: null as Promise<void> | null, failSave: true, sourceError: '', sourceMalformed: false, definitions: [] as DatasetDefinition[], previewRequests: [] as Record<string, unknown>[], requestedColumns: [] as string[][] };
  await page.route('**/api/bi/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api/bi', '');
    const ok = (data: unknown) => route.fulfill({ json: { ok: true, data } });
    if (path === '/dashboards') return ok([{ id: 'board', name: '测试看板', folder: '研究', dataset_id: null, widgets: [], filters: [] }]);
    if (path === '/dashboard-folders') return ok(['研究']);
    if (path === '/datasets' && req.method() === 'GET') return ok(datasets);
    if (path === '/sources') return ok([{ id: 'demo-source', name: '演示数据源', kind: 'local' }]);
    if (path === '/sources/demo-source/schemas') {
      if (state.sourceMalformed) return route.fulfill({ body: '<html>upstream error</html>', contentType: 'text/html' });
      if (state.sourceError) return route.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'schema'], msg: state.sourceError }] } });
      return ok(['main']);
    }
    if (path === '/sources/demo-source/tables') return ok([{ schema: 'main', name: 'prices', display_name: '示例明细', kind: 'table' }]);
    if (path.endsWith('/schema')) return ok(columns);
    if (path.endsWith('/preview') && path.startsWith('/sources/')) {
      if (state.previewGate) await state.previewGate;
      return ok({ columns, data: raw, meta: { rows: 1, limit: 8 } });
    }
    if (path === '/datasets/preview') {
      state.previewRequests.push(req.postDataJSON());
      return ok({ columns, data: raw, query: { columns: ['date', 'close'], data: [{ date: raw[0].date, close: 999 }] }, meta: { rows: 1, limit: 8 } });
    }
    if (path === '/datasets' && req.method() === 'POST') {
      state.definitions.push(req.postDataJSON());
      if (state.saveGate) await state.saveGate;
      if (state.failSave) { state.failSave = false; return route.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'fields', 0, 'label'], msg: '显示名无效' }] } }); }
      const def = req.postDataJSON() as DatasetDefinition;
      const created: BiDataset = { ...datasets[0], ...def, id: 'created', schema_name: def.schema, table_name: def.table };
      datasets.push(created); return ok(created);
    }
    if (path === '/datasets/existing/query') {
      const names = req.postDataJSON().columns as string[]; state.requestedColumns.push(names);
      return ok({ columns: names, data: [Object.fromEntries(names.map((name) => [name, name === 'symbol' ? '000001' : name]))], meta: { rows: 1, limit: 8 } });
    }
    return route.fulfill({ status: 404, json: { detail: path } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/data-dashboard');
  await page.getByRole('button', { name: '数据准备', exact: true }).click();
  await expect(page.getByRole('button', { name: '刷新数据准备' })).toBeEnabled();
  return state;
}

async function startDataset(page: Page) {
  await page.getByRole('button', { name: '新建数据集' }).click();
  await page.getByRole('button', { name: /演示数据源/ }).click();
  await page.getByRole('option', { name: /示例明细/ }).click();
}

test('字段身份、格式、明细预览和校验失败重试', async ({ page }, testInfo) => {
  const state = await setup(page);
  await startDataset(page);
  await page.getByRole('textbox', { name: 'close显示名' }).fill('收盘价');
  await expect(page.getByRole('table', { name: '字段配置' }).getByRole('cell', { name: 'close', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'close显示名' }).fill(' ');
  await expect(page.getByRole('button', { name: '保存数据集', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'close显示名' }).fill('收盘价');
  await page.getByRole('combobox', { name: 'symbol类型', exact: true }).selectOption('metric');
  await expect(page.getByRole('combobox', { name: 'symbol聚合', exact: true })).toHaveValue('count');
  expect(await page.getByRole('combobox', { name: 'symbol聚合', exact: true }).locator('option').allTextContents()).toEqual(['计数', '去重计数']);
  await expect(page.getByRole('combobox', { name: 'symbol格式', exact: true })).toHaveValue('number');
  await page.getByRole('combobox', { name: 'close格式', exact: true }).selectOption('percent');
  const steps = page.getByRole('navigation', { name: '配置步骤' });
  await steps.getByRole('button', { name: '数据源' }).click();
  await steps.getByRole('button', { name: '数据集' }).click();
  await expect(page.getByRole('combobox', { name: 'close格式', exact: true })).toHaveValue('percent');
  await page.getByRole('button', { name: '预览数据' }).click();
  await expect(page.getByRole('table', { name: '数据表预览' })).toContainText('000001');
  await expect(page.getByRole('table', { name: '数据表预览' })).toContainText('12.5');
  await expect(page.getByRole('table', { name: '数据表预览' })).not.toContainText('999');
  expect(state.previewRequests[0]).toMatchObject({ schema: 'main', dimensions: [], measures: [], limit: 8 });
  await page.getByRole('button', { name: '保存数据集', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('fields.0.label：显示名无效');
  await expect(page.getByRole('textbox', { name: 'close显示名' })).toHaveValue('收盘价');
  await page.screenshot({ path: testInfo.outputPath('dataset-fields-error.png'), fullPage: true });
  let finishSave = () => {};
  state.saveGate = new Promise<void>((resolve) => { finishSave = resolve; });
  await page.getByRole('button', { name: '保存数据集', exact: true }).click();
  await expect(page.getByRole('button', { name: '关闭数据准备' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '数据准备' })).toBeVisible();
  expect(state.definitions).toHaveLength(2);
  finishSave();
  await expect(page.getByRole('dialog', { name: '数据准备' })).toBeHidden();
  expect(state.definitions[1].fields.find((field) => field.name === 'close')).toMatchObject({ label: '收盘价', format: 'percent', aggregation: 'sum' });
  expect(state.definitions[1].fields.find((field) => field.name === 'symbol')).toMatchObject({ semantic_type: 'metric', aggregation: 'count', format: 'number' });
});

test('关闭后旧预览不能推进新流程，连接错误与非法响应可重试', async ({ page }) => {
  const state = await setup(page);
  await page.getByRole('button', { name: '新建数据集' }).click();
  await page.getByRole('button', { name: '新建连接', exact: true }).click();
  await page.getByRole('button', { name: '远程数据库', exact: true }).click();
  await page.getByRole('spinbutton', { name: '端口', exact: true }).fill('0');
  await expect(page.getByRole('button', { name: '测试连接并保存' })).toBeDisabled();
  await page.getByRole('button', { name: '已配置连接', exact: true }).click();
  state.sourceError = 'schema 无效';
  await page.getByRole('button', { name: /演示数据源/ }).click();
  await expect(page.getByRole('alert')).toHaveText('schema：schema 无效');
  state.sourceError = ''; state.sourceMalformed = true;
  await page.getByRole('button', { name: /演示数据源/ }).click();
  await expect(page.getByRole('alert')).toHaveText('响应格式错误');
  state.sourceMalformed = false;
  await page.getByRole('button', { name: /演示数据源/ }).click();
  let release = () => {};
  state.previewGate = new Promise<void>((resolve) => { release = resolve; });
  await page.getByRole('option', { name: /示例明细/ }).click();
  await expect(page.getByRole('button', { name: '返回数据集' })).toBeDisabled();
  await page.getByRole('button', { name: '关闭数据准备' }).click();
  await page.getByRole('button', { name: '数据准备', exact: true }).click();
  await page.getByRole('button', { name: '新建数据集' }).click();
  release();
  await expect(page.getByRole('button', { name: /演示数据源/ })).toBeEnabled();
  await expect(page.getByRole('listbox', { name: '数据表' })).toHaveCount(0);
  await expect(page.getByRole('table', { name: '字段配置' })).toHaveCount(0);
});

test('宽数据集按50列协议预览，完整字段仍可查看，列表可刷新', async ({ page }) => {
  const state = await setup(page, true);
  await page.getByRole('button', { name: '查看已有数据集' }).click();
  await expect(page.getByRole('table', { name: '数据集预览' }).getByRole('columnheader')).toHaveCount(50);
  await expect(page.getByText('50 / 51 列', { exact: true })).toBeVisible();
  expect(state.requestedColumns[0]).toHaveLength(50);
  await expect(page.getByRole('region', { name: '已有数据集详情' }).locator('.data-dashboard-setup-fields tbody tr')).toHaveCount(51);
  await page.getByRole('button', { name: '刷新数据准备' }).click();
  await expect(page.getByRole('button', { name: '刷新数据准备' })).toBeEnabled();
  await expect(page.getByRole('table', { name: '已有数据集' })).toContainText('已有数据集');
});

test('首次目录加载失败可在页面重试恢复', async ({ page }, testInfo) => {
  let attempts = 0;
  let failing = true;
  await page.route('**/api/bi/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/dashboards')) {
      attempts += 1;
      if (failing) return route.fulfill({ status: 503, json: { detail: '目录服务暂不可用' } });
      return route.fulfill({ json: { ok: true, data: [{ id: 'retry', name: '恢复后的看板', folder: '研究', dataset_id: null, widgets: [], filters: [] }] } });
    }
    return route.fulfill({ json: { ok: true, data: path.endsWith('/dashboard-folders') ? ['研究'] : [] } });
  });
  await page.goto('/data-dashboard');
  await expect(page.getByRole('alert')).toContainText('目录服务暂不可用');
  const beforeRetry = attempts;
  failing = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: '恢复后的看板' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(attempts).toBe(beforeRetry + 1);
  await page.screenshot({ path: testInfo.outputPath('catalog-retry.png'), fullPage: true });
});
