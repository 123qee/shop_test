import { useEffect, useState } from 'react';
import type { AuditLogEntry, DashboardStats, JoomStatus } from '@shared/types';
import { Link, useOutletContext } from 'react-router-dom';
import { formatChinaDateTime } from '@shared/orders';
import { api } from '../api';
import { relativeTime } from './orders/order-ui';
import { activityCountText, groupActivity } from './dashboard-model';
import { lastSorterBatch, readSorterProgress, sorterSourceName } from '../sorter-progress';
import { PlannerIcon } from './planner/PlannerIcon';
import { JOOM_BUCKET_META, PRIMARY_JOOM_BUCKETS } from '@shared/joom-listing';
import {
  PRODUCT_ACTION_LISTS_CHANGED,
  readProductActionLists,
  type ProductActionLists,
  type ProductActionListsChangedDetail,
} from '../product-action-lists';

export function DashboardPage() {
  const { joom } = useOutletContext<{ joom: JoomStatus | null }>();
  const actionListScope = joom?.shopId ?? 'default';
  const batchId = lastSorterBatch(actionListScope);
  const progress = readSorterProgress(actionListScope, batchId);
  const [data, setData] = useState<DashboardStats | null>(null);
  const [actionLists, setActionLists] = useState<ProductActionLists>(readProductActionLists);
  const [error, setError] = useState('');
  const load = () => {
    setError('');
    return api.dashboard().then(setData).catch((e) => setError((e as Error).message));
  };
  useEffect(() => {
    load();
    const onListsChanged = (event: Event) => {
      const detail = (event as CustomEvent<ProductActionListsChangedDetail>).detail;
      if (!detail || detail.scope === actionListScope) setActionLists(detail?.lists ?? readProductActionLists(actionListScope));
    };
    window.addEventListener(PRODUCT_ACTION_LISTS_CHANGED, onListsChanged);
    return () => window.removeEventListener(PRODUCT_ACTION_LISTS_CHANGED, onListsChanged);
  }, [actionListScope]);
  useEffect(() => { setActionLists(readProductActionLists(actionListScope)); }, [actionListScope]);
  return <>
    <div className="dashboard-section-head"><h2>待处理</h2><Link to="/joom">浏览商品 →</Link></div>
    <div className="dashboard-action-lists">
      <Link className="dashboard-action-card" to="/joom?sort=1">
        <span className="dashboard-action-icon"><PlannerIcon name="collection" size={20}/></span>
        <span><strong>继续分拣</strong><small>{progress
          ? `${batchId ? '上次的采集批次' : '上次分拣'} · ${sorterSourceName(progress.source)}`
          : '按来源确认商品模板'}</small></span>
      </Link>
      <Link className="dashboard-action-card" to="/orders">
        <span className="dashboard-action-icon"><PlannerIcon name="download" size={20}/></span>
        <span><strong>订单导出</strong><small>同步店铺订单，下载 Excel</small></span>
      </Link>
      <Link className="dashboard-action-card publish" to="/joom/publish-list">
        <span className="dashboard-action-icon"><PlannerIcon name="upload" size={20}/></span>
        <span><strong>发布清单</strong><small>发布前集中检查商品内容</small></span>
        <b>{actionLists.publish.length}</b>
      </Link>
      <Link className="dashboard-action-card remove" to="/joom/delete-list">
        <span className="dashboard-action-icon"><PlannerIcon name="trash" size={20}/></span>
        <span><strong>删除清单</strong><small>集中复核，避免误删商品</small></span>
        <b>{actionLists.remove.length}</b>
      </Link>
    </div>
    <div className="dashboard-toolbar"><span>数据概览</span><button className="ghost" onClick={load}>刷新数据</button></div>
    {error ? <div className="error" role="alert">{error}</div> : data ? <DashboardOverview data={data} /> : <p className="muted">加载看板…</p>}
  </>;
}

