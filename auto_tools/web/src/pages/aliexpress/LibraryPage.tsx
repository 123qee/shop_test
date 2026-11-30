import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { showFeedback } from '../../feedback';
import { LIBRARY_CREATE_MAX_IMAGES, type AliExpressLibrary, type LibraryCreateJob, type LibraryMaterial } from '@shared/aliexpress-library';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { PlannerIcon } from '../planner/PlannerIcon';
import { libraryApi, libraryBridge, brandImportMessage } from './library-api';
import { LibraryModal, LibraryNotice, LibraryTabs } from './LibraryUi';
import { materialStage, setupBlocker, stageGroup, titleLimit, type MaterialStageInfo, type StageFilter } from './library-state';
import { MaterialCard, SetupPanel, StageTabs, type Material } from './LibraryCards';
import { JobHistory, ReconcileDialog } from './LibraryJobs';
import { MaterialEditor } from './MaterialEditor';
import { ReviewDialog } from './ReviewDialog';
import './library.css';

const EMPTY: AliExpressLibrary = { materials: [], brands: [], cases: [], jobs: [], brandsInitialized: false };
type Connection = 'checking' | 'connected' | 'disconnected';
type SortKey = 'updated' | 'created' | 'name';
const SORTERS: Record<SortKey, (a: Material, b: Material) => number> = {
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  created: (a, b) => b.createdAt.localeCompare(a.createdAt),
  name: (a, b) => a.name.localeCompare(b.name, 'zh-CN'),
};

/** 核查弹窗里能否直接创建：null 表示当前环节不提供创建，空字符串表示可以。 */
function reviewCreateBlock(info: MaterialStageInfo, setupBlock: string): string | null {
  const creatable = info.stage === 'review' || info.stage === 'ready' || (info.stage === 'attention' && info.attention === 'failed');
  return creatable ? setupBlock : null;
}

