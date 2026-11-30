import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../src/config/index.js';
import { orderCloudKey } from '../src/orders/cloud-key.js';
import { dedupeAmazonImageUrls, normalizeAmazonImageUrl, type AmazonImageGallery } from '../../shared/amazon-images.js';
import type { CollectedProduct, EditableProduct } from '../../shared/types.js';

/** Read-only by default. Evidence contains only galleries observed on the original Amazon pages. */
const evidenceIndex = process.argv.indexOf('--evidence');
if (evidenceIndex < 0 || !process.argv[evidenceIndex + 1]) throw new Error('Usage: dedupe-amazon-images.ts --evidence <galleries.json> [--apply]');
const evidencePath = path.resolve(process.argv[evidenceIndex + 1]);
const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8')) as Array<{ id: string; asin: string; gallery?: AmazonImageGallery; error?: string }>;
const apply = process.argv.includes('--apply');
const galleries = new Map(evidence.filter((item) => item.gallery?.images.length).map((item) => [item.id, item]));

// Shared static image IDs (e.g. size charts) can be reused across products. Reject conflicting mappings.
const aliases = new Map<string, string>();
const ambiguous = new Set<string>();
for (const item of galleries.values()) {
  for (const [from, to] of Object.entries(item.gallery!.aliases)) {
    const key = normalizeAmazonImageUrl(from);
    const target = normalizeAmazonImageUrl(to);
    if (!key || !target || ambiguous.has(key)) continue;
    if (aliases.has(key) && aliases.get(key) !== target) { aliases.delete(key); ambiguous.add(key); }
    else aliases.set(key, target);
  }
}
const confirmedAliases = Object.fromEntries(aliases);
const db = new Database(config.dbPath, { readonly: !apply });
db.pragma('busy_timeout = 10000');
db.function('order_cloud_key', { deterministic: true }, (platform: string, orderId: string, lineId: string) => orderCloudKey(platform, orderId, lineId));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = apply ? `${config.dbPath}.before-amazon-image-dedupe-${stamp}` : undefined;
if (backupPath) await db.backup(backupPath);

interface Row { id: string; collected: string; edited: string | null }
const changes: Array<{ id: string; asin: string; collectedBefore: number; collectedAfter: number; editedBefore: number | null; editedAfter: number | null }> = [];
let scanned = 0;
const run = () => {
  // Read fresh rows inside the write transaction so concurrent user edits are preserved.
  const rows = db.prepare("SELECT id, collected, edited FROM products WHERE json_extract(collected, '$.source') = 'amazon'").all() as Row[];
  scanned = rows.length;
  for (const row of rows) {
    const collected = JSON.parse(row.collected) as CollectedProduct;
    const edited = row.edited ? JSON.parse(row.edited) as EditableProduct : null;
    const evidenceForProduct = galleries.get(row.id);
    const localAliases = evidenceForProduct?.asin === collected.sourceProductId ? evidenceForProduct.gallery!.aliases : {};
    const mapping = { ...confirmedAliases, ...localAliases };
    const images = dedupeAmazonImageUrls(collected.images, mapping);
    const editedImages = edited ? dedupeAmazonImageUrls(edited.images, mapping) : null;
    if (images.length === collected.images.length && (!edited || editedImages!.length === edited.images.length)) continue;
    // Store only mappings relevant to this product; never add live-page photos back to a user-edited list.
    const keys = new Set([...collected.images, ...(edited?.images ?? [])].map(normalizeAmazonImageUrl));
    const relevantAliases = Object.fromEntries(Object.entries(mapping).filter(([from]) => keys.has(from)));
    const raw = collected.raw && typeof collected.raw === 'object' ? collected.raw : {};
    const nextCollected = { ...collected, images, raw: { ...raw, amazonImageAliases: relevantAliases } };
    const nextEdited = edited ? { ...edited, images: editedImages! } : null;
    changes.push({ id: row.id, asin: collected.sourceProductId, collectedBefore: collected.images.length, collectedAfter: images.length, editedBefore: edited?.images.length ?? null, editedAfter: editedImages?.length ?? null });
    if (!apply) continue;
    const now = new Date().toISOString();
    db.prepare('UPDATE products SET collected = ?, edited = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextCollected), nextEdited ? JSON.stringify(nextEdited) : null, now, row.id);
    db.prepare('INSERT INTO audit_logs (id, product_id, action, summary, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), row.id, 'product.dedupeAmazonImages', '按 Amazon 原页图库对应关系清理重复图片，保留高清图和原顺序',
        JSON.stringify({ collected: collected.images, edited: edited?.images ?? null }),
        JSON.stringify({ collected: images, edited: editedImages, evidencePath }), now);
  }
};
if (apply) db.transaction(run).immediate(); else run();
db.close();
const report = {
  mode: apply ? 'apply' : 'dry-run', scanned, checkedGalleries: galleries.size, unavailableGalleries: evidence.filter((item) => item.error).length,
  changedProducts: changes.length,
  removedCollectedImages: changes.reduce((sum, item) => sum + item.collectedBefore - item.collectedAfter, 0),
  removedEditedImages: changes.reduce((sum, item) => sum + (item.editedBefore ?? 0) - (item.editedAfter ?? 0), 0),
  backupPath, changes,
};
const reportPath = path.join(path.dirname(evidencePath), `${apply ? 'applied' : 'preview'}-${stamp}.json`);
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, changes: undefined, reportPath }, null, 2));
