import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { findLibraryBrandMatches, type AliExpressLibrary, type InfringementBrand, type InfringementCase, type LibraryBrandMatch } from '@shared/aliexpress-library';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { showFeedback } from '../../feedback';
import { shouldFocusSearch } from '../../search-shortcut';
import { PlannerIcon } from '../planner/PlannerIcon';
import { brandImportMessage, libraryApi } from './library-api';
import { ImageGallery, LibraryNotice, dateTime, type GalleryState } from './LibraryUi';
import { fieldName, type Material } from './LibraryCards';
import { BrandEditor, CaseEditor } from './InfringementEditors';
import {
  BASIS_LABEL,
  BRAND_SORTS,
  BRAND_STATUS_HINT,
  BRAND_STATUS_LABEL,
  CASE_STATUS_LABEL,
  CASE_STATUS_TONE,
  filterBrands,
  materialsHittingBrand,
  parseBrandSort,
  parseBrandStatus,
  riskTotals,
  type BrandRow,
  type BrandSort,
  type BrandStatusFilter,
} from './infringement-model';
import './library.css';

const EMPTY: AliExpressLibrary = { materials: [], brands: [], cases: [], jobs: [], brandsInitialized: false };
const STATUS_FILTERS: Array<{ key: BrandStatusFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'blocked', label: '禁用' },
  { key: 'review', label: '待确认' },
];
const statusTone = (status: InfringementBrand['status']) => (status === 'blocked' ? 'bad' : 'warn');
/** 证据较长时默认折叠，列表不至于被一条记录撑满。 */
const LONG_EVIDENCE = 160;

