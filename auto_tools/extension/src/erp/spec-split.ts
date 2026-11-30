/** Pure planning only: no Chrome access, requests, page changes, or saves. */
export type SpecSplitId = string | number;
export interface NativeSplitProperty {
  SkuPropertyID: SpecSplitId;
  SkuPropertyValueID: SpecSplitId;
  SkuPropertyValueName?: string;
  PropertyValueDefinitionName?: string;
  SkuImage?: string;
  SkuImages?: string[];
  [key: string]: unknown;
}
export interface NativeSplitSku {
  SkuID: string;
  SkuCode?: string;
  SkuPropertyList: NativeSplitProperty[];
  [key: string]: unknown;
}
export interface DraftSplitSku extends NativeSplitSku { SkuCode: string }
export interface SpecSplitValue { id: SpecSplitId; name: string }
export interface SpecSplitColor extends SpecSplitValue { imageUrl: string }
export interface SpecSplitSource {
  sourceProductId: SpecSplitId;
  shopId: SpecSplitId;
  categoryId: SpecSplitId;
  title: string;
  colorPropertyId: SpecSplitId;
  sizePropertyId: SpecSplitId;
  colors: SpecSplitColor[];
  sizes: SpecSplitValue[];
  skus: NativeSplitSku[];
}
export interface SpecSplitOptions {
  expectedSourceProductId: SpecSplitId;
  targetColors: { black: SpecSplitValue; white: SpecSplitValue };
  designCount?: number;
  sizeCount?: number;
  titleMaxChars?: number;
  titleSuffixLabel?: string;
  /** Explicit only: a missing source code is recorded as missing, never invented retroactively. */
  generateMissingCodes?: { prefix: string };
  removeFixedProperties?: { propertyId: SpecSplitId; name: string }[];
}
export interface SpecSplitMapping {
  sourceSkuId: string;
  draftSkuId: string;
  skuCode: string;
  sourceSkuCode: string | null;
  codeOrigin: 'preserved' | 'generated';
  sourceColorId: string;
  sourceColorName: string;
  targetColorId: string;
  sizeId: string;
  sizeName: string;
  imageUrl: string;
}
export interface SpecSplitGroup {
  key: string;
  design: number;
  title: string;
  sourceColorNames: string[];
  mainImages: string[];
  sizes: SpecSplitValue[];
  skuProperty: DraftSplitSku[];
  mapping: SpecSplitMapping[];
}
export interface SpecSplitPlan {
  sourceProductId: string;
  shopId: string;
  categoryId: string;
  colorPropertyId: string;
  sizePropertyId: string;
  sourceSkuCount: number;
  removedFixedProperties: { propertyId: string; name: string; valueId: string; valueName: string; sourceSkuCount: number }[];
  groups: SpecSplitGroup[];
}

// The native editor's OriginalTable2Price.getFormData white list (ERP chunk21).
// Database row IDs and online-product identifiers from resetData are not create fields.
const SKU_FIELDS = ['SkuPrice', 'SkuStock', 'OriginalBox', 'SkuCode', 'PairProductId',
  'PackageWeight', 'PackageWidth', 'PackageHeight', 'SkuFreightId', 'PackageLength',
  'LogisticAttrList', 'MobileModelSkuImage', 'CargoPrice', 'ISBN', 'UDI', 'GTIN', 'UPC', 'EanCode'] as const;
const PROPERTY_FIELDS = ['SkuPropertyID', 'SkuPropertyValueID', 'SkuPropertyValueName',
  'PropertyValueDefinitionName', 'SkuImage', 'SkuImages', 'ParentPropertyId', 'ParentValueId',
  'PlugParentPropertyId', 'PlugParentValueId'] as const;
function fail(message: string): never { throw new Error(`规格拆分：${message}`); }
const id = (value: SpecSplitId): string => String(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();

function checkId(value: unknown, label: string): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || !String(value).trim()) fail(`${label}为空`);
  return String(value);
}

function valuesById<T extends SpecSplitValue>(values: T[], label: string): Map<string, T> {
  if (!Array.isArray(values)) fail(`${label}快照不是列表`);
  const result = new Map<string, T>();
  for (const value of values) {
    const key = checkId(value.id, label);
    if (!nonempty(value.name) || result.has(key)) fail(`${label}名称为空或ID重复`);
    result.set(key, value);
  }
  if (new Set(values.map(value => normalize(value.name).toLowerCase())).size !== values.length) fail(`${label}名称重复`);
  return result;
}

