import { ArrowLeft, ArrowRight, Check, Database, LoaderCircle, Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BiColumn, BiDashboard, BiDataset, BiField, BiQueryResult, BiSource, BiTable, DatasetDefinition } from '../services/biService';
import { biService } from '../services/biService';

type Step = 'source' | 'tables' | 'dataset';
type Driver = 'postgresql' | 'mysql';
type LocalUpload = { upload_id: string; driver: 'sqlite' | 'duckdb'; file_name: string; tables: BiTable[] };

interface Props {
  open: boolean;
  datasets: BiDataset[];
  boards: BiDashboard[];
  onClose: () => void;
  onDatasetSaved: (dataset: BiDataset) => void;
  onRefreshDatasets: () => Promise<void>;
}

const initialRemote = { driver: 'postgresql' as Driver, host: '', port: 5432, database: '', schema: '', username: '', password: '' };
const isNumeric = (type: string) => /int|real|float|double|decimal|numeric|number/.test(type.toLowerCase());
const aggregateOptions = [{ value: 'sum', label: '求和' }, { value: 'avg', label: '平均' }, { value: 'min', label: '最小' }, { value: 'max', label: '最大' }, { value: 'count', label: '计数' }, { value: 'distinct_count', label: '去重计数' }] as const;
const formatOptions = [{ value: 'number', label: '数字' }, { value: 'percent', label: '百分比' }, { value: 'currency', label: '金额' }, { value: 'date', label: '日期' }, { value: 'text', label: '文本' }] as const;