export function InfringementPage() {
  const prompt = useNativePrompt();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const status = parseBrandStatus(params.get('status'));
  const sort = parseBrandSort(params.get('sort'));
  const selectedId = params.get('brand') ?? '';
  const [data, setData] = useState<AliExpressLibrary>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [brandEdit, setBrandEdit] = useState<InfringementBrand | 'new' | null>(null);
  const [caseEdit, setCaseEdit] = useState<InfringementCase | 'new' | null>(null);
  const [gallery, setGallery] = useState<GalleryState | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkText, setCheckText] = useState('');
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const refreshNumber = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  /** 搜索、筛选和选中的品牌写在地址栏里，刷新或从素材库跳过来时保持不变。 */
  const updateParams = useCallback((patch: Record<string, string | null>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value); else next.delete(key);
      }
      return next;
    }, { replace: true });
  }, [setParams]);

  const refresh = useCallback(async () => {
    const current = ++refreshNumber.current;
    const next = await libraryApi.get();
    if (current === refreshNumber.current) { setData(next); setLoading(false); }
    return next;
  }, []);
  async function refreshAfterSave() { await refresh().catch(reason => setError(`内容已保存，刷新列表失败：${(reason as Error).message}`)); }
  useEffect(() => { void refresh().catch(reason => { setError((reason as Error).message); setLoading(false); }); }, [refresh]);
  // 从素材库或其他标签页切回来时刷新，命中统计保持最新。
  useEffect(() => {
    const onFocus = () => { void refresh().catch(() => {}); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!shouldFocusSearch(event, event.target) || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const totals = useMemo(() => riskTotals(data.brands, data.cases), [data.brands, data.cases]);
  const matchingAll = useMemo(() => filterBrands(data.brands, data.cases, { query, status: 'all', sort }), [data.brands, data.cases, query, sort]);
  const rows = useMemo(() => (status === 'all' ? matchingAll : matchingAll.filter(row => row.brand.status === status)), [matchingAll, status]);
  const statusCounts: Record<BrandStatusFilter, number> = {
    all: matchingAll.length,
    blocked: matchingAll.filter(row => row.brand.status === 'blocked').length,
    review: matchingAll.filter(row => row.brand.status === 'review').length,
  };
  const selectedRow = rows.find(row => row.brand.id === selectedId) ?? rows[0];
  const selected = selectedRow?.brand ?? null;
  const cases = useMemo(() => (selected
    ? data.cases.filter(item => item.brandId === selected.id).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt))
    : []), [data.cases, selected]);
  const hits = useMemo(() => (selected ? materialsHittingBrand(data.materials, selected.id) : []), [data.materials, selected]);
  const checkMatches = useMemo(() => (checkText.trim() ? findLibraryBrandMatches({ text: checkText }, data.brands) : []), [checkText, data.brands]);

  async function run(key: string, work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key); setError('');
    try { await work(); await refresh(); }
    catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(''); }
  }
  function selectBrand(id: string) {
    updateParams({ brand: id });
    // 窄屏时详情在列表下面，选中后滚过去
    if (window.matchMedia('(max-width: 760px)').matches) window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  /** 从文字检查跳到品牌：清掉可能挡住它的筛选。 */
  function revealBrand(id: string) {
    updateParams({ brand: id, q: null, status: null });
    window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }
  async function importBrands() {
    await run('import', async () => { setMessage(brandImportMessage(await libraryApi.importBrands())); });
  }
  async function toggleStatus(brand: InfringementBrand) {
    const next: InfringementBrand['status'] = brand.status === 'blocked' ? 'review' : 'blocked';
    if (next === 'review' && !await prompt.confirm(`把「${brand.name}」改为待确认？之后命中它的素材不再直接阻止创建，而是暂停等待复核。`)) return;
    await run(brand.id, async () => {
      const { name, aliases, basis, notes, referenceImages } = brand;
      await libraryApi.updateBrand(brand.id, { name, aliases, status: next, basis, notes, referenceImages });
      showFeedback(`已把「${brand.name}」改为${BRAND_STATUS_LABEL[next]}：${BRAND_STATUS_HINT[next]}`);
    });
  }
  async function removeBrand(brand: InfringementBrand) {
    if (!await prompt.confirm(`删除「${brand.name}」品牌档案？之后新素材不再按这个档案检查。`)) return;
    await run(brand.id, async () => {
      await libraryApi.deleteBrand(brand.id);
      updateParams({ brand: null });
      showFeedback(`已删除「${brand.name}」的品牌档案。`);
    });
  }
  async function removeCase(item: InfringementCase) {
    if (!await prompt.confirm(`删除处罚记录「${item.caseId}」？如果处罚已撤销，建议改为「已撤销」以保留历史。`)) return;
    await run(item.id, async () => { await libraryApi.deleteCase(item.id); showFeedback('已删除处罚记录。'); });
  }

  return <div className="ax-page ax-risk">
    <section className="ax-risk-head">
      <dl className="ax-risk-stats" aria-label="品牌库统计">
        <div><dt>品牌 / IP</dt><dd>{totals.brands}</dd></div>
        <div data-tone={totals.blocked > 0 ? 'bad' : undefined}><dt>禁用</dt><dd>{totals.blocked}</dd></div>
        <div data-tone={totals.review > 0 ? 'warn' : undefined}><dt>待确认</dt><dd>{totals.review}</dd></div>
        <div><dt>处罚记录</dt><dd>{totals.cases}{totals.cases > 0 && <small>{totals.activeCases} 条生效</small>}</dd></div>
      </dl>
      <div className="ax-risk-actions">
        <button type="button" className="ax-button subtle" aria-pressed={checkOpen} onClick={() => setCheckOpen(!checkOpen)}><PlannerIcon name="search" size={15} />文字检查</button>
        <button type="button" className="ax-button subtle" disabled={Boolean(busy)} onClick={() => void importBrands()}>{busy === 'import' ? '正在导入…' : '导入历史品牌'}</button>
        <button type="button" className="ax-button" onClick={() => setBrandEdit('new')}><PlannerIcon name="plus" size={15} />新增品牌 / IP</button>
      </div>
    </section>
    <LibraryNotice error={error} onDismiss={() => setError('')} />
    <LibraryNotice message={message} onDismiss={() => setMessage('')} />
    {checkOpen && <TextCheck
      text={checkText} onText={setCheckText} matches={checkMatches} brandCount={data.brands.length}
      onPick={revealBrand} onClose={() => setCheckOpen(false)}
    />}
    {loading ? <div className="ax-empty"><span className="ax-spinner" aria-hidden="true" /> 正在读取品牌档案…</div>
      : data.brands.length === 0 ? <div className="ax-empty ax-risk-empty">
        <div className="ax-empty-mark"><PlannerIcon name="archive" size={28} /></div>
        <h3>还没有品牌 / IP 档案</h3>
        <p>先导入知识库里速卖通处罚过的品牌和处罚记录，素材库创建商品前会用它检查标题和描述。之后可以随时手动补充。</p>
        <div className="ax-empty-actions">
          <button type="button" className="ax-button" disabled={Boolean(busy)} onClick={() => void importBrands()}>{busy === 'import' ? '正在导入…' : '导入历史品牌'}</button>
          <button type="button" className="ax-button subtle" onClick={() => setBrandEdit('new')}>手动新增</button>
        </div>
      </div>
      : <div className="ax-risk-layout">
        <aside className="ax-brand-rail" aria-label="品牌 / IP 列表">
          <div className="ax-rail-tools">
            <label className="ax-search">
              <PlannerIcon name="search" size={15} />
              <input
                ref={searchRef}
                type="search"
                aria-label="搜索品牌"
                placeholder="品牌、别名、违规编号或商品 ID"
                value={query}
                onChange={event => updateParams({ q: event.target.value || null })}
                onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); updateParams({ q: null }); } }}
              />
              {query
                ? <button type="button" className="ax-search-clear" aria-label="清除搜索" onClick={() => { updateParams({ q: null }); searchRef.current?.focus(); }}>×</button>
                : <kbd aria-hidden="true" title="按 / 快速搜索">/</kbd>}
            </label>
            <div className="ax-rail-filters">
              <div className="ax-seg" role="group" aria-label="按管理状态筛选">
                {STATUS_FILTERS.map(item => <button key={item.key} type="button" aria-pressed={status === item.key} onClick={() => updateParams({ status: item.key === 'all' ? null : item.key })}>
                  {item.label}<span>{statusCounts[item.key]}</span>
                </button>)}
              </div>
              <select className="ax-select small" aria-label="品牌排序" value={sort} onChange={event => updateParams({ sort: event.target.value === 'recent' ? null : event.target.value as BrandSort })}>
                {BRAND_SORTS.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </div>
          </div>
          {rows.length ? <ul className="ax-brand-list">
            {rows.map(row => <BrandListItem key={row.brand.id} row={row} current={selected?.id === row.brand.id} onSelect={() => selectBrand(row.brand.id)} />)}
          </ul> : <div className="ax-rail-empty">
            <p>{query.trim() ? `没有找到和「${query.trim()}」相关的品牌` : '这个状态下没有品牌'}</p>
            <button type="button" className="ax-link" onClick={() => updateParams({ q: null, status: null })}>清除筛选</button>
          </div>}
        </aside>
        {selectedRow && selected ? <BrandDetail
          ref={detailRef}
          brand={selected}
          stats={selectedRow.stats}
          hitCaseId={selectedRow.hit.via === 'case' ? selectedRow.hit.record.id : undefined}
          cases={cases}
          hits={hits}
          busy={Boolean(busy)}
          onToggleStatus={() => void toggleStatus(selected)}
          onEdit={() => setBrandEdit(selected)}
          onDelete={() => void removeBrand(selected)}
          onAddCase={() => setCaseEdit('new')}
          onEditCase={setCaseEdit}
          onDeleteCase={item => void removeCase(item)}
          onPreview={index => setGallery({ title: `${selected.name} 风险示例图`, images: selected.referenceImages, index })}
        /> : <section className="ax-brand-detail ax-detail-placeholder" ref={detailRef}>
          <h3>没有可显示的品牌</h3>
          <p>调整左侧的搜索或筛选后，这里会显示品牌别名、风险说明与处罚历史。</p>
        </section>}
      </div>}
    <p className="ax-page-foot">本页只管理速卖通。平台通知、图片识别与人工推断分别保留依据；检查范围包含素材的名称、标题、描述和通用填写配置里的文字。</p>
    {brandEdit && <BrandEditor
      brand={brandEdit === 'new' ? null : brandEdit}
      brands={data.brands}
      onClose={() => setBrandEdit(null)}
      onSaved={async brand => {
        const created = brandEdit === 'new';
        setBrandEdit(null);
        updateParams(created ? { brand: brand.id, q: null, status: null } : { brand: brand.id });
        await refreshAfterSave();
        showFeedback(created ? `已新增「${brand.name}」，之后的素材会按它检查。` : `已保存「${brand.name}」的档案。`);
      }}
    />}
    {caseEdit && selected && <CaseEditor
      brands={data.brands}
      cases={data.cases}
      selectedBrandId={selected.id}
      record={caseEdit === 'new' ? null : caseEdit}
      onClose={() => setCaseEdit(null)}
      onSaved={async () => { setCaseEdit(null); await refreshAfterSave(); showFeedback('处罚记录已保存。'); }}
    />}
    {gallery && <ImageGallery state={gallery} onClose={() => setGallery(null)} />}
  </div>;
}

