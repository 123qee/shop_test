import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackToSourceImage, imagePreviewSource, sizedImageSource } from '../../web/src/image-utils';

test('分拣主图和缩略图按大小请求，解开已知 CDN 代理且不修改原始地址', () => {
  const asos = 'https://images.asos-media.com/products/shirt/123-1-black?wid=1000&foo=keep';
  const nested = `https://wsrv.nl/?url=${encodeURIComponent(`https://wsrv.nl/?url=${encodeURIComponent(asos)}&w=1200`)}&w=1200`;
  // ASOS 图床只缓存官网尺寸，查询串要与官网一字不差（$ 不能被编码成 %24，多余参数也会导致不命中）。
  for (const url of [asos, nested]) {
    assert.equal(sizedImageSource(url, 'preview'), 'https://images.asos-media.com/products/shirt/123-1-black?$n_960w$&wid=952&fit=constrain');
    assert.equal(sizedImageSource(url, 'thumb'), 'https://images.asos-media.com/products/shirt/123-1-black?$n_320w$&wid=317&fit=constrain');
  }
  assert.equal(new URL(asos).searchParams.get('wid'), '1000');
  const allegro = 'https://a.allegroimg.com/original/fixture-photo';
  const wrapped = `https://wsrv.nl/?url=${encodeURIComponent(allegro)}&w=1200&h=1200`;
  for (const url of [allegro, wrapped]) {
    assert.equal(sizedImageSource(url, 'preview'), 'https://a.allegroimg.com/s720/fixture-photo');
    assert.equal(sizedImageSource(url, 'thumb'), 'https://a.allegroimg.com/s256/fixture-photo');
  }
  const proxy = `https://wsrv.nl/?url=${encodeURIComponent('https://ae01.alicdn.com/fixture.jpg')}&w=1200&h=1200&fit=contain&q=95`;
  const preview = new URL(sizedImageSource(proxy, 'preview'));
  const thumb = new URL(sizedImageSource(proxy, 'thumb'));
  assert.equal(preview.searchParams.get('w'), '800');
  assert.equal(preview.searchParams.get('h'), '800');
  assert.equal(preview.searchParams.get('q'), '80');
  assert.equal(thumb.searchParams.get('w'), '200');
  assert.equal(thumb.searchParams.get('q'), '75');
  assert.equal(preview.searchParams.get('url'), 'https://ae01.alicdn.com/fixture.jpg');
  assert.equal(preview.searchParams.get('fit'), 'contain');
  assert.equal(new URL(proxy).searchParams.get('w'), '1200');
  for (const url of ['https://cdn.example.test/image.jpg', '/api/image/fixture', 'not a URL']) {
    assert.equal(sizedImageSource(url, 'preview'), url);
    assert.equal(sizedImageSource(url, 'thumb'), url);
  }
});

