import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../src/db/index.js';
import { productRepository } from '../src/repositories/product-repository.js';
import { productService } from '../src/services/product-service.js';
import { auditService } from '../src/services/audit-service.js';
import { editableVariantKey } from '../src/services/variant-dedupe.js';

const reportDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../reports/joom-publish-list-title-color-20261130');
const before = JSON.parse(fs.readFileSync(path.join(reportDir, 'before.json'), 'utf8')) as Array<{
  n: number; id: string; collected: unknown; edited: unknown;
}>;
const titles = JSON.parse(fs.readFileSync(path.join(reportDir, 'titles.json'), 'utf8')) as Array<string | null>;
const colorMap = JSON.parse(fs.readFileSync(path.join(reportDir, 'color-map.json'), 'utf8')) as Record<string, string>;
const allowed = new Set([
  'White', 'Baby Blue', 'Orange', 'Navy', 'Olive', 'Kelly Green', 'Sapphire',
  'Royal Blue', 'Asphalt', 'Silver', 'Heather Grey', 'Pink', 'Black', 'Slate',
  'Brown', 'Red', 'Burgundy', 'Lemon', 'Forest Green', 'Purple',
  'Dark Grey', 'Pastel Pink', 'Blue-Gray', 'Golden Yellow', 'Pastel Red',
  'Olive Drab', 'Lavender Purple', 'Berry', 'Grass Green',
]);

if (before.length !== 68 || titles.length !== before.length) throw new Error('清单或标题数量不符');
if (new Set(before.map((x) => x.id)).size !== before.length) throw new Error('商品 ID 重复');

const plans = before.flatMap((snapshot, i) => {
  const title = titles[i];
  if (title == null) return [];
  if (title.length > 150 || !/^[\x20-\x7E]+$/.test(title) || !title.includes('T-Shirt')) {
    throw new Error(`标题无效: ${snapshot.n} ${title}`);
  }
  const record = productRepository.get(snapshot.id);
  if (!record) throw new Error(`商品不存在: ${snapshot.id}`);
  if (JSON.stringify(record.collected) !== JSON.stringify(snapshot.collected) ||
      JSON.stringify(record.edited) !== JSON.stringify(snapshot.edited)) {
    throw new Error(`商品自快照后已变化: ${snapshot.id}`);
  }
  if (record.joomProductId || record.status === 'published' || record.status === 'publishing') {
    throw new Error(`商品不再是未发布草稿: ${snapshot.id}`);
  }
  const draft = productService.getEditable(record);
  const changedColors = new Map<string, { to: string; variants: number }>();
  const variants = draft.variants.map((v) => {
    const oldColor = v.colors?.trim() || '';
    const newColor = colorMap[oldColor] || oldColor;
    if (!allowed.has(newColor)) throw new Error(`未核实的颜色: ${snapshot.n} ${oldColor}`);
    if (newColor !== oldColor) {
      const item = changedColors.get(oldColor) || { to: newColor, variants: 0 };
      item.variants++;
      changedColors.set(oldColor, item);
    }
    return newColor === oldColor ? v : { ...v, colors: newColor };
  });
  const keys = variants.map(editableVariantKey);
  if (new Set(keys).size !== keys.length) throw new Error(`颜色映射造成重复变体: ${snapshot.n}`);
  const skus = variants.map((v) => v.sku);
  if (new Set(skus).size !== skus.length) throw new Error(`变体 SKU 重复: ${snapshot.n}`);
  return [{
    n: snapshot.n,
    id: snapshot.id,
    oldTitle: draft.title,
    title,
    variantCount: variants.length,
    changedColors: Object.fromEntries(changedColors),
    next: { ...draft, title, variants },
  }];
});

const summary = plans.map(({ next: _next, ...rest }) => rest);
fs.writeFileSync(path.join(reportDir, 'plan.json'), JSON.stringify({
  checkedAt: new Date().toISOString(),
  count: plans.length,
  skipped: [{ n: 18, id: before[17].id, reason: '印花设计被存入颜色字段，合并为官方色名会产生大量同色同码变体；商品描述还误写鞋类。' }],
  items: summary,
}, null, 2));
console.log(JSON.stringify({ checked: plans.length, titleChanges: plans.filter((p) => p.oldTitle !== p.title).length,
  colorVariants: plans.reduce((sum, p) => sum + Object.values(p.changedColors).reduce((n, x) => n + x.variants, 0), 0) }));

if (!process.argv.includes('--apply')) process.exit(0);

getDb().transaction(() => {
  for (const plan of plans) {
    const saved = productRepository.update(plan.id, { edited: plan.next, status: 'edited' });
    if (!saved) throw new Error(`写入失败: ${plan.id}`);
    auditService.record({
      productId: plan.id,
      action: 'product.optimizeTitleAndColors',
      summary: '发布清单：优化英文标题并映射 Joom 官方色名',
      before: { title: plan.oldTitle, colors: Object.keys(plan.changedColors) },
      after: { title: plan.title, colors: plan.changedColors },
    });
  }
})();

for (const plan of plans) {
  const saved = productRepository.get(plan.id);
  if (saved?.edited?.title !== plan.title || saved.edited.variants.length !== plan.variantCount ||
      saved.edited.variants.some((v, i) => v.colors !== plan.next.variants[i].colors || v.sku !== plan.next.variants[i].sku)) {
    throw new Error(`回读验证失败: ${plan.id}`);
  }
}
fs.writeFileSync(path.join(reportDir, 'applied.json'), JSON.stringify({
  appliedAt: new Date().toISOString(),
  count: plans.length,
  colorVariants: plans.reduce((sum, p) => sum + Object.values(p.changedColors).reduce((n, x) => n + x.variants, 0), 0),
  productIds: plans.map((p) => p.id),
}, null, 2));
console.log(`已写入并回读 ${plans.length} 件商品`);
