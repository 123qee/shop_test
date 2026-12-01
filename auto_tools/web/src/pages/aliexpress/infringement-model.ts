import { normalizeLibraryText, type InfringementBrand, type InfringementCase, type LibraryBrandMatch } from '@shared/aliexpress-library';

// 侵权管理页面的筛选、统计和表单校验。只放纯函数，服务端测试可直接引入。

export const BASIS_LABEL: Record<InfringementBrand['basis'], string> = {
  platform_notice: '平台通知写明',
  image_review: '按图片识别',
  inferred: '推断待确认',
  manual: '人工录入',
};
export const CASE_STATUS_LABEL: Record<InfringementCase['status'], string> = { active: '生效中', revoked: '已撤销', unknown: '状态待确认' };
export const CASE_STATUS_TONE: Record<InfringementCase['status'], string> = { active: 'bad', revoked: 'muted', unknown: 'warn' };
export const BRAND_STATUS_LABEL: Record<InfringementBrand['status'], string> = { blocked: '禁用', review: '待确认' };
export const BRAND_STATUS_HINT: Record<InfringementBrand['status'], string> = {
  blocked: '命中后阻止创建',
  review: '命中后暂停复核',
};

export type BrandStatusFilter = 'all' | InfringementBrand['status'];
export function parseBrandStatus(value: string | null | undefined): BrandStatusFilter {
  return value === 'blocked' || value === 'review' ? value : 'all';
}

export type BrandSort = 'recent' | 'cases' | 'name';
export const BRAND_SORTS: Array<{ key: BrandSort; label: string }> = [
  { key: 'recent', label: '最近更新' },
  { key: 'cases', label: '处罚最多' },
  { key: 'name', label: '按名称' },
];
export function parseBrandSort(value: string | null | undefined): BrandSort {
  return BRAND_SORTS.some(item => item.key === value) ? value as BrandSort : 'recent';
}

export interface BrandStats { total: number; active: number; products: number; lastAt?: string }
const EMPTY_STATS: BrandStats = { total: 0, active: 0, products: 0 };

/** 每个品牌的处罚统计：记录数、生效数、涉及商品数（同店同商品只算一次）、最近一次处罚日期。 */
export function brandStatsMap(cases: readonly InfringementCase[]): Map<string, BrandStats> {
  const products = new Map<string, Set<string>>();
  const result = new Map<string, BrandStats>();
  for (const item of cases) {
    const stats = result.get(item.brandId) ?? { ...EMPTY_STATS };
    stats.total++;
    if (item.status === 'active') stats.active++;
    if (!stats.lastAt || item.occurredAt > stats.lastAt) stats.lastAt = item.occurredAt;
    if (item.productId) {
      const set = products.get(item.brandId) ?? new Set<string>();
      set.add(`${item.shopId}:${item.productId}`);
      products.set(item.brandId, set);
      stats.products = set.size;
    }
    result.set(item.brandId, stats);
  }
  return result;
}
export const statsOf = (map: ReadonlyMap<string, BrandStats>, id: string): BrandStats => map.get(id) ?? EMPTY_STATS;

export interface RiskTotals { brands: number; blocked: number; review: number; cases: number; activeCases: number }
export function riskTotals(brands: readonly InfringementBrand[], cases: readonly InfringementCase[]): RiskTotals {
  return {
    brands: brands.length,
    blocked: brands.filter(brand => brand.status === 'blocked').length,
    review: brands.filter(brand => brand.status === 'review').length,
    cases: cases.length,
    activeCases: cases.filter(item => item.status === 'active').length,
  };
}

/** 搜索命中的位置：品牌本身（名称、别名、说明）或它名下的处罚记录。 */
export type BrandHit = { via: 'brand' } | { via: 'case'; record: InfringementCase };

