import {
  Activity, BarChart3, Copy, FilePlus, Filter, FileText, Folder, FolderPlus, MoreHorizontal, Pencil, Plus, RefreshCw, Save, Settings2, Table2, Trash2, X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DndContext, closestCenter, PointerSensor, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, rectSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import DataDashboardSetup from './DataDashboardSetup';
import DashboardChart from '../components/data-dashboard/DashboardChart';
import ChartFieldEditor from '../components/data-dashboard/ChartFieldEditor';
import DashboardTile from '../components/data-dashboard/DashboardTile';
import DashboardFilters from '../components/data-dashboard/DashboardFilters';
import { minimumWidgetHeight } from '../components/data-dashboard/widgetLayout';
import { chartCatalog, createChartFields, defaultAggregation, widgetConfigurationError, widgetQuery } from '../components/data-dashboard/chartCatalog';
import { formatDashboardValue } from '../components/data-dashboard/fieldFormatting';
import type { DashboardChartType } from '../components/data-dashboard/chartCatalog';
import { biService } from '../services/biService';
import type { Aggregation, BiDashboard, BiDataset, BiField, BiQueryResult } from '../services/biService';
import './DataDashboard.css';

type ComponentTab = 'components' | 'charts';
type WidgetType = 'metric' | 'chart' | 'table';

type ChartType = DashboardChartType;
type DashboardFilter = { field: string; operator: string; value?: unknown };

interface DashboardWidget {
  id: string;
  type: WidgetType;
  title: string;
  span?: number;
  height?: number;
  chart_type?: ChartType;
  category_limit?: number;
  columns?: string[];
  dimensions?: string[];
  measures?: Array<{ field: string; aggregation: Aggregation }>;
  filters?: DashboardFilter[];
  limit?: number;
}

const IconBox = ({ children }: { children: ReactNode }) => <span className="data-dashboard-icon-box">{children}</span>;

const DataDashboard = ({ themeToggle }: { themeToggle?: ReactNode }) => {
  const [componentTab, setComponentTab] = useState<ComponentTab>('components');
  const [boards, setBoards] = useState<BiDashboard[]>([]);
  const [boardsLoaded, setBoardsLoaded] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [folders, setFolders] = useState<string[]>([]);
  const [datasets, setDatasets] = useState<BiDataset[]>([]);
  const [boardDatasetId, setBoardDatasetId] = useState<string | null>(null);
  const [selectedBoardId, setSelectedBoardId] = useState('');
  const [openFolders, setOpenFolders] = useState<string[]>([]);
  const [widgets, setWidgets] = useState<DashboardWidget[]>([]);
  const [selectedWidget, setSelectedWidget] = useState<string | null>(null);
  const [queryResults, setQueryResults] = useState<Record<string, BiQueryResult>>({});
  const [queryErrors, setQueryErrors] = useState<Record<string, string>>({});
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [filters, setFilters] = useState<DashboardFilter[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const [setupOpen, setSetupOpen] = useState(false);
  const [dataConfigOpen, setDataConfigOpen] = useState(false);
  const dataConfigDialog = useRef<HTMLDialogElement>(null);
  const [resourceDialog, setResourceDialog] = useState<{ kind: 'folder' | 'board'; mode: 'create' | 'edit'; originalFolder?: string; board?: BiDashboard; folder?: string } | null>(null);
  const [resourceName, setResourceName] = useState('');
  const [resourceFolder, setResourceFolder] = useState('');
  const [resourceDatasetId, setResourceDatasetId] = useState('');
  const [resourceBusy, setResourceBusy] = useState(false);
  const [resourceError, setResourceError] = useState('');
  const pendingNewBoard = useRef<{ id: string; datasetId: string | null } | null>(null);
  const datasetsRefreshEpoch = useRef(0);
  const refreshDatasets = useCallback(async () => { const epoch = ++datasetsRefreshEpoch.current; const items = await biService.listDatasets(); if (epoch === datasetsRefreshEpoch.current) setDatasets(items); }, []);
  const resourceDialogRef = useRef<HTMLDialogElement>(null);
  const selectedBoard = boards.find((board) => board.id === selectedBoardId);
  const boardSnapshot = selectedBoard ? JSON.stringify({ id: selectedBoard.id, widgets: selectedBoard.widgets, filters: selectedBoard.filters || [], dataset_id: selectedBoard.dataset_id }) : null;
  const dataset = datasets.find((item) => item.id === boardDatasetId);
  const [draftDatasetId, setDraftDatasetId] = useState('');
  const draftDataset = datasets.find((item) => item.id === draftDatasetId);
  const selected = widgets.find((widget) => widget.id === selectedWidget);
  const selectedDimensions = selected?.dimensions || [];
  const selectedMeasures = selected?.measures || [];
  const inspectorVisible = isEditing && Boolean(selected);
  const datasetFields = dataset?.fields ?? [];
  const selectedColumns = selected?.columns ?? datasetFields.map((field) => field.name);
  const globalFilterLimit = Math.max(0, 20 - Math.max(0, ...widgets.map((widget) => widget.filters?.length || 0)));
  const dimensions = datasetFields.filter((field) => field.semantic_type === 'time' || field.semantic_type === 'dimension').map((field) => field.name);
  const measures = datasetFields.filter((field) => field.semantic_type === 'metric').map((field) => field.name);
  const dirty = Boolean(isEditing && selectedBoard && JSON.stringify({ dataset_id: boardDatasetId, widgets, filters }) !== JSON.stringify({ dataset_id: selectedBoard.dataset_id, widgets: selectedBoard.widgets, filters: selectedBoard.filters || [] }));
  const queryKey = JSON.stringify({ datasetId: dataset?.id, queries: dataset ? widgets.map((widget) => ({ id: widget.id, issue: widgetConfigurationError(widget, datasetFields, filters.length), query: { ...widgetQuery(widget, dataset), filters: [...filters, ...(widget.filters || [])] } })).sort((a, b) => a.id.localeCompare(b.id)) : [] });

  useEffect(() => {
    let active = true;
    const epoch = ++datasetsRefreshEpoch.current;
    setCatalogLoading(true); setCatalogError('');
    void Promise.all([biService.listDashboards(), biService.listDatasets(), biService.listDashboardFolders()]).then(([nextBoards, nextDatasets, nextFolders]) => {
      if (!active) return;
      setBoards(nextBoards); if (epoch === datasetsRefreshEpoch.current) setDatasets(nextDatasets); setFolders(nextFolders); setOpenFolders(nextFolders);
      setBoardsLoaded(true);
      const preferredBoard = nextBoards.find((item) => Boolean(item.dataset_id) && item.widgets.length > 0) ?? nextBoards[0];
      setSelectedBoardId((current) => {
        const currentBoard = nextBoards.find((item) => item.id === current);
        return currentBoard?.dataset_id && currentBoard.widgets.length > 0 ? current : preferredBoard?.id ?? '';
      });
    }).catch((cause: Error) => { if (active) setCatalogError(cause.message); }).finally(() => { if (active) setCatalogLoading(false); });
    return () => { active = false; };
  }, [catalogVersion]);

  useEffect(() => {
    if (!boardSnapshot) return;
    const snapshot = JSON.parse(boardSnapshot) as Pick<BiDashboard, 'id' | 'widgets' | 'filters' | 'dataset_id'>;
    setWidgets(snapshot.widgets as DashboardWidget[]);
    setFilters(snapshot.filters);
    const pending = pendingNewBoard.current;
    setBoardDatasetId(pending?.id === snapshot.id ? pending.datasetId : snapshot.dataset_id);
    pendingNewBoard.current = null;
    setSelectedWidget(null);
    setOpenMenu(null);
  }, [boardSnapshot]);

  useEffect(() => {
    if (!dataConfigOpen) return;
    if (dataConfigDialog.current && !dataConfigDialog.current.open) dataConfigDialog.current.showModal();
  }, [dataConfigOpen]);

  useEffect(() => {
    if (!resourceDialog) return;
    if (resourceDialogRef.current && !resourceDialogRef.current.open) resourceDialogRef.current.showModal();
  }, [resourceDialog]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(timer);
  }, [saved]);

  useEffect(() => {
    const plan = JSON.parse(queryKey) as { datasetId?: string; queries: Array<{ id: string; issue: string | null; query: ReturnType<typeof widgetQuery> & { filters: DashboardFilter[] } }> };
    if (!plan.datasetId || plan.queries.length === 0) { setQueryResults({}); return; }
    let cancelled = false;
    const run = async () => {
      const resultPairs = await Promise.all(plan.queries.map(async (item) => {
        if (item.issue) return [item.id, null, item.issue] as const;
        try {
          const result = await biService.queryDataset(plan.datasetId!, item.query);
          return [item.id, result, ''] as const;
        } catch (cause) { return [item.id, null, (cause as Error).message] as const; }
      }));
      if (cancelled) return;
      setQueryResults(Object.fromEntries(resultPairs.flatMap(([id, result]) => result ? [[id, result]] : [])));
      setQueryErrors(Object.fromEntries(resultPairs.flatMap(([id, , error]) => error ? [[id, error]] : [])));
    };
    void run();
    return () => { cancelled = true; };
  }, [queryKey, refreshVersion]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const addWidget = (type: WidgetType, title: string, chartType: ChartType = 'line') => {
    if (!dataset) return;
    const id = type + '-' + crypto.randomUUID();
    const chartFields = type === 'chart' ? createChartFields(chartType, dataset) : null;
    setWidgets((current) => [...current, {
      id, type, title,
      span: type === 'table' ? 12 : type === 'chart' ? 6 : 3,
      chart_type: type === 'chart' ? chartType : undefined,
      columns: type === 'table' ? datasetFields.slice(0, 50).map((field) => field.name) : undefined,
      dimensions: chartFields?.dimensions || (type === 'table' ? dimensions : []),
      measures: chartFields?.measures || measures.slice(0, 1).map((name) => ({ field: name, aggregation: defaultAggregation(dataset.fields.find((item) => item.name === name)!) })),
    }]);
    setSelectedWidget(id);
  };

  const removeWidget = (id: string) => {
    setWidgets((current) => current.filter((widget) => widget.id !== id));
    setSelectedWidget((current) => current === id ? null : current);
    setOpenMenu(null);
  };

  const copyWidget = (widget: DashboardWidget) => {
    const copy = { ...structuredClone(widget), id: `${widget.type}-${crypto.randomUUID()}`, title: `${widget.title} 副本` };
    setWidgets((current) => { const next = [...current]; next.splice(current.findIndex((item) => item.id === widget.id) + 1, 0, copy); return next; });
    setSelectedWidget(copy.id); setOpenMenu(null);
  };

  const saveDashboard = async () => {
    if (!selectedBoard || saveLock.current) return;
    const invalid = widgets.find((widget) => !widget.title.trim() || widgetConfigurationError(widget, datasetFields, filters.length));
    if (invalid) { setSelectedWidget(invalid.id); setQueryErrors((current) => ({ ...current, page: !invalid.title.trim() ? '请输入组件名称' : `${invalid.title}：${widgetConfigurationError(invalid, datasetFields, filters.length)}` })); return; }
    saveLock.current = true; setSaving(true);
    try {
      const savedBoard = await biService.saveDashboard({ ...selectedBoard, dataset_id: boardDatasetId, widgets, filters });
      setBoards((current) => current.map((item) => item.id === savedBoard.id ? savedBoard : item));
      setIsEditing(false);
      setSelectedWidget(null);
      setSaved(true);
      setQueryErrors((current) => { const next = { ...current }; delete next.page; return next; });
    } catch (cause) { setQueryErrors((current) => ({ ...current, page: (cause as Error).message })); }
    finally { saveLock.current = false; setSaving(false); }
  };

  const cancelEditing = () => {
    if (selectedBoard) {
      setWidgets(selectedBoard.widgets as DashboardWidget[]);
      setFilters(selectedBoard.filters || []);
      setBoardDatasetId(selectedBoard.dataset_id);
    }
    setSelectedWidget(null);
    setIsEditing(false);
    setOpenMenu(null);
    setDataConfigOpen(false);
    dataConfigDialog.current?.close();
    setResourceDialog(null);
    resourceDialogRef.current?.close();
    setQueryErrors({});
  };

  const startEditing = () => {
    setFilters(selectedBoard?.filters || []);
    setSaved(false);
    setIsEditing(true);
    setSelectedWidget(null);
  };

  const openDataConfig = () => {
    setDraftDatasetId(boardDatasetId || '');
    setDataConfigOpen(true);
  };

  const saveDataConfig = async () => {
    if (!selectedBoard) return;
    const nextDatasetId = draftDatasetId || null;
    if (boardDatasetId !== nextDatasetId) { setWidgets([]); setFilters([]); setSelectedWidget(null); }
    setBoardDatasetId(nextDatasetId);
    setDataConfigOpen(false);
    dataConfigDialog.current?.close();
  };

  const toggleFolder = (folder: string) => {
    setOpenFolders((current) => current.includes(folder)
      ? current.filter((item) => item !== folder)
      : [...current, folder]);
  };

  const openResourceDialog = (input: NonNullable<typeof resourceDialog>) => {
    if (saving || catalogLoading || !boardsLoaded) return;
    setResourceName(input.kind === 'folder' ? input.originalFolder || '' : input.board?.name || '');
    setResourceFolder(input.folder || input.board?.folder || folders[0] || '');
    setResourceDatasetId(boardDatasetId || '');
    setResourceError('');
    setResourceDialog(input);
    setOpenMenu(null);
  };

  const saveResource = async () => {
    const name = resourceName.trim();
    if (!name || !resourceDialog || resourceBusy) return;
    if (resourceDialog.kind === 'board' && resourceDialog.mode === 'create' && dirty && !window.confirm('放弃当前未保存的编辑并新建看板？')) return;
    setResourceBusy(true); setResourceError('');
    try {
      if (resourceDialog.kind === 'folder') {
        if (resourceDialog.mode === 'create') {
          const folder = await biService.createDashboardFolder(name);
          setFolders((current) => [...current, folder]); setOpenFolders((current) => [...current, folder]);
        } else {
          const oldName = resourceDialog.originalFolder!;
          const folder = await biService.renameDashboardFolder(oldName, name);
          setFolders((current) => current.map((item) => item === oldName ? folder : item));
          setBoards((current) => current.map((board) => board.folder === oldName ? { ...board, folder } : board));
          setOpenFolders((current) => current.map((item) => item === oldName ? folder : item));
        }
      } else if (resourceDialog.mode === 'create') {
        const board = await biService.createDashboard({ folder: resourceFolder, name });
        pendingNewBoard.current = { id: board.id, datasetId: resourceDatasetId || null };
        setBoards((current) => [...current, board]); setSelectedBoardId(board.id); setOpenFolders((current) => current.includes(resourceFolder) ? current : [...current, resourceFolder]);
        setWidgets([]); setFilters([]); setBoardDatasetId(resourceDatasetId || null); setSelectedWidget(null); setSaved(false);
        setIsEditing(true);
      } else if (resourceDialog.board) {
        const updated = await biService.saveDashboard({ ...resourceDialog.board, folder: resourceFolder, name });
        setBoards((current) => current.map((board) => board.id === updated.id ? { ...updated, updated_at: board.updated_at } : board));
        setOpenFolders((current) => current.includes(resourceFolder) ? current : [...current, resourceFolder]);
      }
      resourceDialogRef.current?.close(); setResourceDialog(null); setQueryErrors({});
    } catch (cause) { setResourceError((cause as Error).message); }
    finally { setResourceBusy(false); }
  };

  const removeFolder = async (folder: string) => {
    if (!window.confirm(`删除目录“${folder}”？`)) return;
    try {
      await biService.deleteDashboardFolder(folder);
      setFolders((current) => current.filter((item) => item !== folder)); setOpenFolders((current) => current.filter((item) => item !== folder)); setQueryErrors({});
    } catch (cause) { setQueryErrors({ page: (cause as Error).message }); }
    setOpenMenu(null);
  };

  const removeBoard = async (board: BiDashboard) => {
    if (!window.confirm(`删除看板“${board.name}”？`)) return;
    try {
      await biService.deleteDashboard(board.id);
      const remaining = boards.filter((item) => item.id !== board.id);
      setBoards(remaining);
      if (selectedBoardId === board.id) {
        setIsEditing(false);
        setSelectedBoardId(remaining[0]?.id || '');
        if (!remaining.length) { setWidgets([]); setFilters([]); setBoardDatasetId(null); setSelectedWidget(null); }
      }
      setQueryErrors({});
    } catch (cause) { setQueryErrors({ page: (cause as Error).message }); }
    setOpenMenu(null);
  };

  const applyDrillDown = (field: string, value: string) => {
    if (!filters.some((filter) => filter.field === field && filter.operator === 'eq' && String(filter.value) === value) && filters.length >= globalFilterLimit) { setQueryErrors((current) => ({ ...current, page: '筛选条件最多 20 个' })); return; }
    setFilters((current) => {
      const same = (filter: DashboardFilter) => filter.field === field && filter.operator === 'eq' && String(filter.value) === value;
      return current.some(same)
        ? current.filter((filter) => !same(filter))
        : [...current, { field, operator: 'eq', value }];
    });
  };

  const toggleField = (widgetId: string, field: BiField) => {
    setWidgets((current) => current.map((widget) => {
      if (widget.id !== widgetId) return widget;
      if (field.semantic_type === 'metric') {
        const existing = widget.measures || [];
        const next = existing.some((item) => item.field === field.name)
          ? existing.filter((item) => item.field !== field.name)
          : [...existing, { field: field.name, aggregation: defaultAggregation(field) }];
        if (next.length > 20) return widget;
        if (!next.length) return widget;
        return { ...widget, measures: next };
      }
      const existing = widget.dimensions || [];
      const next = existing.includes(field.name) ? existing.filter((item) => item !== field.name) : [...existing, field.name];
      return { ...widget, dimensions: next };
    }));
  };

  const toggleDetailColumn = (widgetId: string, fieldName: string) => {
    setWidgets((current) => current.map((widget) => {
      if (widget.id !== widgetId) return widget;
      const columns = widget.columns ?? datasetFields.map((field) => field.name);
      const next = columns.includes(fieldName) ? columns.filter((name) => name !== fieldName) : [...columns, fieldName];
      return next.length && (columns.includes(fieldName) || next.length <= 50) ? { ...widget, columns: next } : widget;
    }));
  };

  const componentItems = componentTab === 'components'
    ? [
      { type: 'metric' as const, chart_type: 'line' as const, title: '指标卡', icon: BarChart3 },
      { type: 'table' as const, chart_type: 'line' as const, title: '明细表', icon: Table2 },
      { type: 'chart' as const, chart_type: 'line' as const, title: '趋势图', icon: Activity },
    ]
    : chartCatalog.map((chart) => ({ type: 'chart' as const, chart_type: chart.type, title: chart.label, icon: Activity }));

  const renderWidget = (widget: DashboardWidget) => {
    const isSelected = inspectorVisible && selectedWidget === widget.id;
    const result = queryResults[widget.id];
    const rows = result?.data || [];
    const columns = result?.columns.map((column) => typeof column === 'string' ? column : column.name) || [];
    const metricMeasures = widget.measures || [];
    const formatFieldValue = (value: unknown, fieldName: string) => formatDashboardValue(value, dataset?.fields.find((field) => field.name === fieldName));

    return (
      <DashboardTile
        key={widget.id}
        widget={widget} editing={isEditing && !saving} selected={isSelected}
        onResize={(size) => setWidgets((current) => current.map((item) => item.id === widget.id ? { ...item, ...size } : item))}
      >
        {(headerProps) => <>
        <div className="data-dashboard-widget-head" {...headerProps}>
          {!isEditing ? <div className="data-dashboard-widget-title"><Activity size={15} />{widget.title}</div> : (
            <button type="button" className="data-dashboard-widget-title data-dashboard-widget-select" aria-label={'选择组件：' + widget.title} aria-pressed={isSelected} onClick={() => setSelectedWidget(widget.id)}>
              <Activity size={15} />{widget.title}
            </button>
          )}
          {isEditing && (
          <div className="data-dashboard-widget-actions">
            <button type="button" className="data-dashboard-icon-button" aria-label={widget.title + '更多操作'} onClick={(event) => { event.stopPropagation(); setOpenMenu((current) => current === widget.id ? null : widget.id); }}><MoreHorizontal size={16} /></button>
            {openMenu === widget.id && <div className="data-dashboard-widget-menu" role="menu"><button type="button" onClick={() => copyWidget(widget)}><Copy size={14} />复制组件</button><button type="button" onClick={() => removeWidget(widget.id)}><Trash2 size={14} /> 删除组件</button></div>}
          </div>
          )}
        </div>
        {queryErrors[widget.id] ? <div className="data-dashboard-widget-empty" role="status">{queryErrors[widget.id]}</div> : null}
        {widget.type === 'metric' && <div className={'data-dashboard-metric-body' + (metricMeasures.length > 1 ? ' is-multiple' : '')}>
          {metricMeasures.length ? metricMeasures.map((measure) => (
            <div className="data-dashboard-metric-item" key={measure.field}>
              <small>{dataset?.fields.find((field) => field.name === measure.field)?.label || measure.field}</small>
              <strong title={result ? formatFieldValue(rows[0]?.[measure.field], measure.field) : '加载中'}>{result ? formatFieldValue(rows[0]?.[measure.field], measure.field) : '加载中'}</strong>
            </div>
          )) : <div className="data-dashboard-widget-empty">未配置指标</div>}
        </div>}
        {widget.type === 'chart' && !queryErrors[widget.id] && <div className="data-dashboard-chart-body">
          <DashboardChart widget={widget} result={result} fields={datasetFields} onDrillDown={!isEditing ? applyDrillDown : undefined} />
          {result?.meta.truncated && <div className="data-dashboard-widget-meta">仅显示前 {result.meta.limit} 条</div>}
        </div>}
        {widget.type === 'table' && <div className="data-dashboard-table-wrap"><table><thead><tr>{columns.map((column) => <th key={column}>{dataset?.fields.find((field) => field.name === column)?.label || column}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index}>{columns.map((column) => <td key={column}>{row[column] == null ? '—' : String(row[column])}</td>)}</tr>)}</tbody></table>{rows.length === 0 && <div className="data-dashboard-widget-empty">{result ? '无匹配数据' : '暂无查询结果'}</div>}{result?.meta.truncated && <div className="data-dashboard-widget-meta">仅显示前 {result.meta.limit} 条</div>}</div>}
        </>}
      </DashboardTile>
    );
  };

  return (
    <section className={'data-dashboard-page' + (isEditing ? ' is-editing' : '')} aria-label="数据看板" aria-busy={saving} data-dirty={dirty} data-testid="data-dashboard-page">
      <fieldset className="data-dashboard-control-lock" disabled={saving}>
      <div className={'data-dashboard-workspace' + (inspectorVisible ? '' : ' inspector-hidden')}>
        <aside className="data-dashboard-sidebar" aria-label={isEditing ? '看板导航与编辑' : '看板目录'}>
          <section className="data-dashboard-source-section" aria-label="数据准备">
            <button type="button" className="data-dashboard-source-entry" onClick={() => setSetupOpen(true)}>
              <span>数据准备</span><Settings2 size={14} />
            </button>
            {themeToggle}
          </section>
          <section className="data-dashboard-board-tree" aria-label="看板目录">
            <div className="data-dashboard-tree-heading"><strong>看板目录</strong><span className="data-dashboard-tree-heading-actions"><button type="button" className="data-dashboard-icon-button" aria-label="新建目录" disabled={catalogLoading || !boardsLoaded} onClick={() => openResourceDialog({ kind: 'folder', mode: 'create' })}><FolderPlus size={15} /></button><button type="button" className="data-dashboard-icon-button" aria-label="新建看板" disabled={catalogLoading || !boardsLoaded || !folders.length} onClick={() => openResourceDialog({ kind: 'board', mode: 'create' })}><FilePlus size={15} /></button></span></div>
            {folders.map((folder) => {
              const folderBoards = boards.filter((board) => board.folder === folder);
              const expanded = openFolders.includes(folder);
              return (
                <div className="data-dashboard-tree-folder" key={folder}>
                  <div className="data-dashboard-tree-folder-row">
                    <button type="button" className="data-dashboard-tree-folder-toggle" aria-expanded={expanded} onClick={() => toggleFolder(folder)}>
                      <span className={expanded ? 'data-dashboard-tree-chevron is-open' : 'data-dashboard-tree-chevron'} />
                      <Folder size={15} />{folder}
                    </button>
                    <button type="button" className="data-dashboard-tree-action data-dashboard-tree-add" aria-label={`在${folder}中新建看板`} onClick={() => openResourceDialog({ kind: 'board', mode: 'create', folder })}><Plus size={14} /></button>
                    <button type="button" className="data-dashboard-tree-action" aria-label={`${folder}目录操作`} onClick={() => setOpenMenu((current) => current === `folder:${folder}` ? null : `folder:${folder}`)}><MoreHorizontal size={15} /></button>
                    {openMenu === `folder:${folder}` && <div className="data-dashboard-tree-menu" role="menu"><button type="button" role="menuitem" onClick={() => openResourceDialog({ kind: 'folder', mode: 'edit', originalFolder: folder })}>重命名目录</button><button type="button" role="menuitem" disabled={folderBoards.length > 0} onClick={() => void removeFolder(folder)}><Trash2 size={14} />删除目录</button></div>}
                  </div>
                  {expanded && <div className="data-dashboard-tree-files" role="group" aria-label={`${folder}中的看板`}>
                    {folderBoards.map((board) => <div className="data-dashboard-tree-file-row" key={board.id}>
                      <button type="button" role="treeitem" aria-selected={board.id === selectedBoard?.id} className="data-dashboard-tree-file" onClick={() => {
                        if (board.id === selectedBoardId) return;
                        if (dirty && !window.confirm('切换看板并放弃未保存的编辑？')) return;
                        setIsEditing(false); setSelectedBoardId(board.id); setSelectedWidget(null);
                      }}>
                        <FileText size={14} /><span>{board.name}</span>
                      </button>
                      <button type="button" className="data-dashboard-tree-action" aria-label={`${board.name}看板操作`} onClick={() => setOpenMenu((current) => current === `board:${board.id}` ? null : `board:${board.id}`)}><MoreHorizontal size={15} /></button>
                      {openMenu === `board:${board.id}` && <div className="data-dashboard-tree-menu" role="menu"><button type="button" role="menuitem" onClick={() => openResourceDialog({ kind: 'board', mode: 'edit', board })}>重命名/移动</button><button type="button" role="menuitem" onClick={() => void removeBoard(board)}><Trash2 size={14} />删除看板</button></div>}
                    </div>)}
                  </div>}
                </div>
              );
            })}
          </section>
          {isEditing && <><div className="data-dashboard-section-label data-dashboard-components-label">添加组件</div>
          <div className="data-dashboard-component-tabs" role="tablist" aria-label="组件分类"><button type="button" role="tab" aria-selected={componentTab === 'components'} onClick={() => setComponentTab('components')}>常用组件</button><button type="button" role="tab" aria-selected={componentTab === 'charts'} onClick={() => setComponentTab('charts')}>图表</button></div>
          {componentItems.map((component) => { const ComponentIcon = component.icon; return <button key={component.type + '-' + component.title} type="button" className="data-dashboard-component-row" disabled={!dataset} onClick={() => addWidget(component.type, component.title, component.chart_type)}><IconBox><ComponentIcon size={15} /></IconBox><span><strong>{component.title}</strong></span><Plus size={14} /></button>; })}</>}
        </aside>
        <main className="data-dashboard-canvas">
          <div className="data-dashboard-canvas-inner">
            <div className="data-dashboard-filter-strip">
              <span className="data-dashboard-filter-label"><Filter size={14} /> 全局筛选</span>
              <DashboardFilters key={`${selectedBoardId}-${boardDatasetId}-${isEditing}`} fields={datasetFields} filters={filters} maxFilters={globalFilterLimit} onChange={setFilters} />
              <div className="data-dashboard-filter-actions">{dirty && <span className="data-dashboard-saved-status" role="status">未保存</span>}<button type="button" className="data-dashboard-icon-button" aria-label="刷新数据" onClick={() => { setQueryErrors({}); setRefreshVersion((current) => current + 1); }}><RefreshCw size={16} /></button>{isEditing ? <><button type="button" className="data-dashboard-icon-button" aria-label="看板设置" onClick={openDataConfig} disabled={!selectedBoard}><Settings2 size={16} /></button><button type="button" className="data-dashboard-ghost-button" onClick={cancelEditing}><X size={15} />取消</button><button type="button" className="data-dashboard-primary-button" onClick={() => void saveDashboard()} disabled={!selectedBoard}><Save size={16} />{saving ? '保存中' : '保存'}</button></> : <>{saved && <span className="data-dashboard-saved-status" role="status">已保存</span>}<button type="button" className="data-dashboard-primary-button" onClick={startEditing} disabled={!selectedBoard}><Pencil size={15} />编辑</button></>}</div>
            </div>
            {queryErrors.page && <div className="data-dashboard-page-error" role="alert">{queryErrors.page}</div>}
            {catalogError && <div className="data-dashboard-page-error" role="alert">{catalogError}<button type="button" className="data-dashboard-ghost-button" disabled={catalogLoading} onClick={() => setCatalogVersion((current) => current + 1)}>重试</button></div>}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
              if (!isEditing || saving || !over || active.id === over.id) return;
              setWidgets((current) => { const from = current.findIndex((item) => item.id === active.id); const to = current.findIndex((item) => item.id === over.id); return from < 0 || to < 0 ? current : arrayMove(current, from, to); });
            }}>
            <SortableContext items={widgets.map((widget) => widget.id)} strategy={rectSortingStrategy}>
            <div className="data-dashboard-grid">
              {catalogLoading ? <div className="data-dashboard-canvas-state" role="status">加载中</div> : !boardsLoaded ? null : !selectedBoard ? <div className="data-dashboard-canvas-state">未选择看板<button type="button" className="data-dashboard-ghost-button" onClick={() => openResourceDialog(folders.length ? { kind: 'board', mode: 'create' } : { kind: 'folder', mode: 'create' })}>{folders.length ? '新建看板' : '新建目录'}</button></div> : !dataset ? <div className="data-dashboard-canvas-state">未绑定数据集{isEditing && <button type="button" className="data-dashboard-ghost-button" onClick={openDataConfig}>选择数据集</button>}</div> : widgets.length === 0 ? <div className="data-dashboard-canvas-state">暂无组件</div> : widgets.map(renderWidget)}
            </div>
            </SortableContext>
            </DndContext>
          </div>
        </main>
        {inspectorVisible && selected && <aside className="data-dashboard-inspector" aria-label="组件配置">
          <div className="data-dashboard-inspector-head"><strong>{selected.title}</strong><button type="button" className="data-dashboard-icon-button" aria-label="关闭组件配置" onClick={() => setSelectedWidget(null)}><X size={16} /></button></div>
          <div className="data-dashboard-inspector-body">
            <label className="data-dashboard-source-field data-dashboard-inspector-section"><span>组件名称</span><input aria-label="组件名称" value={selected.title} onChange={(event) => setWidgets((current) => current.map((widget) => widget.id === selected.id ? { ...widget, title: event.target.value } : widget))} /></label>
            <label className="data-dashboard-source-field data-dashboard-inspector-section"><span>宽度</span><select aria-label="组件宽度" value={selected.span || 12} onChange={(event) => setWidgets((current) => current.map((widget) => widget.id === selected.id ? { ...widget, span: Number(event.target.value) } : widget))}>{Array.from({ length: 10 }, (_, index) => index + 3).map((span) => <option value={span} key={span}>{span === 12 ? '整行' : `${span} / 12`}</option>)}</select></label>
            <label className="data-dashboard-source-field data-dashboard-inspector-section"><span>高度（px）</span><input key={`${selected.id}-${selected.height}`} type="number" aria-label="组件高度" placeholder="自动" min={minimumWidgetHeight(selected.type)} max={1200} step={20} defaultValue={selected.height ?? ''} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} onBlur={(event) => { const height = Number.isFinite(event.currentTarget.valueAsNumber) ? Math.max(minimumWidgetHeight(selected.type), Math.min(1200, event.currentTarget.valueAsNumber)) : undefined; setWidgets((current) => current.map((widget) => widget.id === selected.id ? { ...widget, height } : widget)); }} /></label>
            {dataset && selected.type === 'chart' ? <ChartFieldEditor widget={selected} dataset={dataset} onChange={(patch) => setWidgets((current) => current.map((widget) => widget.id === selected.id ? { ...widget, ...patch } : widget))} /> : dataset ? (selected.type === 'table' ? [{ title: '明细字段', options: datasetFields }] : [{ title: '指标', options: datasetFields.filter((field) => field.semantic_type === 'metric') }]).map((group) => (
              <fieldset className="data-dashboard-inspector-section" key={group.title}>
                <legend>{group.title}{group.options.length > (selected.type === 'table' ? 50 : 20) && <span>（{selected.type === 'table' ? selectedColumns.length : selectedMeasures.length} / {selected.type === 'table' ? 50 : 20}）</span>}</legend>
                <div className="data-dashboard-field-picker">
                  {group.options.map((field) => (
                    <label key={field.name}><input type="checkbox" checked={selected.type === 'table' ? selectedColumns.includes(field.name) : field.semantic_type === 'metric' ? selectedMeasures.some((item) => item.field === field.name) : selectedDimensions.includes(field.name)} disabled={selected.type === 'table' ? !selectedColumns.includes(field.name) && selectedColumns.length >= 50 : !selectedMeasures.some((item) => item.field === field.name) && selectedMeasures.length >= 20} onChange={() => selected.type === 'table' ? toggleDetailColumn(selected.id, field.name) : toggleField(selected.id, field)} />{field.label}</label>
                  ))}
                </div>
              </fieldset>
            )) : <div className="data-dashboard-widget-empty">先绑定数据集</div>}
            {dataset && <section className="data-dashboard-inspector-section" aria-label="组件筛选"><strong>组件筛选</strong><div className="data-dashboard-component-filters"><DashboardFilters key={selected.id} fields={datasetFields} filters={selected.filters || []} component maxFilters={Math.max(0, 20 - filters.length)} onChange={(next) => setWidgets((current) => current.map((widget) => widget.id === selected.id ? { ...widget, filters: next } : widget))} /></div></section>}
            {queryErrors[selected.id] && <div role="alert" className="data-dashboard-setup-error">{queryErrors[selected.id]}</div>}
          </div>
        </aside>}
      </div>
      </fieldset>
      <dialog ref={resourceDialogRef} className="data-dashboard-data-modal data-dashboard-resource-modal" aria-labelledby="data-dashboard-resource-title" onCancel={(event) => { if (resourceBusy) event.preventDefault(); }} onClose={() => setResourceDialog(null)}>
        <form onSubmit={(event) => { event.preventDefault(); void saveResource(); }}>
          <fieldset className="data-dashboard-control-lock" disabled={resourceBusy}>
          <header className="data-dashboard-data-modal-head"><h2 id="data-dashboard-resource-title">{resourceDialog?.kind === 'folder' ? `${resourceDialog.mode === 'create' ? '新建' : '重命名'}目录` : resourceDialog?.mode === 'create' ? '新建看板' : '编辑看板'}</h2><button type="button" className="data-dashboard-icon-button" aria-label="关闭" onClick={() => { resourceDialogRef.current?.close(); setResourceDialog(null); }}><X size={17} /></button></header>
          <div className="data-dashboard-data-modal-body">
            {resourceError && <div role="alert" className="data-dashboard-setup-error">{resourceError}</div>}
            {resourceDialog?.kind === 'board' && <label className="data-dashboard-resource-field">目录<select value={resourceFolder} onChange={(event) => setResourceFolder(event.target.value)}>{folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}</select></label>}
            <label className="data-dashboard-resource-field">{resourceDialog?.kind === 'folder' ? '目录名称' : '看板名称'}<input autoFocus maxLength={resourceDialog?.kind === 'folder' ? 80 : 100} value={resourceName} onChange={(event) => setResourceName(event.target.value)} required /></label>
            {resourceDialog?.kind === 'board' && resourceDialog.mode === 'create' && <label className="data-dashboard-resource-field">数据集<select value={resourceDatasetId} onChange={(event) => setResourceDatasetId(event.target.value)}><option value="">未绑定</option>{datasets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          </div>
          <footer className="data-dashboard-data-modal-foot"><button type="button" className="data-dashboard-ghost-button" onClick={() => { resourceDialogRef.current?.close(); setResourceDialog(null); }}>取消</button><button type="submit" className="data-dashboard-primary-button" disabled={!resourceName.trim() || (resourceDialog?.kind === 'board' && !folders.length)}>{resourceBusy ? '保存中' : resourceDialog?.kind === 'board' && resourceDialog.mode === 'create' ? '创建并编辑' : '保存'}</button></footer>
          </fieldset>
        </form>
      </dialog>
      <dialog ref={dataConfigDialog} className="data-dashboard-data-modal" aria-labelledby="data-dashboard-data-modal-title" onClose={() => setDataConfigOpen(false)}>
        <header className="data-dashboard-data-modal-head">
          <h2 id="data-dashboard-data-modal-title">看板设置</h2>
          <button type="button" className="data-dashboard-icon-button" aria-label="关闭看板设置" onClick={() => { dataConfigDialog.current?.close(); setDataConfigOpen(false); }}><X size={17} /></button>
        </header>
        <div className="data-dashboard-data-modal-body">
          {selectedBoard && <dl className="data-dashboard-dataset-details">
            <dt>看板</dt><dd>{selectedBoard.name}</dd>
            <dt>数据集</dt><dd><select aria-label="数据集" value={draftDatasetId} onChange={(event) => setDraftDatasetId(event.target.value)}><option value="">未绑定</option>{datasets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></dd>
            {draftDataset && <>
              <dt>数据源</dt><dd>{draftDataset.source_name}</dd>
              <dt>表</dt><dd>{draftDataset.schema_name ? `${draftDataset.schema_name}.` : ''}{draftDataset.table_name}</dd>
              <dt>字段</dt><dd>{draftDataset.fields.map((field) => field.label).join('、')}</dd>
            </>}
          </dl>}
          {!datasets.length && <button type="button" className="data-dashboard-ghost-button" onClick={() => { setDataConfigOpen(false); setSetupOpen(true); }}>创建数据集</button>}
        </div>
        <footer className="data-dashboard-data-modal-foot">
          <button type="button" className="data-dashboard-ghost-button" onClick={() => { dataConfigDialog.current?.close(); setDataConfigOpen(false); }}>取消</button>
          <button type="button" className="data-dashboard-primary-button" onClick={() => void saveDataConfig()} disabled={!selectedBoard}>应用数据集</button>
        </footer>
      </dialog>
      <DataDashboardSetup open={setupOpen} datasets={datasets} boards={boards} onRefreshDatasets={refreshDatasets} onClose={() => setSetupOpen(false)} onDatasetSaved={(created) => {
        datasetsRefreshEpoch.current += 1;
        setDatasets((current) => [...current, created]);
        setDraftDatasetId(created.id);
        if (selectedBoard) {
          if (!isEditing) startEditing();
          setSelectedWidget(null);
          setDataConfigOpen(true);
        }
      }} />
    </section>
  );
};

export default DataDashboard;
