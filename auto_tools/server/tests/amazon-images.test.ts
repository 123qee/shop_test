import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { amazonGalleryFromScripts, amazonImageAliasesFromRaw, dedupeAmazonImageUrls, normalizeAmazonImageUrl } from '../../shared/amazon-images.js';
import { amazonExtractor } from '../../extension/src/extractors/amazon.js';
import { normalizeCollectedImages, squareImageUrl } from '../src/services/image-service.js';

const image = (id: string, suffix = '_AC_SL1500_') => `https://m.media-amazon.com/images/I/${id}.${suffix}.jpg`;
const pairs = [
  ['61ytL59R4QL', '41tGP985E9L'], ['61j2RqVVtmL', '41008ZNEnlL'], ['71NIjsWzWtL', '41mMXNxLnoL'],
  ['617o+WeuYuL', '41TbsGKsJXL'], ['71UptpBAVZL', '51tOLMS2CVL'],
];
const entries = pairs.map(([hi, thumb]) => ({ hiRes: image(hi, '_AC_SL1333_'), thumb: image(thumb, '_AC_SR38,50_'), large: image(thumb, '_AC_') }));
const inline = (value: unknown) => `'colorImages': { 'initial': A.$.parseJSON('${JSON.stringify(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}') }`;
const composite = 'https://m.media-amazon.com/images/I/B1pppR4gVKL._CLa%7C2140%2C2000%7C71oJKuRymcL.png%7C0%2C0%2C2140%2C2000%2B0.0%2C0.0%2C2140.0%2C2000.0_AC_SL1500_.png';

test('Amazon initial gallery maps thumbnail IDs to their actual high-resolution photo (10 → 5)', () => {
  const gallery = amazonGalleryFromScripts([inline(entries)]);
  assert.deepEqual(gallery.images, pairs.map(([hi]) => image(hi)));
  const legacy = [...pairs.map(([hi]) => image(hi)), ...pairs.map(([, thumb]) => image(thumb))].map(squareImageUrl);
  assert.deepEqual(dedupeAmazonImageUrls(legacy, gallery.aliases), legacy.slice(0, 5));
});

test('Amazon composite display sizes and size-chart thumbnail dedupe without losing artwork (4 → 2)', () => {
  const small = composite.replace('_AC_SL1500_', '_AC_SX342_SY445_QL70_ML2_');
  const gallery = amazonGalleryFromScripts([inline([
    { hiRes: composite, large: small }, { hiRes: image('71hYFkqWXKL'), thumb: image('41eG8PWzzQL') },
  ])]);
  const legacy = [composite, small, image('71hYFkqWXKL'), image('41eG8PWzzQL')].map(squareImageUrl);
  assert.deepEqual(dedupeAmazonImageUrls(legacy, gallery.aliases), [legacy[0], legacy[2]]);
  const normalized = normalizeAmazonImageUrl(composite)!;
  assert.match(normalized, /71oJKuRymcL\.png/);
  assert.match(normalized, /\.png$/);
  assert.equal(normalizeAmazonImageUrl(small), normalized);
  assert.notEqual(normalizeAmazonImageUrl(composite.replace('71oJKuRymcL', 'OTHERART')), normalized);
  assert.equal(normalizeAmazonImageUrl(squareImageUrl(squareImageUrl(composite))), normalized);
});

test('Only initial gallery is read; null hiRes falls back per entry and escaped strings are parsed safely', () => {
  const values = [{ hiRes: null, large: image('FALLBACK'), altText: "shirt's [detail]" }, ...entries];
  const gallery = amazonGalleryFromScripts([inline(values) + `; other = {"hiRes":"${image('UNRELATED')}"}`]);
  assert.equal(gallery.images.length, 6);
  assert.equal(gallery.images[0], image('FALLBACK'));
  assert.ok(!gallery.images.includes(image('UNRELATED')));
  assert.deepEqual(amazonGalleryFromScripts([`"colorImages":{"initial":${JSON.stringify(entries)},"Red":[{"hiRes":"${image('RED')}"}]}`]).images, pairs.map(([hi]) => image(hi)));
  assert.deepEqual(amazonGalleryFromScripts(["'colorImages': {'initial': invalid()} "]), { images: [], aliases: {} });
});

