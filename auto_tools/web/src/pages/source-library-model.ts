import type { ProductIndexItem } from '@shared/product-catalog';
import type { ProductGroupId, ProductMaterial } from '@shared/types';
import { PRODUCT_GROUPS, PRODUCT_MATERIALS } from '@shared/product-grouping';

export const LIBRARY_PAGE_SIZE = 30;

export interface LibraryFilters {
  query: string;
  source: string | 'all';
  group: ProductGroupId | 'all';
  material: ProductMaterial | 'all';
  page: number;
}

/**
 * 筛选条件和页码放在地址栏里：从商品编辑器返回、刷新页面后仍停在原来的筛选和页码。
 * 地址里不认识的分组或材质按「全部」处理，页码至少为 1。
 */
export function readLibraryFilters(params: URLSearchParams): LibraryFilters {
  const group = params.get('group') ?? '';
  const material = params.get('material') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    query: params.get('q') ?? '',
    source: params.get('source') || 'all',
    group: PRODUCT_GROUPS.some((item) => item.id === group) ? group as ProductGroupId : 'all',
    material: PRODUCT_MATERIALS.some((item) => item.id === material) ? material as ProductMaterial : 'all',
    page: Number.isFinite(page) && page > 1 ? page : 1,
  };
}

/** 返回修改后的地址参数；空值和「全部」从地址里去掉。改筛选条件时回到第 1 页。 */
export function writeLibraryFilters(current: URLSearchParams, patch: Partial<Record<'q' | 'source' | 'group' | 'material' | 'page', string>>): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(patch)) {
    if (!value || value === 'all' || (key === 'page' && value === '1')) next.delete(key);
    else next.set(key, value);
  }
  if (!('page' in patch)) next.delete('page');
  return next;
}

function matchesQuery(item: ProductIndexItem, keyword: string) {
  return [item.collected.title, item.collected.sourceProductId, item.collected.store?.name ?? '']
    .join(' ').toLowerCase().includes(keyword);
}

/** 按来源 → 分组 → 材质 → 关键词依次筛选；参数为「全部」时不限制。 */
export function filterLibrary(items: ProductIndexItem[], filters: Omit<LibraryFilters, 'page'>): ProductIndexItem[] {
  const keyword = filters.query.trim().toLowerCase();
  return items.filter((item) => (filters.source === 'all' || item.collected.source === filters.source)
    && (filters.group === 'all' || item.grouping.groupId === filters.group)
    && (filters.material === 'all' || item.grouping.material === filters.material)
    && (!keyword || matchesQuery(item, keyword)));
}

/** 各个取值出现的次数，按数量从多到少排列。 */
export function countBy<T extends string>(items: ProductIndexItem[], key: (item: ProductIndexItem) => T): Array<[T, number]> {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

export function pageCount(total: number, pageSize = LIBRARY_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** 跳页输入框的值转成有效页码；无法识别时返回 undefined，保持当前页。 */
export function parsePageInput(value: string, total: number): number | undefined {
  const page = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(page)) return undefined;
  return Math.min(Math.max(page, 1), total);
}