function TextCheck({ text, onText, matches, brandCount, onPick, onClose }: {
  text: string;
  onText: (value: string) => void;
  matches: LibraryBrandMatch[];
  brandCount: number;
  onPick: (brandId: string) => void;
  onClose: () => void;
}) {
  const blocked = matches.some(match => match.status === 'blocked');
  return <section className="ax-panel ax-textcheck" aria-label="文字检查">
    <header className="ax-panel-head">
      <h3>文字检查<span>粘贴标题、描述或关键词，看会不会命中品牌库</span></h3>
      <div className="ax-panel-actions"><button type="button" className="ax-link" onClick={onClose}>收起</button></div>
    </header>
    <div className="ax-textcheck-body">
      <textarea
        rows={3}
        value={text}
        autoFocus
        aria-label="要检查的文字"
        placeholder="例如：Vintage Rock Band Tee AC/DC Style Men Graphic Shirt"
        onChange={event => onText(event.target.value)}
      />
      <div className="ax-textcheck-result" role="status">
        {!text.trim() ? <p className="ax-faint">规则和素材库创建前的检查一样：英文按完整单词匹配，中文按包含匹配，大小写和标点不影响结果。</p>
          : !brandCount ? <p>品牌库还是空的，先导入历史品牌再检查。</p>
            : matches.length ? <>
              <p className="ax-textcheck-verdict" data-tone={blocked ? 'bad' : 'warn'}>
                <strong>命中 {matches.length} 个品牌 / IP</strong>{blocked ? '，其中有禁用项，素材库会阻止创建' : '，素材库会暂停等待复核'}
              </p>
              <ul className="ax-hit-list">{matches.map(match => <li key={match.brandId}>
                <button type="button" onClick={() => onPick(match.brandId)} title="查看品牌档案">
                  <span className="ax-badge" data-tone={statusTone(match.status)}>{BRAND_STATUS_LABEL[match.status]}</span>
                  <strong>{match.name}</strong>
                  <small>命中「{match.term}」</small>
                </button>
              </li>)}</ul>
            </>
              : <p className="ax-textcheck-verdict" data-tone="ok">✓ 没有命中品牌库里的 {brandCount} 个品牌 / IP。图片里的 Logo、角色和水印仍需人工核查。</p>}
      </div>
    </div>
  </section>;
}

