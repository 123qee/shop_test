import { useId, useRef, useState, type FormEvent } from 'react';
import type { InfringementBrand, InfringementCase } from '@shared/aliexpress-library';
import { PlannerIcon } from '../planner/PlannerIcon';
import { libraryApi, uploadLibraryImage, type BrandInput, type CaseInput } from './library-api';
import { LibraryModal, LibraryNotice } from './LibraryUi';
import { beijingDate } from './library-state';
import {
  BASIS_LABEL,
  BRAND_STATUS_HINT,
  BRAND_STATUS_LABEL,
  CASE_STATUS_LABEL,
  duplicateBrand,
  duplicateCase,
  knownShops,
  parseAliases,
} from './infringement-model';

const MAX_REFERENCE_IMAGES = 20;

export function BrandEditor({ brand, brands, onClose, onSaved }: {
  brand: InfringementBrand | null;
  brands: InfringementBrand[];
  onClose: () => void;
  onSaved: (brand: InfringementBrand) => Promise<void>;
}) {
  const [value, setValue] = useState<BrandInput>(() => brand
    ? { name: brand.name, aliases: brand.aliases, status: brand.status, basis: brand.basis, notes: brand.notes, referenceImages: brand.referenceImages }
    : { name: '', aliases: [], status: 'blocked', basis: 'manual', notes: '', referenceImages: [] });
  const [aliasText, setAliasText] = useState(value.aliases.join('\n'));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState<'' | 'upload' | 'save'>('');
  const busyRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const statusName = useId();
  const patch = (change: Partial<BrandInput>) => setValue(current => ({ ...current, ...change }));
  const aliases = parseAliases(aliasText);
  const duplicate = duplicateBrand(value.name, brands, brand?.id);
  const locked = busy !== '';

  // 逐张上传：一张失败不影响其他图片，已成功的立即加入。
  async function upload(files: File[]) {
    if (!files.length || busyRef.current) return;
    const room = MAX_REFERENCE_IMAGES - value.referenceImages.length;
    const accepted = files.slice(0, Math.max(room, 0));
    const problems = files.length > accepted.length ? [`最多保存 ${MAX_REFERENCE_IMAGES} 张风险示例图，有 ${files.length - accepted.length} 张没有添加。`] : [];
    busyRef.current = true; setBusy('upload'); setErrors([]);
    for (const file of accepted) {
      try {
        const url = await uploadLibraryImage(file);
        setValue(current => current.referenceImages.includes(url) ? current : { ...current, referenceImages: [...current.referenceImages, url] });
      } catch (reason) { problems.push((reason as Error).message); }
    }
    busyRef.current = false; setBusy(''); setErrors(problems);
    if (fileInput.current) fileInput.current.value = '';
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || duplicate) return;
    busyRef.current = true; setBusy('save'); setErrors([]);
    try {
      const body = { ...value, name: value.name.trim(), aliases };
      await onSaved(brand ? await libraryApi.updateBrand(brand.id, body) : await libraryApi.createBrand(body));
    } catch (reason) { setErrors([(reason as Error).message]); }
    finally { busyRef.current = false; setBusy(''); }
  }

  return <LibraryModal title={brand ? `编辑品牌 / IP · ${brand.name}` : '新增品牌 / IP 档案'} onClose={onClose} busy={locked}>
    <form onSubmit={event => void submit(event)}>
      {errors.length > 0 && <div className="ax-notice" data-tone="bad" role="alert"><span>{errors.map(text => <span key={text} className="ax-notice-line">{text}</span>)}</span></div>}
      <div className="ax-fields">
        <label>品牌 / IP 名称
          <input required maxLength={200} value={value.name} onChange={event => patch({ name: event.target.value })} disabled={locked} placeholder="例如：AC/DC、Disney、Pokémon" aria-invalid={duplicate ? true : undefined} />
          {duplicate && <span className="ax-field-error">已经有「{duplicate.name}」的档案，请直接编辑它。</span>}
        </label>
        <label>别名、作品名或角色名 <span>每行一个，也可用逗号分隔；检查时和名称一样会匹配标题与描述</span>
          <textarea rows={4} value={aliasText} onChange={event => setAliasText(event.target.value)} disabled={locked} placeholder={'Mickey Mouse\n米奇\nMinnie'} />
          {aliases.length > 0 && <span className="ax-alias-preview">{aliases.slice(0, 12).map(alias => <i key={alias}>{alias}</i>)}{aliases.length > 12 && <em>等 {aliases.length} 个</em>}</span>}
        </label>
        <div className="ax-field-block">
          <span className="ax-field-label">管理状态</span>
          <div className="ax-choice-group two" role="radiogroup" aria-label="管理状态">
            {(['blocked', 'review'] as const).map(status => <label key={status} className="ax-choice" data-checked={value.status === status ? '' : undefined}>
              <input type="radio" name={statusName} checked={value.status === status} disabled={locked} onChange={() => patch({ status })} />
              <span><strong>{BRAND_STATUS_LABEL[status]}</strong><small>{BRAND_STATUS_HINT[status]}</small></span>
            </label>)}
          </div>
        </div>
        <label>判断依据
          <select value={value.basis} onChange={event => patch({ basis: event.target.value as BrandInput['basis'] })} disabled={locked}>
            {Object.entries(BASIS_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>风险说明与来源
          <textarea rows={4} maxLength={20000} value={value.notes} onChange={event => patch({ notes: event.target.value })} disabled={locked} placeholder="记录平台通知、图片特征或人工判断依据" />
        </label>
        <div className="ax-field-block">
          <span className="ax-field-label">风险示例图 <span>{value.referenceImages.length}/{MAX_REFERENCE_IMAGES} · PNG、JPEG、WebP，单张不超过 10 MB</span></span>
          <div className="ax-reference-edit">
            {value.referenceImages.map((url, index) => <div key={`${url}-${index}`}>
              <img src={url} alt={`风险示例图${index + 1}`} />
              <button type="button" aria-label={`移除示例图${index + 1}`} disabled={locked} onClick={() => patch({ referenceImages: value.referenceImages.filter((_, n) => n !== index) })}>×</button>
            </div>)}
            {value.referenceImages.length < MAX_REFERENCE_IMAGES && <button type="button" className="ax-reference-add" disabled={locked} onClick={() => fileInput.current?.click()}>
              <PlannerIcon name="upload" size={18} />{busy === 'upload' ? '上传中…' : '添加图片'}
            </button>}
          </div>
          <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp" multiple onChange={event => void upload(Array.from(event.target.files ?? []))} />
        </div>
        <div className="ax-inline-note">品牌档案用于创建前的文字检查；处罚记录单独维护，避免把人工发现的风险记成平台处罚。</div>
      </div>
      <footer className="ax-modal-actions">
        <button type="button" className="ax-button subtle" onClick={onClose} disabled={locked}>取消</button>
        <button className="ax-button" type="submit" disabled={locked || Boolean(duplicate) || !value.name.trim()}>{busy === 'save' ? '正在保存…' : '保存档案'}</button>
      </footer>
    </form>
  </LibraryModal>;
}

export function CaseEditor({ brands, cases, selectedBrandId, record, onClose, onSaved }: {
  brands: InfringementBrand[];
  cases: InfringementCase[];
  selectedBrandId: string;
  record: InfringementCase | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState<CaseInput>(() => record
    ? { brandId: record.brandId, shopId: record.shopId, caseId: record.caseId, productId: record.productId, occurredAt: record.occurredAt.slice(0, 10), status: record.status, reason: record.reason, evidence: record.evidence }
    : { brandId: selectedBrandId, shopId: '', caseId: '', productId: '', occurredAt: beijingDate(), status: 'active', reason: '', evidence: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const shopListId = useId();
  const patch = (change: Partial<CaseInput>) => setValue(current => ({ ...current, ...change }));
  const shops = knownShops(cases);
  const duplicate = duplicateCase(cases, value.shopId, value.caseId, record?.id);
  const sortedBrands = [...brands].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || duplicate) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const body = { ...value, shopId: value.shopId.trim(), caseId: value.caseId.trim(), productId: value.productId.trim() };
      if (record) await libraryApi.updateCase(record.id, body); else await libraryApi.createCase(body);
      await onSaved();
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return <LibraryModal title={record ? `编辑处罚记录 · ${record.caseId}` : '录入处罚记录'} onClose={onClose} busy={busy}>
    <form onSubmit={event => void submit(event)}>
      <LibraryNotice error={error} />
      <div className="ax-fields">
        <label>关联品牌 / IP
          <select required value={value.brandId} onChange={event => patch({ brandId: event.target.value })} disabled={busy}>
            {sortedBrands.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
          </select>
        </label>
        <div className="ax-two-fields">
          <label>店铺
            <input required maxLength={100} list={shopListId} value={value.shopId} onChange={event => patch({ shopId: event.target.value })} disabled={busy} placeholder="店铺名或 channelId" />
            <datalist id={shopListId}>{shops.map(shop => <option key={shop} value={shop} />)}</datalist>
          </label>
          <label>处罚日期<input required type="date" value={value.occurredAt} onChange={event => patch({ occurredAt: event.target.value })} disabled={busy} /></label>
        </div>
        <label>违规编号
          <input required maxLength={100} value={value.caseId} onChange={event => patch({ caseId: event.target.value })} disabled={busy} placeholder="平台通知里的违规编号" aria-invalid={duplicate ? true : undefined} />
          {duplicate && <span className="ax-field-error">「{value.shopId.trim()}」已经有违规编号 {duplicate.caseId} 的记录。</span>}
        </label>
        <div className="ax-two-fields">
          <label>商品 ID<input maxLength={100} value={value.productId} onChange={event => patch({ productId: event.target.value })} disabled={busy} placeholder="选填" /></label>
          <label>处罚状态
            <select value={value.status} onChange={event => patch({ status: event.target.value as CaseInput['status'] })} disabled={busy}>
              {Object.entries(CASE_STATUS_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
        <label>处罚原因<textarea required rows={3} maxLength={5000} value={value.reason} onChange={event => patch({ reason: event.target.value })} disabled={busy} /></label>
        <label>通知原文、截图链接或其他证据<textarea rows={4} maxLength={20000} value={value.evidence} onChange={event => patch({ evidence: event.target.value })} disabled={busy} /></label>
        <p className="ax-help">请按原始通知录入。处罚被撤销时把状态改成「已撤销」，保留完整历史。</p>
      </div>
      <footer className="ax-modal-actions">
        <button type="button" className="ax-button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button className="ax-button" type="submit" disabled={busy || Boolean(duplicate)}>{busy ? '正在保存…' : '保存处罚记录'}</button>
      </footer>
    </form>
  </LibraryModal>;
}
