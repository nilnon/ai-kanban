import type { BiWidget } from '../../services/biService';

export const minimumWidgetHeight = (type: BiWidget['type']) => type === 'metric' ? 120 : type === 'table' ? 160 : 220;
