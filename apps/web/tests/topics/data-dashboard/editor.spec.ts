import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { BiDashboard, BiDataset, BiWidget } from '../../../src/services/biService';

const widgets: BiWidget[] = ['A', 'B', 'C'].map((id) => ({ id, title: id, type: 'chart', chart_type: 'line', span: 4, dimensions: ['date'], measures: [{ field: 'value', aggregation: 'avg' }] }));
const dataset: BiDataset = { id: 'layout-data', name: '数据', source_id: 'demo-source', source_name: '演示数据源', source_kind: 'local', schema_name: 'main', table_name: 'prices', fields: [{ name: 'date', label: '日期', type: 'date', semantic_type: 'time', format: 'date', filterable: true }, { name: 'value', label: '数值', type: 'double', semantic_type: 'metric', format: 'number', aggregation: 'avg', filterable: false }] };

async function setup(page: Page, initialWidgets = widgets) {
  page.setDefaultTimeout(15000);
  let boards: BiDashboard[] = [{ id: 'main', name: '主看板', folder: '研究', dataset_id: dataset.id, widgets: structuredClone(initialWidgets), filters: [], updated_at: '2026-11-29 00:00:00' }, { id: 'other', name: '其他看板', folder: '研究', dataset_id: null, widgets: [], filters: [] }];
  const state = { queryCount: 0, failSave: false, failCreate: false, saveGate: null as Promise<void> | null, saveAttempts: 0, saved: [] as BiDashboard[], get boards() { return boards; } };
  await page.route('**/api/bi/**', async (route) => {
    const request = route.request(); const path = new URL(request.url()).pathname.replace('/api/bi', '');
    const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });
    if (path === '/dashboards' && request.method() === 'GET') return respond(boards);
    if (path === '/datasets') return respond([dataset]);
    if (path === '/dashboard-folders') return respond(['研究']);
    if (path === '/datasets/layout-data/query') { state.queryCount += 1; return respond({ columns: ['date', 'value'], data: [{ date: '2026-11-20', value: 10 }, { date: '2026-11-21', value: 12 }], meta: { rows: 2, limit: 500 } }); }
    if (path === '/dashboards' && request.method() === 'POST') {
      if (state.failCreate) { state.failCreate = false; return route.fulfill({ status: 500, json: { detail: '创建失败' } }); }
      const input = request.postDataJSON() as { name: string; folder: string };
      const board: BiDashboard = { id: `new-${boards.length}`, ...input, dataset_id: null, widgets: [], filters: [] };
      boards = [...boards, board]; return respond(board);
    }
    if (path.startsWith('/dashboards/') && request.method() === 'PUT') {
      state.saveAttempts += 1;
      if (state.saveGate) await state.saveGate;
      if (state.failSave) { state.failSave = false; return route.fulfill({ status: 500, json: { detail: '保存失败' } }); }
      const input = request.postDataJSON() as BiDashboard;
      const saved = { ...input, updated_at: `2026-11-29 01:00:${String(state.saved.length).padStart(2, '0')}` };
      state.saved.push(saved); boards = boards.map((board) => board.id === saved.id ? saved : board); return respond(saved);
    }
    return route.fulfill({ status: 404, json: { detail: path } });
  });
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto('/data-dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.data-dashboard-chart-message')).toHaveCount(0);
  await expect(page.locator('.data-dashboard-widget')).toHaveCount(initialWidgets.length);
  await expect.poll(() => state.queryCount).toBe(initialWidgets.length);
  await expect(page.locator('.data-dashboard-board-head')).toHaveCount(0);
  return state;
}
const order = (page: Page) => page.locator('.data-dashboard-widget').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-widget-id')));

test('短指标卡下方可排列图表，边缘缩放后布局无重叠', async ({ page }, testInfo) => {
  const initial: BiWidget[] = ['A', 'B', 'C', 'D', 'E'].map((id, index) => ({ ...widgets[0], id, title: id, type: index < 2 ? 'metric' : 'chart' }));
  const state = await setup(page, initial);
  const bounds = () => page.locator('.data-dashboard-widget').evaluateAll((elements) => elements.map((element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; }));
  await expect.poll(async () => { const [a, , c, d] = await bounds(); return d.y >= a.y + a.height && d.y < c.y + c.height - 100; }).toBe(true);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await dragEdge(page, 'A', 's', 0, 100);
  await expect.poll(async () => { const rects = await bounds(); const a = rects[0]; return rects.slice(3).filter((card) => card.x < a.x + a.width && card.x + card.width > a.x).every((card) => card.y >= a.y + a.height); }).toBe(true);
  const rects = await bounds();
  for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
    const a = rects[i], b = rects[j];
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  }
  expect(state.queryCount).toBe(initial.length);
  await expect.poll(() => order(page)).toEqual(initial.map((widget) => widget.id));
  await page.screenshot({ path: testInfo.outputPath('compact-direct-drag.png'), fullPage: true });
});