function BrandListItem({ row, current, onSelect }: { row: BrandRow; current: boolean; onSelect: () => void }) {
  const { brand, stats, hit } = row;
  return <li>
    <button type="button" className="ax-brand-row" aria-current={current ? 'true' : undefined} onClick={onSelect}>
      <span className="ax-brand-row-top">
        <strong>{brand.name}</strong>
        <span className="ax-badge" data-tone={statusTone(brand.status)}>{BRAND_STATUS_LABEL[brand.status]}</span>
      </span>
      <span className="ax-brand-row-aliases">{brand.aliases.length ? brand.aliases.join(' · ') : '暂无别名'}</span>
      {hit.via === 'case' && <span className="ax-brand-row-hit">处罚记录 {hit.record.caseId}{hit.record.productId ? ` · 商品 ${hit.record.productId}` : ''}</span>}
      <span className="ax-brand-row-meta">
        <span>{BASIS_LABEL[brand.basis]}</span>
        <span data-tone={stats.active ? 'bad' : undefined}>{stats.total ? `${stats.total} 条处罚 · ${stats.active} 条生效` : '无处罚记录'}</span>
      </span>
    </button>
  </li>;
}

interface BrandDetailProps {
  brand: InfringementBrand;
  stats: BrandRow['stats'];
  hitCaseId?: string;
  cases: InfringementCase[];
  hits: Array<{ material: Material; matches: LibraryBrandMatch[] }>;
  busy: boolean;
  onToggleStatus: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onAddCase: () => void;
  onEditCase: (item: InfringementCase) => void;
  onDeleteCase: (item: InfringementCase) => void;
  onPreview: (index: number) => void;
}

