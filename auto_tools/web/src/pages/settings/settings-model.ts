/**
 * Joom 设置页（/settings）的纯逻辑：尺码解析、命名、改动检测、保存前校验。
 * 不依赖 React，server/tests/settings-model.test.ts 直接测试这里。
 */
import type {
  AiConfigPublic,
  AiTitleMaterial,
  CollectDefaults,
  PresetsConfig,
  PresetTemplate,
  ShopProfilePublic,
  ShopsConfigPublic,
} from '@shared/types';

export type SettingsTab = 'templates' | 'shops' | 'ai';

export function parseTab(value: string | null): SettingsTab | null {
  return value === 'templates' || value === 'shops' || value === 'ai' ? value : null;
}

/** 旧版单页设置的锚点（#settings-xxx）映射到新的标签页和分区，旧链接仍能打开对应位置。 */
const LEGACY_SECTIONS: Record<string, string> = {
  'settings-template': '',
  'settings-description': 'jset-sec-description',
  'settings-price': 'jset-sec-price',
  'settings-logistics': 'jset-sec-logistics',
  'settings-size': 'jset-sec-sizes',
  'settings-category': 'jset-sec-category',
  'settings-attributes': 'jset-sec-category',
  'settings-attribute-templates': 'jset-sec-category',
};

