import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CollectedProduct } from '@shared/types';
import { normalizeAmazonImageUrl } from '../../shared/amazon-images';

test('Amazon recollection fills missing SKU images without replacing saved edits or existing images', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'amazon-variant-images-'));
  process.env.DB_PATH = join(dir, 'app.db');
  const { getDb } = await import('../src/db/index');
  const { productRepository: repo } = await import('../src/repositories/product-repository');
  const { collectService, mergeMissingAmazonVariantImages } = await import('../src/services/collect-service');
  const { productService } = await import('../src/services/product-service');
  const image = (color: string) => `https://m.media-amazon.com/images/I/${color}._AC_SL1500_.jpg`;
  const collected: CollectedProduct = {
    source: 'amazon', sourceProductId: 'B0TEST0001', sourceUrl: 'https://www.amazon.co.uk/dp/B0TEST0001',
    title: 'Original Title', generatedSku: 'existing-product-sku', images: [image('BLUE')], attributes: {},
    variants: [
      { sourceSkuId: 'B0TEST0001', options: { Size: 'S', Color: 'Blue' }, image: image('BLUE') },
      { sourceSkuId: 'B0TEST0002', options: { Size: 'M', Color: 'Blue' } },
      { sourceSkuId: 'B0TEST0003', options: { Size: 'S', Color: 'Red' } },
    ],
  };
  const incoming: CollectedProduct = { ...collected, title: 'New title must not replace old', variants: collected.variants.map((variant, index) => ({ ...variant, image: image(index === 2 ? 'RED' : 'BLUE') })) };
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }));
  try {
    const original = repo.create(collected);
    const edited = productService.getEditable(original);
    edited.variants[0].image = 'https://example.com/manually-selected.jpg';
    repo.update(original.id, { edited });
    const savedEdited = repo.get(original.id)!.edited;
    const result = await collectService.collect(incoming);
    assert.equal(result.duplicate, true);
    assert.equal(result.record.id, original.id);
    assert.equal(result.record.collected.generatedSku, 'existing-product-sku');
    assert.equal(result.record.collected.title, 'Original Title');
    assert.equal(result.record.collected.variants[0].image, image('BLUE'));
    assert.equal(normalizeAmazonImageUrl(result.record.collected.variants[1].image), image('BLUE'));
    assert.equal(normalizeAmazonImageUrl(result.record.collected.variants[2].image), image('RED'));
    assert.equal(result.record.collected.images.length, 2, 'Equivalent direct and proxy images stay deduplicated');
    assert.ok(result.record.collected.variants.every(variant => result.record.collected.images.includes(variant.image!)));
    assert.deepEqual(result.record.edited, savedEdited);
    assert.equal(repo.count(), 1);
    assert.equal(getDb().prepare("SELECT count(*) FROM audit_logs WHERE product_id=? AND action='collect.variant-images'").pluck().get(original.id), 1);
    assert.equal((await collectService.collect(incoming)).record.id, original.id);
    assert.equal(mergeMissingAmazonVariantImages(result.record.collected, incoming), null);
    const wrongColor = { ...incoming, variants: [{ sourceSkuId: 'B0TEST0002', options: { Size: 'M', Color: 'Red' }, image: image('RED') }] };
    assert.equal(mergeMissingAmazonVariantImages(collected, wrongColor), null);
  } finally {
    getDb().close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Target sizes inherit only an unambiguous same-colour image, retaining explicit images and SKUs', async () => {
  const { reconcileTargetSizes } = await import('../src/services/defaults');
  const variants = [
    { sku: 'blue-s', colors: 'Blue', size: 'S', price: 5, inventory: 9 },
    { sku: 'blue-m', colors: 'Blue', size: 'M', price: 5, inventory: 9, image: 'blue.jpg' },
    { sku: 'red-s', colors: 'Red', size: 'S', price: 5, inventory: 9 },
    { sku: 'red-m', colors: 'Red', size: 'M', price: 5, inventory: 9, image: 'red.jpg' },
  ];
  const result = reconcileTargetSizes(variants, ['S', 'M', 'L']);
  assert.equal(result.length, 6);
  assert.ok(result.filter(variant => variant.colors === 'Blue').every(variant => variant.image === 'blue.jpg'));
  assert.ok(result.filter(variant => variant.colors === 'Red').every(variant => variant.image === 'red.jpg'));
  assert.equal(result[0].sku, 'blue-s');
  assert.equal(result[1].sku, 'blue-m');
  assert.equal(new Set(result.map(variant => variant.sku)).size, 6);
  const ambiguous = reconcileTargetSizes([
    { ...variants[0], image: 'small.jpg' }, { ...variants[1], image: 'medium.jpg' },
    { ...variants[0], sku: 'blue-l', size: 'L' },
  ], ['S', 'M', 'L']);
  assert.equal(ambiguous[0].image, 'small.jpg');
  assert.equal(ambiguous[1].image, 'medium.jpg');
  assert.equal(ambiguous[2].image, undefined);
});