test('Dedupe preserves custom image order, distinct designs and manually removed images', () => {
  const { aliases } = amazonGalleryFromScripts([inline(entries)]);
  const custom = 'https://example.com/custom.jpg';
  const before = [image(pairs[1][1]), custom, image(pairs[0][0]), image(pairs[1][0])];
  assert.deepEqual(dedupeAmazonImageUrls(before, aliases), [image(pairs[1][0]), custom, image(pairs[0][0])]);
  assert.deepEqual(dedupeAmazonImageUrls([custom], aliases), [custom]);
  assert.deepEqual(dedupeAmazonImageUrls([composite, composite.replace('71oJKuRymcL', 'OTHERART')]), [composite, composite.replace('71oJKuRymcL', 'OTHERART')]);
  assert.equal(normalizeAmazonImageUrl('https://media-amazon.com.example.org/images/I/A.jpg'), null);
  assert.equal(normalizeAmazonImageUrl('not a url'), null);
});

test('The full detail extractor does not append DOM thumbnails after a valid gallery', async () => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://www.amazon.de/dp/B00D1RT9Z6' } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    scripts: [{ textContent: inline(entries) }],
    querySelector: (selector: string) => selector === '#productTitle' ? { textContent: 'Ich Wars Nicht' } : null,
    querySelectorAll: (selector: string) => selector === '#altImages img' ? pairs.map(([, id]) => ({ getAttribute: () => image(id) })) : [],
  } });
  try {
    const product = await amazonExtractor.extractDetail!();
    assert.deepEqual(product?.images, pairs.map(([hi]) => image(hi)));
    assert.equal(Object.keys(amazonImageAliasesFromRaw(product!.raw) as object).length, 5);
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation); else Reflect.deleteProperty(globalThis, 'location');
  }
});

test('Old Amazon draft saves cannot reintroduce aliases, and manually deleted images stay deleted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amazon-image-editing-'));
  const previousDbPath = process.env.DB_PATH;
  process.env.DB_PATH = join(dir, 'test.db');
  const { productRepository } = await import('../src/repositories/product-repository.js');
  const { productService, deriveEditable } = await import('../src/services/product-service.js');
  const { getDb } = await import('../src/db/index.js');
  try {
    const gallery = amazonGalleryFromScripts([inline(entries)]);
    const collected = {
      source: 'amazon' as const, sourceUrl: 'https://www.amazon.de/dp/B00D1RT9Z6', sourceProductId: 'B00D1RT9Z6', title: 'Cotton Shirt',
      images: [image(pairs[0][0]), image(pairs[0][1]), image(pairs[1][0])],
      variants: [{ sourceSkuId: 'SKU-1', options: { Color: 'Black', Size: 'M' } }], attributes: {}, raw: { amazonImageAliases: gallery.aliases },
    };
    const record = productRepository.create(collected);
    assert.equal(productService.getEditable(record).images.length, 2);
    const draft = deriveEditable(collected);
    const saved = productService.saveEdited(record.id, { ...draft, images: [collected.images[1], collected.images[2], collected.images[0]] })!;
    assert.deepEqual(saved.edited!.images, [collected.images[0], collected.images[2]]);
    assert.equal(saved.edited!.variants[0].sku, draft.variants[0].sku);
    const reduced = productService.saveEdited(record.id, { ...saved.edited!, images: [collected.images[2]] })!;
    assert.deepEqual(productService.getEditable(reduced).images, [collected.images[2]]);
    assert.deepEqual(productRepository.get(record.id)!.collected.images, collected.images);
  } finally {
    getDb().close();
    rmSync(dir, { recursive: true, force: true });
    if (previousDbPath === undefined) delete process.env.DB_PATH; else process.env.DB_PATH = previousDbPath;
  }
});

test('Collection normalization dedupes before probing/proxying and retains variant records', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => { calls.push(url); return new Response('', { status: 404 }); }) as typeof fetch;
  try {
    const gallery = amazonGalleryFromScripts([inline(entries.slice(0, 1))]);
    const variants = [{ image: image(pairs[0][0]), sourceSkuId: 'first' }, { image: image(pairs[0][0]), sourceSkuId: 'second' }];
    const normalized = await normalizeCollectedImages({ source: 'amazon', images: [image(pairs[0][0]), image(pairs[0][1])], variants, raw: { amazonImageAliases: gallery.aliases } });
    assert.deepEqual(normalized.images, [squareImageUrl(image(pairs[0][0]))]);
    assert.deepEqual(calls, [image(pairs[0][0])]);
    assert.equal(normalized.variants.length, 2);
    assert.equal(normalized.variants[1].sourceSkuId, 'second');
  } finally { globalThis.fetch = originalFetch; }
});
