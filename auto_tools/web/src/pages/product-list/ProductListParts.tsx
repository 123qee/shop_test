import { useState, type MouseEvent } from 'react';
import type { JoomIssueDetail, JoomShopStatusSummary, JoomShopSyncResult } from '@shared/types';
import { JOOM_BUCKET_META, PRIMARY_JOOM_BUCKETS } from '@shared/joom-listing';
import { summarizeJoomIssues } from '@shared/joom-review';
import { fallbackToAllegroOriginal } from '../../image-utils';
import { PlannerIcon } from '../planner/PlannerIcon';
import {
  formatAge,
  formatCount,
  formatSyncTime,
  pageWindow,
  type FilterChip,
  type FilterChipKey,
  type ListingFilter,
} from './product-list-model';

/** 商品图：打不开时先换 Allegro 原图，仍然打不开就显示占位文字，不露出浏览器的破图标。 */
export function ProductImage({ src, className, fallbackClassName, failedText = '图片加载失败', onPreview }: {
  src?: string;
  className?: string;
  fallbackClassName: string;
  failedText?: string;
  /** 列表视图悬停看大图；移出时传 null。 */
  onPreview?: (event: MouseEvent<HTMLImageElement> | null) => void;
}) {
  const [failedSrc, setFailedSrc] = useState('');
  if (!src || failedSrc === src) {
    return <span className={fallbackClassName} title={src ? `图片地址打不开：${src}` : undefined}>{src ? failedText : '无图'}</span>;
  }
  return (
    <img
      className={className}
      src={src}
      alt=""
      loading="lazy"
      onError={(event) => {
        const image = event.currentTarget;
        const before = image.src;
        fallbackToAllegroOriginal(image);
        if (image.src === before) setFailedSrc(src);
      }}
      onMouseEnter={onPreview}
      onMouseMove={onPreview}
      onMouseLeave={onPreview ? () => onPreview(null) : undefined}
    />
  );
}

/** 已生效的筛选条件，逐个可取消。 */
export function FilterChips({ chips, onRemove, onClear }: {
  chips: FilterChip[];
  onRemove: (key: FilterChipKey) => void;
  onClear: () => void;
}) {
  if (!chips.length) return null;
  return (
    <div className="plx-chips" role="group" aria-label="已生效的筛选条件">
      <span className="plx-chips-label">已筛选</span>
      {chips.map((chip) => (
        <span key={chip.key} className="plx-chip">
          <span>{chip.label}</span>
          <button type="button" aria-label={`取消筛选：${chip.label}`} title="取消这个筛选" onClick={() => onRemove(chip.key)}>
            <PlannerIcon name="close" size={11} />
          </button>
        </span>
      ))}
      {chips.length > 1 && <button type="button" className="plx-link" onClick={onClear}>清除全部</button>}
    </div>
  );
}

const MINOR_BUCKETS: Array<{ key: Exclude<ListingFilter, 'all'>; label: string; hint: string }> = [
  { key: 'pending', label: JOOM_BUCKET_META.pending.label, hint: JOOM_BUCKET_META.pending.hint },
  { key: 'offline', label: JOOM_BUCKET_META.offline.label, hint: JOOM_BUCKET_META.offline.hint },
  { key: 'unsynced', label: '未同步', hint: '本地记录显示已发布，但店铺快照里没有对应刊登' },
];

