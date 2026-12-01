import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LIBRARY_CREATE_MAX_IMAGES, type LibraryMaterial } from '@shared/aliexpress-library';
import { PlannerIcon } from '../planner/PlannerIcon';
import { libraryApi } from './library-api';
import { LibraryModal, LibraryNotice, dateTime } from './LibraryUi';
import { charCount } from './library-state';
import { fieldName, type Material } from './LibraryCards';
import { brandMatchText } from './infringement-model';

/**
 * 核查即详情：大图逐张查看，全部看过后才能确认；确认后可直接创建。
 * createBlock：'' 表示核查后可以直接创建；非空字符串是暂时不能创建的原因；null 表示当前环节不提供创建。
 */
export function ReviewDialog({ material, titleMax, createBlock, onClose, onEdit, onCreate, onReviewed }: {
  material: Material;
  titleMax: number;
  createBlock: string | null;
  onClose: () => void;
  onEdit: () => void;
  onCreate: () => void;
  onReviewed: (saved: LibraryMaterial, andCreate: boolean) => Promise<void>;
}) {
  const images = material.images;
  const total = images.length;
  const [index, setIndex] = useState(0);
  const [viewed, setViewed] = useState<Set<number>>(() => new Set(total ? [0] : []));
  const [size, setSize] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const { checks, matches } = material.risk;
  const approved = material.imageReview === 'approved';
  const complete = checks.hasImages && checks.imagesStored && checks.hasText;
  const allViewed = viewed.size >= total;
  const titleChars = charCount(material.title);

  const go = useCallback((target: number) => {
    if (!total) return;
    const next = (target + total) % total;
    setIndex(next); setSize('');
    setViewed(current => current.has(next) ? current : new Set(current).add(next));
  }, [total]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== 'checkbox')) return;
      if (event.key === 'ArrowRight') { event.preventDefault(); go(index + 1); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); go(index - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index]);

  async function confirm(andCreate: boolean) {
    if (busyRef.current || !confirmed) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const saved = await libraryApi.reviewMaterial(material.id, material.version);
      await onReviewed(saved, andCreate);
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const blockReason = matches.length ? '命中品牌库，不能通过核查。'
    : !complete ? '素材还不完整（缺图片、标题、描述，或图片需重新上传），补齐后才能核查。'
      : !allViewed ? `还有 ${total - viewed.size} 张图片没有查看，可以点缩略图或按 → 键继续。` : '';
  const canConfirm = confirmed && !blockReason && !busy;

  return <LibraryModal title={`${approved ? '核查记录' : '核查图片与文案'} · ${material.name}`} onClose={onClose} busy={busy} wide className="ax-modal-review">
    <LibraryNotice error={error} />
    <div className="ax-review-layout">
      <section className="ax-review-viewer" aria-label="图片逐张查看">
        <div className="ax-review-stage">
          {total ? <img src={images[index]} alt={index === 0 ? '主图' : `第 ${index + 1} 张图片`} onLoad={event => setSize(`${event.currentTarget.naturalWidth}×${event.currentTarget.naturalHeight}`)} />
            : <div className="ax-review-empty"><PlannerIcon name="collection" size={30} /><span>还没有图片</span></div>}
          {total > 1 && <>
            <button type="button" className="ax-review-nav prev" aria-label="上一张" onClick={() => go(index - 1)}>‹</button>
            <button type="button" className="ax-review-nav next" aria-label="下一张" onClick={() => go(index + 1)}>›</button>
          </>}
          {total > 0 && <span className="ax-review-counter">{index === 0 ? '主图' : `第 ${index + 1} 张`} · {index + 1}/{total}{size ? ` · ${size}` : ''}</span>}
        </div>
        {total > 1 && <div className="ax-review-strip">
          {images.map((url, position) => <button type="button" key={url} className={position === index ? 'active' : ''} aria-label={`查看第 ${position + 1} 张${viewed.has(position) ? '（已查看）' : ''}`} onClick={() => go(position)}>
            <img src={url} alt="" />
            {viewed.has(position) && <span className="ax-viewed" aria-hidden="true">✓</span>}
            {position >= LIBRARY_CREATE_MAX_IMAGES && <span className="ax-over-tag">超出</span>}
          </button>)}
        </div>}
        {!approved && total > 0 && <p className={`ax-review-progress${allViewed ? ' done' : ''}`}>{allViewed ? `✓ 已逐张查看全部 ${total} 张` : `已查看 ${viewed.size}/${total} 张 · 可用 ← → 键切换`}</p>}
      </section>
      <aside className="ax-review-side">
        {matches.length > 0 && <div className="ax-notice ax-review-matches" data-tone="bad">
          <strong>命中品牌库：</strong>
          <ul>{matches.map(match => <li key={`${match.brandId}-${match.field}`}>{fieldName(match.field)}：{brandMatchText(match)} ·{match.status === 'blocked' ? '禁用' : '待确认'}</li>)}</ul>
          <div className="ax-inline-actions"><button type="button" className="ax-button warn small" onClick={onEdit}>修改素材</button><Link className="ax-link" to={`/aliexpress/infringement?brand=${encodeURIComponent(matches[0].brandId)}`}>查看品牌记录 ↗</Link></div>
        </div>}
        <div>
          <h4>逐张检查这些内容</h4>
          <ul className="ax-review-points">
            <li>图案中的品牌 Logo、商标或相似标志</li>
            <li>作品、角色、明星、乐队等形象</li>
            <li>图片上的文字、他人水印或「盗图必究」印章</li>
            <li>标题、描述与图片内容是否一致</li>
          </ul>
        </div>
        <div className="ax-review-text">
          <span className="ax-review-label">标题 · {titleChars}/{titleMax} 字符</span>
          <strong>{material.title || '（未填写）'}</strong>
          {titleChars > titleMax && <small className="ax-field-warn">创建时只填写前 {titleMax} 个字符。</small>}
          <span className="ax-review-label">描述</span>
          <p>{material.description || '（未填写）'}</p>
        </div>
      </aside>
    </div>
    <footer className="ax-modal-actions ax-review-actions">
      {approved
        ? <div className="ax-review-done">✓ 本版本已于 {material.reviewedAt ? dateTime(material.reviewedAt) : '此前'} 完成人工核查{createBlock ? `。${createBlock}后即可创建` : ''}</div>
        : <label className={`ax-check-label${blockReason ? ' disabled' : ''}`}>
          <input type="checkbox" checked={confirmed} disabled={Boolean(blockReason) || busy} onChange={event => setConfirmed(event.target.checked)} />
          <span>{blockReason || '我已逐张检查以上图片和文案，没有发现品牌、作品、角色或他人水印风险。'}</span>
        </label>}
      <div className="ax-modal-buttons">
        <button type="button" className="ax-button subtle" disabled={busy} onClick={onClose}>关闭</button>
        {!approved && (createBlock === ''
          ? <>
            <button type="button" className="ax-button subtle" disabled={!canConfirm} onClick={() => void confirm(false)}>仅确认核查</button>
            <button type="button" className="ax-button" disabled={!canConfirm} onClick={() => void confirm(true)}>{busy ? '正在记录…' : '确认并创建'}<PlannerIcon name="arrow" size={15} /></button>
          </>
          : <button type="button" className="ax-button" disabled={!canConfirm} onClick={() => void confirm(false)}>{busy ? '正在记录…' : '确认完成核查'}</button>)}
        {approved && createBlock !== null && <button type="button" className="ax-button" disabled={Boolean(createBlock)} title={createBlock || undefined} onClick={onCreate}>创建到全球交易助手<PlannerIcon name="arrow" size={15} /></button>}
      </div>
    </footer>
  </LibraryModal>;
}
