/**
 * 商品列表（商品浏览 / 发布清单 / 删除清单）的纯逻辑：筛选参数、筛选标签、分页和本地偏好。
 * 不依赖 React，服务端测试可直接引入。
 */
import type { ProductQualityScore } from '@shared/types';
import type { ProductListCard } from '@shared/product-catalog';
import { classifyJoomListing, JOOM_BUCKET_META, PRIMARY_JOOM_BUCKETS, type JoomListingBucket } from '@shared/joom-listing';
import { QUALITY_GRADE_META } from '@shared/quality';
import { JOOM_REVIEW_REASON_META, type JoomReviewReasonKey } from '@shared/joom-review';
import { groupLabel, materialLabel } from '@shared/product-grouping';
import type { GroupFilters } from '../ProductGroupingPanel';

export type PublishFilter = 'all' | 'unpublished' | 'published' | 'discarded' | 'nonEnglish' | 'failed' | 'recent';
export type ListingFilter = 'all' | JoomListingBucket | 'unsynced';
export type QualityFilter = 'all' | ProductQualityScore['grade'] | 'weak';
export type ReviewReasonFilter = 'all' | JoomReviewReasonKey;

export const QUALITY_GRADES: ProductQualityScore['grade'][] = ['excellent', 'good', 'attention', 'risk'];
export const REVIEW_REASON_KEYS: JoomReviewReasonKey[] = [
  'categoryPermission',
  'category',
  'content',
  'image',
  'intellectualProperty',
  'restrictedProduct',
  'variant',
  'priceOrShipping',
  'compliance',
  'duplicate',
  'unknown',
];

export const PUBLISH_FILTER_LABEL: Record<Exclude<PublishFilter, 'all'>, string> = {
  unpublished: '未发布',
  recent: '刚编辑',
  failed: '发布失败',
  published: '已发布',
  discarded: '废弃箱',
  nonEnglish: '含非英文',
};

export function parseListingParam(value: string | null): ListingFilter {
  if (value === 'unsynced' || value === 'pending' || value === 'offline') return value;
  if (value && PRIMARY_JOOM_BUCKETS.includes(value as JoomListingBucket)) return value as JoomListingBucket;
  return 'all';
}

export function parsePublishFilter(value: string | null): PublishFilter {
  if (value && Object.hasOwn(PUBLISH_FILTER_LABEL, value)) return value as PublishFilter;
  return 'all';
}

export function parseQualityFilter(value: string | null): QualityFilter {
  if (value === 'weak' || (value && QUALITY_GRADES.includes(value as ProductQualityScore['grade']))) {
    return value as QualityFilter;
  }
  return 'all';
}

export function parseReviewReasonFilter(value: string | null): ReviewReasonFilter {
  if (value && REVIEW_REASON_KEYS.includes(value as JoomReviewReasonKey)) return value as JoomReviewReasonKey;
  return 'all';
}

export function qualityFilterLabel(value: Exclude<QualityFilter, 'all'>): string {
  return value === 'weak' ? '待完善' : QUALITY_GRADE_META[value].label;
}

export function listingFilterLabel(value: Exclude<ListingFilter, 'all'>): string {
  return value === 'unsynced' ? '未同步' : JOOM_BUCKET_META[value].label;
}

export type FilterChipKey = 'search' | 'status' | 'listing' | 'quality' | 'reason' | 'group' | 'material' | 'template';
export interface FilterChip { key: FilterChipKey; label: string }
export interface ListFilterState {
  search: string;
  publish: PublishFilter;
  listing: ListingFilter;
  quality: QualityFilter;
  reason: ReviewReasonFilter;
  grouping: GroupFilters;
}

/** 当前生效的全部筛选条件，按页面上从左到右的顺序列出，方便逐个取消。 */
export function activeFilterChips(state: ListFilterState): FilterChip[] {
  const chips: FilterChip[] = [];
  const search = state.search.trim();
  if (search) chips.push({ key: 'search', label: `搜索“${search}”` });
  if (state.publish !== 'all') chips.push({ key: 'status', label: `状态：${PUBLISH_FILTER_LABEL[state.publish]}` });
  if (state.listing !== 'all') chips.push({ key: 'listing', label: `店铺状态：${listingFilterLabel(state.listing)}` });
  if (state.quality !== 'all') chips.push({ key: 'quality', label: `质量：${qualityFilterLabel(state.quality)}` });
  if (state.reason !== 'all') chips.push({ key: 'reason', label: `审核原因：${JOOM_REVIEW_REASON_META[state.reason].label}` });
  if (state.grouping.group !== 'all') chips.push({ key: 'group', label: `分组：${groupLabel(state.grouping.group)}` });
  if (state.grouping.material !== 'all') chips.push({ key: 'material', label: `材质：${materialLabel(state.grouping.material)}` });
  if (state.grouping.template !== 'all') {
    chips.push({ key: 'template', label: state.grouping.template === 'pending' ? '待确认预设' : '已确认预设' });
  }
  return chips;
}

