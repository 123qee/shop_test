import type { OrderPreviewBucket, OrderPreviewLine } from '@shared/orders';

// 导出预览的筛选与待办统计。只放纯函数，服务端测试可直接引入。

export interface OrderItem {
  line: OrderPreviewLine;
  bucket: OrderPreviewBucket;
}

export type ExportFilter = 'all' | 'new' | 'exported';
/** 材质筛选里的特殊项：已勾选、材质是聚酯，但还没选平板 / 针眼的行。 */
export const NEED_TYPE_FILTER = '__need-type';

/** 这一行能否参与本次导出（不看是否被手动取消勾选）。 */
export function isExportable(item: OrderItem, onlyNew: boolean): boolean {
  return !item.bucket.excluded && (!onlyNew || !item.line.exportedAt);
}

/** 已勾选的聚酯商品必须选平板或针眼，否则不能导出。 */
export function needsPolyesterType(item: OrderItem, onlyNew: boolean, excluded: ReadonlySet<string>): boolean {
  return isExportable(item, onlyNew) && !excluded.has(item.line.uid) && item.line.material === 'polyester' && !item.line.polyesterType;
}

/** 材质待确认（或方案没启用这种材质），确认后才能导出；已导出并且本次跳过的行不算。 */
export function needsMaterial(item: OrderItem, onlyNew: boolean): boolean {
  return item.bucket.excluded && (!onlyNew || !item.line.exportedAt);
}

export function matchesExportFilter(line: Pick<OrderPreviewLine, 'exportedAt'>, filter: ExportFilter): boolean {
  return filter === 'all' || (filter === 'exported' ? Boolean(line.exportedAt) : !line.exportedAt);
}

export function matchesMaterialFilter(item: OrderItem, filter: string, onlyNew: boolean, excluded: ReadonlySet<string>): boolean {
  if (filter === 'all') return true;
  if (filter === NEED_TYPE_FILTER) return needsPolyesterType(item, onlyNew, excluded);
  return item.bucket.key === filter;
}

/** 跳过已导出订单时默认只看还没导出的行，已导出的行不再挤在列表前面。 */
export function defaultExportFilter(onlyNew: boolean): ExportFilter {
  return onlyNew ? 'new' : 'all';
}

export interface PreviewFacets {
  /** 当前导出状态筛选下，每种材质的行数（包括 0 行的材质）。 */
  materials: Array<{ key: string; label: string; count: number; pending: number }>;
  /** 当前导出状态筛选下的全部行数。 */
  all: number;
  /** 当前导出状态筛选下，缺聚酯类型的行数。 */
  needType: number;
  /** 当前材质筛选下，各导出状态的行数。 */
  exportCounts: Record<ExportFilter, number>;
}

/** 筛选标签上的数字：材质标签按导出状态筛选计数，导出状态选项按材质筛选计数，两边互相对得上。 */
export function previewFacets(
  items: readonly OrderItem[],
  buckets: readonly OrderPreviewBucket[],
  state: { materialFilter: string; exportFilter: ExportFilter; onlyNew: boolean; excluded: ReadonlySet<string> },
): PreviewFacets {
  const { materialFilter, exportFilter, onlyNew, excluded } = state;
  const byExport = items.filter((item) => matchesExportFilter(item.line, exportFilter));
  const byMaterial = items.filter((item) => matchesMaterialFilter(item, materialFilter, onlyNew, excluded));
  return {
    materials: buckets.map((bucket) => {
      const rows = byExport.filter((item) => item.bucket.key === bucket.key);
      return { key: bucket.key, label: bucket.label, count: rows.length, pending: rows.filter((item) => needsMaterial(item, onlyNew)).length };
    }),
    all: byExport.length,
    needType: byExport.filter((item) => needsPolyesterType(item, onlyNew, excluded)).length,
    exportCounts: {
      all: byMaterial.length,
      new: byMaterial.filter((item) => !item.line.exportedAt).length,
      exported: byMaterial.filter((item) => Boolean(item.line.exportedAt)).length,
    },
  };
}

/** 商品标题悬停提示：标题之外附上 SKU 和变体，方便核对材质。 */
export function lineTooltip(line: Pick<OrderPreviewLine, 'title' | 'productSku' | 'variantSku' | 'isGift'>): string {
  return [
    `${line.title || '未命名商品'}${line.isGift ? '（赠品）' : ''}`,
    line.productSku ? `SKU：${line.productSku}` : '',
    line.variantSku ? `变体：${line.variantSku}` : '',
  ].filter(Boolean).join('\n');
}
