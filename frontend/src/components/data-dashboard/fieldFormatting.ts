import type { BiField } from '../../services/biService';
import { finiteValue } from './chartCatalog';

export function formatDashboardValue(value: unknown, field?: BiField): string {
  if (value === null || value === undefined) return '—';
  if (!field || field.format === 'text') return String(value);
  if (field.format === 'date') return String(value).replace('T', ' ').replace(/ 00:00:00(?:\.0+)?$/, '');
  const numeric = finiteValue(value);
  if (numeric === null) return typeof value === 'string' && !value.trim() ? '—' : String(value);
  const formatted = numeric.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  return field.format === 'percent' ? `${formatted}%` : field.format === 'currency' ? `¥${formatted}` : formatted;
}
