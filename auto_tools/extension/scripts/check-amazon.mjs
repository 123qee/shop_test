import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundleOptions = {
  bundle: true, format: 'cjs', write: false,
  alias: { '@shared': fileURLToPath(new URL('../../shared', import.meta.url)) },
};
const bundle = await build({
  ...bundleOptions,
  entryPoints: [fileURLToPath(new URL('../src/extractors/amazon.ts', import.meta.url))],
});
const batchBundle = await build({
  ...bundleOptions,
  entryPoints: [fileURLToPath(new URL('../../shared/collect-batches.ts', import.meta.url))],
});

function load(code, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, URL, ...globals });
  return module.exports;
}

// Minimal DOM fixtures exercise the extractor without Chrome or a live backend.
function node(textContent = '', attributes = {}) {
  return { textContent, getAttribute: key => attributes[key] ?? null };
}

function page(href, { singles = {}, lists = {}, scripts = [] } = {}) {
  return load(bundle.outputFiles[0].text, {
    location: new URL(href),
    document: {
      scripts: scripts.map(textContent => ({ textContent })),
      querySelector: selector => singles[selector] ?? null,
      querySelectorAll: selector => lists[selector] ?? [],
    },
  }).amazonExtractor;
}

function card({ asin = 'B0TEST0001', title = 'Children Cotton T-Shirt', price = '£12.99', original = '£16.99' } = {}) {
  const nodes = {
    h2: node(title),
    '.a-price:not(.a-text-price) .a-offscreen': node(price),
    '.a-price.a-text-price .a-offscreen': node(original),
    'img.s-image': node('', { src: 'https://m.media-amazon.com/images/I/61TESTIMAGE._AC_SX342_.jpg' }),
  };
  return { dataset: { asin }, querySelector: selector => nodes[selector] ?? null };
}

test('Amazon UK and DE are recognized without accepting unrelated or lookalike domains', () => {
  const extractor = page('https://www.amazon.co.uk/s?k=children+t+shirt');
  for (const host of ['amazon.co.uk', 'www.amazon.co.uk', 'smile.amazon.co.uk', 'www.amazon.de']) {
    assert.equal(extractor.matches(`https://${host}/s?k=tshirt`), true, host);
  }
  for (const url of ['https://amazon.co.uk.evil.test/dp/B0TEST0001', 'https://fakeamazon.co.uk/', 'https://amazon.com/', 'invalid']) {
    assert.equal(extractor.matches(url), false, url);
  }
  for (const path of ['/dp/B0TEST0001', '/children-shirt/dp/B0TEST0001/ref=sr_1_1', '/gp/product/B0TEST0001?th=1', '/gp/aw/d/B0TEST0001']) {
    assert.equal(extractor.isDetailPage(`https://www.amazon.co.uk${path}`), true, path);
  }
  assert.equal(extractor.isDetailPage('https://www.amazon.co.uk/s?k=children+t+shirt'), false);
});

test('UK search cards keep UK links, pounds, original price, full heading and image', () => {
  const first = card();
  const extractor = page('https://www.amazon.co.uk/s?k=children+t+shirt', {
    lists: { 'div[data-component-type="s-search-result"][data-asin]': [first, card({ asin: '' })] },
  });
  assert.equal(extractor.findCards().length, 1);
  assert.equal(extractor.getCardUrl(first), 'https://www.amazon.co.uk/dp/B0TEST0001');
  const product = extractor.extractCard(first);
  assert.equal(product.source, 'amazon');
  assert.equal(product.title, 'Children Cotton T-Shirt');
  assert.equal(product.sourceProductId, 'B0TEST0001');
  assert.equal(product.sourceUrl, 'https://www.amazon.co.uk/dp/B0TEST0001');
  assert.equal(product.price.currency, 'GBP');
  assert.equal(product.price.value, 12.99);
  assert.equal(product.price.original, 16.99);
  assert.match(product.images[0], /61TESTIMAGE/);
  assert.equal(product.raw.marketplace, 'www.amazon.co.uk');
});

