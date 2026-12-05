import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { BiField, BiFilter } from '../../services/biService';

const timeOperators = [['eq', '等于'], ['ne', '不等于'], ['gt', '晚于'], ['gte', '不早于'], ['lt', '早于'], ['lte', '不晚于'], ['between', '区间'], ['latest', '最新'], ['last_days', '近 N 日']];
const textOperators = [['eq', '等于'], ['ne', '不等于'], ['contains', '包含'], ['in', '属于']];
const numberOperators = [['eq', '等于'], ['ne', '不等于'], ['gt', '大于'], ['gte', '大于等于'], ['lt', '小于'], ['lte', '小于等于'], ['between', '区间']];
const numeric = (field?: BiField) => field?.semantic_type === 'metric' && /int|real|float|double|decimal|numeric|number/i.test(field.type);

function displayValue(filter: BiFilter) {
  if (filter.operator === 'latest') return '最新';
  if (filter.operator === 'last_days') return `近 ${filter.value} 日`;
  if (filter.operator === 'between' && Array.isArray(filter.value)) return filter.value.join(' — ');
  if (filter.operator === 'in' && Array.isArray(filter.value)) return `属于 ${filter.value.join('、')}`;
  const operators: Record<string, string> = { eq: '', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', contains: '包含' };
  return `${operators[filter.operator] || ''} ${String(filter.value ?? '')}`.trim();
}

export default function DashboardFilters({ fields, filters, onChange, component = false, maxFilters = 20 }: {
  fields: BiField[]; filters: BiFilter[]; onChange: (filters: BiFilter[]) => void; component?: boolean; maxFilters?: number;
}) {
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [fieldName, setFieldName] = useState('');
  const [operator, setOperator] = useState('eq');
  const [value, setValue] = useState('');
  const [end, setEnd] = useState('');
  const prefix = component ? '组件' : '';
  const field = fields.find((item) => item.name === fieldName && item.filterable);
  const options = field?.semantic_type === 'time' ? timeOperators : numeric(field) ? numberOperators : textOperators;
  const inputType = numeric(field) ? 'number' : field?.semantic_type === 'time' ? /time|timestamp/i.test(field.type) ? 'datetime-local' : 'date' : 'text';
  const items = [...new Set(value.split(/[,，]/).map((item) => item.trim()).filter(Boolean))];
  const parse = (text: string) => numeric(field) ? Number(text) : text.trim();
  const reversed = operator === 'between' && value.trim() && end.trim() && parse(value) > parse(end);
  const canApply = Boolean(field) && options.some(([name]) => name === operator) && (editing !== 'new' || filters.length < maxFilters) && (
    operator === 'latest' || (operator === 'last_days' ? Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 3650
      : operator === 'in' ? items.length > 0
        : Boolean(value.trim()) && (!numeric(field) || Number.isFinite(Number(value))) && (operator !== 'between' || Boolean(end.trim()) && (!numeric(field) || Number.isFinite(Number(end))) && !reversed)));
  const chooseField = (name: string) => {
    const next = fields.find((item) => item.name === name);
    setFieldName(name); setOperator(next?.semantic_type === 'time' ? 'last_days' : 'eq'); setValue(next?.semantic_type === 'time' ? '30' : ''); setEnd('');
  };
  const open = (index: number | 'new') => {
    if (index === 'new') chooseField(fields.find((item) => item.filterable)?.name || '');
    else {
      const filter = filters[index]; setFieldName(filter.field); setOperator(filter.operator);
      setValue(Array.isArray(filter.value) ? filter.operator === 'between' ? String(filter.value[0] ?? '') : filter.value.join(', ') : String(filter.value ?? ''));
      setEnd(filter.operator === 'between' && Array.isArray(filter.value) ? String(filter.value[1] ?? '') : '');
    }
    setEditing(index);
  };
  const apply = () => {
    if (!canApply) return;
    const next: BiFilter = { field: fieldName, operator, ...(operator === 'latest' ? {} : { value: operator === 'last_days' ? Number(value) : operator === 'between' ? [parse(value), parse(end)] : operator === 'in' ? items : parse(value) }) };
    onChange(editing === 'new' ? [...filters, next] : filters.map((filter, index) => index === editing ? next : filter));
    setEditing(null);
  };
  return <>
    {filters.map((filter, index) => <span className="data-dashboard-filter-pill" key={`${filter.field}-${index}`}>
      <button type="button" className="data-dashboard-filter-value" aria-label={`编辑${filter.field}${prefix}筛选`} onClick={() => open(index)}><b>{fields.find((item) => item.name === filter.field)?.label || filter.field}</b>{displayValue(filter)}</button>
      <button type="button" aria-label={`移除${filter.field}${prefix}筛选`} onClick={() => { onChange(filters.filter((_, i) => i !== index)); setEditing(null); }}><X size={13} /></button>
    </span>)}
    <button type="button" className="data-dashboard-filter-add" disabled={!fields.some((item) => item.filterable) || filters.length >= maxFilters} onClick={() => editing === 'new' ? setEditing(null) : open('new')}><Plus size={14} />{component ? '添加组件条件' : '添加条件'}</button>
    {filters.length >= maxFilters && <span className="data-dashboard-saved-status" role="status">条件已满</span>}
    {editing !== null && <form className="data-dashboard-filter-builder" onSubmit={(event) => { event.preventDefault(); apply(); }}>
      <select aria-label={`${prefix}筛选字段`} value={fieldName} onChange={(event) => chooseField(event.target.value)}>{fields.filter((item) => item.filterable).map((item) => <option key={item.name} value={item.name}>{item.label}</option>)}</select>
      <select aria-label={`${prefix}筛选操作`} value={operator} onChange={(event) => { setOperator(event.target.value); setEnd(''); setValue(event.target.value === 'last_days' ? '30' : ''); }}>{options.map(([name, label]) => <option value={name} key={name}>{label}</option>)}</select>
      {operator === 'between' ? <><input aria-label={`${prefix}筛选起始值`} type={inputType} step={numeric(field) ? 'any' : undefined} value={value} onChange={(event) => setValue(event.target.value)} /><input aria-label={`${prefix}筛选结束值`} type={inputType} step={numeric(field) ? 'any' : undefined} value={end} onChange={(event) => setEnd(event.target.value)} /></>
        : operator !== 'latest' && <input aria-label={`${prefix}${operator === 'last_days' ? '筛选天数' : operator === 'in' ? '筛选值，逗号分隔' : '筛选值'}`} type={operator === 'last_days' ? 'number' : inputType} min={operator === 'last_days' ? 1 : undefined} max={operator === 'last_days' ? 3650 : undefined} step={operator === 'last_days' ? 1 : numeric(field) ? 'any' : undefined} value={value} onChange={(event) => setValue(event.target.value)} />}
      <button type="submit" className="data-dashboard-primary-button" disabled={!canApply}>{component ? '应用组件条件' : '应用'}</button>
      <button type="button" className="data-dashboard-icon-button" aria-label={`取消${prefix}筛选`} onClick={() => setEditing(null)}><X size={14} /></button>
      {reversed && <span className="data-dashboard-filter-error" role="alert">起始值不能大于结束值</span>}
    </form>}
  </>;
}