function property(sku: NativeSplitSku, propertyId: string): NativeSplitProperty {
  const matches = sku.SkuPropertyList.filter(value => id(value.SkuPropertyID) === propertyId);
  if (matches.length !== 1) fail(`SKU ${sku.SkuCode} 的属性 ${propertyId} 缺失或重复`);
  return matches[0];
}

function nativeSku(sku: NativeSplitSku): DraftSplitSku {
  const result = { SkuID: sku.SkuID, SkuCode: sku.SkuCode || '', SkuPropertyList: [] } as DraftSplitSku;
  for (const key of SKU_FIELDS) if (Object.hasOwn(sku, key)) (result as Record<string, unknown>)[key] = structuredClone(sku[key]);
  result.SkuPropertyList = sku.SkuPropertyList.map(value => {
    const target = {} as NativeSplitProperty;
    for (const key of PROPERTY_FIELDS) if (Object.hasOwn(value, key)) (target as Record<string, unknown>)[key] = structuredClone(value[key]);
    return target;
  });
  return result;
}

/** Preserve the source's complete colour × size matrix; never use global size defaults. */
export function planSpecSplit(source: SpecSplitSource, options: SpecSplitOptions): SpecSplitPlan {
  const sourceProductId = checkId(source.sourceProductId, '原商品ID');
  if (sourceProductId !== checkId(options.expectedSourceProductId, '预期原商品ID')) fail('原商品身份不匹配');
  const shopId = checkId(source.shopId, '店铺ID'), categoryId = checkId(source.categoryId, '分类ID');
  if (!nonempty(source.title)) fail('原标题为空');
  const colorPropertyId = checkId(source.colorPropertyId, '颜色属性ID');
  const sizePropertyId = checkId(source.sizePropertyId, '尺码属性ID');
  if (colorPropertyId === sizePropertyId) fail('颜色和尺码属性ID相同');
  const designCount = options.designCount ?? 16, sizeCount = options.sizeCount ?? 8;
  if (!Number.isInteger(designCount) || designCount < 1 || !Number.isInteger(sizeCount) || sizeCount < 1) fail('预期设计/尺码数量无效');
  if (options.generateMissingCodes && !/^[A-Za-z0-9_-]+$/.test(options.generateMissingCodes.prefix)) fail('新编码前缀无效');
  const colors = valuesById(source.colors, '颜色'), sizes = valuesById(source.sizes, '尺码');
  if (colors.size !== designCount * 2 || sizes.size !== sizeCount) fail(`需要 ${designCount * 2} 色和 ${sizeCount} 个原尺码，快照数量不符`);
  const targetColors = options.targetColors;
  if (!targetColors || !/^(?:黑色|black)(?:\(|（|$)/i.test(targetColors.black?.name || '')
    || !/^(?:白色|white)(?:\(|（|$)/i.test(targetColors.white?.name || '')) fail('目标必须为原生黑/白选项');
  const blackId = checkId(targetColors.black.id, '新黑色ID'), whiteId = checkId(targetColors.white.id, '新白色ID');
  if (blackId === whiteId) fail('新黑白颜色ID相同');
  const numberedColors = new Map<number, { black?: SpecSplitColor; white?: SpecSplitColor }>();
  for (const color of colors.values()) {
    const match = /^(Black|White)\s+([1-9]\d*)$/i.exec(color.name.trim());
    if (!match || Number(match[2]) > designCount) fail(`不能确认设计编号：${color.name}`);
    if (!nonempty(color.imageUrl)) fail(`颜色 ${color.name} 缺少原图`);
    const design = Number(match[2]), shade = match[1].toLowerCase() as 'black' | 'white';
    const pair = numberedColors.get(design) || {};
    if (pair[shade]) fail(`设计 ${design} 的 ${shade} 重复`);
    pair[shade] = color; numberedColors.set(design, pair);
  }
  if (!Array.isArray(source.skus) || source.skus.length !== colors.size * sizes.size) fail('原SKU数量不等于完整颜色×原尺码组合');
  const combos = new Map<string, NativeSplitSku>(), codes = new Set<string>(), sourceIds = new Set<string>();
  for (const sku of source.skus) {
    if (!nonempty(sku.SkuID) || sourceIds.has(sku.SkuID)) fail('原SKU ID为空或重复');
    if (!nonempty(sku.SkuCode) && !options.generateMissingCodes || nonempty(sku.SkuCode) && codes.has(sku.SkuCode.trim())) fail('原SKU编码为空或重复');
    if (!Array.isArray(sku.SkuPropertyList) || new Set(sku.SkuPropertyList.map(value => id(value.SkuPropertyID))).size !== sku.SkuPropertyList.length) fail(`SKU ${sku.SkuCode} 的属性重复或无效`);
    const color = property(sku, colorPropertyId), size = property(sku, sizePropertyId);
    const colorId = id(color.SkuPropertyValueID), sizeId = id(size.SkuPropertyValueID);
    if (!colors.has(colorId) || !sizes.has(sizeId)) fail(`SKU ${sku.SkuCode} 包含快照外的颜色或尺码`);
    if (nonempty(color.SkuImage) && color.SkuImage !== colors.get(colorId)!.imageUrl) fail(`SKU ${sku.SkuCode} 原图与颜色快照不一致`);
    const combo = JSON.stringify([colorId, sizeId]);
    if (combos.has(combo)) fail(`原颜色/尺码组合重复：${colors.get(colorId)!.name}/${sizes.get(sizeId)!.name}`);
    combos.set(combo, sku); if (nonempty(sku.SkuCode)) codes.add(sku.SkuCode.trim()); sourceIds.add(sku.SkuID);
  }
  const removedFixedProperties: SpecSplitPlan['removedFixedProperties'] = [], removeIds = new Set<string>();
  for (const requested of options.removeFixedProperties || []) {
    const propertyId = checkId(requested.propertyId, '待移除固定属性ID');
    if (propertyId === colorPropertyId || propertyId === sizePropertyId || removeIds.has(propertyId)) fail('不能移除颜色/尺码属性或重复移除属性');
    const values = source.skus.map(sku => property(sku, propertyId));
    const signature = (value: NativeSplitProperty) => JSON.stringify([id(value.SkuPropertyValueID),
      normalize(value.SkuPropertyValueName || ''), normalize(value.PropertyValueDefinitionName || ''), value.SkuImage || '', value.SkuImages || []]);
    if (new Set(values.map(signature)).size !== 1) fail(`属性 ${requested.name} 不是全部原SKU中的同一固定值`);
    removedFixedProperties.push({ propertyId, name: requested.name, valueId: id(values[0].SkuPropertyValueID),
      valueName: values[0].SkuPropertyValueName || '', sourceSkuCount: values.length });
    removeIds.add(propertyId);
  }
  const groups: SpecSplitGroup[] = [], outputCodes = new Set<string>();
  for (let design = 1; design <= designCount; design++) {
    const pair = numberedColors.get(design);
    if (!pair?.black || !pair.white) fail(`设计 ${design} 缺少原黑/白对应款`);
    const suffix = ` - ${normalize(options.titleSuffixLabel || 'Style Group')} ${String(design).padStart(2, '0')}`;
    const max = options.titleMaxChars ?? 128;
    if (!Number.isInteger(max) || max <= suffix.length) fail('标题长度上限不足以保留设计编号');
    const title = Array.from(source.title).slice(0, max - suffix.length).join('').trimEnd() + suffix;
    const group: SpecSplitGroup = { key: `${sourceProductId}:design:${design}`, design, title,
      sourceColorNames: [pair.black.name, pair.white.name],
      mainImages: [...new Set([pair.black.imageUrl, pair.white.imageUrl])],
      sizes: structuredClone(source.sizes), skuProperty: [], mapping: [] };
    for (const shade of ['black', 'white'] as const) {
      const color = pair[shade]!, target = targetColors[shade];
      for (const size of source.sizes) {
        const original = combos.get(JSON.stringify([id(color.id), id(size.id)]));
        if (!original) fail(`缺少原组合 ${color.name}/${size.name}`);
        const draft = nativeSku(original);
        draft.SkuPropertyList = draft.SkuPropertyList.filter(value => !removeIds.has(id(value.SkuPropertyID)));
        const colorValue = property(draft, colorPropertyId);
        const sourceCode = nonempty(original.SkuCode) ? original.SkuCode : null;
        const sizeCode = normalize(size.name).replace(/[^A-Za-z0-9._-]/g, '');
        if (!sourceCode && !sizeCode) fail(`原尺码 ${size.name} 无法生成可追溯新编码`);
        const code = sourceCode || `${options.generateMissingCodes!.prefix}-D${String(design).padStart(2, '0')}-${shade === 'black' ? 'B' : 'W'}-${sizeCode}`;
        if (outputCodes.has(code.trim()) || !sourceCode && codes.has(code.trim())) fail(`生成的新编码重复：${code}`);
        outputCodes.add(code.trim()); draft.SkuCode = code;
        colorValue.SkuPropertyValueID = target.id;
        colorValue.SkuPropertyValueName = target.name;
        colorValue.PropertyValueDefinitionName = color.name;
        colorValue.SkuImage = color.imageUrl;
        draft.SkuID = draft.SkuPropertyList.map(value => `${value.SkuPropertyID}:${value.SkuPropertyValueID}`).join(';');
        group.skuProperty.push(draft);
        group.mapping.push({ sourceSkuId: original.SkuID, draftSkuId: draft.SkuID, skuCode: code,
          sourceSkuCode: sourceCode, codeOrigin: sourceCode ? 'preserved' : 'generated',
          sourceColorId: id(color.id), sourceColorName: color.name, targetColorId: id(target.id),
          sizeId: id(size.id), sizeName: size.name, imageUrl: color.imageUrl });
      }
    }
    if (new Set(group.skuProperty.map(sku => sku.SkuID)).size !== sizeCount * 2) fail(`设计 ${design} 重映射后发生SKU合并`);
    groups.push(group);
  }
  return { sourceProductId, shopId, categoryId, colorPropertyId, sizePropertyId, sourceSkuCount: source.skus.length, removedFixedProperties, groups };
}

export interface SavedSplitSnapshot {
  productId: SpecSplitId;
  shopId: SpecSplitId;
  categoryId: SpecSplitId;
  title: string;
  skus: NativeSplitSku[];
}

/** Call with a fresh server read after saving; a success toast alone is insufficient. */
export function verifySavedSpecSplit(plan: SpecSplitPlan, group: SpecSplitGroup, saved: SavedSplitSnapshot): string[] {
  const issues: string[] = [];
  if (!/^\d+$/.test(id(saved.productId)) || id(saved.productId) === plan.sourceProductId) issues.push('保存结果不是独立的新草稿');
  if (id(saved.shopId) !== plan.shopId || id(saved.categoryId) !== plan.categoryId) issues.push('新草稿店铺或分类不符');
  if (normalize(saved.title) !== normalize(group.title)) issues.push('新草稿标题或设计编号不符');
  if (!Array.isArray(saved.skus) || saved.skus.length !== group.mapping.length) return [...issues, '新草稿SKU数量不符'];
  const byCode = new Map(saved.skus.map(sku => [sku.SkuCode, sku]));
  if (byCode.size !== saved.skus.length) issues.push('新草稿SKU编码重复');
  for (const expected of group.mapping) {
    const sku = byCode.get(expected.skuCode);
    if (!sku) { issues.push(`原编码未保留：${expected.skuCode}`); continue; }
    if (!Array.isArray(sku.SkuPropertyList)) { issues.push(`SKU属性缺失：${expected.skuCode}`); continue; }
    if (sku.SkuPropertyList.some(value => plan.removedFixedProperties.some(removed => id(value.SkuPropertyID) === removed.propertyId))) issues.push(`原固定发货地等属性尚未移除：${expected.skuCode}`);
    const color = sku.SkuPropertyList.filter(value => id(value.SkuPropertyID) === plan.colorPropertyId);
    const size = sku.SkuPropertyList.filter(value => id(value.SkuPropertyID) === plan.sizePropertyId);
    if (color.length !== 1 || size.length !== 1 || id(color[0].SkuPropertyValueID) !== expected.targetColorId
      || id(size[0].SkuPropertyValueID) !== expected.sizeId) issues.push(`颜色/原尺码组合不符：${expected.skuCode}`);
    if (color.length !== 1 || color[0].SkuImage !== expected.imageUrl) issues.push(`原颜色图片未保留：${expected.skuCode}`);
  }
  return issues;
}
