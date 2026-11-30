/** Offline snapshot adapter. It creates a local plan only; it never talks to ERP. */
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const [input, output, ...flags] = process.argv.slice(2);
if (!input || !output || flags.some(flag => flag !== '--remove-ships-from')) {
  throw new Error('Usage: node scripts/plan-spec-split.mjs SOURCE.json NEW_PLAN.json [--remove-ships-from]');
}
const bytes = await fs.readFile(input), raw = JSON.parse(bytes.toString('utf8'));
if (!raw.record?.SkuProperty || JSON.stringify(raw.record.SkuProperty) !== JSON.stringify(raw.infoSku)) {
  throw new Error('源resetData与独立infoSku不一致，未生成计划');
}
if (String(raw.sourceProductId) !== '28574320' || String(raw.record.SeqID) !== '28574320') throw new Error('本任务源商品身份不匹配');
const colorMeta = raw.priceProperties.find(property => property.PropertyID === 14);
const sizeMeta = raw.priceProperties.find(property => property.PropertyID === 5);
if (!colorMeta || !sizeMeta) throw new Error('源类目缺少原生颜色/尺码元数据');
const colors = new Map(), sizes = new Map();
for (const sku of raw.record.SkuProperty) {
  const color = sku.SkuPropertyList.find(property => property.SkuPropertyID === 14);
  const size = sku.SkuPropertyList.find(property => property.SkuPropertyID === 5);
  if (!color || !size) throw new Error('源SKU缺少颜色或尺码');
  const value = { id: color.SkuPropertyValueID, name: color.SkuPropertyValueName, imageUrl: color.SkuImage };
  if (colors.has(String(value.id)) && JSON.stringify(colors.get(String(value.id))) !== JSON.stringify(value)) throw new Error('同一源颜色的名称/图片不一致');
  colors.set(String(value.id), value);
  const knownSize = raw.newSizeProperties.find(value => String(value.PropertyValueID) === String(size.SkuPropertyValueID));
  if (!knownSize || knownSize.PropertyValueNameCn !== size.SkuPropertyValueName) throw new Error('原尺码在合法新尺码字典中不能同ID同名确认');
  sizes.set(String(size.SkuPropertyValueID), { id: size.SkuPropertyValueID, name: size.SkuPropertyValueName });
}
const target = name => {
  const matches = colorMeta.PropertyValues.filter(value => value.PropertyValueNameCn === name && !value.IsDisableEdit);
  if (matches.length !== 1) throw new Error(`不能确认唯一原生目标颜色：${name}`);
  return { id: matches[0].PropertyValueID, name };
};
const source = { sourceProductId: raw.sourceProductId, shopId: raw.record.ShopID, categoryId: raw.record.CategoryID,
  title: raw.record.Subject, colorPropertyId: 14, sizePropertyId: 5, colors: [...colors.values()], sizes: [...sizes.values()], skus: raw.record.SkuProperty };
const bundled = await build({ entryPoints: [fileURLToPath(new URL('../src/erp/spec-split.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { planSpecSplit } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const plan = planSpecSplit(source, { expectedSourceProductId: '28574320', targetColors: { black: target('黑色'), white: target('白色') },
  generateMissingCodes: { prefix: 'IC28574320' }, ...(flags.includes('--remove-ships-from') ? { removeFixedProperties: [{ propertyId: 200007763, name: 'Ships From' }] } : {}) });
const artifact = { schemaVersion: 1, sourceSnapshotSha256: createHash('sha256').update(bytes).digest('hex'),
  generatedAt: new Date().toISOString(), source, plan };
await fs.writeFile(output, JSON.stringify(artifact, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, sourceSnapshotSha256: artifact.sourceSnapshotSha256, groups: plan.groups.length,
  mappedSkus: plan.groups.flatMap(group => group.mapping).length, generatedCodes: plan.groups.flatMap(group => group.mapping).filter(row => row.codeOrigin === 'generated').length,
  sizes: source.sizes.map(size => size.name), removedFixedProperties: plan.removedFixedProperties }));