export function groupFilterCount(filters: GroupFilters): number {
  return [filters.group, filters.material, filters.template].filter((value) => value !== 'all').length;
}

/** 页码按钮：始终显示首末页和当前页附近的页码，中间用省略号；只隔一页时直接显示该页。 */
export function pageWindow(current: number, total: number, radius = 1): Array<number | 'gap'> {
  const last = Math.max(1, Math.floor(total));
  const page = Math.min(last, Math.max(1, Math.floor(current)));
  const wanted = new Set<number>([1, last]);
  for (let n = page - radius; n <= page + radius; n += 1) {
    if (n >= 1 && n <= last) wanted.add(n);
  }
  const sorted = [...wanted].sort((a, b) => a - b);
  const result: Array<number | 'gap'> = [];
  sorted.forEach((n, index) => {
    const previous = sorted[index - 1];
    if (previous !== undefined && n - previous === 2) result.push(previous + 1);
    else if (previous !== undefined && n - previous > 2) result.push('gap');
    result.push(n);
  });
  return result;
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString('en-US') : '0';
}

/** 同步时间显示成「刚刚 / N 分钟前 / N 小时前」，超过一天显示具体时间。 */
export function formatSyncTime(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return iso;
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Date(iso).toLocaleString();
}

/** 卡片上的短时间：一天内显示「N 分钟 / 小时前」，一年内显示「N 天前」，更早显示日期。完整时间放在悬停提示里。 */
export function formatAge(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 365) return `${days} 天前`;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const LISTING_TONE: Record<JoomListingBucket, string> = {
  active: 'ok',
  oos: 'warn',
  error: 'bad',
  optimize: 'violet',
  pending: 'info',
  offline: 'muted',
};

type ListingSource = Pick<ProductListCard, 'listings' | 'joomProductId' | 'status' | 'joomState' | 'joomInventory' | 'joomHasActiveVersion'>;

/** 当前店铺的刊登状态；没有分店铺记录的旧数据按商品上的 Joom 状态判断。 */
export function productBucketForShop(product: ListingSource, shopId?: string): JoomListingBucket | undefined {
  if (shopId && product.listings.length) return product.listings.find((entry) => entry.shopId === shopId)?.bucket;
  return classifyJoomListing(product);
}

export interface ListingBadgeInfo { label: string; tone: string; title: string }

/**
 * 卡片上的店铺状态标签，按当前店铺显示。
 * 只在其他店铺有刊登时标「本店未刊登」，悬停可看其他店铺的状态，避免误以为是「未同步」。
 */
export function listingBadge(product: ListingSource, shopId?: string, shopNames?: ReadonlyMap<string, string>): ListingBadgeInfo | null {
  const bucket = productBucketForShop(product, shopId);
  if (bucket) {
    const meta = JOOM_BUCKET_META[bucket];
    return { label: meta.label, tone: LISTING_TONE[bucket], title: `Joom 店铺状态：${meta.label}（${meta.hint}）` };
  }
  if (shopId && product.listings.length && !product.listings.some((entry) => entry.shopId === shopId)) {
    const detail = product.listings
      .map((entry) => `${shopNames?.get(entry.shopId) ?? entry.shopId}：${entry.bucket ? JOOM_BUCKET_META[entry.bucket].label : '状态未知'}`)
      .join('；');
    return { label: '本店未刊登', tone: 'muted', title: `当前店铺没有这件商品的刊登。其他店铺：${detail}` };
  }
  if (product.joomProductId || product.status === 'published') {
    return { label: '未同步', tone: 'muted', title: '本地显示已发布，但店铺状态快照里还没有这件商品' };
  }
  return null;
}

export const PAGE_SIZES = [12, 24, 48, 96, 200];
export const DEFAULT_PAGE_SIZE = 24;
const PAGE_SIZE_KEY = 'auto_tools.listPageSize';
const TOOLS_OPEN_KEY = 'auto_tools.joomToolsOpen';

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

function defaultStorage(): (ReadableStorage & WritableStorage) | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readStoredPageSize(storage: ReadableStorage | undefined = defaultStorage()): number {
  try {
    const value = Number(storage?.getItem(PAGE_SIZE_KEY));
    return PAGE_SIZES.includes(value) ? value : DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

export function storePageSize(size: number, storage: WritableStorage | undefined = defaultStorage()) {
  try {
    storage?.setItem(PAGE_SIZE_KEY, String(size));
  } catch {
    /* 本地存储不可用时只在本次页面生效 */
  }
}

export function readToolsOpen(storage: ReadableStorage | undefined = defaultStorage()): boolean {
  try {
    return storage?.getItem(TOOLS_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function storeToolsOpen(open: boolean, storage: WritableStorage | undefined = defaultStorage()) {
  try {
    storage?.setItem(TOOLS_OPEN_KEY, open ? '1' : '0');
  } catch {
    /* 本地存储不可用时只在本次页面生效 */
  }
}

/** 按 / 聚焦搜索框：规则与其他列表页一致，实现放在 search-shortcut。 */
export { shouldFocusSearch } from '../../search-shortcut';
