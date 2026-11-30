import { useEffect, useRef, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import type { LibraryCreateJob } from '@shared/aliexpress-library';

export const JOB_LABELS: Record<LibraryCreateJob['status'], string> = {
  queued: '等待插件处理', running: '正在创建', succeeded: '已保存', failed: '创建失败', uncertain: '结果待核对',
};

export function LibraryTabs() {
  return <nav className="ax-tabs" aria-label="速卖通素材导航"><NavLink to="/aliexpress/library">商品素材库</NavLink><NavLink to="/aliexpress/infringement">侵权管理</NavLink><NavLink to="/aliexpress/auto-fill">通用填写配置</NavLink></nav>;
}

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

export function LibraryNotice({ error, message }: { error?: string; message?: string }) {
  return <>{error && <div className="ax-notice error" role="alert">{error}</div>}{message && <div className="ax-notice success" role="status">{message}</div>}</>;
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