export function LibraryPage() {
  const prompt = useNativePrompt();
  const [data, setData] = useState<AliExpressLibrary>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StageFilter>('all');
  const [sort, setSort] = useState<SortKey>('updated');
  const [edit, setEdit] = useState<LibraryMaterial | 'new' | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [reconcile, setReconcile] = useState<LibraryCreateJob | null>(null);
  const [showJobs, setShowJobs] = useState(false);
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const [connection, setConnectionState] = useState<Connection>('checking');
  const connectionRef = useRef<Connection>('checking');
  const [version, setVersion] = useState('');
  const [targetShop, setTargetShop] = useState('');
  const [titleMax, setTitleMax] = useState(128);
  const refreshNumber = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++refreshNumber.current;
    const [result, config] = await Promise.all([libraryApi.get(), api.aliexpressAutoFillConfig()]);
    if (current !== refreshNumber.current) return result;
    setTargetShop(config.fields.find(field => field.id === 'targetShop' && field.enabled)?.value.trim() || '');
    setTitleMax(titleLimit(config.fields));
    setData(result);
    setLoading(false);
    return result;
  }, []);
  const setConnection = useCallback((next: Connection) => { connectionRef.current = next; setConnectionState(next); }, []);
  const connect = useCallback(async (silent = false) => {
    if (!silent) setConnection('checking');
    try { const result = await libraryBridge('PING'); setConnection('connected'); setVersion(result.version || ''); }
    catch { setConnection('disconnected'); setVersion(''); }
  }, [setConnection]);
  const reportRefreshError = useCallback((reason: unknown) => setPageError((reason as Error).message), []);

  useEffect(() => {
    void refresh().catch(reason => { reportRefreshError(reason); setLoading(false); });
    void connect();
  }, [refresh, connect, reportRefreshError]);
  // 从其他页面或全球交易助手切回来时刷新；插件未连接时顺便静默重试，重新加载扩展后不用手动点。
  useEffect(() => {
    const onFocus = () => {
      void refresh().catch(reportRefreshError);
      if (connectionRef.current === 'disconnected') void connect(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh, connect, reportRefreshError]);
  useEffect(() => {
    if (!data.jobs.some(job => job.status === 'queued' || job.status === 'running')) return;
    const timer = window.setInterval(() => void refresh().catch(reportRefreshError), 2500);
    return () => window.clearInterval(timer);
  }, [data.jobs, refresh, reportRefreshError]);

  const setupBlock = setupBlocker({ brandsInitialized: data.brandsInitialized, targetShop, connection });
  const stages = useMemo(
    () => new Map(data.materials.map(material => [material.id, materialStage(material, data.jobs, LIBRARY_CREATE_MAX_IMAGES)])),
    [data.materials, data.jobs],
  );
  const counts = useMemo(() => {
    const result: Record<StageFilter, number> = { all: data.materials.length, preparing: 0, ready: 0, creating: 0, attention: 0, created: 0 };
    for (const info of stages.values()) result[stageGroup(info.stage)]++;
    return result;
  }, [data.materials.length, stages]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return data.materials
      .filter(material => filter === 'all' || stageGroup(stages.get(material.id)!.stage) === filter)
      .filter(material => !needle || `${material.name} ${material.title} ${material.description}`.toLocaleLowerCase().includes(needle))
      .sort(SORTERS[sort]);
  }, [data.materials, stages, filter, query, sort]);

  async function refreshAfterSave() {
    await refresh().catch(reason => setPageError(`内容已保存，刷新列表失败：${(reason as Error).message}`));
  }
  /** 卡片上的操作把错误显示在对应卡片上；页面级操作显示在顶部。 */
  async function run(key: string, work: () => Promise<void>, scope: 'card' | 'page' = 'card') {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(key); setPageError('');
    setCardErrors(current => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    try { await work(); await refresh(); }
    catch (reason) {
      const message = (reason as Error).message;
      if (scope === 'page') setPageError(message); else setCardErrors(current => ({ ...current, [key]: message }));
      await refresh().catch(() => {});
    } finally { busyRef.current = false; setBusy(''); }
  }
  async function ping() {
    try { await libraryBridge('PING'); setConnection('connected'); }
    catch (reason) { setConnection('disconnected'); throw reason; }
  }
  async function startCreate(materialId: string, materialVersion: number, queued?: LibraryCreateJob) {
    await run(materialId, async () => {
      await ping();
      const job = queued || await libraryApi.createJob(materialId, materialVersion);
      await refresh();
      await libraryBridge('CREATE', job.id);
      showFeedback('已交给填表插件，正在全球交易助手中创建。请保持登录，这里会实时显示进度。');
    });
  }
  async function continueQueued(job: LibraryCreateJob) {
    await run(job.materialId, async () => {
      await ping();
      await libraryBridge('CREATE', job.id);
      showFeedback('已继续交给插件处理原任务，不会新建第二条任务。');
    });
  }
  async function cancelQueued(job: LibraryCreateJob) {
    if (!await prompt.confirm(`取消「${job.material.name}」尚未开始的创建任务？如果插件已经开始执行，系统会拒绝取消，请等待并核对结果。`)) return;
    await run(job.materialId, async () => { await libraryApi.cancelQueuedJob(job.id); showFeedback('已取消未开始的任务，可以修改素材后重新发起。'); });
  }
  async function remove(material: Material) {
    if (!await prompt.confirm(`删除素材「${material.name}」？不会删除全球交易助手中已创建的商品。`)) return;
    await run(material.id, async () => { await libraryApi.deleteMaterial(material.id); showFeedback('已删除商品素材。'); });
  }
  async function duplicate(material: Material) {
    const result: { copy?: LibraryMaterial } = {};
    await run(material.id, async () => {
      result.copy = await libraryApi.createMaterial({
        name: `${Array.from(material.name).slice(0, 190).join('')}（副本）`,
        title: material.title, description: material.description, images: material.images,
      });
    });
    if (result.copy) {
      showFeedback('已复制为新素材。修改后需要重新核查图片才能创建。');
      setEdit(result.copy);
    }
  }
  async function importBrands() {
    await run('brands', async () => { showFeedback(brandImportMessage(await libraryApi.importBrands())); }, 'page');
  }
  async function loadDemo() {
    await run('demo', async () => {
      const result = await libraryApi.demo();
      showFeedback(result.added ? `已载入 ${result.added} 款模拟商品，请逐张核查图片后再创建。` : '模拟商品已经在列表中。', result.added ? 'success' : 'info');
    }, 'page');
  }

  const reviewMaterial = reviewId ? data.materials.find(item => item.id === reviewId) ?? null : null;
  const reviewInfo = reviewMaterial ? stages.get(reviewMaterial.id) : undefined;

  return <div className="ax-page ax-library">
    <LibraryTabs />
    <SetupPanel
      loading={loading} brandsInitialized={data.brandsInitialized} brandCount={data.brands.length} targetShop={targetShop}
      connection={connection} version={version} importing={busy === 'brands'} disabled={Boolean(busy)}
      onImportBrands={() => void importBrands()} onReconnect={() => void connect()}
    />
    <LibraryNotice error={pageError} />
    <section className="ax-library-bar">
      <StageTabs value={filter} counts={counts} onChange={setFilter} />
      <div className="ax-library-tools">
        <label className="ax-search"><PlannerIcon name="search" size={16} /><input aria-label="搜索商品素材" placeholder="搜索素材名、标题或描述" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <select className="ax-select" aria-label="素材排序" value={sort} onChange={event => setSort(event.target.value as SortKey)}>
          <option value="updated">最近更新</option><option value="created">最近新建</option><option value="name">按名称</option>
        </select>
        <button type="button" className={`ax-button subtle${showJobs ? ' active' : ''}`} aria-pressed={showJobs} onClick={() => setShowJobs(!showJobs)}>创建记录{data.jobs.length ? ` · ${data.jobs.length}` : ''}</button>
        <button type="button" className="ax-button" onClick={() => setEdit('new')}><PlannerIcon name="plus" size={16} />新建素材</button>
      </div>
    </section>
    {showJobs && <JobHistory
      jobs={data.jobs} busy={Boolean(busy)} onClose={() => setShowJobs(false)} onPreview={setPreview} onReconcile={setReconcile}
      onContinue={job => void continueQueued(job)} onCancelQueued={job => void cancelQueued(job)}
      onRefresh={() => void refresh().catch(reportRefreshError)}
    />}
    {loading ? <div className="ax-empty">正在读取商品素材…</div>
      : data.materials.length === 0 ? <div className="ax-empty ax-first-empty">
        <div className="ax-empty-mark"><PlannerIcon name="collection" size={30} /></div>
        <h3>第一款商品，从一组图片开始</h3>
        <ol className="ax-flow-steps">
          <li><strong>1</strong><span>上传图片，填写标题和描述</span></li>
          <li><strong>2</strong><span>逐张核查图片与文案</span></li>
          <li><strong>3</strong><span>一键创建到全球交易助手</span></li>
        </ol>
        <div className="ax-empty-actions">
          <button type="button" className="ax-button" onClick={() => setEdit('new')}><PlannerIcon name="plus" size={16} />新建商品素材</button>
          <button type="button" className="ax-button subtle" disabled={Boolean(busy)} onClick={() => void loadDemo()}>{busy === 'demo' ? '载入中…' : '加载模拟商品体验流程'}</button>
        </div>
      </div>
      : visible.length === 0 ? <div className="ax-empty ax-filter-empty">
        <h3>{query.trim() ? '没有找到对应素材' : '这个环节暂时没有素材'}</h3>
        <p>{query.trim() ? '换个关键词，或查看全部环节。' : '可以切换到其他环节查看。'}</p>
        <button type="button" className="ax-button subtle" onClick={() => { setFilter('all'); setQuery(''); }}>查看全部素材</button>
      </div>
      : <section className="ax-material-grid" aria-label="商品素材列表">{visible.map(material => <MaterialCard
        key={material.id} material={material} info={stages.get(material.id)!} setupBlock={setupBlock} targetShop={targetShop}
        busy={busy} error={cardErrors[material.id]}
        onPreview={setPreview} onEdit={() => setEdit(material)} onReview={() => setReviewId(material.id)}
        onCreate={() => void startCreate(material.id, material.version)}
        onContinue={job => void continueQueued(job)} onCancelQueued={job => void cancelQueued(job)} onReconcile={setReconcile}
        onDuplicate={() => void duplicate(material)} onDelete={() => void remove(material)}
      />)}</section>}
    <footer className="ax-library-foot">
      <p>核查包括已知品牌的文字匹配和人工核图。未命中品牌不代表没有侵权风险，AI 生成的图片同样需要核查。</p>
      {data.materials.length > 0 && <button type="button" className="ax-text-button" disabled={Boolean(busy)} onClick={() => void loadDemo()}>{busy === 'demo' ? '载入中…' : '加载模拟商品（测试用）'}</button>}
    </footer>
    {edit && <MaterialEditor
      material={edit === 'new' ? null : edit} brands={data.brands} titleMax={titleMax}
      onClose={() => setEdit(null)}
      onSaved={async (saved, next) => {
        setEdit(null);
        await refreshAfterSave();
        if (next === 'review') setReviewId(saved.id);
        else showFeedback(edit === 'new' ? '素材已保存。补齐内容后逐张核查图片即可创建。' : '素材已保存。内容有变化时需要重新核查图片。');
      }}
    />}
    {reviewMaterial && reviewInfo && <ReviewDialog
      key={`${reviewMaterial.id}:${reviewMaterial.version}`}
      material={reviewMaterial} titleMax={titleMax} createBlock={reviewCreateBlock(reviewInfo, setupBlock)}
      onClose={() => setReviewId(null)}
      onEdit={() => { setReviewId(null); setEdit(reviewMaterial); }}
      onCreate={() => { setReviewId(null); void startCreate(reviewMaterial.id, reviewMaterial.version, reviewInfo.pending); }}
      onReviewed={async (saved, andCreate) => {
        setReviewId(null);
        if (andCreate) { await startCreate(saved.id, saved.version); return; }
        await refreshAfterSave();
        showFeedback('已记录图片核查。创建前还会用最新品牌库再检查一次。');
      }}
    />}
    {reconcile && <ReconcileDialog job={reconcile} onClose={() => setReconcile(null)} onSaved={async () => { setReconcile(null); await refreshAfterSave(); showFeedback('已记录人工核对结果。'); }} />}
    {preview && <LibraryModal title="图片预览" onClose={() => setPreview(null)} wide><div className="ax-image-preview"><img src={preview} alt="商品图片放大预览" /></div></LibraryModal>}
  </div>;
}