export function legacyHashTarget(hash: string): { tab: SettingsTab; section?: string } | null {
  const id = hash.replace(/^#/, '');
  if (id === 'settings-shop') return { tab: 'shops' };
  if (id === 'settings-ai' || id === 'settings-images') return { tab: 'ai' };
  if (id in LEGACY_SECTIONS) return { tab: 'templates', section: LEGACY_SECTIONS[id] || undefined };
  return null;
}

// ---- 尺码 ----

export const ADULT_SIZES = ['6XS', '5XS', '4XS', '3XS', '2XS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL'];
export const KIDS_SIZES = ['80', '90', '100', '110', '120', '130', '140', '150', '160', '170'];
const SIZE_SCALES = [ADULT_SIZES, KIDS_SIZES];

/** 与服务端 sizeKey 一致：比较尺码时忽略大小写和首尾空格。 */
export function sizeKey(size: string): string {
  return size.trim().toLowerCase();
}

/**
 * XXL → 2XL、xs → XS 这类常见写法统一成标准尺码；
 * 其他自定义尺码（如 One Size、3-4Y）保留原大小写，因为补齐的变体会直接使用这个写法。
 */
export function normalizePresetSize(value: string): string {
  const s = value.trim().replace(/\s+/g, ' ');
  const upper = s.toUpperCase();
  // X 的个数 = 长度 - 1：XXS → 2XS、XXXL → 3XL
  if (/^X{2,6}S$/.test(upper)) return `${upper.length - 1}XS`;
  if (/^X{2,6}L$/.test(upper)) return `${upper.length - 1}XL`;
  if (ADULT_SIZES.includes(upper)) return upper;
  return s;
}

function scalePosition(size: string): { scale: string[]; index: number } | null {
  for (const scale of SIZE_SCALES) {
    const index = scale.indexOf(size);
    if (index >= 0) return { scale, index };
  }
  return null;
}

/** 展开 2XS-3XL、100-160 这类范围；不是可识别的范围时返回 null。 */
export function expandSizeRange(from: string, to: string): string[] | null {
  for (const scale of SIZE_SCALES) {
    const start = scale.indexOf(from);
    const end = scale.indexOf(to);
    if (start >= 0 && end >= start) return scale.slice(start, end + 1);
  }
  if (/^\d+$/.test(from) && /^\d+$/.test(to)) {
    const start = Number(from);
    const end = Number(to);
    const steps = (end - start) / 10;
    if (end > start && Number.isInteger(steps) && steps <= 30) {
      return Array.from({ length: steps + 1 }, (_, i) => String(start + i * 10));
    }
  }
  return null;
}

export function dedupeSizes(sizes: string[]): string[] {
  const seen = new Set<string>();
  return sizes.filter((size) => {
    const key = sizeKey(size);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 支持「2XS-3XL」「100-160」范围，也支持「S, M, L」「One Size」列表。 */
export function parseTargetSizes(input: string): string[] {
  const result: string[] = [];
  for (const part of input.split(/[,，、;；\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const range = part.match(/^(.+?)\s*[-~～–—]\s*(.+)$/);
    const expanded = range ? expandSizeRange(normalizePresetSize(range[1]), normalizePresetSize(range[2])) : null;
    result.push(...(expanded ?? [normalizePresetSize(part)]));
  }
  return dedupeSizes(result);
}

export function hasSize(list: string[], size: string): boolean {
  const key = sizeKey(size);
  return list.some((item) => sizeKey(item) === key);
}

/** 插入标准尺码时放到同一尺码表里相邻的位置，不打乱已有顺序；自定义尺码追加到末尾。 */
export function insertSize(list: string[], size: string): string[] {
  if (hasSize(list, size)) return list;
  const position = scalePosition(size);
  if (!position) return [...list, size];
  let after = -1;
  let before = -1;
  list.forEach((item, i) => {
    const other = scalePosition(item);
    if (!other || other.scale !== position.scale) return;
    if (other.index < position.index) after = i;
    else if (before < 0) before = i;
  });
  const at = after >= 0 ? after + 1 : before >= 0 ? before : list.length;
  return [...list.slice(0, at), size, ...list.slice(at)];
}

export function toggleSize(list: string[], size: string): string[] {
  const key = sizeKey(size);
  return hasSize(list, size) ? list.filter((item) => sizeKey(item) !== key) : insertSize(list, size);
}

export function mergeSizes(list: string[], added: string[]): string[] {
  return added.reduce((acc, size) => insertSize(acc, size), list);
}

export function sameSizes(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((size, i) => sizeKey(size) === sizeKey(b[i]));
}

export function isStandardSize(size: string): boolean {
  return scalePosition(size) !== null;
}

export function sizeSummary(sizes?: string[]): string {
  if (!sizes?.length) return '保留原尺码';
  if (sizes.length === 1) return sizes[0];
  return `${sizes[0]}–${sizes[sizes.length - 1]}`;
}

// ---- 命名与 id ----

/** 「T恤模板」→「T恤模板 副本」；重名则「副本 2」。从副本再复制不会叠成「副本 副本」。 */
export function nextCopyName(sourceName: string, names: string[]): string {
  const trimmed = sourceName.trim() || '模板';
  const stem = trimmed.replace(/\s*副本(?:\s+\d+)?$/, '').trim() || trimmed;
  const used = new Set(names);
  const first = `${stem} 副本`;
  if (!used.has(first)) return first;
  let n = 2;
  while (used.has(`${stem} 副本 ${n}`)) n += 1;
  return `${stem} 副本 ${n}`;
}

/** 「新模板」已存在时依次用「新模板 2」「新模板 3」… */
export function nextAvailableName(base: string, names: string[]): string {
  const used = new Set(names.map((name) => name.trim()));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

let idSeq = 0;
export function newLocalId(prefix: string): string {
  idSeq += 1;
  return `${prefix}_${Date.now()}_${idSeq}`;
}

// ---- 改动检测 ----

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => [key, sortKeys(record[key])]),
    );
  }
  return value;
}

/** 与键顺序无关、忽略 undefined 字段的序列化，用来判断草稿和已保存内容是否一致。 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? 'undefined';
}

/** 新建模板的出厂值（与服务端 preset-defaults 一致）。 */
export const FACTORY_DEFAULTS: CollectDefaults = {
  currency: 'USD',
  priceMode: 'multiply',
  priceMultiplier: 1,
  fixedPrice: 9.99,
  inventory: 999,
  targetSizes: ['2XS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'],
  categoryId: '1473502943153754907-255-2-118-3004891753',
};

export type TemplateStatus = 'new' | 'changed' | 'saved';

export function templateStatuses(draft: PresetsConfig, saved: PresetsConfig): Map<string, TemplateStatus> {
  const before = new Map(saved.templates.map((t) => [t.id, stableStringify(t)]));
  return new Map(draft.templates.map((t) => {
    const json = before.get(t.id);
    return [t.id, json === undefined ? 'new' : json === stableStringify(t) ? 'saved' : 'changed'];
  }));
}

/** 保存栏里展示的采集模板改动摘要。 */
export function presetChangeSummary(saved: PresetsConfig, draft: PresetsConfig): string[] {
  const statuses = templateStatuses(draft, saved);
  const added = [...statuses.values()].filter((s) => s === 'new').length;
  const changed = [...statuses.values()].filter((s) => s === 'changed').length;
  const removed = saved.templates.filter((t) => !statuses.has(t.id)).length;
  const parts: string[] = [];
  if (changed) parts.push(`修改 ${changed} 个模板`);
  if (added) parts.push(`新建 ${added} 个`);
  if (removed) parts.push(`删除 ${removed} 个`);
  if (saved.activeId !== draft.activeId) parts.push('更换默认模板');
  if (stableStringify(saved.sizeTemplates) !== stableStringify(draft.sizeTemplates)) parts.push('尺码模板库');
  if (stableStringify(saved.categoryFavorites) !== stableStringify(draft.categoryFavorites)) parts.push('常用类目');
  if (stableStringify(saved.categoryAttributeTemplates) !== stableStringify(draft.categoryAttributeTemplates)) parts.push('属性模板库');
  return parts;
}

// ---- 价格 ----

export function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/** 与服务端 computePrice 相同的算法，用于设置页的价格预览。 */
export function previewPrice(d: Pick<CollectDefaults, 'priceMode' | 'priceMultiplier' | 'fixedPrice'>, sourcePrice: number): number {
  if (d.priceMode === 'fixed') return round2(d.fixedPrice);
  return round2(sourcePrice * (d.priceMultiplier || 1));
}

export function priceSummary(d: CollectDefaults): string {
  return d.priceMode === 'fixed' ? `${d.currency} ${d.fixedPrice}` : `采集价 ×${d.priceMultiplier}`;
}

// ---- 保存前校验（与服务端 zod schema 的限制一致） ----

export type TemplateField =
  | 'name' | 'currency' | 'priceMultiplier' | 'fixedPrice' | 'inventory' | 'msrPrice'
  | 'shippingPrice' | 'shippingWeight' | 'shippingLength' | 'shippingWidth' | 'shippingHeight'
  | 'committedFulfillmentDays' | 'targetSizes';
export type TemplateErrors = Partial<Record<TemplateField, string>>;

const OPTIONAL_NON_NEGATIVE = [
  ['msrPrice', '建议零售价'],
  ['shippingPrice', '运费'],
  ['shippingWeight', '毛重'],
  ['shippingLength', '长度'],
  ['shippingWidth', '宽度'],
  ['shippingHeight', '高度'],
] as const;

export function templateErrors(t: PresetTemplate): TemplateErrors {
  const d = t.defaults;
  const errors: TemplateErrors = {};
  if (!t.name.trim()) errors.name = '模板名称不能为空';
  if (!d.currency?.trim()) errors.currency = '请填写币种，例如 USD';
  if (!(Number.isFinite(d.priceMultiplier) && d.priceMultiplier > 0)) {
    errors.priceMultiplier = d.priceMode === 'multiply' ? '倍率必须大于 0' : '倍率必须大于 0（切换到「采集价 × 倍率」修改）';
  }
  if (!(Number.isFinite(d.fixedPrice) && d.fixedPrice >= 0)) {
    errors.fixedPrice = d.priceMode === 'fixed' ? '固定价格不能小于 0' : '固定价格不能小于 0（切换到「统一固定价」修改）';
  }
  if (!(Number.isInteger(d.inventory) && d.inventory >= 0)) errors.inventory = '库存需为不小于 0 的整数';
  for (const [key, label] of OPTIONAL_NON_NEGATIVE) {
    const value = d[key];
    if (value !== undefined && !(Number.isFinite(value) && value >= 0)) errors[key] = `${label}不能小于 0`;
  }
  const days = d.committedFulfillmentDays;
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 7)) errors.committedFulfillmentDays = '履约天数需为 1~7 的整数';
  const sizes = d.targetSizes ?? [];
  if (sizes.length > 50) errors.targetSizes = '目标尺码最多 50 个';
  else if (sizes.some((size) => !size.trim() || size.trim().length > 25)) errors.targetSizes = '单个尺码需为 1~25 个字符';
  return errors;
}

export interface SettingsIssue {
  tab: SettingsTab;
  /** 出问题的模板或店铺 id，用于跳转 */
  targetId?: string;
  message: string;
}

export function presetIssues(config: PresetsConfig): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  if (!config.templates.length) issues.push({ tab: 'templates', message: '至少保留一个采集模板' });
  else if (!config.templates.some((t) => t.id === config.activeId)) issues.push({ tab: 'templates', message: '请先设置采集默认模板' });
  for (const t of config.templates) {
    const first = Object.values(templateErrors(t))[0];
    if (first) issues.push({ tab: 'templates', targetId: t.id, message: `模板「${t.name.trim() || '未命名'}」：${first}` });
  }
  return issues;
}