const BrandDetail = forwardRef<HTMLElement, BrandDetailProps>(function BrandDetail({
  brand, stats, hitCaseId, cases, hits, busy, onToggleStatus, onEdit, onDelete, onAddCase, onEditCase, onDeleteCase, onPreview,
}, ref) {
  const deleteBlock = cases.length ? `有 ${cases.length} 条处罚记录，先删除这些记录或改到其他品牌后才能删除档案` : '';
  return <section className="ax-brand-detail" ref={ref} aria-label={`${brand.name} 的档案`}>
    <header className="ax-detail-head">
      <div className="ax-detail-title">
        <h2>{brand.name}</h2>
        <div className="ax-detail-tags">
          <span className="ax-badge" data-tone={statusTone(brand.status)}>{BRAND_STATUS_LABEL[brand.status]} · {BRAND_STATUS_HINT[brand.status]}</span>
          <span>{BASIS_LABEL[brand.basis]}</span>
          <span title={`创建于 ${dateTime(brand.createdAt)}`}>更新于 {dateTime(brand.updatedAt)}</span>
        </div>
      </div>
      <div className="ax-detail-actions">
        <button type="button" className="ax-button subtle small" disabled={busy} onClick={onToggleStatus}>
          {brand.status === 'blocked' ? '改为待确认' : '改为禁用'}
        </button>
        <button type="button" className="ax-button subtle small" onClick={onEdit}><PlannerIcon name="edit" size={14} />编辑</button>
        <button type="button" className="ax-button subtle small danger" disabled={busy || Boolean(deleteBlock)} title={deleteBlock || '删除这个品牌档案'} onClick={onDelete}>
          <PlannerIcon name="trash" size={14} />删除
        </button>
      </div>
    </header>

    <div className="ax-detail-fields">
      <div className="ax-detail-field">
        <h4>别名与关联词</h4>
        {brand.aliases.length
          ? <ul className="ax-alias-chips">{brand.aliases.map(alias => <li key={alias}>{alias}</li>)}</ul>
          : <p className="ax-faint">没有填写别名，只按名称检查。</p>}
      </div>
      <div className="ax-detail-field">
        <h4>风险说明</h4>
        <p className="ax-pre-wrap">{brand.notes || <span className="ax-faint">暂无说明</span>}</p>
      </div>
      {brand.referenceImages.length > 0 && <div className="ax-detail-field">
        <h4>风险示例图 · {brand.referenceImages.length}</h4>
        <div className="ax-reference-images">
          {brand.referenceImages.map((url, index) => <button type="button" key={`${url}-${index}`} onClick={() => onPreview(index)} aria-label={`查看风险示例图 ${index + 1}`}>
            <img src={url} alt="" loading="lazy" />
          </button>)}
        </div>
      </div>}
    </div>

    <div className="ax-detail-stats">
      <span><b>{stats.total}</b>条处罚记录</span>
      <span data-tone={stats.active ? 'bad' : undefined}><b>{stats.active}</b>条生效中</span>
      <span><b>{stats.products}</b>件涉及商品</span>
      {stats.lastAt && <span>最近一次 <b className="small">{stats.lastAt.slice(0, 10)}</b></span>}
    </div>
    <p className="ax-help">统计只包含本系统录入的记录，不等同于平台正式计分或计次。已撤销的记录仍保留历史。</p>

    {hits.length > 0 && <div className="ax-detail-section">
      <div className="ax-section-head">
        <h4>素材库里命中这个品牌 · {hits.length}</h4>
        <Link className="ax-link" to="/aliexpress/library?stage=attention">去素材库处理</Link>
      </div>
      <ul className="ax-hit-materials">
        {hits.slice(0, 6).map(({ material, matches }) => <li key={material.id}>
          <Link to={`/aliexpress/library?q=${encodeURIComponent(material.name)}`}>{material.name}</Link>
          <small>{matches.map(match => `${fieldName(match.field)}命中「${match.term}」`).join('，')}</small>
        </li>)}
      </ul>
      {hits.length > 6 && <p className="ax-faint">还有 {hits.length - 6} 款，可在素材库的「需处理」里查看。</p>}
    </div>}

    <div className="ax-detail-section">
      <div className="ax-section-head">
        <h4>处罚历史 · {cases.length}</h4>
        <button type="button" className="ax-button subtle small" onClick={onAddCase}><PlannerIcon name="plus" size={14} />录入处罚</button>
      </div>
      {cases.length ? <ol className="ax-case-list">
        {cases.map(item => <CaseItem key={item.id} item={item} highlight={item.id === hitCaseId} busy={busy} onEdit={() => onEditCase(item)} onDelete={() => onDeleteCase(item)} />)}
      </ol> : <div className="ax-case-empty">还没有处罚记录。品牌档案可以先用于风险检查，处罚次数以这里录入的记录为准。</div>}
    </div>
  </section>;
});