/** 不区分大小写。品牌名、别名、说明之外，也查处罚记录的违规编号、商品 ID、店铺和原因，方便拿着平台通知反查品牌。 */
export function brandSearchHit(brand: InfringementBrand, brandCases: readonly InfringementCase[], query: string): BrandHit | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { via: 'brand' };
  if (`${brand.name} ${brand.aliases.join(' ')} ${brand.notes}`.toLocaleLowerCase().includes(needle)) return { via: 'brand' };
  const record = brandCases.find(item => `${item.caseId} ${item.productId} ${item.shopId} ${item.reason}`.toLocaleLowerCase().includes(needle));
  return record ? { via: 'case', record } : null;
}

export interface BrandRow { brand: InfringementBrand; stats: BrandStats; hit: BrandHit }

export function filterBrands(
  brands: readonly InfringementBrand[],
  cases: readonly InfringementCase[],
  options: { query: string; status: BrandStatusFilter; sort: BrandSort },
): BrandRow[] {
  const stats = brandStatsMap(cases);
  const byBrand = new Map<string, InfringementCase[]>();
  for (const item of cases) byBrand.set(item.brandId, [...(byBrand.get(item.brandId) ?? []), item]);
  const rows: BrandRow[] = [];
  for (const brand of brands) {
    if (options.status !== 'all' && brand.status !== options.status) continue;
    const hit = brandSearchHit(brand, byBrand.get(brand.id) ?? [], options.query);
    if (hit) rows.push({ brand, stats: statsOf(stats, brand.id), hit });
  }
  const compare: Record<BrandSort, (a: BrandRow, b: BrandRow) => number> = {
    recent: (a, b) => b.brand.updatedAt.localeCompare(a.brand.updatedAt),
    cases: (a, b) => b.stats.active - a.stats.active || b.stats.total - a.stats.total || a.brand.name.localeCompare(b.brand.name, 'zh-CN'),
    name: (a, b) => a.brand.name.localeCompare(b.brand.name, 'zh-CN'),
  };
  return rows.sort(compare[options.sort]);
}

/** 素材库里文字命中这个品牌的素材，列出命中的字段。 */
export function materialsHittingBrand<T extends { id: string; name: string; risk: { matches: LibraryBrandMatch[] } }>(
  materials: readonly T[],
  brandId: string,
): Array<{ material: T; matches: LibraryBrandMatch[] }> {
  return materials
    .map(material => ({ material, matches: material.risk.matches.filter(match => match.brandId === brandId) }))
    .filter(item => item.matches.length > 0);
}

/** 命中提示里的「品牌（命中词）」；命中词就是品牌名本身（只差大小写或符号，如 AC/DC 与 ac dc）时只写一次。 */
export function brandMatchText(match: Pick<LibraryBrandMatch, 'name' | 'term'>): string {
  return normalizeLibraryText(match.term) === normalizeLibraryText(match.name) ? match.name : `${match.name}（${match.term}）`;
}

/** 别名输入：按换行或中英文逗号分开，去掉空白和重复。 */
export function parseAliases(text: string): string[] {
  return [...new Set(text.split(/\n|,|，/).map(item => item.trim()).filter(Boolean))];
}

/** 与服务端一致：名称归一化后相同即视为同一个品牌。 */
export function duplicateBrand(name: string, brands: readonly InfringementBrand[], exceptId?: string): InfringementBrand | undefined {
  const key = normalizeLibraryText(name);
  if (!key) return undefined;
  return brands.find(brand => brand.id !== exceptId && normalizeLibraryText(brand.name) === key);
}

/** 同一店铺的违规编号不能重复。 */
export function duplicateCase(cases: readonly InfringementCase[], shopId: string, caseId: string, exceptId?: string): InfringementCase | undefined {
  const shop = shopId.trim();
  const id = caseId.trim();
  if (!shop || !id) return undefined;
  return cases.find(item => item.id !== exceptId && item.shopId === shop && item.caseId === id);
}

/** 录入处罚时可选的店铺：按出现次数从多到少。 */
export function knownShops(cases: readonly InfringementCase[]): string[] {
  const counts = new Map<string, number>();
  for (const item of cases) if (item.shopId.trim()) counts.set(item.shopId, (counts.get(item.shopId) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).map(([shop]) => shop);
}