function DashboardOverview({ data }: { data: DashboardStats }) {
  const unpublished = data.total - (data.byStatus.published ?? 0) - (data.byStatus.discarded ?? 0);
  return <>
    <div className="metric-grid dashboard-metrics">
      <Metric label="商品总数" value={data.total} tone="blue" to="/joom" />
      <Metric label="待发布商品" value={unpublished} tone="orange" to="/joom?status=unpublished" />
      <Metric label="店铺活性" value={data.byListing?.active ?? 0} tone="green" to="/joom?listing=active" />
      <Metric label="需要处理" value={data.byListing?.error ?? 0} tone="red" to="/joom?listing=error" />
    </div>
    <div className="dashboard-home-grid">
      <section className="section dashboard-compact-section">
        <div className="section-head"><h3>Joom 店铺状态</h3><Link to="/joom">查看商品 →</Link></div>
        <div className="dashboard-status-list">
          {PRIMARY_JOOM_BUCKETS.map((bucket) => (
            <Link key={bucket} to={`/joom?listing=${bucket}`} title={JOOM_BUCKET_META[bucket].hint}>
              {/* 分桶 id 里有 error，直接当类名会套上全局 .error 提示框样式，所以加前缀 */}
              <span className={`dashboard-status-dot bucket-${bucket}`} />
              <span>{JOOM_BUCKET_META[bucket].label}</span>
              <strong>{data.byListing?.[bucket] ?? 0}</strong>
            </Link>
          ))}
        </div>
        <p className="dashboard-sync-note">
          {data.joomStatus.lastSyncedAt
            ? `按 ${data.joomStatus.shops.filter((shop) => shop.lastSyncedAt).length} 个已同步店铺的刊登统计 · 共 ${data.joomStatus.total} 条${data.joomStatus.unmatchedRemote ? ` · ${data.joomStatus.unmatchedRemote} 条未关联本地记录` : ''}`
            : '尚无店铺状态快照，请先同步各店铺'}
        </p>
        {data.unsyncedPublished > 0 && <Link className="dashboard-sync-note" to="/joom?listing=unsynced">还有 {data.unsyncedPublished} 个商品未同步店铺状态 →</Link>}
      </section>
      <section className="section dashboard-compact-section">
        <div className="section-head"><h3>最近操作</h3></div>
        <RecentActivity entries={data.recentActivity} />
      </section>
    </div>
  </>;
}

function RecentActivity({ entries }: { entries: AuditLogEntry[] }) {
  if (!entries.length) return <div className="empty-state">还没有操作记录。</div>;
  return <div className="activity-list dashboard-activity-list">
    {groupActivity(entries).slice(0, 5).map((group) => {
      const { entry, count, earliest } = group;
      const icon = entry.action.includes('sync') ? '↻' : entry.action.includes('publish') ? '↑' : '✦';
      const range = count > 1 ? `${formatChinaDateTime(earliest)} – ${formatChinaDateTime(entry.createdAt)}` : formatChinaDateTime(entry.createdAt);
      const meta = [relativeTime(entry.createdAt), activityCountText(group)].filter(Boolean).join(' · ');
      const body = <>
        <span className="activity-icon">{icon}</span>
        <span>
          <strong>{entry.summary}</strong>
          <small title={range}>{meta}</small>
        </span>
      </>;
      // 单条且关联商品时可直接打开；合并后的多条记录不跳转，避免只打开其中一件造成误解。
      return entry.productId && count === 1
        ? <Link className="activity-item" key={entry.id} to={`/products/${entry.productId}`}>{body}</Link>
        : <div className="activity-item" key={entry.id}>{body}</div>;
    })}
  </div>;
}

function Metric({ label, value, suffix, tone, to }: { label: string; value: number; suffix?: string; tone: string; to?: string }) {
  const body = <><span>{label}</span><strong>{value}<small>{suffix}</small></strong></>;
  if (to) return <Link className={`metric-card ${tone}`} to={to}>{body}</Link>;
  return <div className={`metric-card ${tone}`}>{body}</div>;
}
