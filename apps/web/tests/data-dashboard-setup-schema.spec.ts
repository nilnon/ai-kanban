import { expect, test } from '@playwright/test';

test('数据准备完成后可绑定数据集并保存看板，同时保留所选表 schema', async ({ page }) => {
  const datasetSchemas: Array<string | null> = [];
  const savedDashboards: Array<Record<string, unknown>> = [];
  const queryRequests: Array<Record<string, unknown>> = [];
  const dashboard = { id: 'board-test', folder: '市场总览', name: '我的看板', dataset_id: null, widgets: [], filters: [], updated_at: '2026-11-29T00:00:00Z' };
  const columns = [
    { name: 'date', type: 'timestamp[ns]', nullable: true },
    { name: 'close', type: 'double', nullable: true },
    { name: 'symbol', type: 'string', nullable: true },
  ];
  const existingDataset = { id: 'existing-dataset', name: '已有数据', source_id: 'demo-source', source_name: '本地数据源', source_kind: 'local', schema_name: 'main', table_name: 'existing_daily', fields: [{ name: 'close', label: '收盘', type: 'double', semantic_type: 'metric', aggregation: 'avg', format: 'number', filterable: false }] };
  const datasetList: unknown[] = [existingDataset];

  await page.route('**/api/bi/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/bi', '');
    const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });

    if (path === '/sources' && request.method() === 'GET') {
      return respond([{ id: 'demo-source', name: '本地数据源', kind: 'local', status: 'ready' }]);
    }
    if (request.method() === 'GET' && (path === '/dashboards' || path === '/datasets' || path === '/dashboard-folders')) {
      return respond(path === '/dashboard-folders' ? ['市场总览'] : path === '/dashboards' ? [dashboard, { ...dashboard, id: 'other-board', name: '已有看板', dataset_id: existingDataset.id }] : datasetList);
    }
    if (path === '/sources/demo-source/schemas') return respond(['main']);
    if (path === '/sources/demo-source/tables') {
      return respond([{ schema: 'main', name: 'klines_day_stock', display_name: '业务明细', kind: 'parquet' }]);
    }
    if (path === '/sources/demo-source/tables/klines_day_stock/schema') return respond(columns);
    if (path === '/sources/demo-source/tables/klines_day_stock/preview') {
      return respond({ columns, data: [{ date: '2026-11-20', close: 100, symbol: '000001' }], meta: { rows: 1, limit: 30 } });
    }
    if (path === '/datasets/preview' && request.method() === 'POST') {
      const payload = request.postDataJSON() as { schema: string | null };
      datasetSchemas.push(payload.schema);
      return respond({
        columns,
        data: [{ date: '2026-11-20', close: 100, symbol: '000001' }],
        meta: { rows: 0, limit: 100 },
        query: { columns: ['date', 'close'], data: [{ date: '2026-11-20', close: 999 }], meta: { rows: 1, limit: 100 } },
      });
    }
    if (path === '/datasets' && request.method() === 'POST') {
      const payload = request.postDataJSON() as { schema: string | null; fields: Array<{ name: string; label: string; type: string; semantic_type: 'time' | 'dimension' | 'metric'; aggregation: 'sum' | null; format: 'number' | 'date' | 'text'; filterable: boolean }> };
      datasetSchemas.push(payload.schema);
      const created = { id: 'dataset-test', name: '业务明细', source_id: 'demo-source', source_name: '本地数据源', source_kind: 'local', schema_name: payload.schema, table_name: 'klines_day_stock', fields: payload.fields };
      datasetList.push(created);
      return respond(created);
    }
    if (path === '/datasets/dataset-test/query' && request.method() === 'POST') {
      queryRequests.push(request.postDataJSON() as Record<string, unknown>);
      return respond({ columns: ['close'], data: [{ close: 100 }], meta: { rows: 1, limit: 500, truncated: false } });
    }
    if (path === '/datasets/existing-dataset/query' && request.method() === 'POST') return respond({ columns: ['close'], data: [{ close: 88.5 }], meta: { rows: 1, limit: 8 } });
    if (path === '/dashboards/board-test' && request.method() === 'PUT') {
      const payload = request.postDataJSON() as Record<string, unknown>;
      savedDashboards.push(payload);
      return respond({ ...dashboard, ...payload });
    }
    return route.fulfill({ status: 404, json: { detail: `未处理的测试请求: ${request.method()} ${path}` } });
  });

  await page.goto('http://127.0.0.1:5178/data-dashboard', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '看板设置' }).click();
  await expect(page.getByRole('combobox', { name: '数据集' })).toHaveValue('');
  await page.getByRole('dialog', { name: '看板设置' }).getByRole('button', { name: '取消' }).click();
  await page.locator('.data-dashboard-filter-actions').getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '数据准备' }).click();
  await expect(page.getByRole('navigation', { name: '配置步骤' })).toHaveCount(0);
  const existingRow = page.getByRole('table', { name: '已有数据集' }).getByRole('row').filter({ hasText: '已有数据' });
  await expect(existingRow).toContainText('main.existing_daily');
  await expect(existingRow).toContainText('市场总览 / 已有看板');
  await page.getByRole('button', { name: '查看已有数据' }).click();
  await expect(page.getByText('88.5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建数据集' }).click();
  await expect(page.getByRole('navigation', { name: '配置步骤' })).toBeVisible();
  await page.getByRole('button', { name: '返回数据集' }).click();
  await expect(existingRow).toBeVisible();
  await expect(page.getByRole('navigation', { name: '配置步骤' })).toHaveCount(0);
  await page.getByRole('button', { name: '新建数据集' }).click();
  await page.getByRole('button', { name: /本地数据源/ }).click();
  await page.getByRole('option', { name: /业务明细/ }).click();

  await page.getByRole('button', { name: '预览数据' }).click();
  await expect(page.getByText('2026-11-20')).toBeVisible();
  await expect(page.getByRole('table', { name: '数据表预览' })).toContainText('000001');
  await page.getByRole('button', { name: '保存数据集' }).click();

  expect(datasetSchemas).toEqual(['main', 'main']);
  await expect(page.getByRole('dialog', { name: '数据准备' })).toBeHidden();
  await expect(page.getByRole('dialog', { name: '看板设置' })).toBeVisible();
  await expect(page.locator('.data-dashboard-filter-actions').getByRole('button', { name: '取消' })).toBeVisible();
  await page.getByRole('button', { name: '应用数据集' }).click();
  await page.getByRole('button', { name: /指标卡/ }).click();
  await expect(page.getByText('100', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '添加条件' }).click();
  await expect(page.getByRole('combobox', { name: '筛选操作' })).toHaveValue('last_days');
  await expect(page.getByRole('spinbutton', { name: '筛选天数' })).toHaveValue('30');
  await page.getByRole('button', { name: '应用' }).click();
  await expect.poll(() => queryRequests.at(-1)?.filters).toEqual([{ field: 'date', operator: 'last_days', value: 30 }]);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => savedDashboards.length).toBe(1);
  expect(savedDashboards[0]).toMatchObject({ dataset_id: 'dataset-test', filters: [{ field: 'date', operator: 'last_days', value: 30 }] });
  expect(savedDashboards[0].widgets).toHaveLength(1);

  await page.getByRole('button', { name: '添加条件' }).click();
  await page.getByRole('combobox', { name: '筛选操作' }).selectOption('between');
  await page.getByRole('textbox', { name: '筛选起始值' }).fill('2026-11-01T00:00');
  await page.getByRole('textbox', { name: '筛选结束值' }).fill('2026-11-20T00:00');
  await page.getByRole('button', { name: '应用' }).click();
  await expect.poll(() => queryRequests.at(-1)?.filters).toEqual([
    { field: 'date', operator: 'last_days', value: 30 },
    { field: 'date', operator: 'between', value: ['2026-11-01T00:00', '2026-11-20T00:00'] },
  ]);
  await page.getByRole('button', { name: '添加条件' }).click();
  await page.getByRole('combobox', { name: '筛选字段' }).selectOption('symbol');
  await page.getByRole('combobox', { name: '筛选操作' }).selectOption('in');
  await page.getByRole('textbox', { name: '筛选值，逗号分隔' }).fill('000001, 399001');
  await page.getByRole('button', { name: '应用' }).click();
  await expect.poll(() => queryRequests.at(-1)?.filters).toEqual([
    { field: 'date', operator: 'last_days', value: 30 },
    { field: 'date', operator: 'between', value: ['2026-11-01T00:00', '2026-11-20T00:00'] },
    { field: 'symbol', operator: 'in', value: ['000001', '399001'] },
  ]);
  expect(savedDashboards).toHaveLength(1);

  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByText('近 30 日')).toBeVisible();
  await expect(page.getByText('2026-11-01T00:00')).toHaveCount(0);
  await page.getByRole('button', { name: '看板设置' }).click();
  await expect(page.getByRole('combobox', { name: '数据集' })).toHaveValue('dataset-test');
  await page.getByRole('combobox', { name: '数据集' }).selectOption('');
  await page.getByRole('button', { name: '应用数据集' }).click();
  await expect(page.getByText('未绑定数据集')).toBeVisible();
  await page.locator('.data-dashboard-filter-actions').getByRole('button', { name: '取消' }).click();
  await expect(page.getByText('100', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '数据准备' }).click();
  await expect(page.getByRole('table', { name: '已有数据集' }).getByRole('row').filter({ hasText: '业务明细' })).toContainText('市场总览 / 我的看板');
  await page.getByRole('searchbox', { name: '搜索数据集' }).fill('不存在');
  await expect(page.getByText('无匹配数据集')).toBeVisible();
});
