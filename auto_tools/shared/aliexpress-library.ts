import type { AliExpressAutoFillConfig } from './aliexpress-auto-fill.js';

/** 全球交易助手新建商品当前使用 1–6 张主图；素材库可以多存一些图片供整理。 */
export const LIBRARY_CREATE_MAX_IMAGES = 6;
/** 每款素材最多保存的图片数。 */
export const LIBRARY_MAX_IMAGES = 20;

/** 独立于采集母库及 Joom 的全球交易助手商品素材。 */
export interface LibraryMaterial {
  id: string;
  name: string;
  title: string;
  description: string;
  images: string[];
  demo: boolean;
  imageReview: 'pending' | 'approved';
  reviewedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface InfringementBrand {
  id: string;
  name: string;
  aliases: string[];
  status: 'blocked' | 'review';
  basis: 'platform_notice' | 'image_review' | 'inferred' | 'manual';
  notes: string;
  referenceImages: string[];
  createdAt: string;
  updatedAt: string;
}
export interface InfringementCase {
  id: string;
  brandId: string;
  shopId: string;
  caseId: string;
  productId: string;
  occurredAt: string;
  status: 'active' | 'revoked' | 'unknown';
  reason: string;
  evidence: string;
  createdAt: string;
}
export interface LibraryBrandMatch { brandId: string; name: string; term: string; field: string; status: 'blocked' | 'review' }
/** 创建前各项条件的结果，供页面提示下一步；reasons 仍保留完整说明。 */
export interface LibraryRiskChecks {
  /** 已从知识库导入历史品牌，文字检查才有依据。 */
  brandsInitialized: boolean;
  hasImages: boolean;
  /** 全部图片都已保存在本机素材库，且文件存在。 */
  imagesStored: boolean;
  /** 标题和描述都已填写。 */
  hasText: boolean;
  /** 当前版本已完成人工核查。 */
  reviewed: boolean;
}
export interface LibraryRisk {
  state: 'blocked' | 'review_required' | 'ready';
  matches: LibraryBrandMatch[];
  reasons: string[];
  checks: LibraryRiskChecks;
}
export type LibraryJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'uncertain';
export interface LibraryCreateJob {
  id: string;
  materialId: string;
  materialVersion: number;
  material: LibraryMaterial;
  config: AliExpressAutoFillConfig;
  status: LibraryJobStatus;
  step: string;
  error: string | null;
  editorUrl: string | null;
  remoteId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface AliExpressLibrary {
  materials: (LibraryMaterial & { risk: LibraryRisk })[];
  brands: InfringementBrand[];
  cases: InfringementCase[];
  jobs: LibraryCreateJob[];
  /** 已完成历史品牌导入；未导入时不能创建商品。 */
  brandsInitialized: boolean;
}
export const LIBRARY_BRIDGE_CHANNEL = 'AUTO_TOOLS_LIBRARY_V1';

const HTML_ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' };

/**
 * 品牌文字检查前的归一化：去掉 HTML 标签、解码实体、统一全半角和大小写，非字母数字都视为分隔。
 * 服务端创建前检查和页面实时提示使用同一套规则。
 */
export function normalizeLibraryText(value: string): string {
  const text = value.replace(/<(?:br|\/(?:p|div|li|h\d))\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '');
  const decoded = text.replace(/&#(x[0-9a-f]+|\d+);?/gi, (match, code: string) => {
    const point = code[0].toLowerCase() === 'x' ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  }).replace(/&(?:nbsp|amp|quot|apos|lt|gt);/gi, entity => HTML_ENTITIES[entity.toLowerCase()] ?? entity);
  return decoded.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** 两个参数都是归一化后的文字。纯 ASCII 的词按完整词匹配，其他文字按包含匹配。 */
export function normalizedTermMatches(source: string, term: string): boolean {
  if (!term) return false;
  if (/^[\x00-\x7f]+$/.test(term)) return (` ${source} `).includes(` ${term} `);
  return source.includes(term);
}

/** English terms use word boundaries; punctuation variants (AC/DC, AC DC) share a normalized form. */
export function libraryTermMatches(text: string, term: string): boolean {
  return normalizedTermMatches(normalizeLibraryText(text), normalizeLibraryText(term));
}

/** 逐个品牌、逐个字段查找；每个字段只记录该品牌第一个命中的名称或别名。 */
export function findLibraryBrandMatches(
  fields: Record<string, string>,
  brands: Pick<InfringementBrand, 'id' | 'name' | 'aliases' | 'status'>[],
): LibraryBrandMatch[] {
  const sources = Object.entries(fields).map(([field, value]) => [field, normalizeLibraryText(value)] as const);
  const matches: LibraryBrandMatch[] = [];
  for (const brand of brands) {
    const terms = [brand.name, ...brand.aliases].map(term => [term, normalizeLibraryText(term)] as const);
    for (const [field, source] of sources) {
      const hit = terms.find(([, term]) => normalizedTermMatches(source, term));
      if (hit) matches.push({ brandId: brand.id, name: brand.name, term: hit[0], field, status: brand.status });
    }
  }
  return matches;
}