/** Joom 店铺状态：一行可点的状态按钮（再点一次取消），右侧是同步时间和同步按钮。 */
export function StatusStrip({ counts, active, locked, summary, lastSync, syncing, syncDisabled, onPick, onSync }: {
  counts: Record<string, number>;
  active: ListingFilter;
  locked: boolean;
  summary: JoomShopStatusSummary | null;
  lastSync: JoomShopSyncResult | null;
  syncing: boolean;
  syncDisabled: boolean;
  onPick: (value: Exclude<ListingFilter, 'all'>) => void;
  onSync: () => void;
}) {
  const lastSyncedAt = summary?.lastSyncedAt;
  const lockedHint = '请先退出 ID 检索';
  const minor = MINOR_BUCKETS.filter((item) => (counts[item.key] ?? 0) > 0 || active === item.key);
  const shops = summary?.shops ?? [];
  const unmatched = summary?.unmatchedRemote ?? 0;
  return (
    <section className={`plx-status${locked ? ' locked' : ''}`} aria-label="Joom 店铺状态">
      <div className="plx-status-main">
        <div className="plx-status-title">
          <strong>Joom 店铺状态</strong>
          <span>
            {formatCount(summary?.total ?? 0)} 个刊登 · {lastSyncedAt ? `上次同步 ${formatSyncTime(lastSyncedAt)}` : '尚未同步'}
          </span>
        </div>
        <div className="plx-status-buckets" role="group" aria-label="按 Joom 店铺状态筛选">
          {PRIMARY_JOOM_BUCKETS.map((bucket) => (
            <button
              key={bucket}
              type="button"
              className="plx-bucket"
              data-bucket={bucket}
              aria-pressed={!locked && active === bucket}
              title={locked ? lockedHint : `${JOOM_BUCKET_META[bucket].hint}${active === bucket ? '（再点一次取消）' : ''}`}
              onClick={() => onPick(bucket)}
            >
              <i aria-hidden="true" />
              <span>{JOOM_BUCKET_META[bucket].label}</span>
              <b>{formatCount(counts[bucket] ?? 0)}</b>
            </button>
          ))}
          {minor.length > 0 && <span className="plx-status-divider" aria-hidden="true" />}
          {minor.map((item) => (
            <button
              key={item.key}
              type="button"
              className="plx-bucket minor"
              data-bucket={item.key}
              aria-pressed={!locked && active === item.key}
              title={locked ? lockedHint : item.hint}
              onClick={() => onPick(item.key)}
            >
              <span>{item.label}</span>
              <b>{formatCount(counts[item.key] ?? 0)}</b>
            </button>
          ))}
          {(counts.unknown ?? 0) > 0 && <span className="plx-status-note" title="Joom 返回了无法归类的状态">未知 {formatCount(counts.unknown)}</span>}
        </div>
        <button
          type="button"
          className="ghost plx-status-sync"
          onClick={onSync}
          disabled={syncDisabled}
          title="同步所有已连接店铺，只更新状态快照，不改本地草稿"
        >
          <span className={syncing ? 'plx-spin' : undefined}><PlannerIcon name="repeat" size={14} /></span>
          {syncing ? '同步中…' : '同步状态'}
        </button>
      </div>
      {(shops.length > 0 || unmatched > 0 || lastSync) && (
        <div className="plx-status-foot">
          {shops.map((shop) => (
            <span
              key={shop.shopId}
              className="plx-shop"
              data-state={shop.lastError ? 'bad' : !shop.connected ? 'off' : 'ok'}
              title={shop.lastError || `${shop.shopName}：${shop.total} 个刊登`}
            >
              <i aria-hidden="true" />
              {shop.shopName}
              <b>{formatCount(shop.total)}</b>
              <small>{shop.lastError ? '同步失败' : !shop.connected ? '未连接' : shop.lastSyncedAt ? formatSyncTime(shop.lastSyncedAt) : '尚未同步'}</small>
            </span>
          ))}
          {unmatched > 0 && <span className="plx-status-note">另有 {formatCount(unmatched)} 个平台商品未关联本地记录</span>}
          {lastSync && (
            <span className="plx-status-note">
              本次同步匹配 {formatCount(lastSync.ok)} 个刊登
              {lastSync.failed ? ` · 失败 ${formatCount(lastSync.failed)} 个` : ''}
              {lastSync.usedFallback ? ' · 走逐条同步' : ''}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** 页码：上一页、首末页、当前页附近的页码、下一页。compact 只显示上一页 / 页码 / 下一页。 */
export function Pager({ page, total, onPage, compact = false }: {
  page: number;
  total: number;
  onPage: (page: number) => void;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="plx-minipager" role="group" aria-label="翻页">
        <button type="button" aria-label="上一页" title="上一页" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
        <span>{formatCount(page)} / {formatCount(total)}</span>
        <button type="button" aria-label="下一页" title="下一页" disabled={page >= total} onClick={() => onPage(page + 1)}>›</button>
      </div>
    );
  }
  return (
    <div className="plx-pages">
      <button type="button" className="plx-page-step" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹ 上一页</button>
      {pageWindow(page, total).map((item, index) => (item === 'gap' ? (
        <span key={`gap-${index}`} className="plx-page-gap" aria-hidden="true">…</span>
      ) : (
        <button
          key={item}
          type="button"
          className={item === page ? 'on' : ''}
          aria-current={item === page ? 'page' : undefined}
          aria-label={`第 ${item} 页`}
          onClick={() => onPage(item)}
        >
          {formatCount(item)}
        </button>
      )))}
      <button type="button" className="plx-page-step" disabled={page >= total} onClick={() => onPage(page + 1)}>下一页 ›</button>
    </div>
  );
}

/** 加载占位，保持和真实列表接近的高度，避免页面跳动。 */
export function ListSkeleton({ view, count }: { view: 'grid' | 'table'; count: number }) {
  if (view === 'table') {
    return (
      <div className="plx-skel-table" aria-busy="true">
        <span className="sr-only">正在加载商品…</span>
        {Array.from({ length: Math.min(count, 10) }, (_, index) => (
          <div key={index} className="plx-skel-row"><i /><span><i /><i /></span><i /></div>
        ))}
      </div>
    );
  }
  return (
    <div className="plx-grid" aria-busy="true">
      <span className="sr-only">正在加载商品…</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="plx-card plx-skel-card" aria-hidden="true">
          <div className="plx-skel-media" />
          <div className="plx-skel-lines"><i /><i /><i /></div>
        </div>
      ))}
    </div>
  );
}

/** 卡片里的 Joom 审核诊断：一行说明主要原因，建议和明细折叠起来。 */
export function ReviewDiagnostic({ tone, title, syncedAt, details, fallback, onRefresh, refreshDisabled }: {
  tone: 'error' | 'warn';
  title: string;
  syncedAt?: string;
  details?: JoomIssueDetail[];
  fallback?: string;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
}) {
  const groups = summarizeJoomIssues(details, fallback || 'Joom 已返回审核异常，但没有返回可识别的原因');
  const primary = groups[0];
  const total = groups.reduce((count, group) => count + group.items.length, 0);
  return (
    <div className="plx-diag" data-tone={tone}>
      <div className="plx-diag-head">
        <strong>{title}</strong>
        {syncedAt && <span title={`同步于 ${new Date(syncedAt).toLocaleString()}`}>{formatAge(syncedAt)}</span>}
      </div>
      {primary && (
        <div className="plx-diag-reason" title={primary.meta.advice}>
          {primary.meta.label}
          {groups.length > 1 && <span> 等 {groups.length} 类</span>}
        </div>
      )}
      {primary && (
        <details className="plx-diag-more">
          <summary>建议与明细（{total}）</summary>
          <p>{primary.meta.advice}</p>
          <ul>
            {groups.map((group) => (
              <li key={group.key}>
                <strong>{group.meta.label}</strong>
                <ul>
                  {group.items.map((detail, index) => (
                    <li key={`${detail.code ?? 'issue'}-${index}`}>
                      <span>{detail.message}</span>
                      {(detail.field || detail.variantSku || detail.code) && (
                        <small>
                          {[detail.field && `字段：${detail.field}`, detail.variantSku && `变体 SKU：${detail.variantSku}`, detail.code && `平台代码：${detail.code}`].filter(Boolean).join(' · ')}
                        </small>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
      {onRefresh && (
        <button type="button" className="plx-diag-refresh" onClick={onRefresh} disabled={refreshDisabled}>刷新原因</button>
      )}
    </div>
  );
}
