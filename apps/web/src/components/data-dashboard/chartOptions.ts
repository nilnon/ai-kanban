import type { EChartsOption, SeriesOption } from 'echarts';
import { color as chartColor } from 'echarts/core';
import type { BiField, BiWidget } from '../../services/biService';
import { chartConfigurationError, finiteValue } from './chartCatalog';
import type { ChartRows } from './chartCatalog';
import { formatDashboardValue } from './fieldFormatting';

export interface ChartPalette { text: string; muted: string; line: string; surface: string; colors: string[]; up: string; down: string }
export interface ChartBuildResult { option?: EChartsOption; message?: string }

export function buildChartOption(widget: BiWidget, rows: ChartRows, fields: BiField[], palette: ChartPalette): ChartBuildResult {
  const configurationError = chartConfigurationError(widget, fields);
  if (configurationError) return { message: configurationError };
  if (!rows.length) return { message: '无匹配数据' };
  const type = widget.chart_type || 'line';
  const dimensions = widget.dimensions || [];
  const measures = widget.measures || [];
  const label = (field: string) => fields.find((item) => item.name === field)?.label || field;
  const category = (row: ChartRows[number], index = 0) => String(row[dimensions[index]] ?? '未分类');
  const value = (row: ChartRows[number], index = 0) => finiteValue(row[measures[index]?.field]);
  let categories = [...new Set(rows.map((row) => category(row)))].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  if (['bar', 'horizontal_bar', 'stacked_bar'].includes(type) && fields.find((field) => field.name === dimensions[0])?.semantic_type !== 'time') {
    const totals = new Map<string, number>();
    rows.forEach((row) => totals.set(category(row), (totals.get(category(row)) || 0) + (value(row) || 0)));
    categories.sort((a, b) => totals.get(b)! - totals.get(a)!);
    const categoryLimit = widget.category_limit ?? 20; // Preserve existing bar ranking behavior.
    if (categoryLimit > 0) categories = categories.slice(0, categoryLimit);
  }
  const base: EChartsOption = {
    animation: false, color: palette.colors, backgroundColor: 'transparent',
    textStyle: { color: palette.text, fontFamily: 'Inter, Microsoft YaHei, sans-serif', fontSize: 12 },
    tooltip: { trigger: 'item', renderMode: 'richText', backgroundColor: palette.surface, borderColor: palette.line, textStyle: { color: palette.text } },
    legend: { type: 'scroll', bottom: 0, textStyle: { color: palette.muted, fontSize: 12 } },
    aria: { enabled: true },
  };
  const axisStyle = { axisLabel: { color: palette.muted, fontSize: 12, hideOverlap: true }, axisLine: { lineStyle: { color: palette.line } }, splitLine: { lineStyle: { color: palette.line } }, nameTextStyle: { color: palette.muted } };
  const grid = { left: 12, right: 20, top: 24, bottom: 44, containLabel: true };
  const categoryAxis = { ...axisStyle, type: 'category' as const, data: categories, axisLabel: { ...axisStyle.axisLabel, formatter: (value: string) => formatDashboardValue(value, fields.find((field) => field.name === dimensions[0])) } };
  const valueAxis = { ...axisStyle, type: 'value' as const, scale: true };
  const done = (option: EChartsOption): ChartBuildResult => ({ option: { ...base, ...option } });

  if (type === 'scatter' || type === 'bubble') {
    const data = rows.flatMap((row) => {
      const numbers = measures.map((_, index) => value(row, index));
      if (numbers.some((item) => item === null)) return [];
      return [{ name: dimensions[0] ? category(row) : '', value: numbers as number[] }];
    });
    if (!data.length) return { message: '无有效数值' };
    if (type === 'bubble' && data.some((item) => item.value[2] < 0)) return { message: '气泡大小不能为负数' };
    const maxSize = Math.max(1, ...data.map((item) => item.value[2] || 0));
    return done({ grid: { left: 60, right: 24, top: 20, bottom: 54 }, legend: { show: false }, xAxis: { ...valueAxis, boundaryGap: ['10%', '10%'], name: label(measures[0].field), nameLocation: 'middle', nameGap: 30 }, yAxis: { ...valueAxis, boundaryGap: ['10%', '10%'], name: label(measures[1].field), nameLocation: 'middle', nameGap: 38 }, series: [{ type: 'scatter', data, symbolSize: type === 'bubble' ? (item: number[]) => 8 + Math.sqrt(item[2] / maxSize) * 34 : 9, itemStyle: { opacity: 0.75 } }] });
  }
  if (type === 'candlestick') {
    const sorted = [...rows].sort((a, b) => category(a).localeCompare(category(b), 'zh-CN', { numeric: true }));
    if (new Set(sorted.map((row) => category(row))).size !== sorted.length) return { message: '同一时间存在多条记录，请筛选到单个标的' };
    const data = sorted.map((row) => measures.map((_, index) => value(row, index)));
    if (data.some((item) => item.some((number) => number === null))) return { message: '开收低高包含空值或非数值' };
    const candles = data as number[][];
    if (candles.some(([open, close, low, high]) => low > Math.min(open, close) || high < Math.max(open, close) || low > high)) return { message: '开收低高范围无效，请检查字段配置' };
    return done({ grid, legend: { show: false }, xAxis: { ...categoryAxis, data: sorted.map((row) => category(row)) }, yAxis: valueAxis, series: [{ type: 'candlestick', data: candles, itemStyle: { color: palette.up, color0: palette.down, borderColor: palette.up, borderColor0: palette.down } }] });
  }
  if (type === 'boxplot') {
    const samples = categories.map((name) => rows.filter((row) => category(row) === name).flatMap((row) => { const number = value(row); return number === null ? [] : [number]; }).sort((a, b) => a - b));
    const quantile = (values: number[], fraction: number) => { const position = (values.length - 1) * fraction; const start = Math.floor(position); return values[start] + (values[Math.ceil(position)] - values[start]) * (position - start); };
    const outliers: number[][] = [];
    const names: string[] = [];
    const boxes = samples.flatMap((values, index) => {
      if (!values.length) return [];
      const boxIndex = names.length; names.push(categories[index]);
      const q1 = quantile(values, 0.25), median = quantile(values, 0.5), q3 = quantile(values, 0.75);
      const iqr = q3 - q1;
      const inside = values.filter((number) => number >= q1 - 1.5 * iqr && number <= q3 + 1.5 * iqr);
      values.filter((number) => number < q1 - 1.5 * iqr || number > q3 + 1.5 * iqr).forEach((number) => outliers.push([boxIndex, number]));
      return [[inside[0], q1, median, q3, inside[inside.length - 1]]];
    });
    if (!boxes.length) return { message: '无有效样本' };
    return done({ grid, legend: { show: false }, xAxis: { ...categoryAxis, data: names }, yAxis: valueAxis, series: [{ type: 'boxplot', data: boxes }, { type: 'scatter', name: '离群值', data: outliers, symbolSize: 6 }] });
  }

  const numericRows = rows.filter((row) => value(row) !== null);
  if (!rows.some((row) => measures.some((_, index) => value(row, index) !== null))) return { message: '无有效数值' };
  if (['pie', 'donut', 'rose', 'treemap', 'funnel'].includes(type) && numericRows.some((row) => value(row)! < 0)) return { message: '该图表不支持负值，请调整指标或筛选' };
  if (type === 'pie' || type === 'donut' || type === 'rose') {
    if (!numericRows.some((row) => value(row)! > 0)) return { message: '数值均为 0，无法计算占比' };
    return done({ series: [{ type: 'pie', radius: type === 'donut' ? ['42%', '66%'] : type === 'rose' ? ['15%', '65%'] : '65%', center: ['50%', '44%'], roseType: type === 'rose' ? 'radius' : undefined, label: { color: palette.text, fontSize: 12 }, data: numericRows.map((row) => ({ name: category(row), value: value(row)! })) }] });
  }
  if (type === 'funnel') return done({ series: [{ type: 'funnel', top: 14, bottom: 40, left: '10%', width: '65%', sort: 'descending', label: { color: palette.text, position: 'right', fontSize: 12 }, data: numericRows.map((row) => ({ name: category(row), value: value(row)! })) }] });
  if (type === 'gauge') {
    const number = value(numericRows[0])!;
    return done({ legend: { show: false }, series: [{ type: 'gauge', min: Math.min(0, number), max: Math.max(100, Math.ceil(number / 10) * 10), radius: '82%', progress: { show: true }, axisLabel: { color: palette.muted, fontSize: 12 }, detail: { color: palette.text, fontSize: 22, valueAnimation: false }, title: { color: palette.muted }, data: [{ name: label(measures[0].field), value: number }] }] });
  }
  if (type === 'heatmap') {
    const ys = [...new Set(numericRows.map((row) => category(row, 1)))];
    const numbers = numericRows.map((row) => value(row)!);
    const min = Math.min(...numbers), max = Math.max(...numbers);
    return done({ grid: { ...grid, bottom: 70 }, xAxis: categoryAxis, yAxis: { ...categoryAxis, data: ys }, legend: { show: false }, visualMap: { min, max: max === min ? min + 1 : max, calculable: true, orient: 'horizontal', bottom: 0, left: 'center', textStyle: { color: palette.muted }, inRange: { color: [palette.surface, palette.colors[0]] } }, series: [{ type: 'heatmap', data: numericRows.map((row) => [categories.indexOf(category(row)), ys.indexOf(category(row, 1)), value(row)!]) }] });
  }
  if (type === 'treemap') {
    const groups = new Map<string, Array<{ name: string; value: number }>>();
    numericRows.forEach((row) => { const name = category(row); const group = groups.get(name) || []; group.push({ name: dimensions[1] ? category(row, 1) : name, value: value(row)! }); groups.set(name, group); });
    const nodeStyle = (index: number) => {
      const fill = palette.colors[index % palette.colors.length];
      const rgb = chartColor.parse(fill).slice(0, 3).map((channel) => { const value = channel / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; });
      const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      return { itemStyle: { color: fill }, label: { color: luminance > 0.179 ? '#000000' : '#ffffff' } };
    };
    const data = [...groups].map(([name, children], index) => ({ name, value: children.reduce((sum, item) => sum + item.value, 0), ...nodeStyle(index), ...(dimensions[1] ? { children: children.map((child, childIndex) => ({ ...child, ...nodeStyle(index + childIndex) })) } : {}) }));
    return done({ legend: { show: false }, series: [{ type: 'treemap', top: 4, bottom: 4, left: 4, right: 4, roam: false, nodeClick: false, breadcrumb: { show: false }, data, label: { fontSize: 12 } }] });
  }
  if (type === 'radar') {
    if (categories.length < 3) return { message: '雷达图至少需要三个分类' };
    if (rows.some((row) => measures.some((_, index) => value(row, index) === null))) return { message: '雷达图存在缺失值，请调整指标或筛选' };
    const numbers = rows.flatMap((row) => measures.flatMap((_, index) => { const number = value(row, index); return number === null ? [] : [number]; }));
    const min = Math.min(0, ...numbers), max = Math.max(1, ...numbers);
    return done({ radar: { radius: '62%', axisName: { color: palette.text }, indicator: categories.map((name) => ({ name, min, max })), splitLine: { lineStyle: { color: palette.line } }, splitArea: { show: false } }, series: [{ type: 'radar', data: measures.map((measure, index) => ({ name: label(measure.field), value: categories.map((name) => { const row = rows.find((item) => category(item) === name); return row ? value(row, index) : null; }) as number[] })) }] });
  }

  const isHorizontal = type === 'horizontal_bar';
  const isBar = ['bar', 'horizontal_bar', 'stacked_bar'].includes(type);
  const groups = dimensions[1] ? [...new Set(rows.map((row) => category(row, 1)))] : [''];
  const series: SeriesOption[] = measures.flatMap((measure, measureIndex) => groups.map((group) => ({
    name: [group, measures.length > 1 || !group ? label(measure.field) : ''].filter(Boolean).join(' / '),
    type: isBar ? 'bar' as const : 'line' as const,
    stack: type.startsWith('stacked_') ? 'total' : undefined,
    areaStyle: type === 'area' || type === 'stacked_area' ? { opacity: 0.2 } : undefined,
    showSymbol: categories.length < 40, connectNulls: false, barMaxWidth: 36,
    data: categories.map((name) => { const row = rows.find((item) => category(item) === name && (!dimensions[1] || category(item, 1) === group)); return row ? value(row, measureIndex) : null; }),
  })));
  const numericAxis = { ...valueAxis, scale: !(isBar || type === 'area' || type === 'stacked_area') };
  return done({ grid, tooltip: { ...base.tooltip, trigger: 'axis' }, xAxis: isHorizontal ? numericAxis : { ...categoryAxis, boundaryGap: isBar }, yAxis: isHorizontal ? { ...categoryAxis, inverse: true } : numericAxis, series });
}
