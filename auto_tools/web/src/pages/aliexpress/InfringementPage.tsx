import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AliExpressLibrary, InfringementBrand, InfringementCase } from '@shared/aliexpress-library';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { PlannerIcon } from '../planner/PlannerIcon';
import { libraryApi, readImageFile, brandImportMessage, type BrandInput, type CaseInput } from './library-api';
import { LibraryModal, LibraryNotice, LibraryTabs } from './LibraryUi';
import { beijingDate } from './library-state';
import './library.css';

const BASIS: Record<InfringementBrand['basis'], string> = { platform_notice: '平台通知写明', image_review: '按图片识别', inferred: '推断待确认', manual: '人工录入' };
const CASE_STATUS: Record<InfringementCase['status'], string> = { active: '生效中', revoked: '已撤销', unknown: '状态待确认' };
const EMPTY: AliExpressLibrary = { materials: [], brands: [], cases: [], jobs: [], brandsInitialized: false };
export function InfringementPage() {
  const prompt = useNativePrompt();
  const [data, setData] = useState<AliExpressLibrary>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [selectedId, setSelectedId] = useState('');
  const [brandEdit, setBrandEdit] = useState<InfringementBrand | 'new' | null>(null);
  const [caseEdit, setCaseEdit] = useState<InfringementCase | 'new' | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refreshNumber = useRef(0);
  const refresh = useCallback(async () => { const current = ++refreshNumber.current; const next = await libraryApi.get(); if (current === refreshNumber.current) { setData(next); setLoading(false); } return next; }, []);
  async function refreshAfterSave() { await refresh().catch(reason => setError(`内容已保存，刷新列表失败：${(reason as Error).message}`)); }
  useEffect(() => { void refresh().catch(reason => { setError((reason as Error).message); setLoading(false); }); }, [refresh]);
  const brands = useMemo(() => data.brands.filter(brand => (status === 'all' || brand.status === status) && `${brand.name} ${brand.aliases.join(' ')} ${brand.notes}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())), [data.brands, query, status]);
  const selected = brands.find(brand => brand.id === selectedId) || brands[0] || null;
  const cases = selected ? data.cases.filter(item => item.brandId === selected.id).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)) : [];
  const stats = (id: string) => {
    const rows = data.cases.filter(item => item.brandId === id);
    return { total: rows.length, active: rows.filter(row => row.status === 'active').length, products: new Set(rows.filter(row => row.productId).map(row => `${row.shopId}:${row.productId}`)).size };
  };
  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(''); setMessage('');
    try { await work(); await refresh(); }
    catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function removeBrand(brand: InfringementBrand) {
    if (!await prompt.confirm(`删除「${brand.name}」品牌档案？此后将不再按该档案检查新素材。有关联处罚记录时请先处理记录。`)) return;
    await run(async () => { await libraryApi.deleteBrand(brand.id); setSelectedId(''); setMessage('已删除品牌档案。'); });
  }
  async function removeCase(item: InfringementCase) {
    if (!await prompt.confirm(`删除处罚记录「${item.caseId}」？如处罚被撤销，建议改为「已撤销」以保留历史。`)) return;
    await run(async () => { await libraryApi.deleteCase(item.id); setMessage('已删除处罚记录。'); });
  }
  return <div className="ax-page">
    <LibraryTabs />
    <section className="ax-hero ax-risk-hero"><div><span className="ax-eyebrow">ALIEXPRESS · IP RISK MANAGEMENT</span><h2>记住每一次风险，避免再次使用</h2><p>集中维护速卖通品牌、作品与处罚历史。禁用项会参与商品素材的创建前检查。</p></div><div className="ax-hero-stats"><div><strong>{data.brands.length}</strong><span>品牌 / IP</span></div><div><strong>{data.brands.filter(brand => brand.status === 'blocked').length}</strong><span>禁用项</span></div><div><strong>{data.cases.length}</strong><span>历史处罚记录</span></div></div></section>
    <LibraryNotice error={error} message={message} />
    <section className="ax-toolbar"><label className="ax-search"><PlannerIcon name="search" size={17} /><input aria-label="搜索侵权品牌" placeholder="搜索品牌、作品、角色别名" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="筛选品牌状态" value={status} onChange={event => setStatus(event.target.value)}><option value="all">全部状态</option><option value="blocked">禁用</option><option value="review">待确认</option></select><div className="ax-toolbar-actions"><button className="ax-button subtle" disabled={busy} onClick={() => void run(async () => { setMessage(brandImportMessage(await libraryApi.importBrands())); })}>{busy ? '处理中…' : '导入历史品牌'}</button><button className="ax-button" onClick={() => setBrandEdit('new')}><PlannerIcon name="plus" size={16} />新增品牌 / IP</button></div></section>
    <div className="ax-risk-layout"><section className="ax-brand-list" aria-label="速卖通品牌档案">{loading ? <div className="ax-empty">正在读取品牌档案…</div> : brands.length ? brands.map(brand => {
      const count = stats(brand.id);
      return <button className={`ax-brand-row${selected?.id === brand.id ? ' selected' : ''}`} key={brand.id} onClick={() => setSelectedId(brand.id)}><div className="ax-brand-row-top"><strong>{brand.name}</strong><span className={`ax-badge ${brand.status === 'blocked' ? 'blocked' : 'review_required'}`}>{brand.status === 'blocked' ? '禁用' : '待确认'}</span></div><p>{brand.aliases.length ? brand.aliases.join(' · ') : '暂无别名'}</p><div className="ax-brand-row-bottom"><span>{BASIS[brand.basis]}</span><span>{count.total} 条历史 · {count.active} 条生效</span></div></button>;
    }) : <div className="ax-empty"><PlannerIcon name="collection" size={30} /><h3>{data.brands.length ? '没有找到对应品牌' : '建立速卖通风险档案'}</h3><p>{data.brands.length ? '换个关键词或状态试试。' : '可导入项目中已有的品牌清单，再补充处罚证据。'}</p></div>}</section>
    {selected ? <section className="ax-brand-detail"><header className="ax-brand-detail-head"><div><span className="ax-eyebrow">品牌 / IP 档案</span><h3>{selected.name}</h3><span className={`ax-badge ${selected.status === 'blocked' ? 'blocked' : 'review_required'}`}>{selected.status === 'blocked' ? '禁用 · 命中后阻止创建' : '待确认 · 命中后暂停复核'}</span></div><div className="ax-small-actions"><button className="ax-button subtle" onClick={() => setBrandEdit(selected)}>编辑档案</button><button className="ax-text-button danger" disabled={busy} onClick={() => void removeBrand(selected)}>删除</button></div></header><dl className="ax-brand-meta"><div><dt>判断依据</dt><dd>{BASIS[selected.basis]}</dd></div><div><dt>别名与关联词</dt><dd>{selected.aliases.join('、') || '未填写'}</dd></div><div><dt>风险说明</dt><dd className="ax-pre-wrap">{selected.notes || '暂无说明'}</dd></div></dl>{selected.referenceImages.length > 0 && <div className="ax-reference-images">{selected.referenceImages.map((url, index) => <button key={`${url}-${index}`} onClick={() => setPreview(url)} aria-label={`查看风险示例图${index + 1}`}><img src={url} alt={`风险示例图${index + 1}`} loading="lazy" /></button>)}</div>}<div className="ax-brand-stats"><div><strong>{stats(selected.id).total}</strong><span>历史处罚记录</span></div><div><strong>{stats(selected.id).active}</strong><span>当前生效记录</span></div><div><strong>{stats(selected.id).products}</strong><span>涉及商品</span></div></div><p className="ax-help">以上为本系统已录入记录的统计，不等同于平台正式计分或计次。已撤销记录仍保留历史。</p><div className="ax-section-heading"><h4>处罚历史</h4><button className="ax-button subtle" onClick={() => setCaseEdit('new')}>＋ 录入处罚</button></div>{cases.length ? <div className="ax-case-list">{cases.map(item => <article key={item.id}><header><strong>{item.occurredAt.slice(0, 10)} · {item.shopId || '店铺未填写'}</strong><span className={`ax-badge ${item.status === 'active' ? 'blocked' : item.status === 'revoked' ? 'neutral' : 'review_required'}`}>{CASE_STATUS[item.status]}</span></header><p>{item.reason}</p><dl><div><dt>违规编号</dt><dd>{item.caseId}</dd></div><div><dt>商品 ID</dt><dd>{item.productId || '未填写'}</dd></div></dl>{item.evidence && <p className="ax-case-evidence">{item.evidence}</p>}<footer><button className="ax-text-button" onClick={() => setCaseEdit(item)}>编辑记录</button><button className="ax-text-button danger" disabled={busy} onClick={() => void removeCase(item)}>删除</button></footer></article>)}</div> : <div className="ax-case-empty">暂无关联案件。导入的品牌档案可以先用于风险检查，处罚次数以补录的案件为准。</div>}</section> : <section className="ax-brand-detail ax-empty"><h3>选择一个品牌查看详情</h3><p>这里会显示品牌别名、风险图片与处罚历史。</p></section>}</div>
    <p className="ax-footnote">本菜单目前只管理速卖通。平台通知、图片识别与人工推断分别保留依据；检查范围包含标题、描述和图片。</p>
    {brandEdit && <BrandEditor brand={brandEdit === 'new' ? null : brandEdit} onClose={() => setBrandEdit(null)} onSaved={async brand => { setBrandEdit(null); setSelectedId(brand.id); await refreshAfterSave(); setMessage('品牌档案已保存，将用于后续创建检查。'); }} />}
    {caseEdit && selected && <CaseEditor brands={data.brands} selectedBrandId={selected.id} record={caseEdit === 'new' ? null : caseEdit} onClose={() => setCaseEdit(null)} onSaved={async () => { setCaseEdit(null); await refreshAfterSave(); setMessage('处罚记录已保存。'); }} />}
    {preview && <LibraryModal title="风险示例图" onClose={() => setPreview(null)} wide><div className="ax-image-preview"><img src={preview} alt="品牌风险示例图" /></div></LibraryModal>}
  </div>;
}

function BrandEditor({ brand, onClose, onSaved }: { brand: InfringementBrand | null; onClose: () => void; onSaved: (brand: InfringementBrand) => Promise<void> }) {
  const [value, setValue] = useState<BrandInput>(brand ? { name: brand.name, aliases: brand.aliases, status: brand.status, basis: brand.basis, notes: brand.notes, referenceImages: brand.referenceImages } : { name: '', aliases: [], status: 'blocked', basis: 'manual', notes: '', referenceImages: [] });
  const [aliases, setAliases] = useState(value.aliases.join('\n'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const patch = (change: Partial<BrandInput>) => setValue(current => ({ ...current, ...change }));
  async function upload(files: FileList | null) {
    if (!files?.length || busyRef.current) return;
    if (files.length + value.referenceImages.length > 20) { setError('最多保存 20 张风险示例图。'); return; }
    busyRef.current = true; setBusy(true); setError('');
    try {
      const urls: string[] = [];
      for (const file of Array.from(files)) {
        if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) throw new Error('请选择不超过 10 MB 的 PNG、JPEG 或 WebP 图片。');
        urls.push((await libraryApi.upload(await readImageFile(file), file.name)).url);
      }
      setValue(current => ({ ...current, referenceImages: [...current.referenceImages, ...urls] }));
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const body = { ...value, name: value.name.trim(), aliases: [...new Set(aliases.split(/\n|,|，/).map(item => item.trim()).filter(Boolean))] };
      await onSaved(brand ? await libraryApi.updateBrand(brand.id, body) : await libraryApi.createBrand(body));
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <LibraryModal title={brand ? '编辑品牌 / IP 档案' : '新增品牌 / IP 档案'} onClose={onClose} busy={busy}><form onSubmit={event => void submit(event)}><LibraryNotice error={error} /><div className="ax-fields"><label>品牌 / IP 名称<input required maxLength={200} value={value.name} onChange={event => patch({ name: event.target.value })} disabled={busy} /></label><label>别名、作品名或角色名 <span>每行一个，也可用逗号分隔</span><textarea rows={4} value={aliases} onChange={event => setAliases(event.target.value)} disabled={busy} /></label><div className="ax-two-fields"><label>管理状态<select value={value.status} onChange={event => patch({ status: event.target.value as BrandInput['status'] })} disabled={busy}><option value="blocked">禁用</option><option value="review">待确认</option></select></label><label>判断依据<select value={value.basis} onChange={event => patch({ basis: event.target.value as BrandInput['basis'] })} disabled={busy}>{Object.entries(BASIS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div><label>风险说明与来源<textarea rows={4} maxLength={20000} value={value.notes} onChange={event => patch({ notes: event.target.value })} disabled={busy} placeholder="记录平台通知、图片特征或人工判断依据" /></label><label>风险示例图<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={event => void upload(event.target.files)} /></label><div className="ax-reference-edit">{value.referenceImages.map((url, index) => <div key={`${url}-${index}`}><img src={url} alt={`风险示例图${index + 1}`} /><button type="button" aria-label={`移除示例图${index + 1}`} disabled={busy} onClick={() => patch({ referenceImages: value.referenceImages.filter((_, n) => n !== index) })}>×</button></div>)}</div><div className="ax-inline-note">禁用项命中后阻止创建；待确认项命中后暂停复核。品牌档案与处罚案件分别维护，避免把人工发现记成平台处罚。</div></div><footer className="ax-modal-actions"><button type="button" className="ax-button subtle" onClick={onClose} disabled={busy}>取消</button><button className="ax-button" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存档案'}</button></footer></form></LibraryModal>;
}

function CaseEditor({ brands, selectedBrandId, record, onClose, onSaved }: { brands: InfringementBrand[]; selectedBrandId: string; record: InfringementCase | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [value, setValue] = useState<CaseInput>(record ? { brandId: record.brandId, shopId: record.shopId, caseId: record.caseId, productId: record.productId, occurredAt: record.occurredAt.slice(0, 10), status: record.status, reason: record.reason, evidence: record.evidence } : { brandId: selectedBrandId, shopId: '', caseId: '', productId: '', occurredAt: beijingDate(), status: 'active', reason: '', evidence: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const patch = (change: Partial<CaseInput>) => setValue(current => ({ ...current, ...change }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const body = { ...value, shopId: value.shopId.trim(), caseId: value.caseId.trim(), productId: value.productId.trim() };
      if (record) await libraryApi.updateCase(record.id, body); else await libraryApi.createCase(body);
      await onSaved();
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <LibraryModal title={record ? '编辑处罚记录' : '录入处罚记录'} onClose={onClose} busy={busy}><form onSubmit={event => void submit(event)}><LibraryNotice error={error} /><div className="ax-fields"><label>关联品牌 / IP<select required value={value.brandId} onChange={event => patch({ brandId: event.target.value })} disabled={busy}>{brands.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select></label><div className="ax-two-fields"><label>店铺标识<input required maxLength={100} value={value.shopId} onChange={event => patch({ shopId: event.target.value })} disabled={busy} placeholder="店铺名或 channelId" /></label><label>处罚日期<input required type="date" value={value.occurredAt} onChange={event => patch({ occurredAt: event.target.value })} disabled={busy} /></label></div><label>违规编号<input required maxLength={100} value={value.caseId} onChange={event => patch({ caseId: event.target.value })} disabled={busy} placeholder="同一店铺的违规编号不可重复" /></label><div className="ax-two-fields"><label>商品 ID<input maxLength={100} value={value.productId} onChange={event => patch({ productId: event.target.value })} disabled={busy} /></label><label>处罚状态<select value={value.status} onChange={event => patch({ status: event.target.value as CaseInput['status'] })} disabled={busy}>{Object.entries(CASE_STATUS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div><label>处罚原因<textarea required rows={3} maxLength={5000} value={value.reason} onChange={event => patch({ reason: event.target.value })} disabled={busy} /></label><label>通知原文、截图链接或其他证据<textarea rows={4} maxLength={20000} value={value.evidence} onChange={event => patch({ evidence: event.target.value })} disabled={busy} /></label><p className="ax-help">请按原始通知录入。已撤销的案件保留记录并更新状态，便于查看完整历史。</p></div><footer className="ax-modal-actions"><button type="button" className="ax-button subtle" disabled={busy} onClick={onClose}>取消</button><button className="ax-button" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存处罚记录'}</button></footer></form></LibraryModal>;
}