const DataDashboardSetup = ({ open, datasets, boards, onClose, onDatasetSaved, onRefreshDatasets }: Props) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<'list' | 'create'>('list');
  const [datasetSearch, setDatasetSearch] = useState('');
  const [inspectedDatasetId, setInspectedDatasetId] = useState<string | null>(null);
  const [datasetPreview, setDatasetPreview] = useState<BiQueryResult | null>(null);
  const inspectedDataset = datasets.find((item) => item.id === inspectedDatasetId);
  const visibleDatasets = datasets.filter((item) => [item.name, item.source_name, item.schema_name, item.table_name].join(' ').toLowerCase().includes(datasetSearch.trim().toLowerCase()));
  const [step, setStep] = useState<Step>('source');
  const [sources, setSources] = useState<BiSource[]>([]);
  const [sourceMode, setSourceMode] = useState<'saved' | 'new'>('saved');
  const [newSourceKind, setNewSourceKind] = useState<'local' | 'remote'>('local');
  const [sourceName, setSourceName] = useState('');
  const [remote, setRemote] = useState(initialRemote);
  const [localFile, setLocalFile] = useState<File | null>(null);
  const [source, setSource] = useState<BiSource | null>(null);
  const [schemas, setSchemas] = useState<string[]>([]);
  const [schemaName, setSchemaName] = useState('');
  const [tables, setTables] = useState<BiTable[]>([]);
  const [selectedTable, setSelectedTable] = useState<BiTable | null>(null);
  const [columns, setColumns] = useState<BiColumn[]>([]);
  const [fields, setFields] = useState<BiField[]>([]);
  const [datasetName, setDatasetName] = useState('');
  const [preview, setPreview] = useState<Record<string, unknown>[]>([]);
  const [busy, setBusy] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [sourcesBusy, setSourcesBusy] = useState(false);
  const requestEpoch = useRef(0);
  const [error, setError] = useState('');
  const definitionValid = Boolean(datasetName.trim()) && fields.length > 0 && fields.every((field) => Boolean(field.label.trim()));
  const previewColumns = datasetPreview?.columns.map((column) => typeof column === 'string' ? column : column.name) || [];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(''); setSourcesBusy(true);
    void Promise.all([biService.listSources(), onRefreshDatasets()]).then(([items]) => { if (active) setSources(items); }).catch((cause: Error) => { if (active) setError(cause.message); }).finally(() => { if (active) setSourcesBusy(false); });
    return () => { active = false; };
  }, [open, onRefreshDatasets]);

  const activeSteps = useMemo(() => [
    { id: 'source' as const, label: '数据源' },
    { id: 'tables' as const, label: '库表' },
    { id: 'dataset' as const, label: '数据集' },
  ], []);

  const reset = () => {
    requestEpoch.current += 1;
    setView('list'); setDatasetSearch(''); setInspectedDatasetId(null); setDatasetPreview(null);
    setStep('source'); setSourceMode('saved'); setNewSourceKind('local'); setSourceName(''); setRemote(initialRemote);
    setLocalFile(null); setSource(null); setSchemas([]); setSchemaName(''); setTables([]); setSelectedTable(null);
    setColumns([]); setFields([]); setDatasetName(''); setPreview([]); setBusy(false); setMutating(false); setError('');
  };

  const close = () => { reset(); onClose(); };

  const runSetupRequest = async <T,>(action: () => Promise<T>, commit: (value: T) => void, mutation = false) => {
    const epoch = ++requestEpoch.current;
    setBusy(true); setMutating(mutation); setError('');
    try { const value = await action(); if (epoch === requestEpoch.current) commit(value); }
    catch (cause) { if (epoch === requestEpoch.current) setError((cause as Error).message); }
    finally { if (epoch === requestEpoch.current) { setBusy(false); setMutating(false); } }
  };

  const inspectDataset = async (item: BiDataset) => {
    setInspectedDatasetId(item.id); setDatasetPreview(null);
    await runSetupRequest(() => biService.queryDataset(item.id, { columns: item.fields.slice(0, 50).map((field) => field.name), dimensions: [], measures: [], limit: 8 }), setDatasetPreview);
  };

  const loadSourceTables = async (nextSource: BiSource) => {
    setSource(null); setSelectedTable(null); setFields([]); setPreview([]); setTables([]);
    await runSetupRequest(async () => {
      const nextSchemas = await biService.listSchemas(nextSource.id);
      const preferred = nextSource.schema && nextSchemas.includes(nextSource.schema) ? nextSource.schema : nextSchemas[0] || '';
      const nextTables = await biService.listTables(nextSource.id, preferred || undefined);
      return { nextSchemas, preferred, nextTables };
    }, ({ nextSchemas, preferred, nextTables }) => {
      setSource(nextSource); setSchemas(nextSchemas); setSchemaName(preferred); setTables(nextTables);
      setSelectedTable(null); setStep('tables');
    });
  };

  const refreshTables = async (nextSchema: string) => {
    if (!source) return;
    setSchemaName(nextSchema); setSelectedTable(null); setTables([]);
    await runSetupRequest(() => biService.listTables(source.id, nextSchema || undefined), setTables);
  };

  const createSource = async () => {
    await runSetupRequest(async () => {
      let created: BiSource;
      if (newSourceKind === 'local') {
        if (!localFile) throw new Error('请选择数据库文件');
        const upload: LocalUpload = await biService.uploadLocalDatabase(localFile);
        created = await biService.createLocalSource({ name: sourceName.trim() || upload.file_name, upload_id: upload.upload_id });
      } else {
        if (!sourceName.trim()) throw new Error('请输入数据源名称');
        created = await biService.createRemoteSource({ name: sourceName.trim(), ...remote });
      }
      return created;
    }, (created) => {
      setSources((current) => [...current.filter((item) => item.id !== created.id), created]);
      setSourceMode('saved');
      void loadSourceTables(created);
    }, true);
  };

  const chooseTable = async (table: BiTable) => {
    if (!source) return;
    setSelectedTable(null); setFields([]); setPreview([]);
    await runSetupRequest(() => Promise.all([
        biService.getSchema(source.id, table.name, table.schema),
        biService.previewTable(source.id, table.name, table.schema),
      ]), ([nextColumns, sample]) => {
      const nextFields = nextColumns.map((column) => {
        const normalizedType = column.type.toLowerCase();
        const numeric = isNumeric(normalizedType);
        const isDate = /date|time/.test(normalizedType) || /(^|_)(date|time|datetime|timestamp)($|_)/i.test(column.name);
        const semanticType: BiField['semantic_type'] = isDate ? 'time' : numeric ? 'metric' : 'dimension';
        return {
          name: column.name, label: column.name, type: column.type, semantic_type: semanticType,
          aggregation: (numeric && !isDate ? 'sum' : null) as BiField['aggregation'],
          format: (isDate ? 'date' : numeric ? 'number' : 'text') as BiField['format'],
          filterable: semanticType !== 'metric',
        };
      });
      setSelectedTable(table); setColumns(nextColumns); setFields(nextFields); setPreview(sample.data.slice(0, 8));
      setDatasetName((table.display_name || table.name).slice(0, 80)); setStep('dataset');
    });
  };

  const updateField = (fieldName: string, patch: Partial<BiField>) => {
    setFields((current) => current.map((field) => field.name === fieldName ? { ...field, ...patch } : field));
  };

  const previewDataset = async () => {
    if (!source || !selectedTable || !definitionValid) return;
    const definition: DatasetDefinition = { name: datasetName.trim(), source_id: source.id, schema: selectedTable.schema || schemaName || null, table: selectedTable.name, fields: fields.map((field) => ({ ...field, label: field.label.trim() })) };
    await runSetupRequest(() => biService.previewDataset(definition, { dimensions: [], measures: [], limit: 8 }), (result) => { setColumns(result.columns); setPreview(result.data.slice(0, 8)); });
  };

  const saveDataset = async () => {
    if (!source || !selectedTable || !definitionValid) return;
    await runSetupRequest(() => biService.createDataset({ name: datasetName.trim(), source_id: source.id, schema: selectedTable.schema || schemaName || null, table: selectedTable.name, fields: fields.map((field) => ({ ...field, label: field.label.trim() })) }), (result) => {
      onDatasetSaved(result); close();
    }, true);
  };

  return (
    <dialog ref={dialogRef} className="data-dashboard-data-modal data-dashboard-setup-modal" aria-labelledby="data-dashboard-setup-title" onClose={close} onCancel={(event) => { if (mutating) event.preventDefault(); }}>
      <header className="data-dashboard-data-modal-head">
        <h2 id="data-dashboard-setup-title">数据准备</h2>
        <button type="button" className="data-dashboard-icon-button" aria-label="关闭数据准备" disabled={mutating} onClick={close}><X size={17} /></button>
      </header>
      <fieldset className="data-dashboard-control-lock" disabled={busy} aria-busy={busy}>
      {view === 'create' && <nav className="data-dashboard-setup-steps" aria-label="配置步骤">
        {activeSteps.map((item, index) => <button key={item.id} type="button" aria-current={step === item.id ? 'step' : undefined} className={step === item.id ? 'is-active' : step === 'dataset' && index < 2 || step === 'tables' && index === 0 ? 'is-done' : ''} onClick={() => { setError(''); setStep(item.id); }} disabled={index === 1 ? !source : index === 2 ? !selectedTable : false}>
          {step === item.id ? <span>{index + 1}</span> : index < (step === 'source' ? 0 : step === 'tables' ? 1 : 2) ? <Check size={14} /> : <span>{index + 1}</span>}{item.label}
        </button>)}
      </nav>}
      <div className="data-dashboard-data-modal-body data-dashboard-setup-body">
        {error && <div className="data-dashboard-setup-error" role="alert">{error}</div>}
        {busy && <span role="status">加载中</span>}
        {view === 'list' && <>
          <div className="data-dashboard-setup-section-head"><strong>数据集</strong><div className="data-dashboard-filter-actions"><button type="button" className="data-dashboard-icon-button" aria-label="刷新数据准备" disabled={busy || sourcesBusy} onClick={() => void runSetupRequest(async () => { const [items] = await Promise.all([biService.listSources(), onRefreshDatasets()]); return items; }, setSources)}><RefreshCw size={15} /></button><button type="button" className="data-dashboard-primary-button" disabled={busy} onClick={() => { setView('create'); setError(''); }}><Plus size={14} />新建数据集</button></div></div>
          <label className="data-dashboard-source-field"><span>搜索数据集</span><input type="search" value={datasetSearch} onChange={(event) => setDatasetSearch(event.target.value)} /></label>
          <div className="data-dashboard-setup-sample-scroll"><table className="data-dashboard-dataset-list" aria-label="已有数据集"><thead><tr><th>数据集</th><th>数据源 / 库表</th><th>绑定看板</th><th>操作</th></tr></thead><tbody>
            {visibleDatasets.map((item) => <tr key={item.id} aria-selected={item.id === inspectedDatasetId}>
              <td>{item.name}</td><td><span>{item.source_name}</span><small>{[item.schema_name, item.table_name].filter(Boolean).join('.')}</small></td>
              <td>{boards.filter((board) => board.dataset_id === item.id).map((board) => `${board.folder} / ${board.name}`).join('、') || '未绑定'}</td>
              <td><button type="button" className="data-dashboard-ghost-button" aria-label={`查看${item.name}`} disabled={busy} onClick={() => void inspectDataset(item)}>查看</button></td>
            </tr>)}
          </tbody></table>{visibleDatasets.length === 0 && <div className="data-dashboard-setup-empty">{datasets.length ? '无匹配数据集' : '暂无数据集'}</div>}</div>
          {inspectedDataset && <section className="data-dashboard-setup-sample" aria-label={`${inspectedDataset.name}详情`}>
            <div className="data-dashboard-setup-section-head"><strong>{inspectedDataset.name}</strong>{busy && <span role="status">加载中</span>}</div>
            <div className="data-dashboard-setup-fields-wrap"><table className="data-dashboard-setup-fields"><thead><tr><th>字段</th><th>显示名</th><th>类型</th><th>聚合</th><th>筛选</th></tr></thead><tbody>{inspectedDataset.fields.map((field) => <tr key={field.name}><td>{field.name}</td><td>{field.label}</td><td>{field.semantic_type === 'time' ? '时间' : field.semantic_type === 'metric' ? '指标' : '维度'}</td><td>{field.aggregation || '—'}</td><td>{field.filterable ? '是' : '否'}</td></tr>)}</tbody></table></div>
            {datasetPreview && <><div className="data-dashboard-setup-section-head"><strong>数据预览</strong>{inspectedDataset.fields.length > previewColumns.length && <span>{previewColumns.length} / {inspectedDataset.fields.length} 列</span>}</div><div className="data-dashboard-setup-sample-scroll"><table aria-label="数据集预览"><thead><tr>{previewColumns.map((name) => <th key={name}>{inspectedDataset.fields.find((field) => field.name === name)?.label || name}</th>)}</tr></thead><tbody>{datasetPreview.data.map((row, index) => <tr key={index}>{previewColumns.map((name) => <td key={name}>{String(row[name] ?? '—')}</td>)}</tr>)}</tbody></table>{datasetPreview.data.length === 0 && <div className="data-dashboard-setup-empty">无匹配数据</div>}</div></>}
          </section>}
        </>}
        {view === 'create' && step === 'source' && <>
          <div className="data-dashboard-setup-section-head"><strong>{sourceMode === 'saved' ? '已配置数据源' : '新建连接'}</strong><button type="button" className="data-dashboard-ghost-button" onClick={() => { setSourceMode(sourceMode === 'saved' ? 'new' : 'saved'); setError(''); }}>{sourceMode === 'saved' ? <><Plus size={14} />新建连接</> : <><ArrowLeft size={14} />已配置连接</>}</button></div>
          {sourceMode === 'saved' && sourcesBusy && <span role="status">加载中</span>}
          {sourceMode === 'saved' ? <div className="data-dashboard-setup-source-list">
            {sources.map((item) => <button type="button" key={item.id} className="data-dashboard-setup-source" disabled={sourcesBusy} onClick={() => void loadSourceTables(item)}>
              <Database size={16} /><span><strong>{item.name}</strong><small>{item.kind === 'local' ? '本地数据库' : '远程数据库'}</small></span><ArrowRight size={15} />
            </button>)}
            <button type="button" className="data-dashboard-setup-source" onClick={() => { setSourceMode('new'); setNewSourceKind('local'); }}><Plus size={16} /><span><strong>添加数据源</strong></span></button>
          </div> : <>
            <div className="data-dashboard-source-mode-tabs"><button type="button" aria-pressed={newSourceKind === 'local'} onClick={() => setNewSourceKind('local')}>本地数据库</button><button type="button" aria-pressed={newSourceKind === 'remote'} onClick={() => setNewSourceKind('remote')}>远程数据库</button></div>
            <label className="data-dashboard-source-field"><span>数据源名称</span><input maxLength={80} value={sourceName} onChange={(event) => setSourceName(event.target.value)} /></label>
            {newSourceKind === 'local' ? <label className="data-dashboard-source-field"><span>数据库文件</span><input type="file" accept=".db,.sqlite,.sqlite3,.duckdb" onChange={(event) => setLocalFile(event.target.files?.[0] || null)} /></label> : <>
              <div className="data-dashboard-setup-two-col">
                <label className="data-dashboard-source-field"><span>数据库类型</span><select value={remote.driver} onChange={(event) => { const driver = event.target.value as Driver; setRemote((current) => ({ ...current, driver, port: driver === 'postgresql' ? 5432 : 3306 })); }}><option value="postgresql">PostgreSQL</option><option value="mysql">MySQL</option></select></label>
                <label className="data-dashboard-source-field"><span>端口</span><input type="number" min={1} max={65535} value={remote.port} onChange={(event) => setRemote((current) => ({ ...current, port: Number(event.target.value) }))} /></label>
              </div>
              <label className="data-dashboard-source-field"><span>主机</span><input value={remote.host} onChange={(event) => setRemote((current) => ({ ...current, host: event.target.value }))} /></label>
              <div className="data-dashboard-setup-two-col">
                <label className="data-dashboard-source-field"><span>数据库</span><input value={remote.database} onChange={(event) => setRemote((current) => ({ ...current, database: event.target.value }))} /></label>
                <label className="data-dashboard-source-field"><span>Schema</span><input value={remote.schema} onChange={(event) => setRemote((current) => ({ ...current, schema: event.target.value }))} /></label>
              </div>
              <div className="data-dashboard-setup-two-col">
                <label className="data-dashboard-source-field"><span>用户名</span><input value={remote.username} onChange={(event) => setRemote((current) => ({ ...current, username: event.target.value }))} /></label>
                <label className="data-dashboard-source-field"><span>密码</span><input type="password" value={remote.password} onChange={(event) => setRemote((current) => ({ ...current, password: event.target.value }))} /></label>
              </div>
            </>}
          </>}
        </>}
        {view === 'create' && step === 'tables' && source && <>
          <div className="data-dashboard-setup-section-head"><strong>{source.name}</strong><span>{tables.length} 张表</span></div>
          {schemas.length > 0 && <label className="data-dashboard-source-field"><span>Schema</span><select value={schemaName} onChange={(event) => void refreshTables(event.target.value)}>{schemas.map((schema) => <option key={schema} value={schema}>{schema}</option>)}</select></label>}
          <div className="data-dashboard-setup-table-list" role="listbox" aria-label="数据表">
            {tables.map((table) => <button type="button" role="option" aria-selected={selectedTable?.name === table.name} key={`${table.schema}/${table.name}`} onClick={() => void chooseTable(table)} disabled={busy}>
              <Database size={15} /><span><strong>{table.display_name || table.name}</strong><small>{table.schema} · {table.kind === 'view' ? '视图' : '表'}</small></span><ArrowRight size={14} />
            </button>)}
            {tables.length === 0 && !busy && <div className="data-dashboard-setup-empty">没有可用表</div>}
          </div>
        </>}
        {view === 'create' && step === 'dataset' && selectedTable && <>
          <div className="data-dashboard-setup-section-head"><strong>{[selectedTable.schema, selectedTable.name].filter(Boolean).join('.')}</strong><button type="button" className="data-dashboard-ghost-button" onClick={() => void previewDataset()} disabled={busy || !definitionValid}>预览数据</button></div>
          <label className="data-dashboard-source-field"><span>数据集名称</span><input maxLength={80} required value={datasetName} onChange={(event) => setDatasetName(event.target.value)} /></label>
          <div className="data-dashboard-setup-fields-wrap">
            <table className="data-dashboard-setup-fields" aria-label="字段配置"><thead><tr><th>字段</th><th>显示名</th><th>数据类型</th><th>类型</th><th>聚合</th><th>格式</th><th>筛选</th></tr></thead><tbody>
              {fields.map((field) => <tr key={field.name}><td>{field.name}</td><td><input aria-label={`${field.name}显示名`} maxLength={128} required aria-invalid={!field.label.trim()} value={field.label} onChange={(event) => updateField(field.name, { label: event.target.value })} /></td><td>{field.type}</td><td><select aria-label={`${field.name}类型`} value={field.semantic_type} onChange={(event) => {
                const type = event.target.value as BiField['semantic_type'];
                updateField(field.name, { semantic_type: type, aggregation: type === 'metric' ? isNumeric(field.type) ? 'sum' : 'count' : null, format: type === 'time' ? 'date' : type === 'metric' ? 'number' : 'text' });
              }}><option value="time">时间</option><option value="dimension">维度</option><option value="metric">指标</option></select></td><td>{field.semantic_type === 'metric' ? <select aria-label={`${field.name}聚合`} value={field.aggregation || (isNumeric(field.type) ? 'sum' : 'count')} onChange={(event) => updateField(field.name, { aggregation: event.target.value as BiField['aggregation'] })}>{aggregateOptions.filter((option) => isNumeric(field.type) || ['count', 'distinct_count'].includes(option.value)).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : '—'}</td><td><select aria-label={`${field.name}格式`} value={field.format} onChange={(event) => updateField(field.name, { format: event.target.value as BiField['format'] })}>{formatOptions.filter((option) => field.semantic_type !== 'metric' || !['date', 'text'].includes(option.value)).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></td><td><input type="checkbox" aria-label={`${field.name}可筛选`} checked={field.filterable} onChange={(event) => updateField(field.name, { filterable: event.target.checked })} /></td></tr>)}
            </tbody></table>
          </div>
          <div className="data-dashboard-setup-sample"><strong>数据预览</strong><div className="data-dashboard-setup-sample-scroll"><table aria-label="数据表预览"><thead><tr>{columns.map((column) => <th key={column.name}>{column.name}</th>)}</tr></thead><tbody>{preview.map((row, rowIndex) => <tr key={rowIndex}>{columns.map((column) => <td key={column.name}>{String(row[column.name] ?? '—')}</td>)}</tr>)}</tbody></table>{preview.length === 0 && <div className="data-dashboard-setup-empty">无匹配数据</div>}</div></div>
        </>}
      </div>
      {view === 'list' ? <footer className="data-dashboard-data-modal-foot"><button type="button" className="data-dashboard-ghost-button" onClick={close}>关闭</button></footer> : <footer className="data-dashboard-data-modal-foot data-dashboard-setup-foot">
        <button type="button" className="data-dashboard-ghost-button" disabled={busy} onClick={reset}>返回数据集</button>
        {step !== 'source' && <button type="button" className="data-dashboard-ghost-button" onClick={() => setStep(step === 'dataset' ? 'tables' : 'source')}><ArrowLeft size={14} />上一步</button>}
        <span />
        {step === 'source' && sourceMode === 'saved' && <button type="button" className="data-dashboard-ghost-button" onClick={close}>关闭</button>}
        {step === 'source' && sourceMode === 'new' && <button type="button" className="data-dashboard-primary-button" onClick={() => void createSource()} disabled={busy || !sourceName.trim() || (newSourceKind === 'local' ? !localFile : !remote.host.trim() || !remote.database.trim() || !remote.username.trim() || !Number.isInteger(remote.port) || remote.port < 1 || remote.port > 65535)}>{busy ? <LoaderCircle size={15} className="is-spinning" /> : <Check size={15} />}测试连接并保存</button>}
        {step === 'tables' && <button type="button" className="data-dashboard-ghost-button" onClick={() => { setStep('source'); setSourceMode('new'); }}><Plus size={14} />新建数据源</button>}
        {step === 'dataset' && <button type="button" className="data-dashboard-primary-button" onClick={() => void saveDataset()} disabled={busy || !definitionValid}>{busy ? <LoaderCircle size={15} className="is-spinning" /> : <Check size={15} />}保存数据集</button>}
      </footer>}
      </fieldset>
    </dialog>
  );
};

export default DataDashboardSetup;