for (const [host, text, currency, value] of [
  ['www.amazon.co.uk', '12.99', 'GBP', 12.99],
  ['www.amazon.co.uk', '1,234.56 GBP', 'GBP', 1234.56],
  ['www.amazon.co.uk', '176,29CNY', 'CNY', 176.29],
  ['www.amazon.co.uk', '€14,95', 'EUR', 14.95],
  ['www.amazon.de', '12,99', 'EUR', 12.99],
  ['www.amazon.de', '1.234,56 €', 'EUR', 1234.56],
  ['www.amazon.de', '£9.99', 'GBP', 9.99],
]) {
  test(`${host}: price ${text} is ${value} ${currency}`, () => {
    const extractor = page(`https://${host}/s?k=tshirt`);
    const product = extractor.extractCard(card({ price: text, original: '' }));
    assert.equal(product.price.currency, currency);
    assert.equal(product.price.value, value);
    assert.equal(product.sourceUrl, `https://${host}/dp/B0TEST0001`);
  });
}

test('UK detail keeps marketplace, inline gallery, description, store, price and size/color variants', async () => {
  const extractor = page('https://www.amazon.co.uk/children-shirt/dp/B0TEST0001/ref=sr_1_1?th=1', {
    singles: {
      '#productTitle': node(' Children Cotton T-Shirt '),
      '#productDescription': node('Soft cotton for children.'),
      '#bylineInfo': node('Visit the Test Store', { href: '/stores/Test/page/123' }),
    },
    lists: {
      '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen': [node('')],
      '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-offscreen': [node('18.50')],
    },
    scripts: [JSON.stringify({
      colorImages: { initial: [{ hiRes: 'https://m.media-amazon.com/images/I/61TESTIMAGE._AC_SL1500_.jpg' }] },
      dimensions: ['size_name', 'color_name'],
      dimensionValuesDisplayData: { B0TEST0001: ['5-6 Years', 'Blue'], B0TEST0002: ['7-8 Years', 'Red'] },
    })],
  });
  const product = await extractor.extractDetail();
  assert.equal(product.sourceUrl, 'https://www.amazon.co.uk/dp/B0TEST0001');
  assert.equal(product.sourceProductId, 'B0TEST0001');
  assert.equal(product.description, 'Soft cotton for children.');
  assert.equal(product.price.currency, 'GBP');
  assert.equal(product.price.value, 18.50);
  assert.equal(product.store.name, 'Test');
  assert.equal(product.store.url, 'https://www.amazon.co.uk/stores/Test/page/123');
  assert.equal(product.images.length, 1);
  assert.equal(product.variants.length, 2);
  assert.equal(product.variants[0].options.Size, '5-6 Years');
  assert.equal(product.variants[1].options.Color, 'Red');
  assert.equal(product.raw.variantPriceSource, 'landing-asin');
  assert.equal(product.raw.displayedCurrency, 'GBP');
});

test('DE detail still keeps German links and EUR; missing title yields no product', async () => {
  const extractor = page('https://www.amazon.de/dp/B0TEST0001', {
    singles: { '#productTitle': node('Kinder T-Shirt') },
    lists: { '#corePrice_feature_div .priceToPay .a-offscreen': [node('12,99 €')] },
  });
  const product = await extractor.extractDetail();
  assert.equal(product.sourceUrl, 'https://www.amazon.de/dp/B0TEST0001');
  assert.equal(product.price.currency, 'EUR');
  assert.equal(product.price.value, 12.99);
  assert.equal(await page('https://www.amazon.co.uk/dp/B0TEST0001').extractDetail(), null);
});

