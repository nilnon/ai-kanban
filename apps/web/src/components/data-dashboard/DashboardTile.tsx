import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, HTMLAttributes, KeyboardEvent, PointerEvent, ReactNode, RefAttributes } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { BiWidget } from '../../services/biService';
import { minimumWidgetHeight } from './widgetLayout';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
type Size = { span: number; height: number };
type ResizeAxis = 'e' | 's' | 'se';
type PreviewSize = Size & { axis: ResizeAxis };
type ResizeSession = { pointer: number; x: number; y: number; span: number; height: number; column: number; columns: number; visualSpan: number; axis: ResizeAxis };

export default function DashboardTile({ widget, editing, selected, onResize, children }: {
  widget: BiWidget; editing: boolean; selected: boolean;
  onResize: (size: Partial<Size>) => void;
  children: (headerProps: HTMLAttributes<HTMLDivElement> & RefAttributes<HTMLDivElement>) => ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: widget.id, disabled: !editing });
  const article = useRef<HTMLElement | null>(null);
  const session = useRef<ResizeSession | null>(null);
  const pendingSize = useRef<Size | null>(null);
  const [preview, setPreview] = useState<PreviewSize | null>(null);
  const [rowSpan, setRowSpan] = useState(1);
  const attach = useCallback((element: HTMLElement | null) => { article.current = element; setNodeRef(element); }, [setNodeRef]);
  useLayoutEffect(() => {
    const element = article.current;
    const grid = element?.parentElement;
    if (!element || !grid) return;
    const measure = () => {
      const css = getComputedStyle(grid);
      const rowHeight = Number.parseFloat(css.gridAutoRows);
      const gap = Number.parseFloat(css.rowGap) || 0;
      if (css.display === 'grid' && Number.isFinite(rowHeight) && rowHeight > 0) setRowSpan(Math.max(1, Math.ceil((element.getBoundingClientRect().height + gap) / (rowHeight + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element); observer.observe(grid);
    return () => observer.disconnect();
  }, []);
  const resetResize = () => { session.current = null; pendingSize.current = null; setPreview(null); };
  useEffect(() => {
    const cancel = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && session.current) { event.preventDefault(); session.current = null; pendingSize.current = null; setPreview(null); } };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  const startResize = (event: PointerEvent<HTMLDivElement>, axis: ResizeAxis) => {
    if (!editing || event.button !== 0 || !article.current) return;
    const grid = article.current.parentElement;
    if (!grid) return;
    event.preventDefault(); event.stopPropagation();
    const rect = article.current.getBoundingClientRect();
    const css = getComputedStyle(grid);
    const columns = css.display === 'grid' ? css.gridTemplateColumns.split(' ').filter(Boolean).length : 1;
    const gap = Number.parseFloat(css.columnGap) || 0;
    const column = (grid.clientWidth + gap) / columns;
    session.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, span: widget.span || 12, height: rect.height, columns, column, visualSpan: Math.round((rect.width + gap) / column), axis };
    pendingSize.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const active = session.current;
    if (!active || event.pointerId !== active.pointer) return;
    const delta = active.axis.includes('e') ? Math.round((event.clientX - active.x) / active.column) : 0;
    const visualSpan = clamp(active.visualSpan + delta, active.columns === 12 ? 3 : 1, active.columns);
    const span = delta === 0 ? active.span : active.columns === 12 ? visualSpan : Math.round(visualSpan / active.columns * 12);
    const size = { span: clamp(span, 3, 12), height: active.axis.includes('s') ? clamp(Math.round(active.height + event.clientY - active.y), minimumWidgetHeight(widget.type), 1200) : Math.round(active.height) };
    if (size.span === active.span && size.height === Math.round(active.height)) { pendingSize.current = null; setPreview(null); return; }
    pendingSize.current = size; setPreview({ ...size, axis: active.axis });
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!session.current || event.pointerId !== session.current.pointer) return;
    if (pendingSize.current) onResize(session.current.axis === 'e' ? { span: pendingSize.current.span } : session.current.axis === 's' ? { height: pendingSize.current.height } : pendingSize.current);
    resetResize();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const keyboardResize = (event: KeyboardEvent<HTMLDivElement>, axis: ResizeAxis) => {
    if (!editing || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && axis.includes('e')) onResize({ span: clamp((widget.span || 12) + (event.key === 'ArrowRight' ? 1 : -1), 3, 12) });
    else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && axis.includes('s')) onResize({ height: clamp(Math.round(widget.height || article.current?.getBoundingClientRect().height || minimumWidgetHeight(widget.type)) + (event.key === 'ArrowDown' ? 20 : -20), minimumWidgetHeight(widget.type), 1200) });
  };
  const height = preview?.axis === 'e' ? widget.height : preview?.height ?? widget.height;
  const style: CSSProperties = { transform: CSS.Transform.toString(transform ? { ...transform, scaleX: 1, scaleY: 1 } : null), transition: preview ? 'none' : transition, height, gridRowEnd: `span ${rowSpan}`, zIndex: isDragging ? 5 : undefined };
  const headerProps: HTMLAttributes<HTMLDivElement> & RefAttributes<HTMLDivElement> = editing ? {
    ref: setActivatorNodeRef, role: 'group', tabIndex: 0, 'aria-label': `拖动组件：${widget.title}`, 'aria-roledescription': '可拖动组件', 'aria-describedby': attributes['aria-describedby'],
    onPointerDown: (event) => { if (!(event.target as Element).closest('.data-dashboard-widget-actions')) listeners?.onPointerDown?.(event); },
    onKeyDown: (event) => { if (event.target === event.currentTarget) listeners?.onKeyDown?.(event); },
  } : {};
  return <article ref={attach} style={style} data-widget-id={widget.id} className={`data-dashboard-widget data-dashboard-span-${preview?.span || widget.span || 12}${selected ? ' is-selected' : ''}${isDragging ? ' is-dragging' : ''}${preview ? ' is-resizing' : ''}${height !== undefined ? ' has-fixed-height' : ''}`}>
    {children(headerProps)}
    {editing && (['e', 's', 'se'] as const).map((axis) => <div key={axis} role="button" tabIndex={axis === 'se' ? 0 : -1} data-resize-edge={axis} className={`data-dashboard-resize-zone data-dashboard-resize-${axis}`} aria-label={`${axis === 'e' ? '调整宽度' : axis === 's' ? '调整高度' : '调整大小'}：${widget.title}`} onPointerDown={(event) => startResize(event, axis)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={resetResize} onLostPointerCapture={resetResize} onKeyDown={(event) => keyboardResize(event, axis)} />)}
  </article>;
}
