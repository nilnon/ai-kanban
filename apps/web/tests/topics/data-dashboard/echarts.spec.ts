import { expect, test } from '@playwright/test';
import type { BiDataset, BiDashboard, BiField, BiWidget } from '../../../src/services/biService';
import { chartCatalog, createChartFields, finiteValue, widgetQuery } from '../../../src/components/data-dashboard/chartCatalog';
import { buildChartOption } from '../../../src/components/data-dashboard/chartOptions';

const fields: BiField[] = [
  { name: 'date', label: '交易日', type: 'date', semantic_type: 'time', format: 'date', filterable: true },
  { name: 'sector', label: '行业', type: 'string', semantic_type: 'dimension', format: 'text', filterable: true },
  ...['open', 'close', 'low', 'high', 'volume'].map((name): BiField => ({ name, label: name, type: 'double', semantic_type: 'metric', aggregation: 'avg', format: 'number', filterable: true })),
];
const dataset: BiDataset = { id: 'charts', name: '业务数据', source_id: 'demo-source', source_name: '演示数据源', source_kind: 'local', schema_name: 'main', table_name: 'prices', fields };
const rows = Array.from({ length: 6 }, (_, index) => ({ date: `2026-11-${20 + index}`, sector: index % 2 ? '计算机' : '半导体', open: 10 + index, close: 12 + index, low: 8 + index, high: 15 + index, volume: (index + 1) * 100 }));
const palette = { text: '#202d40', muted: '#62625d', surface: '#ffffff', line: '#e8e2da', colors: ['#b85b42', '#278057', '#6366f1'], up: '#c54945', down: '#278057' };
const widgetFor = (type: BiWidget['chart_type']): BiWidget => ({ id: `chart-${type}`, type: 'chart', chart_type: type, title: type!, ...createChartFields(type!, dataset) });

test('18 种图表的查询模式、空值与统计口径', () => {
  expect(chartCatalog).toHaveLength(18);
  for (const chart of chartCatalog) {
    const widget = widgetFor(chart.type);
    const built = buildChartOption(widget, rows, fields, palette);
    expect(built.message, chart.type).toBeUndefined();
    expect(built.option?.series, chart.type).toBeTruthy();
    const query = widgetQuery(widget, dataset);
    expect(Boolean(query.columns), chart.type).toBe(chart.raw);
    if (chart.raw) expect(query.measures).toEqual([]);
  }
  expect(finiteValue(null)).toBeNull(); expect(finiteValue('')).toBeNull(); expect(finiteValue(0)).toBe(0);
  const candle = buildChartOption(widgetFor('candlestick'), rows, fields, palette).option?.series as Array<{ data: number[][] }>;
  expect(candle[0].data[0]).toEqual([10, 12, 8, 15]);
  expect(buildChartOption(widgetFor('candlestick'), [rows[0], rows[0]], fields, palette).message).toContain('多条记录');
  expect(buildChartOption(widgetFor('pie'), [{ ...rows[0], open: -2 }], fields, palette).message).toContain('负值');
  expect(buildChartOption(widgetFor('radar'), rows.map((row, index) => index === 0 ? { ...row, open: null } : row), fields, palette).message).toContain('缺失值');
  const boxWidget = { ...widgetFor('boxplot'), dimensions: ['sector'] };
  const box = buildChartOption(boxWidget, [1, 2, 3, 4, 100].map((open) => ({ sector: 'A', open })), fields, palette).option?.series as Array<{ data: number[][] }>;
  expect(box[0].data).toEqual([[1, 2, 3, 4, 4]]); expect(box[1].data).toEqual([[0, 100]]);
  const line = buildChartOption(widgetFor('line'), [{ ...rows[0], open: 0 }, { ...rows[1], open: null }], fields, palette).option?.series as Array<{ data: unknown[] }>;
  expect(line[0].data).toEqual([0, null]);
  const rankingWidget = { ...widgetFor('bar'), dimensions: ['sector'], category_limit: 2 };
  const ranking = buildChartOption(rankingWidget, [{ sector: 'A', open: 1 }, { sector: 'B', open: 3 }, { sector: 'C', open: 2 }], fields, palette).option?.xAxis as { data: string[] };
  expect(ranking.data).toEqual(['B', 'C']);
  expect((buildChartOption(widgetFor('bar'), rows, fields, palette).option?.yAxis as { scale: boolean }).scale).toBe(false);
});