// ---- 店铺 ----

export function editableShops(config: ShopsConfigPublic) {
  return {
    activeId: config.activeId,
    profiles: config.profiles.map((p) => ({ id: p.id, name: p.name, clientId: p.clientId, storeId: p.storeId ?? '' })),
  };
}

export function shopIssues(config: ShopsConfigPublic): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  if (!config.profiles.length) issues.push({ tab: 'shops', message: '至少保留一个店铺' });
  for (const p of config.profiles) {
    if (!p.name.trim()) issues.push({ tab: 'shops', targetId: p.id, message: '店铺名称不能为空' });
  }
  return issues;
}

export type StatusTone = 'ok' | 'warn' | 'bad';

export function formatDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function shopStatus(p: ShopProfilePublic, pendingSecret = false): { tone: StatusTone; label: string; detail: string } {
  if (p.connected) {
    const until = formatDate(p.expiresAt);
    return { tone: 'ok', label: '已授权', detail: until ? `授权有效期至 ${until}` : '已授权，可以直接发布' };
  }
  if (p.clientId.trim() && (p.hasSecret || pendingSecret)) {
    return { tone: 'warn', label: '待授权', detail: '凭证已填写，保存后点「去授权」完成 Joom 授权' };
  }
  if (p.id === 'default') {
    return { tone: 'bad', label: '缺凭证', detail: '填写 Client ID 和 Secret；也可沿用 server/.env 里的凭证直接授权' };
  }
  return { tone: 'bad', label: '缺凭证', detail: '填写 Client ID 和 Client Secret 后保存' };
}