function CaseItem({ item, highlight, busy, onEdit, onDelete }: { item: InfringementCase; highlight: boolean; busy: boolean; onEdit: () => void; onDelete: () => void }) {
  const evidence = item.evidence.trim();
  const long = evidence.length > LONG_EVIDENCE || evidence.split('\n').length > 3;
  return <li className="ax-case" data-status={item.status} data-hit={highlight ? '' : undefined}>
    <div className="ax-case-head">
      <time dateTime={item.occurredAt}>{item.occurredAt.slice(0, 10)}</time>
      <span className="ax-case-shop">{item.shopId || '店铺未填写'}</span>
      <span className="ax-badge" data-tone={CASE_STATUS_TONE[item.status]}>{CASE_STATUS_LABEL[item.status]}</span>
    </div>
    <p className="ax-case-reason">{item.reason}</p>
    <dl className="ax-case-meta">
      <div><dt>违规编号</dt><dd>{item.caseId}</dd></div>
      <div><dt>商品 ID</dt><dd>{item.productId || '未填写'}</dd></div>
    </dl>
    {evidence && (long
      ? <details className="ax-case-evidence"><summary>通知原文与证据</summary><p>{evidence}</p></details>
      : <p className="ax-case-evidence">{evidence}</p>)}
    <div className="ax-case-actions">
      <button type="button" className="ax-link" onClick={onEdit}>编辑</button>
      <button type="button" className="ax-link danger" disabled={busy} onClick={onDelete}>删除</button>
    </div>
  </li>;
}
