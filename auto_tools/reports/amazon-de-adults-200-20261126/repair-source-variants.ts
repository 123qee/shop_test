// Restore missing source sizes from browser-observed product details.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
import { squareImageUrl } from '../../server/src/services/image-service.js';
const root = path.dirname(fileURLToPath(import.meta.url));
const run = JSON.parse(fs.readFileSync(path.join(root, 'run.json'), 'utf8'));
const allowed = new Set(JSON.parse(fs.readFileSync(path.join(root, 'candidate-links.json'), 'utf8')).map((x: any) => x.asin));
for (const filename of process.argv.slice(2).filter(x => x !== '--dry-run')) {
  const input = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (input.source !== 'amazon' || !allowed.has(input.sourceProductId) || !input.variants?.length || !input.variants.every((v: any) => v.options?.Size)) throw Error('Missing observed source sizes or outside task');
  const result = getDb().transaction(() => {
    const before = productRepository.findCollected(input);
    if (!before || Date.parse(before.createdAt) < Date.parse(run.started_at) || before.edited || before.joomProductId) throw Error('Record is outside current unedited, unpublished run');
    if (before.collected.variants.some(v => v.options?.Size)) return { repaired: false, asin: input.sourceProductId };
    const variants = input.variants.map((v: any) => ({ ...v, ...(v.image ? { image: squareImageUrl(v.image) } : {}) }));
    if (!process.argv.includes('--dry-run')) {
      const backup = path.join(root, 'variant-repair-backups'); fs.mkdirSync(backup, { recursive: true });
      const target = path.join(backup, before.id + '.json');
      if (!fs.existsSync(target)) fs.writeFileSync(target, JSON.stringify(before, null, 2));
      productRepository.update(before.id, { collected: { ...before.collected, variants, raw: { ...before.collected.raw, observedProductFacts: input.raw?.observedProductFacts, observedSizeRepairAt: input.raw?.observedAt, variantCount: variants.length } } });
      auditService.record({ productId: before.id, action: 'collect.variants.repair', summary: 'Restored missing sizes from observed Amazon source data', before: { variants: before.collected.variants }, after: { variants } });
    }
    return { repaired: true, asin: input.sourceProductId, variants: variants.length };
  }).immediate();
  console.log(JSON.stringify(result));
}
