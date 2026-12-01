import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../src/db/index.js';
import { productRepository } from '../src/repositories/product-repository.js';
import { productService } from '../src/services/product-service.js';
import { auditService } from '../src/services/audit-service.js';
import { editableVariantKey } from '../src/services/variant-dedupe.js';
import { validateForPublish } from '../src/services/validation.js';

const reportDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../reports/joom-publish-list-title-color-20261130-current');
const ids = fs.readFileSync(path.join(reportDir, 'list-ids.txt'), 'utf8').trim().split(/\s+/);
const titles = JSON.parse(fs.readFileSync(path.join(reportDir, 'titles.json'), 'utf8')) as string[];
const colorMap = JSON.parse(fs.readFileSync(path.join(reportDir, 'color-map.json'), 'utf8')) as Record<string, string>;
const before = JSON.parse(fs.readFileSync(path.join(reportDir, 'before.json'), 'utf8')) as Array<{
  n: number; id: string; record: { status: string; joom_product_id: string | null; collected: string; edited: string | null; template_id: string | null };
}>;
const officialColors = [
  'Amber', 'Antique White', 'Apricot', 'Asphalt', 'Baby Blue', 'Beige', 'Berry', 'Black',
  'Blue', 'Blue-Gray', 'Brown', 'Burgundy', 'Burnt Orange', 'Charcoal', 'Coral', 'Cream', 'Dark Blue',
  'Dark Grey', 'Forest Green', 'Gold', 'Grass Green', 'Green', 'Grey', 'Heather Grey',
  'Ivory', 'Kelly Green', 'Khaki', 'Lavender Purple', 'Lemon', 'Light Blue', 'Light Brown', 'Light Green',
  'Light Grey', 'Midnight Blue', 'Navy', 'Navy Blue', 'Olive', 'Olive Drab', 'Orange', 'Pastel Pink',
  'Pastel Red', 'Peach', 'Pink', 'Pure White', 'Purple', 'Red', 'Royal Blue', 'Rust',
  'Sapphire', 'Sea Green', 'Shadow', 'Silver', 'Slate', 'Tan', 'Teal', 'Teal Green', 'Turquoise', 'White', 'Yellow',
];

if (ids.length !== 57 || titles.length !== ids.length || before.length !== ids.length || new Set(ids).size !== ids.length) throw new Error('清单数量或编号不符');
const plans = await Promise.all(ids.map(async (id, i) => {
  const snapshot = before[i];
  const record = productRepository.get(id);
  if (snapshot.id !== id || snapshot.n !== i + 1 || !record) throw new Error(`清单顺序或商品缺失: ${id}`);
  if (record.status !== snapshot.record.status || (record.joomProductId ?? null) !== snapshot.record.joom_product_id ||
      JSON.stringify(record.collected) !== JSON.stringify(JSON.parse(snapshot.record.collected)) ||
      JSON.stringify(record.edited ?? null) !== JSON.stringify(snapshot.record.edited ? JSON.parse(snapshot.record.edited) : null) ||
      (record.templateId ?? null) !== snapshot.record.template_id) throw new Error(`商品自快照后已变化: ${id}`);
  if (record.joomProductId || record.status === 'published' || record.status === 'publishing') throw new Error(`不是未发布草稿: ${id}`);
  const draft = productService.getEditable(record);
  const title = titles[i];
  if (!title || title.length > 150 || !/^[\x20-\x7E]+$/.test(title) || !title.includes('T-Shirt') && i !== 56) throw new Error(`标题不合格: ${i + 1}`);
  const unmapped = new Set<string>();
  const variants = draft.variants.map((variant) => {
    const raw = variant.colors?.trim() || '';
    const color = colorMap[raw] || raw;
    if (!color) unmapped.add('(empty)');
    return { ...variant, colors: color };
  });
  if (unmapped.size) throw new Error(`色名缺失: ${i + 1} ${[...unmapped].join(',')}`);
  const next = { ...draft, title, variants };
  if (new Set(variants.map(editableVariantKey)).size !== variants.length) throw new Error(`改色产生重复变体: ${i + 1}`);
  if (new Set(variants.map((variant) => variant.sku)).size !== variants.length) throw new Error(`变体 SKU 重复: ${i + 1}`);
  const errors = (await validateForPublish(next, { allowedColors: officialColors, checkImages: false })).filter((issue) => issue.severity === 'error');
  if (errors.length) throw new Error(`发布字段校验失败: ${i + 1} ${JSON.stringify(errors.slice(0, 5))}`);
  const colorChanges = new Map<string, { to: string; variants: number }>();
  for (let k = 0; k < variants.length; k++) {
    const from = draft.variants[k].colors || '';
    const to = variants[k].colors || '';
    if (from === to) continue;
    const hit = colorChanges.get(from) || { to, variants: 0 };
    if (hit.to !== to) throw new Error(`一个来源色名出现不同映射: ${from}`);
    hit.variants++;
    colorChanges.set(from, hit);
  }
  return { n: i + 1, id, oldTitle: draft.title, title, variantCount: variants.length,
    colorChanges: Object.fromEntries(colorChanges), next };
}));

fs.writeFileSync(path.join(reportDir, 'plan.json'), JSON.stringify({ checkedAt: new Date().toISOString(), count: plans.length,
  items: plans.map(({ next: _next, ...summary }) => summary) }, null, 2));
const colorVariantsChanged = plans.reduce((sum, plan) => sum + Object.values(plan.colorChanges).reduce((count, change) => count + change.variants, 0), 0);
console.log(JSON.stringify({ products: plans.length, changedTitles: plans.filter((plan) => plan.oldTitle !== plan.title).length,
  variants: plans.reduce((sum, plan) => sum + plan.variantCount, 0), colorVariantsChanged }));
if (!process.argv.includes('--apply')) process.exit(0);

getDb().transaction(() => {
  for (const plan of plans) {
    const saved = productRepository.update(plan.id, { edited: plan.next, status: 'edited' });
    if (!saved) throw new Error(`保存失败: ${plan.id}`);
    auditService.record({ productId: plan.id, action: 'product.optimizeTitleAndColors',
      summary: '当前发布清单：优化英文标题与 Joom 官方色名',
      before: { title: plan.oldTitle, colors: Object.keys(plan.colorChanges) },
      after: { title: plan.title, colors: plan.colorChanges } });
  }
})();
for (const plan of plans) {
  const saved = productRepository.get(plan.id);
  if (!saved?.edited || saved.edited.title !== plan.title || saved.edited.variants.length !== plan.variantCount ||
      saved.edited.variants.some((variant, index) => variant.colors !== plan.next.variants[index].colors || variant.sku !== plan.next.variants[index].sku)) throw new Error(`回读失败: ${plan.id}`);
}
fs.writeFileSync(path.join(reportDir, 'applied.json'), JSON.stringify({ appliedAt: new Date().toISOString(), count: plans.length,
  variants: plans.reduce((sum, plan) => sum + plan.variantCount, 0), colorVariantsChanged,
  productIds: plans.map((plan) => plan.id) }, null, 2));
console.log(`已保存并回读 ${plans.length} 件商品`);
