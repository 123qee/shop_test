import { useRef, useState, type FormEvent } from 'react';
import type { LibraryCreateJob } from '@shared/aliexpress-library';
import { libraryApi } from './library-api';
import { JOB_LABELS, JOB_TONES, LibraryModal, LibraryNotice, dateTime, safeEditorUrl } from './LibraryUi';
import { jobStepText } from './library-state';

const HISTORY_LIMIT = 50;

export function JobHistory({ jobs, busy, onRefresh, onClose, onPreview, onLocate, onReconcile, onContinue, onCancelQueued }: {
  jobs: LibraryCreateJob[]; busy: boolean; onRefresh: () => void; onClose: () => void; onPreview: (job: LibraryCreateJob) => void;
  onLocate: (job: LibraryCreateJob) => void;
  onReconcile: (job: LibraryCreateJob) => void; onContinue: (job: LibraryCreateJob) => void; onCancelQueued: (job: LibraryCreateJob) => void;
}) {
  const rows = [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, HISTORY_LIMIT);
  return <section className="ax-panel ax-history" aria-label="创建记录">
    <header className="ax-panel-head">
      <h3>创建记录<span>{jobs.length > HISTORY_LIMIT ? `最近 ${HISTORY_LIMIT} 条，共 ${jobs.length} 条` : `${jobs.length} 条`}</span></h3>
      <div className="ax-panel-actions">
        <button type="button" className="ax-link" onClick={onRefresh}>刷新</button>
        <button type="button" className="ax-link" onClick={onClose}>收起</button>
      </div>
    </header>
    {rows.length ? <div className="ax-table-wrap"><table className="ax-table">
      <thead><tr><th>商品素材</th><th>状态</th><th>进度 / 结果</th><th>发起时间</th></tr></thead>
      <tbody>{rows.map(job => <tr key={job.id}>
        <td><div className="ax-table-product">
          {job.material.images[0]
            ? <button type="button" className="ax-table-thumb" aria-label={`查看「${job.material.name}」的图片`} onClick={() => onPreview(job)}><img src={job.material.images[0]} alt="" loading="lazy" /></button>
            : <span className="ax-table-thumb" aria-hidden="true" />}
          <div>
            <button type="button" className="ax-table-name" title="在列表中找到这款素材" onClick={() => onLocate(job)}>{job.material.name}</button>
            <small>素材版本 v{job.materialVersion}</small>
          </div>
        </div></td>
        <td><span className="ax-badge" data-tone={JOB_TONES[job.status]}>{JOB_LABELS[job.status]}</span></td>
        <td><div className="ax-job-detail">
          <span>{jobStepText(job)}{job.status === 'succeeded' && job.remoteId ? ` · 商品 ID ${job.remoteId}` : ''}</span>
          {job.error && <small className="ax-job-error">{job.error}</small>}
          {job.status === 'queued' && <div className="ax-inline-actions">
            <button type="button" className="ax-link" disabled={busy} onClick={() => onContinue(job)}>继续交给插件</button>
            <button type="button" className="ax-link danger" disabled={busy} onClick={() => onCancelQueued(job)}>取消未开始的任务</button>
          </div>}
          {job.status === 'uncertain' && <div className="ax-inline-actions"><button type="button" className="ax-link strong" onClick={() => onReconcile(job)}>记录人工核对结果</button></div>}
          {safeEditorUrl(job.editorUrl) && <a className="ax-link" href={job.editorUrl} target="_blank" rel="noreferrer">打开全球交易助手页面 ↗</a>}
        </div></td>
        <td className="ax-nowrap">{dateTime(job.createdAt)}</td>
      </tr>)}</tbody>
    </table></div> : <p className="ax-panel-empty">还没有创建记录。素材核查完成后即可发起创建。</p>}
  </section>;
}

export function ReconcileDialog({ job, onClose, onSaved }: { job: LibraryCreateJob; onClose: () => void; onSaved: () => Promise<void> }) {
  const [outcome, setOutcome] = useState<'created' | 'not_created'>('created');
  const [editorUrl, setEditorUrl] = useState(job.editorUrl || '');
  const [remoteId, setRemoteId] = useState(job.remoteId || '');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      if (outcome === 'created') {
        if (!safeEditorUrl(editorUrl) || !/^\d+$/.test(remoteId.trim())) throw new Error('请填写全球交易助手的商品编辑链接及数字商品 ID。');
        await libraryApi.reconcileJob(job.id, { outcome, editorUrl: editorUrl.trim(), remoteId: remoteId.trim() });
      } else await libraryApi.reconcileJob(job.id, { outcome, confirmed: true });
      await onSaved();
    } catch (reason) { setError((reason as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <LibraryModal title={`核对创建结果 · ${job.material.name}`} onClose={onClose} busy={busy}>
    <form onSubmit={event => void submit(event)}>
      <LibraryNotice error={error} />
      <p className="ax-dialog-copy">请先在全球交易助手 Web 端核对这款商品。保存结果不确定时，系统保留原任务并停止重复创建。</p>
      {job.error && <div className="ax-notice" data-tone="warn"><span>插件记录：{job.error}</span></div>}
      {safeEditorUrl(job.editorUrl) && <p className="ax-dialog-link"><a className="ax-link strong" href={job.editorUrl} target="_blank" rel="noreferrer">打开已记录的商品页面 ↗</a></p>}
      <div className="ax-fields">
        <div className="ax-choice-group" role="radiogroup" aria-label="核对结果">
          <label className="ax-choice" data-checked={outcome === 'created' ? '' : undefined}>
            <input type="radio" name="reconcile-outcome" checked={outcome === 'created'} disabled={busy} onChange={() => { setOutcome('created'); setConfirmed(false); }} />
            <span><strong>商品已创建并保存成功</strong><small>填写商品 ID 和编辑链接，和这条任务关联</small></span>
          </label>
          <label className="ax-choice" data-checked={outcome === 'not_created' ? '' : undefined}>
            <input type="radio" name="reconcile-outcome" checked={outcome === 'not_created'} disabled={busy} onChange={() => { setOutcome('not_created'); setConfirmed(false); }} />
            <span><strong>没有创建商品</strong><small>确认后允许重新发起创建</small></span>
          </label>
        </div>
        {outcome === 'created' && <>
          <label>已创建的商品 ID<input required value={remoteId} pattern="[0-9]+" inputMode="numeric" maxLength={100} onChange={event => setRemoteId(event.target.value)} disabled={busy} /></label>
          <label>全球交易助手商品编辑链接<input required type="url" value={editorUrl} onChange={event => setEditorUrl(event.target.value)} disabled={busy} placeholder="https://erp2.cnfth.com/#/product/aliexpress/add?id=…" /></label>
        </>}
        <label className="ax-check-label"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /><span>{outcome === 'created' ? '我已核对商品及保存结果，确认关联上述商品。' : '我已检查目标店铺，确认本次没有创建商品。重新发起可能创建新商品。'}</span></label>
      </div>
      <footer className="ax-modal-actions">
        <button type="button" className="ax-button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button className="ax-button" type="submit" disabled={busy || !confirmed}>{busy ? '正在保存…' : '记录核对结果'}</button>
      </footer>
    </form>
  </LibraryModal>;
}
