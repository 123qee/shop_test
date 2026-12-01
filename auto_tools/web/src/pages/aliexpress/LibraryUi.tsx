import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LibraryCreateJob } from '@shared/aliexpress-library';

export const JOB_LABELS: Record<LibraryCreateJob['status'], string> = {
  queued: '等待插件处理', running: '正在创建', succeeded: '已保存', failed: '创建失败', uncertain: '结果待核对',
};
/** 状态色统一用 data-tone，避免与全局 .ok / .error 横幅样式撞名。 */
export const JOB_TONES: Record<LibraryCreateJob['status'], string> = {
  queued: 'info', running: 'busy', succeeded: 'ok', failed: 'bad', uncertain: 'warn',
};

export function LibraryModal({ title, children, onClose, busy = false, wide = false, className = '' }: {
  title: string; children: ReactNode; onClose: () => void; busy?: boolean; wide?: boolean; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog
    ref={dialog}
    className={['ax-modal', wide ? 'ax-modal-wide' : '', className].filter(Boolean).join(' ')}
    aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}
  >
    <div className="ax-modal-inner">
      <header className="ax-modal-head"><h2>{title}</h2><button type="button" className="ax-close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button></header>
      {children}
    </div>
  </dialog>;
}

export function LibraryNotice({ error, message, onDismiss }: { error?: string; message?: string; onDismiss?: () => void }) {
  const close = onDismiss && <button type="button" className="ax-notice-close" aria-label="关闭提示" onClick={onDismiss}>×</button>;
  return <>
    {error && <div className="ax-notice" data-tone="bad" role="alert"><span>{error}</span>{close}</div>}
    {message && <div className="ax-notice" data-tone="ok" role="status"><span>{message}</span>{close}</div>}
  </>;
}

export interface GalleryState { title: string; images: string[]; index: number }

/** 图片大图：左右键或两侧按钮切换，下方缩略图可直接跳转。 */
export function ImageGallery({ state, onClose }: { state: GalleryState; onClose: () => void }) {
  const total = state.images.length;
  const [index, setIndex] = useState(() => Math.min(Math.max(state.index, 0), Math.max(total - 1, 0)));
  useEffect(() => {
    if (total < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') { event.preventDefault(); setIndex(current => (current + 1) % total); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); setIndex(current => (current - 1 + total) % total); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [total]);
  if (!total) return null;
  const go = (step: number) => setIndex(current => (current + step + total) % total);
  return <LibraryModal title={total > 1 ? `${state.title} · ${index + 1}/${total}` : state.title} onClose={onClose} wide className="ax-modal-gallery">
    <div className="ax-gallery-stage">
      <img src={state.images[index]} alt={`第 ${index + 1} 张图片`} />
      {total > 1 && <>
        <button type="button" className="ax-review-nav prev" aria-label="上一张" onClick={() => go(-1)}>‹</button>
        <button type="button" className="ax-review-nav next" aria-label="下一张" onClick={() => go(1)}>›</button>
      </>}
    </div>
    {total > 1 && <div className="ax-gallery-strip" role="group" aria-label="全部图片">
      {state.images.map((url, position) => <button
        type="button"
        key={`${url}-${position}`}
        aria-label={`查看第 ${position + 1} 张`}
        aria-current={position === index ? 'true' : undefined}
        onClick={() => setIndex(position)}
      ><img src={url} alt="" loading="lazy" /></button>)}
    </div>}
    {total > 1 && <p className="ax-gallery-hint">可用 ← → 键切换</p>}
  </LibraryModal>;
}

export function dateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** 只打开全球交易助手 Web 端的商品链接。 */
export function safeEditorUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try { return new URL(value).origin === 'https://erp2.cnfth.com'; } catch { return false; }
}
