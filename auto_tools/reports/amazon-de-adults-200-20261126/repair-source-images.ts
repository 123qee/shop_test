// Reversible repair through the application's repository and audit service.
// Scoped to this run's collected, unpublished, unedited Amazon records.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
import { squareImageUrl } from '../../server/src/services/image-service.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const run = JSON.parse(fs.readFileSync(path.join(root, 'run.json'), 'utf8'));
const allowed = new Set(JSON.parse(fs.readFileSync(path.join(root, 'candidate-links.json'), 'utf8')).map((x: any) => x.asin));
if (input.source !== 'amazon' || !allowed.has(input.sourceProductId) || !input.images.some((u: string) => /_CLa/i.test(u))) throw Error('Not an observed composite-image product in this run');
const outcome = getDb().transaction(() => {
  const before = productRepository.findCollected(input);
  if (!before || Date.parse(before.createdAt) < Date.parse(run.started_at)) throw Error('Outside current collection run');
  if (before.edited || before.joomProductId) throw Error('Refusing to change an edited or published record');
  const decode = (url: string) => { try { return new URL(url).searchParams.get('url') || url; } catch { return url; } };
  if (before.collected.images.some((u) => /_CLa/i.test(decode(u)))) return { repaired: false, id: before.id };
  const images = input.images.map((u: string) => squareImageUrl(u));
  const oldMain = before.collected.images[0];
  const variants = before.collected.variants.map((v) => v.image === oldMain ? { ...v, image: images[0] } : v);
  const collected = { ...before.collected, images, variants, raw: { ...before.collected.raw, sourceImagesPreserved: true, imageRepairObservedAt: input.raw?.observedAt } };
  const result = { repaired: true, id: before.id, asin: input.sourceProductId, before: before.collected.images[0], after: images[0] };
  if (process.argv.includes('--dry-run')) return result;
  const backup = path.join(root, 'image-repair-backups');
  fs.mkdirSync(backup, { recursive: true });
  const filename = path.join(backup, before.id + '.json');
  if (!fs.existsSync(filename)) fs.writeFileSync(filename, JSON.stringify(before, null, 2));
  productRepository.update(before.id, { collected });
  auditService.record({ productId: before.id, action: 'collect.images.repair', summary: 'Preserved observed Amazon composite print URLs', before: { images: before.collected.images }, after: { images } });
  return result;
}).immediate();
console.log(JSON.stringify(outcome));
