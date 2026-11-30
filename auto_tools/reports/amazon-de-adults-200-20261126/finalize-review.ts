// Persist this batch's source review without changing templates or publish state.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
const root = path.dirname(fileURLToPath(import.meta.url));
const checkpoint = JSON.parse(fs.readFileSync(path.join(root, 'checkpoint-current.json'), 'utf8'));
const run = JSON.parse(fs.readFileSync(path.join(root, 'run.json'), 'utf8'));
const baseline = new Set(JSON.parse(fs.readFileSync(path.join(root, 'baseline-amazon.json'), 'utf8')).map((x: any) => x.id));
const qualified = checkpoint.records.filter((r: any) => r.category);
if (qualified.length !== 200 || new Set(qualified.map((r: any) => r.collected.sourceProductId)).size !== 200) throw Error('Exactly 200 unique qualified records are required');
const dry = process.argv.includes('--dry-run');
const reviewedAt = new Date().toISOString();
const result = getDb().transaction(() => {
  let groupChanges = 0;
  for (const r of checkpoint.records) {
    const before = productRepository.get(r.id);
    if (!before || baseline.has(before.id) || before.collected.source !== 'amazon' || before.collected.sourceProductId !== r.collected.sourceProductId || Date.parse(before.createdAt) < Date.parse(run.started_at) || before.edited || before.joomProductId) throw Error('Record has changed or is outside current unpublished run');
    let grouping = before.grouping;
    if (r.category) {
      const kind = r.category === 'adult-crew-sweatshirt' ? 'sweat' : 'top';
      if (!grouping || grouping.groupId.startsWith('kids-') || !grouping.groupId.endsWith(kind)) {
        const title = before.collected.title.toLowerCase();
        const women = /\b(women|womens|woman|female|ladies|damen)\b/.test(title);
        const men = /\b(men|mens|man|male|herren)\b/.test(title);
        const prefix = men !== women ? men ? 'men-' : 'women-' : '';
        grouping = { ...grouping, groupId: (prefix + kind) as any, material: grouping?.material ?? 'unknown', source: 'manual', reason: '采集复核：成人尺码及商品主图已核对，按实际长袖/圆领卫衣结构归类' };
        groupChanges++;
      }
    }
    if (!r.category && !r.qualityExclusion) throw Error('Unreviewed record in checkpoint');
    const review = { task: 'amazon-de-adults-200-20261126', status: r.category ? 'qualified' : 'excluded', audience: 'adult', category: r.category, reason: r.category ? '成人尺码、圆领长袖/卫衣主图及去重复核通过' : r.qualityExclusion, reviewedAt };
    if (!dry) {
      const backups = path.join(root, 'review-backups'); fs.mkdirSync(backups, { recursive: true });
      const file = path.join(backups, before.id + '.json');
      if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(before, null, 2));
      productRepository.update(before.id, { grouping, collected: { ...before.collected, raw: { ...before.collected.raw, collectionReview: review } } });
      auditService.record({ productId: before.id, action: 'collect.review', summary: r.category ? '德国成人款采集：复核通过' : '德国成人款采集：候选未计入', before: { grouping: before.grouping, collectionReview: before.collected.raw?.collectionReview }, after: { grouping, collectionReview: review } });
    }
  }
  return { dryRun: dry, qualified: qualified.length, excluded: checkpoint.records.length - qualified.length, correctedGroups: groupChanges };
}).immediate();
console.log(JSON.stringify(result));