test('18 种图表可添加、配置、保存并还原，主题与尺寸切换可用', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  let board: BiDashboard = { id: 'charts-board', folder: '图表', name: '图表看板', dataset_id: dataset.id, widgets: [], filters: [] };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const queries: Array<Record<string, unknown>> = [];
  await page.route('**/api/bi/**', async (route) => {
    const request = route.request(); const path = new URL(request.url()).pathname.replace('/api/bi', '');
    const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });
    if (path === '/dashboards') return respond([board]);
    if (path === '/datasets') return respond([dataset]);
    if (path === '/dashboard-folders') return respond(['图表']);
    if (path === '/sources') return respond([]);
    if (path === '/dashboards/charts-board' && request.method() === 'PUT') { board = { ...board, ...request.postDataJSON() }; return respond(board); }
    if (path === '/datasets/charts/query') {
      const query = request.postDataJSON() as { columns?: string[]; dimensions: string[]; measures: Array<{ field: string; aggregation: string }> };
      queries.push(query);
      if (query.columns) return respond({ columns: query.columns, data: rows.map((row) => Object.fromEntries(query.columns!.map((name) => [name, row[name as keyof typeof row]]))), meta: { rows: rows.length, limit: 500 } });
      const groups = new Map<string, typeof rows>();
      rows.forEach((row) => { const key = JSON.stringify(query.dimensions.map((name) => row[name as keyof typeof row])); groups.set(key, [...(groups.get(key) || []), row]); });
      const data = [...groups.values()].map((group) => ({ ...Object.fromEntries(query.dimensions.map((name) => [name, group[0][name as keyof typeof group[0]]])), ...Object.fromEntries(query.measures.map((measure) => { const values = group.map((row) => Number(row[measure.field as keyof typeof row])); return [measure.field, measure.aggregation === 'sum' ? values.reduce((a, b) => a + b, 0) : values.reduce((a, b) => a + b, 0) / values.length]; })) }));
      return respond({ columns: [...query.dimensions, ...query.measures.map((item) => item.field)], data, meta: { rows: data.length, limit: 500 } });
    }
    return route.fulfill({ status: 404, json: { detail: path } });
  });
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto('/data-dashboard', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('tab', { name: '图表', exact: true }).click();
  for (const chart of chartCatalog) {
    await page.getByRole('button', { name: chart.label, exact: true }).click();
    await expect.poll(async () => page.locator(`[data-chart-type="${chart.type}"] svg path`).count(), { message: chart.type }).toBeGreaterThan(0);
    await expect(page.locator(`[data-chart-type="${chart.type}"]`).locator('..').getByRole('status')).toHaveCount(0);
  }
  await page.getByRole('button', { name: '选择组件：折线图', exact: true }).click();
  await page.getByRole('textbox', { name: '组件名称' }).fill('收盘趋势');
  await page.getByRole('combobox', { name: '图表指标 1', exact: true }).selectOption('close');
  await page.getByRole('combobox', { name: '指标 1 聚合', exact: true }).selectOption('max');
  await page.getByRole('combobox', { name: '组件宽度', exact: true }).selectOption('12');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  expect(board.widgets).toHaveLength(18);
  expect(board.widgets[0]).toMatchObject({ title: '收盘趋势', span: 12, measures: [{ field: 'close', aggregation: 'max' }] });
  expect(queries.some((query) => Array.isArray(query.columns) && query.columns.includes('high') && query.columns.includes('low'))).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.data-dashboard-chart svg')).toHaveCount(18);
  for (const chart of chartCatalog) await page.locator(`[data-chart-type="${chart.type}"]`).screenshot({ path: testInfo.outputPath(`${chart.type}.png`) });
  await page.locator('.data-dashboard-canvas').evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath('charts-light.png'), fullPage: true });
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('.data-dashboard-chart svg')).toHaveCount(18);
  await page.screenshot({ path: testInfo.outputPath('charts-dark.png'), fullPage: true });
  await page.setViewportSize({ width: 760, height: 900 });
  await expect.poll(async () => page.locator('.data-dashboard-chart').first().evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBeLessThan(760);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '选择组件：收盘趋势', exact: true }).click();
  await page.getByRole('combobox', { name: '图表类型', exact: true }).selectOption('donut');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('[data-chart-type="line"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});