test('Colour galleries bind every size to its own colour image and expose images in the picker', async () => {
  const image = id => `https://m.media-amazon.com/images/I/${id}._AC_SL1500_.jpg`;
  const extractor = page('https://www.amazon.co.uk/dp/B0TEST0001', {
    singles: { '#productTitle': node('Children T-Shirt') },
    scripts: [JSON.stringify({
      colorImages: { initial: [{ hiRes: image('BLUE') }] },
      dimensions: ['size_name', 'color_name'],
      dimensionValuesDisplayData: { B0TEST0001: ['5-6 Years', 'Blue'], B0TEST0002: ['7-8 Years', 'Blue'], B0TEST0003: ['5-6 Years', 'Red'], B0TEST0004: ['7-8 Years', 'Unknown'] },
    }), JSON.stringify({ colorImages: {
      Blue: [{ variant: 'MAIN', hiRes: image('BLUE') }],
      Red: [{ variant: 'PT01', hiRes: image('REDDETAIL') }, { variant: 'MAIN', hiRes: image('RED') }],
      Unrelated: [{ hiRes: image('UNRELATED') }],
    } })],
  });
  const product = await extractor.extractDetail();
  assert.equal(product.variants[0].image, image('BLUE'));
  assert.equal(product.variants[1].image, image('BLUE'));
  assert.equal(product.variants[2].image, image('RED'));
  assert.equal(product.variants[3].image, undefined, 'Never assign a different colour as fallback');
  assert.equal(product.images.length, 2);
  assert.ok(product.images.includes(image('RED')));
  assert.ok(!product.images.includes(image('REDDETAIL')));
  assert.ok(!product.images.includes(image('UNRELATED')));
});

test('Without named colour galleries only the same appearance inherits the landing image', async () => {
  const image = 'https://m.media-amazon.com/images/I/BLUE._AC_SL1500_.jpg';
  const product = await page('https://www.amazon.de/dp/B0TEST0001', {
    singles: { '#productTitle': node('Kinder Shirt') },
    scripts: [JSON.stringify({
      colorImages: { initial: [{ hiRes: image }] },
      dimensions: ['size_name', 'color_name', 'style_name'],
      dimensionValuesDisplayData: { B0TEST0001: ['S', 'Blue', 'Plain'], B0TEST0002: ['M', 'Blue', 'Plain'], B0TEST0003: ['S', 'Red', 'Plain'], B0TEST0004: ['S', 'Blue', 'Printed'] },
    })],
  }).extractDetail();
  assert.equal(product.variants[0].image, image);
  assert.equal(product.variants[1].image, image);
  assert.equal(product.variants[2].image, undefined);
  assert.equal(product.variants[3].image, undefined);
});

test('Malformed named image data is ignored without executing page code', async () => {
  const product = await page('https://www.amazon.co.uk/dp/B0TEST0001', {
    singles: { '#productTitle': node('T-Shirt') },
    scripts: ['{"colorImages": {"Red": malicious()}}', JSON.stringify({
      dimensions: ['size_name', 'color_name'], dimensionValuesDisplayData: { B0TEST0002: ['S', 'Red'] },
    })],
  }).extractDetail();
  assert.equal(product.variants[0].image, undefined);
});

test('Batch creation and retries accept UK links and retain URL validation', () => {
  const { collectionSourceForUrl, isBatchProductUrl } = load(batchBundle.outputFiles[0].text);
  for (const host of ['www.amazon.co.uk', 'amazon.co.uk', 'www.amazon.de']) {
    const url = `https://${host}/dp/B0TEST0001`;
    assert.equal(collectionSourceForUrl(url), 'amazon');
    assert.equal(isBatchProductUrl('amazon', url), true);
  }
  for (const url of ['https://amazon.co.uk.evil.test/dp/B0TEST0001', 'https://user:pass@amazon.co.uk/dp/B0TEST0001', 'file:///dp/B0TEST0001']) {
    assert.equal(isBatchProductUrl('amazon', url), false);
  }
});

test('Manifest grants UK permissions and injects collection UI on UK pages', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const content = manifest.content_scripts.find(entry => entry.js.includes('content.js'));
  for (const host of ['amazon.co.uk', 'amazon.de']) {
    assert.ok(manifest.host_permissions.includes(`*://*.${host}/*`));
    assert.ok(content.matches.includes(`*://*.${host}/*`));
  }
});