async function dragEdge(page: Page, id: string, edge: 'e' | 's' | 'se', dx: number, dy: number) {
  const rect = (await page.locator(`[data-widget-id="${id}"]`).boundingBox())!;
  const x = edge === 's' ? rect.x + rect.width / 2 : rect.x + rect.width - 2;
  const y = edge === 'e' ? rect.y + rect.height / 2 : rect.y + rect.height - 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 15 }); await page.mouse.up();
}

test('鼠标与键盘排序、拖动宽高、取消缩放、保存失败重试和重载', async ({ page }, testInfo) => {
  test.setTimeout(90000);
  const state = await setup(page);
  await expect(page.getByRole('group', { name: '拖动组件：A' })).toHaveCount(0);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const idle = (await page.locator('[data-widget-id="B"]').boundingBox())!;
  await page.mouse.click(idle.x + idle.width - 2, idle.y + idle.height - 2);
  await expect(page.locator('button.data-dashboard-drag-handle,button.data-dashboard-resize-handle')).toHaveCount(0);
  await expect(page.getByTestId('data-dashboard-page')).toHaveAttribute('data-dirty', 'false');
  await expect(page.locator('[data-widget-id="B"]')).not.toHaveClass(/has-fixed-height/);
  const first = await page.getByRole('group', { name: '拖动组件：A' }).boundingBox();
  const target = await page.locator('[data-widget-id="C"]').boundingBox();
  if (!first || !target) throw new Error('缺少组件坐标');
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down(); await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 20 }); await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['B', 'C', 'A']);
  await expect(page.locator('[data-widget-id="A"]')).toHaveCSS('transform', 'none');
  const keyboardStart = (await page.locator('[data-widget-id="A"]').boundingBox())!;
  await page.getByRole('group', { name: '拖动组件：A' }).focus();
  await page.keyboard.press('Space');
  await expect(page.locator('[data-widget-id="A"]')).toHaveClass(/is-dragging/);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await page.locator('[data-widget-id="A"]').boundingBox())!.x).toBeLessThan(keyboardStart.x - 20);
  await page.keyboard.press('Space');
  await expect.poll(() => order(page)).toEqual(['B', 'A', 'C']);

  const tile = page.locator('[data-widget-id="B"]');
  const before = await tile.boundingBox();
  const grid = await page.locator('.data-dashboard-grid').boundingBox();
  if (!before || !grid) throw new Error('缺少缩放坐标');
  const pitch = (grid.width + 10) / 12;
  await dragEdge(page, 'B', 'e', pitch, 60);
  await expect(tile).toHaveClass(/data-dashboard-span-5/);
  expect((await tile.boundingBox())!.height).toBeCloseTo(before.height, 0);
  await expect(tile).not.toHaveClass(/has-fixed-height/);
  await dragEdge(page, 'B', 'e', -pitch, 0);
  await expect(tile).toHaveClass(/data-dashboard-span-4/);
  await dragEdge(page, 'B', 'se', pitch * 2, 100);
  await expect(tile).toHaveClass(/data-dashboard-span-6/);
  await expect.poll(async () => (await tile.boundingBox())!.height).toBeGreaterThan(before.height + 95);
  const resized = (await tile.boundingBox())!;
  await dragEdge(page, 'B', 's', 150, 20);
  await expect(tile).toHaveClass(/data-dashboard-span-6/);
  expect((await tile.boundingBox())!.height).toBeCloseTo(resized.height + 20, 0);
  await dragEdge(page, 'B', 's', -100, -20);
  const svgHeight = await tile.locator('.data-dashboard-chart svg').evaluate((element) => element.getBoundingClientRect().height);
  expect(svgHeight).toBeGreaterThan(300);
  const cancelHandle = (await page.getByRole('button', { name: '调整大小：B' }).boundingBox())!;
  await page.mouse.move(cancelHandle.x + 12, cancelHandle.y + 12); await page.mouse.down(); await page.mouse.move(cancelHandle.x + 160, cancelHandle.y + 90, { steps: 8 }); await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(tile).toHaveClass(/data-dashboard-span-6/);
  expect((await tile.boundingBox())!.height).toBeCloseTo(resized.height, 0);
  await page.getByRole('button', { name: '调整大小：A' }).focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-widget-id="A"]')).toHaveClass(/data-dashboard-span-5/);
  const variableSource = (await page.locator('[data-widget-id="C"]').boundingBox())!;
  const variableTarget = (await tile.boundingBox())!;
  const variableHandle = (await page.getByRole('group', { name: '拖动组件：C' }).boundingBox())!;
  const startX = variableHandle.x + 14, startY = variableHandle.y + 14;
  await page.mouse.move(startX, startY); await page.mouse.down();
  await page.mouse.move(startX + variableTarget.x + variableTarget.width / 2 - variableSource.x - variableSource.width / 2, startY + variableTarget.y + variableTarget.height / 2 - variableSource.y - variableSource.height / 2, { steps: 20 }); await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['C', 'B', 'A']);
  await expect(page.locator('[data-widget-id="C"]')).toHaveCSS('transform', 'none');
  const returnSource = (await page.locator('[data-widget-id="C"]').boundingBox())!;
  const returnTarget = (await page.locator('[data-widget-id="A"]').boundingBox())!;
  const returnHeader = (await page.getByRole('group', { name: '拖动组件：C' }).boundingBox())!;
  const returnX = returnHeader.x + returnHeader.width / 2, returnY = returnHeader.y + returnHeader.height / 2;
  await page.mouse.move(returnX, returnY); await page.mouse.down();
  await page.mouse.move(returnX + returnTarget.x + returnTarget.width / 2 - returnSource.x - returnSource.width / 2, returnY + returnTarget.y + returnTarget.height / 2 - returnSource.y - returnSource.height / 2, { steps: 20 }); await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['B', 'A', 'C']);
  expect(state.queryCount).toBe(3);

  state.failSave = true;
  let finishSave = () => {};
  state.saveGate = new Promise<void>((resolve) => { finishSave = resolve; });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  try {
    await expect(page.getByRole('button', { name: '保存中', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
    expect(state.saveAttempts).toBe(1);
  } finally { finishSave(); }
  await expect(page.getByRole('alert')).toContainText('保存失败');
  state.saveGate = null;
  await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible();
  await expect(tile).toHaveClass(/data-dashboard-span-6/);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  expect(state.saved[0].widgets.map((widget) => widget.id)).toEqual(['B', 'A', 'C']);
  expect(state.saved[0].widgets[0]).toMatchObject({ span: 6, height: Math.round(resized.height) });
  expect(state.queryCount).toBe(3);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect.poll(() => order(page)).toEqual(['B', 'A', 'C']);
  await expect(page.locator('[data-widget-id="B"]')).toHaveClass(/has-fixed-height/);
  await expect(page.getByRole('button', { name: '调整大小：B' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('saved-layout.png'), fullPage: true });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '选择组件：B', exact: true }).click();
  await page.getByRole('spinbutton', { name: '组件高度' }).fill('520'); await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'B更多操作' }).click(); await page.getByRole('button', { name: '复制组件', exact: true }).click();
  await expect(page.locator('.data-dashboard-widget')).toHaveCount(4);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.data-dashboard-widget')).toHaveCount(3);
  expect((await page.locator('[data-widget-id="B"]').boundingBox())!.height).toBeCloseTo(resized.height, 0);
});

