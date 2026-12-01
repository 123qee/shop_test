import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../src/db/index.js';
import { productRepository } from '../src/repositories/product-repository.js';
import { productService } from '../src/services/product-service.js';
import { auditService } from '../src/services/audit-service.js';
import { editableVariantKey } from '../src/services/variant-dedupe.js';
import { validateForPublish } from '../src/services/validation.js';

const jobId = '5b84a0a9-0b1a-44cf-b9e0-5c28931fcd54';
const reportDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../reports/joom-failed-publish-title-color-20261130');
const beforePath = path.join(reportDir, 'before.json');
const officialColors = ['Pink', 'Red', 'Grey', 'Blue', 'Black', 'Teal', 'Rose', 'White'];
const changes = [
  { id: '1808a2b3-9492-4d74-b9aa-2822dd9e20d7', title: 'Girls Pink Pullover Hoodie with Black Script Graphic', color: 'Pink' },
  { id: 'd51024cf-a996-4401-901f-e02c3770f783', title: 'Calvin Klein Jeans Girls Dusty Pink Cotton Pullover Hoodie', color: 'Pink' },
  { id: '6598a5ce-f321-4462-87a6-9d5fead00ca3', title: 'Kids Red Cartoon Car Graphic Pullover Hoodie', color: 'Red' },
  { id: '1e75eb4e-6f09-4322-9dca-23cf6cd73a10', title: 'Tommy Hilfiger Kids Grey Logo Cotton Pullover Hoodie', color: 'Grey' },
  { id: 'a9a8bd46-090a-45ff-b186-cfef6809bd37', title: 'Kids Light Pink Love Script Pullover Hoodie', color: 'Pink' },
  { id: 'b5f1f6fd-7628-4be9-8136-9b4e6a7a89ef', title: 'Kids Blue Cartoon Character and Heart Graphic Pullover Hoodie', color: 'Blue' },
  { id: 'fcf5357b-1a5e-44d9-b9cc-d31e3114b730', title: 'Kids Black Heart Graphic Pullover Hoodie', color: 'Black' },
  { id: 'c973a24c-7567-4e9d-9aa5-fe784bfa7f44', title: 'Kids Black Cartoon Graphic Pullover Hoodie', color: 'Black' },
  { id: '7292bc19-22f9-4475-a48d-7df5dfb81ff1', title: 'Kids Red Plain Pullover Hoodie', color: 'Red' },
  { id: '96775a26-ff24-45c8-819a-3992a52060d8', title: "Cotton On Women's Grey Wellness Club Graphic Pullover Hoodie", color: 'Grey' },
  { id: '33de51c7-5a63-4ef8-93dd-164d941ed6ab', title: "Hollister Women's Teal Oversized Festive Graphic Hoodie", color: 'Teal' },
  { id: 'd1ace425-e8c6-4ebf-8840-f9d0bc7db820', title: "Cotton On Active Women's Dusty Rose Relaxed Graphic Hoodie", color: 'Rose' },
  { id: '4b304c21-dd02-4e36-af35-d4a72179615a', title: 'Kids Grey Marl Letter Graphic Pullover Hoodie', color: 'Grey' },
  { id: 'b7f7527b-5d9d-40f1-aaca-540af43f2ab3', title: 'Kids Black Peeking Cat Graphic Pullover Hoodie', color: 'Black' },
  { id: 'b22e6a0c-10c6-43f8-9f90-4c62e9faa866', title: 'Kids White California Text Graphic Pullover Hoodie', color: 'White' },
] as const;

fs.mkdirSync(reportDir, { recursive: true });
const jobItems = getDb().prepare("SELECT product_id AS id, position FROM publish_job_items WHERE job_id = ? AND status = 'failed' ORDER BY position").all(jobId) as Array<{ id: string; position: number }>;
if (jobItems.length !== 15 || jobItems.some((item, i) => item.id !== changes[i].id)) throw new Error('最近任务的失败商品与核对清单不一致');
const before = jobItems.map(({ id, position }) => {
  const record = productRepository.get(id);
  if (!record || record.joomProductId || record.status === 'published' || record.status === 'publishing') throw new Error(`商品状态不适合改草稿: ${id}`);
  return { position, id, record };
});
if (process.argv.includes('--apply')) {
  const snapshot = JSON.parse(fs.readFileSync(beforePath, 'utf8')) as typeof before;
  if (snapshot.length !== before.length || snapshot.some((entry, i) => entry.id !== before[i].id || JSON.stringify(entry.record) !== JSON.stringify(before[i].record))) {
    throw new Error('商品自方案生成后已变化，请重新核对');
  }
} else {
  fs.writeFileSync(beforePath, JSON.stringify(before, null, 2));
}

const plans = await Promise.all(before.map(async ({ id, position, record }, i) => {
  const old = productService.getEditable(record);
  const { title, color } = changes[i];
  if (title.length > 150 || !/^[\x20-\x7E]+$/.test(title) || !officialColors.includes(color)) throw new Error(`标题或色名无效: ${id}`);
  const next = { ...old, title, variants: old.variants.map((variant) => ({ ...variant, colors: color })) };
  if (new Set(next.variants.map(editableVariantKey)).size !== next.variants.length) throw new Error(`同色同码变体重复: ${id}`);
  if (new Set(next.variants.map((variant) => variant.sku)).size !== next.variants.length) throw new Error(`变体 SKU 重复: ${id}`);
  const errors = (await validateForPublish(next, { allowedColors: officialColors, checkImages: false })).filter((issue) => issue.severity === 'error');
  if (errors.length) throw new Error(`字段校验失败: ${id} ${JSON.stringify(errors)}`);
  return { id, position, oldTitle: old.title, title, oldColors: [...new Set(old.variants.map((variant) => variant.colors))], color, variantCount: next.variants.length, changedColorVariants: old.variants.filter((variant) => variant.colors !== color).length, next };
}));
fs.writeFileSync(path.join(reportDir, 'plan.json'), JSON.stringify({ jobId, checkedAt: new Date().toISOString(), items: plans.map(({ next: _next, ...item }) => item) }, null, 2));
console.log(JSON.stringify({ products: plans.length, titleChanges: plans.filter((p) => p.oldTitle !== p.title).length, changedColorVariants: plans.reduce((n, p) => n + p.changedColorVariants, 0) }));
if (!process.argv.includes('--apply')) process.exit(0);

getDb().transaction(() => {
  for (const plan of plans) {
    const saved = productRepository.update(plan.id, { edited: plan.next, status: 'edited' });
    if (!saved) throw new Error(`保存失败: ${plan.id}`);
    auditService.record({ productId: plan.id, action: 'product.optimizeTitleAndColors', summary: '修复最近一次发布失败的英文标题与 Joom 色名', before: { title: plan.oldTitle, colors: plan.oldColors }, after: { title: plan.title, color: plan.color } });
  }
})();
for (const plan of plans) {
  const saved = productRepository.get(plan.id);
  if (saved?.edited?.title !== plan.title || saved.edited.variants.length !== plan.variantCount || saved.edited.variants.some((variant, i) => variant.colors !== plan.color || variant.sku !== plan.next.variants[i].sku)) throw new Error(`回读验证失败: ${plan.id}`);
}
fs.writeFileSync(path.join(reportDir, 'applied.json'), JSON.stringify({ appliedAt: new Date().toISOString(), jobId, count: plans.length, ids: plans.map((p) => p.id) }, null, 2));
console.log(`已保存并回读 ${plans.length} 件商品`);