test('Ozon、Amazon、速卖通分拣图直连平台 CDN 的缩小版本，不经过 wsrv', () => {
  const wsrv = (source: string, extra = '&w=1200&h=1200&fit=contain&cbg=fff&output=jpg&q=95') => `https://wsrv.nl/?url=${encodeURIComponent(source)}${extra}`;
  const cases: Array<[source: string, preview: string, thumb: string]> = [
    ['https://ir-20.ozonstatic.cn/s3/multimedia-1-6/13611551982.jpg',
      'https://ir-20.ozonstatic.cn/s3/multimedia-1-6/wc800/13611551982.jpg',
      'https://ir-20.ozonstatic.cn/s3/multimedia-1-6/wc200/13611551982.jpg'],
    ['https://ir-20.ozonstatic.cn/s3/multimedia-1-6/wc1000/13611551982.jpg',
      'https://ir-20.ozonstatic.cn/s3/multimedia-1-6/wc800/13611551982.jpg',
      'https://ir-20.ozonstatic.cn/s3/multimedia-1-6/wc200/13611551982.jpg'],
    ['https://m.media-amazon.com/images/I/71d2AkpwbUL._AC_SL1500_.jpg',
      'https://m.media-amazon.com/images/I/71d2AkpwbUL._AC_SL800_.jpg',
      'https://m.media-amazon.com/images/I/71d2AkpwbUL._AC_SL200_.jpg'],
    ['https://m.media-amazon.com/images/I/71d2AkpwbUL.jpg',
      'https://m.media-amazon.com/images/I/71d2AkpwbUL._SL800_.jpg',
      'https://m.media-amazon.com/images/I/71d2AkpwbUL._SL200_.jpg'],
    ['https://m.media-amazon.com/images/I/B10dozAUMKL._CLa%7C2140%2C2000%7CB14x5NM2swL.png%7C0%2C0%2C2140%2C2000%2B0.0%2C0.0%2C2140.0%2C2000.0_AC_SL1500_.png',
      'https://m.media-amazon.com/images/I/B10dozAUMKL._CLa%7C2140%2C2000%7CB14x5NM2swL.png%7C0%2C0%2C2140%2C2000%2B0.0%2C0.0%2C2140.0%2C2000.0_AC_SL800_.png',
      'https://m.media-amazon.com/images/I/B10dozAUMKL._CLa%7C2140%2C2000%7CB14x5NM2swL.png%7C0%2C0%2C2140%2C2000%2B0.0%2C0.0%2C2140.0%2C2000.0_AC_SL200_.png'],
    ['https://m.media-amazon.com/images/I/A18Zbr2L5LL._CLa%7C2140%2C2000%7CB1W2YbkR85L.png_AC_SX342_SY445_QL70_ML2_.png',
      'https://m.media-amazon.com/images/I/A18Zbr2L5LL._CLa%7C2140%2C2000%7CB1W2YbkR85L.png_AC_SX342_SY445_QL70_ML2_SL800_.png',
      'https://m.media-amazon.com/images/I/A18Zbr2L5LL._CLa%7C2140%2C2000%7CB1W2YbkR85L.png_AC_SX342_SY445_QL70_ML2_SL200_.png'],
    ['https://ae-pic-a1.aliexpress-media.com/kf/S8ad91a0f5adb4f4289b291565c79095bL.jpg',
      'https://ae-pic-a1.aliexpress-media.com/kf/S8ad91a0f5adb4f4289b291565c79095bL.jpg_800x800q80.jpg',
      'https://ae-pic-a1.aliexpress-media.com/kf/S8ad91a0f5adb4f4289b291565c79095bL.jpg_200x200q75.jpg'],
    ['https://ae-pic-a1.aliexpress-media.com/kf/S5427add456b54a01afe23ebdae6016717.png?has_lang=1&ver=2',
      'https://ae-pic-a1.aliexpress-media.com/kf/S5427add456b54a01afe23ebdae6016717.png_800x800q80.jpg?has_lang=1&ver=2',
      'https://ae-pic-a1.aliexpress-media.com/kf/S5427add456b54a01afe23ebdae6016717.png_200x200q75.jpg?has_lang=1&ver=2'],
    ['https://ae01.alicdn.com/kf/Sdcf5be435e804719803002d53142fc11N.jpeg_640x640.jpg_.webp',
      'https://ae01.alicdn.com/kf/Sdcf5be435e804719803002d53142fc11N.jpeg_800x800q80.jpg',
      'https://ae01.alicdn.com/kf/Sdcf5be435e804719803002d53142fc11N.jpeg_200x200q75.jpg'],
  ];
  for (const [source, preview, thumb] of cases) {
    for (const url of [source, wsrv(source), wsrv(source, '&w=550&h=550&fit=cover&output=jpg&q=90')]) {
      assert.equal(sizedImageSource(url, 'preview'), preview, url);
      assert.equal(sizedImageSource(url, 'thumb'), thumb, url);
    }
  }
  // 认不出的路径不猜 CDN 规则，继续走 wsrv 缩小。
  for (const source of ['https://ir-20.ozonstatic.cn/other/123.jpg', 'https://m.media-amazon.com/images/G/01/banner.jpg', 'https://ae01.alicdn.com/imgextra/123.jpg']) {
    assert.equal(new URL(sizedImageSource(wsrv(source), 'preview')).hostname, 'wsrv.nl', source);
  }
});

test('直连 CDN 的缩小图失败时回退到原来保存的 wsrv 地址，只回退一次', () => {
  const stored = `https://wsrv.nl/?url=${encodeURIComponent('https://ir-20.ozonstatic.cn/s3/multimedia-1-6/13611551982.jpg')}&w=1200&h=1200&fit=contain&cbg=fff&output=jpg&q=95`;
  const image = { src: sizedImageSource(stored, 'preview'), currentSrc: '', dataset: {} } as unknown as HTMLImageElement;
  assert.equal(new URL(image.src).hostname, 'ir-20.ozonstatic.cn');
  assert.equal(fallbackToSourceImage(image, stored), true);
  assert.equal(image.src, stored);
  assert.equal(fallbackToSourceImage(image, stored), false);
});

test('缩小图片失败只回退一次，原始图失败不产生循环；不同图片可独立回退', () => {
  const source = 'https://a.allegroimg.com/original/fixture';
  const image = { src: sizedImageSource(source, 'preview'), currentSrc: '', dataset: {} } as unknown as HTMLImageElement;
  assert.equal(fallbackToSourceImage(image, source), true);
  assert.equal(image.src, source);
  assert.equal(fallbackToSourceImage(image, source), false);
  const second = 'https://a.allegroimg.com/original/second';
  image.src = sizedImageSource(second, 'thumb');
  assert.equal(fallbackToSourceImage(image, second), true);
  assert.equal(image.src, second);
  assert.equal(fallbackToSourceImage(image, second), false);
  const plain = 'https://cdn.example.test/photo.jpg';
  const unchanged = { src: plain, currentSrc: plain, dataset: {} } as unknown as HTMLImageElement;
  assert.equal(fallbackToSourceImage(unchanged, plain), false);
  const asos = 'https://images.asos-media.com/products/fixture';
  image.src = sizedImageSource(asos, 'preview');
  assert.equal(fallbackToSourceImage(image, asos), true);
  assert.equal(image.src, imagePreviewSource(asos));
  assert.equal(new URL(image.src).searchParams.get('wid'), '1000');
  assert.equal(fallbackToSourceImage(image, asos), false);
});