test('新建与编辑资源互不丢草稿，失败可重试，数据集直接进入新看板编辑', async ({ page }) => {
  test.setTimeout(60000);
  const state = await setup(page);
  const confirmations: string[] = [];
  page.on('dialog', async (dialog) => { confirmations.push(dialog.message()); await dialog.accept(); });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '选择组件：A', exact: true }).click();
  await page.getByRole('textbox', { name: '组件名称' }).fill('未保存的名称');
  await page.getByRole('button', { name: '新建看板', exact: true }).click();
  await page.getByRole('dialog', { name: '新建看板' }).getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '组件名称' })).toHaveValue('未保存的名称');
  expect(confirmations).toEqual([]);

  await page.getByRole('button', { name: '其他看板看板操作' }).click(); await page.getByRole('menuitem', { name: '重命名/移动' }).click();
  const edit = page.getByRole('dialog', { name: '编辑看板' });
  await edit.getByRole('textbox', { name: '看板名称' }).fill('重命名的看板'); await edit.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: '主看板' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: '组件名称' })).toHaveValue('未保存的名称');
  state.failCreate = true;
  await page.getByRole('button', { name: '新建看板', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建看板' });
  await create.getByRole('textbox', { name: '看板名称' }).fill('新增看板');
  await create.getByRole('combobox', { name: '数据集', exact: true }).selectOption(dataset.id);
  await create.getByRole('button', { name: '创建并编辑' }).click();
  await expect(create.getByRole('alert')).toContainText('创建失败');
  await expect(create.getByRole('textbox', { name: '看板名称' })).toHaveValue('新增看板');
  await create.getByRole('button', { name: '创建并编辑' }).click();
  await expect(create).toBeHidden();
  await expect(page.getByRole('treeitem', { name: '新增看板' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '指标卡', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '指标卡', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  expect(state.boards.find((board) => board.name === '新增看板')).toMatchObject({ dataset_id: dataset.id, widgets: [{ type: 'metric' }] });
  expect(state.boards.find((board) => board.id === 'main')?.widgets[0].title).toBe('A');
});
