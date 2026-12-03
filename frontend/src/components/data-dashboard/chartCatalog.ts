import type { BiDataset, BiField, BiQueryResult, BiWidget } from '../../services/biService';

export const isNumericField = (field: BiField) => /int|real|float|double|decimal|numeric|number/i.test(field.type);
export const defaultAggregation = (field: BiField) => isNumericField(field) ? field.aggregation || 'sum' : field.aggregation === 'distinct_count' ? 'distinct_count' : 'count';

export const chartCatalog = [
  { type: 'line', label: '折线图', dimensions: ['横轴', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'area', label: '面积图', dimensions: ['横轴', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'stacked_area', label: '堆叠面积图', dimensions: ['横轴', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'bar', label: '柱状图', dimensions: ['分类', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'horizontal_bar', label: '条形图', dimensions: ['分类', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'stacked_bar', label: '堆叠柱状图', dimensions: ['分类', '系列'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'pie', label: '饼图', dimensions: ['分类'], requiredDimensions: 1, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'donut', label: '环形图', dimensions: ['分类'], requiredDimensions: 1, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'rose', label: '玫瑰图', dimensions: ['分类'], requiredDimensions: 1, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'scatter', label: '散点图', dimensions: ['名称'], requiredDimensions: 0, measures: ['X 轴', 'Y 轴'], multipleMeasures: false, raw: true },
  { type: 'bubble', label: '气泡图', dimensions: ['名称'], requiredDimensions: 0, measures: ['X 轴', 'Y 轴', '大小'], multipleMeasures: false, raw: true },
  { type: 'radar', label: '雷达图', dimensions: ['雷达轴'], requiredDimensions: 1, measures: ['指标'], multipleMeasures: true, raw: false },
  { type: 'heatmap', label: '热力图', dimensions: ['X 轴', 'Y 轴'], requiredDimensions: 2, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'treemap', label: '矩形树图', dimensions: ['分类', '子分类'], requiredDimensions: 1, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'funnel', label: '漏斗图', dimensions: ['阶段'], requiredDimensions: 1, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'gauge', label: '仪表盘', dimensions: [], requiredDimensions: 0, measures: ['数值'], multipleMeasures: false, raw: false },
  { type: 'candlestick', label: 'K 线图', dimensions: ['时间'], requiredDimensions: 1, measures: ['开盘', '收盘', '最低', '最高'], multipleMeasures: false, raw: true },
  { type: 'boxplot', label: '箱线图', dimensions: ['分组'], requiredDimensions: 1, measures: ['样本值'], multipleMeasures: false, raw: true },
] as const;

export type DashboardChartType = typeof chartCatalog[number]['type'];
export const getChartDefinition = (type?: DashboardChartType) => chartCatalog.find((item) => item.type === type) || chartCatalog[0];

export function chartConfigurationError(widget: BiWidget, fields?: BiField[]): string | null {
  const spec = getChartDefinition(widget.chart_type);
  if ((widget.measures?.length || 0) > 20) return '指标最多 20 个';
  for (let index = 0; index < spec.requiredDimensions; index += 1) {
    if (!widget.dimensions?.[index]) return `请选择${spec.dimensions[index]}`;
  }
  for (let index = 0; index < spec.measures.length; index += 1) {
    if (!widget.measures?.[index]?.field) return `请选择${spec.measures[index]}`;
    const field = fields?.find((item) => item.name === widget.measures?.[index]?.field);
    if (spec.raw && fields && (!field || !isNumericField(field))) return `${spec.measures[index]}必须选择数值字段`;
  }
  if (fields && !spec.raw) for (const measure of widget.measures || []) {
    const field = fields.find((item) => item.name === measure.field);
    if (field && !isNumericField(field) && !['count', 'distinct_count'].includes(measure.aggregation)) return `${field.label}只支持计数或去重计数`;
  }
  if (widget.chart_type?.startsWith('stacked_') && (widget.measures?.length || 0) < 2 && !widget.dimensions?.[1]) return '请选择两个指标或系列维度';
  return null;
}

export function createChartFields(type: DashboardChartType, dataset: BiDataset) {
  const spec = getChartDefinition(type);
  const dimensions = dataset.fields.filter((field) => field.semantic_type !== 'metric');
  const metrics = dataset.fields.filter((field) => field.semantic_type === 'metric' && (!spec.raw || isNumericField(field)));
  const requiredMetrics = spec.multipleMeasures && type.startsWith('stacked_') ? 2 : spec.measures.length;
  const selectedMetrics = type === 'candlestick'
    ? ['open', 'close', 'low', 'high'].map((name) => metrics.find((field) => field.name.toLowerCase() === name))
    : metrics.slice(0, requiredMetrics);
  const dimensionCandidates = type === 'candlestick' ? dimensions.filter((field) => field.semantic_type === 'time')
    : type === 'boxplot' ? [...dimensions.filter((field) => field.semantic_type === 'dimension'), ...dimensions.filter((field) => field.semantic_type === 'time')]
      : dimensions;
  return {
    dimensions: dimensionCandidates.slice(0, spec.requiredDimensions).map((field) => field.name),
    measures: selectedMetrics.map((field) => ({ field: field?.name || '', aggregation: field ? defaultAggregation(field) : 'sum' as const })),
  };
}

export function widgetConfigurationError(widget: BiWidget, fields: BiField[], globalFilters = 0): string | null {
  if (globalFilters + (widget.filters?.length || 0) > 20) return '筛选条件最多 20 个';
  if (widget.type === 'table') {
    const count = (widget.columns ?? fields.map((field) => field.name)).length;
    return !count ? '请选择明细字段' : count > 50 ? '明细字段最多 50 个' : null;
  }
  if (widget.type === 'metric') return !widget.measures?.length ? '请选择指标' : widget.measures.length > 20 ? '指标最多 20 个' : null;
  return chartConfigurationError(widget, fields);
}

export function widgetQuery(widget: BiWidget, dataset: BiDataset) {
  const raw = widget.type === 'chart' && getChartDefinition(widget.chart_type).raw;
  const columns = widget.type === 'table' ? widget.columns ?? dataset.fields.map((field) => field.name)
    : raw ? [...new Set([...(widget.dimensions || []), ...(widget.measures || []).map((item) => item.field)])] : undefined;
  return { columns, dimensions: columns ? [] : widget.dimensions || [], measures: columns ? [] : widget.measures || [], limit: widget.limit ?? 500 };
}

export type ChartRows = BiQueryResult['data'];
export function finiteValue(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}
