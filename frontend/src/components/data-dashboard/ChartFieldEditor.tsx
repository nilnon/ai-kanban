import type { Aggregation, BiDataset, BiWidget } from '../../services/biService';
import { chartCatalog, createChartFields, defaultAggregation, getChartDefinition, isNumericField } from './chartCatalog';
import type { DashboardChartType } from './chartCatalog';

const aggregations: Array<[Aggregation, string]> = [['sum', '求和'], ['avg', '平均'], ['min', '最小'], ['max', '最大'], ['count', '计数'], ['distinct_count', '去重计数']];

export default function ChartFieldEditor({ widget, dataset, onChange }: { widget: BiWidget; dataset: BiDataset; onChange: (patch: Partial<BiWidget>) => void }) {
  const spec = getChartDefinition(widget.chart_type);
  const dimensions = dataset.fields.filter((field) => field.semantic_type !== 'metric' && (widget.chart_type !== 'candlestick' || field.semantic_type === 'time'));
  const metrics = dataset.fields.filter((field) => field.semantic_type === 'metric' && (!spec.raw || isNumericField(field)));
  const selectedMetrics = widget.measures || [];
  const metricSlots = spec.multipleMeasures ? Math.max(1, selectedMetrics.length) : spec.measures.length;
  return <>
    <label className="data-dashboard-source-field data-dashboard-inspector-section"><span>图表类型</span><select aria-label="图表类型" value={widget.chart_type || 'line'} onChange={(event) => { const type = event.target.value as DashboardChartType; onChange({ chart_type: type, ...createChartFields(type, dataset) }); }}>{chartCatalog.map((item) => <option value={item.type} key={item.type}>{item.label}</option>)}</select></label>
    {['bar', 'horizontal_bar', 'stacked_bar'].includes(widget.chart_type || '') && <label className="data-dashboard-source-field data-dashboard-inspector-section"><span>分类数量</span><select aria-label="分类数量" value={widget.category_limit ?? 20} onChange={(event) => onChange({ category_limit: Number(event.target.value) })}>{[20, 50, 100, 0].map((limit) => <option key={limit} value={limit}>{limit === 0 ? '全部' : `前 ${limit}`}</option>)}</select></label>}
    {spec.dimensions.map((slot, index) => <label className="data-dashboard-source-field data-dashboard-inspector-section" key={slot}><span>{slot}{index >= spec.requiredDimensions ? '（可选）' : ''}</span><select aria-label={`图表${slot}`} value={widget.dimensions?.[index] || ''} onChange={(event) => {
      const next = [...(widget.dimensions || [])]; next[index] = event.target.value;
      while (next.length && !next[next.length - 1]) next.pop();
      onChange({ dimensions: next });
    }}><option value="">未选择</option>{dimensions.map((field) => <option key={field.name} value={field.name} disabled={widget.dimensions?.some((name, other) => other !== index && name === field.name)}>{field.label}</option>)}</select></label>)}
    {Array.from({ length: metricSlots }, (_, index) => <div className="data-dashboard-inspector-section data-dashboard-chart-measure" key={index}>
      <label className="data-dashboard-source-field"><span>{spec.multipleMeasures ? `指标 ${index + 1}` : spec.measures[index]}</span><select aria-label={`图表${spec.multipleMeasures ? `指标 ${index + 1}` : spec.measures[index]}`} value={selectedMetrics[index]?.field || ''} onChange={(event) => {
        const field = metrics.find((item) => item.name === event.target.value);
        const next = [...selectedMetrics]; next[index] = { field: event.target.value, aggregation: field ? defaultAggregation(field) : 'sum' };
        onChange({ measures: next });
      }}><option value="">未选择</option>{metrics.map((field) => <option key={field.name} value={field.name} disabled={selectedMetrics.some((item, other) => other !== index && item.field === field.name)}>{field.label}</option>)}</select></label>
      {!spec.raw && <label className="data-dashboard-source-field"><span>聚合</span><select aria-label={`指标 ${index + 1} 聚合`} disabled={!selectedMetrics[index]?.field} value={selectedMetrics[index]?.aggregation || 'sum'} onChange={(event) => onChange({ measures: selectedMetrics.map((item, other) => other === index ? { ...item, aggregation: event.target.value as Aggregation } : item) })}>{aggregations.filter(([value]) => { const field = metrics.find((item) => item.name === selectedMetrics[index]?.field); return !field || isNumericField(field) || ['count', 'distinct_count'].includes(value); }).map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select></label>}
      {spec.multipleMeasures && selectedMetrics.length > 1 && <button type="button" className="data-dashboard-ghost-button" aria-label={`删除指标 ${index + 1}`} onClick={() => onChange({ measures: selectedMetrics.filter((_, other) => other !== index) })}>删除</button>}
    </div>)}
    {spec.multipleMeasures && <button type="button" className="data-dashboard-ghost-button data-dashboard-inspector-section" disabled={selectedMetrics.length >= Math.min(20, metrics.length)} onClick={() => { const field = metrics.find((item) => !selectedMetrics.some((measure) => measure.field === item.name)); if (field) onChange({ measures: [...selectedMetrics, { field: field.name, aggregation: defaultAggregation(field) }] }); }}>添加指标</button>}
  </>;
}