/** 只同步服务端算出的授权状态，不覆盖用户正在编辑的名称、凭证等字段。 */
export function mergeShopStatus(current: ShopsConfigPublic, fresh: ShopsConfigPublic): ShopsConfigPublic {
  const byId = new Map(fresh.profiles.map((p) => [p.id, p]));
  return {
    ...current,
    profiles: current.profiles.map((p) => {
      const latest = byId.get(p.id);
      return latest
        ? { ...p, connected: latest.connected, expiresAt: latest.expiresAt, hasSecret: latest.hasSecret, clientSecretHint: latest.clientSecretHint }
        : p;
    }),
  };
}

// ---- AI ----

export const AI_PROMPT_MAX = 4000;

export interface AiDraft {
  apiKey: string;
  model: string;
  preview: boolean;
  prompts: Partial<Record<AiTitleMaterial, string>>;
}

export function aiDraftFrom(config: AiConfigPublic): AiDraft {
  const prompts: Partial<Record<AiTitleMaterial, string>> = {};
  for (const material of config.materials) prompts[material.id] = material.prompt;
  return { apiKey: '', model: config.model, preview: config.preview, prompts };
}

export function aiDraftDirty(config: AiConfigPublic, draft: AiDraft): boolean {
  return Boolean(draft.apiKey.trim())
    || draft.model.trim() !== config.model
    || draft.preview !== config.preview
    || config.materials.some((m) => (draft.prompts[m.id] ?? '') !== m.prompt);
}

export function aiIssues(config: AiConfigPublic, draft: AiDraft): SettingsIssue[] {
  return config.materials
    .filter((m) => (draft.prompts[m.id] ?? '').length > AI_PROMPT_MAX)
    .map((m) => ({ tab: 'ai' as const, message: `「${m.name}」提示词超过 ${AI_PROMPT_MAX} 字` }));
}

// ---- 类目属性 ----

export type SeverityKind = 'required' | 'recommended' | 'optional' | 'other';

export function severityKind(severity: string): SeverityKind {
  const s = severity.trim().toLowerCase();
  if (s === 'required' || s === 'mandatory') return 'required';
  if (s === 'recommended') return 'recommended';
  if (s === 'optional') return 'optional';
  return 'other';
}

export const SEVERITY_LABEL: Record<SeverityKind, string> = { required: '必填', recommended: '推荐', optional: '可选', other: '其他' };
const SEVERITY_RANK: Record<SeverityKind, number> = { required: 0, recommended: 1, other: 2, optional: 3 };

/** 必填在前、推荐其次、可选最后；同级保持接口原顺序。 */
export function sortBySeverity<T extends { severity: string }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => SEVERITY_RANK[severityKind(a.item.severity)] - SEVERITY_RANK[severityKind(b.item.severity)] || a.index - b.index)
    .map(({ item }) => item);
}

export function isKnownColor(color: string, allowed: string[]): boolean {
  if (!allowed.length) return true;
  const key = color.trim().toLowerCase();
  return allowed.some((item) => item.toLowerCase() === key);
}
