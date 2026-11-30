import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import sharp from '../../server/node_modules/sharp/lib/index.js';

const source = await readFile(new URL('../src/erp/aliexpress-form.ts', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('aliexpress-form.ts', source, ts.ScriptTarget.Latest, true);
const names = ['fillMarketingImages', 'makeMarketingImageFile', 'firstUploadedImage', 'waitForExistingImage',
  'uploadReplacementImage', 'validMarketingImage', 'marketingImage', 'firstProductPhoto'];
const actual = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) actual.set(node.name.text, node.getText(parsed));
  ts.forEachChild(node, visit);
}
visit(parsed);
for (const name of names) assert.ok(actual.has(name), `未找到实际营销图片函数 ${name}`);
const code = ts.transpileModule([...actual.values()].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const built = await build({ entryPoints: [new URL('../src/erp/field-utils.ts', import.meta.url).pathname], bundle: true, format: 'esm', write: false });
const { marketingImageLayout, marketingImageSources } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

test('768首图只做4.2%有限放大即可生成800方图，竖图完整保留首图并留白', () => {
  const square = marketingImageLayout(768, 768, false);
  assert.equal(square.width, 800);
  assert.equal(square.height, 800);
  assert.equal(square.scale, 800 / 768);
  const portrait = marketingImageLayout(768, 768, true);
  assert.deepEqual([portrait.width, portrait.height, portrait.drawWidth, portrait.drawHeight, portrait.left, portrait.top], [750, 1000, 750, 750, 0, 125]);
});

test('600x800竖图保留1.25倍能力；500模糊图、极细图及600方图过度放大均拒绝', () => {
  assert.equal(marketingImageLayout(600, 800, true).scale, 1.25);
  assert.equal(marketingImageLayout(600, 600, false), null);
  for (const portrait of [false, true]) {
    assert.equal(marketingImageLayout(500, 500, portrait), null);
    assert.equal(marketingImageLayout(500, 2000, portrait), null);
    assert.equal(marketingImageLayout(NaN, 800, portrait), null);
  }
});

test('正常高清方图保留分辨率，非方图等比完整置入画布而不裁切', () => {
  assert.equal(marketingImageLayout(1799, 1799, false).width, 1799);
  assert.equal(marketingImageLayout(1000, 1000, false).scale, 1);
  const layout = marketingImageLayout(800, 1066, false);
  assert.deepEqual([layout.width, layout.height, layout.drawWidth, layout.drawHeight], [800, 800, 600, 800]);
  assert.equal(layout.left, 100);
  assert.equal(layout.top, 0);
});

test('高清候选仅接受首图同一资产，拒绝后续尺码表、其他设计及不同图片ID', () => {
  const current = 'https://ae01.aliexpress-media.com/kf/first.jpg_768x768.jpg?id=first';
  const original = 'https://ae01.aliexpress-media.com/kf/first.jpg?id=first';
  const candidates = marketingImageSources(current, [original, original,
    'https://ae01.aliexpress-media.com/kf/size-chart.jpg?id=first',
    'https://ae01.aliexpress-media.com/kf/other-design.jpg?id=first',
    'https://ae01.aliexpress-media.com/kf/first.jpg?id=second',
    'https://different.example.test/kf/first.jpg?id=first']);
  assert.deepEqual(candidates, [original, current]);
  const many = marketingImageSources(original, Array.from({ length: 20 }, (_, i) => `${original}&width=${1000 + i}`));
  assert.equal(many.length, 8);
  assert.equal(many.at(-1), original, '候选数量受限时仍必须保留原首图回退');
});

const png = (width, height) => sharp({ create: { width, height, channels: 4, background: '#e11d48' } }).png().toBuffer();
const source768 = 'https://ae01.aliexpress-media.com/kf/first.jpg_768x768.jpg';
const sourceOriginal = 'https://ae01.aliexpress-media.com/kf/first.jpg';

function harness(buffers, { initialSquare = null, replacementLabels = ['更换图片', '编辑图片', '一键美图', 'AI图片'] } = {}) {
  const events = [], fetches = [], bitmaps = [];
  let activeDialog = null;
  const slots = [false, true].map(portrait => ({ portrait, firstImage: portrait ? null : initialSquare,
    appendedPreview: { naturalWidth: 2048, naturalHeight: 2048 }, files: null }));
  const menus = new Map();
  const open = slot => {
    events.push([slot.portrait, 'open']);
    let preview = null;
    const input = {
      set files(value) { slot.files = value; events.push([slot.portrait, 'inner-files']); },
      dispatchEvent(event) {
        assert.equal(event.type, 'change');
        assert.equal(event.bubbles, true);
        slot.files[0].arrayBuffer().then(bytes => sharp(Buffer.from(bytes)).metadata()).then(meta => {
          preview = { naturalWidth: meta.width, naturalHeight: meta.height, complete: true };
        });
      },
    };
    activeDialog = {
      slot, classList: { contains: name => name === 'imgUploadIng-dialog' },
      querySelector: selector => selector === '#tab-local' ? { classList: { contains: () => false }, click() {} }
        : selector === 'input[type="file"][multiple]' ? input : null,
      querySelectorAll: selector => selector === '.upload-img-list-content img' && preview ? [preview] : [],
      get preview() { return preview; },
    };
  };
  for (const slot of slots) {
    const menuId = `menu-${slot.portrait}`;
    const opener = { getAttribute: name => name === 'aria-controls' ? menuId : null,
      dispatchEvent: event => { assert.equal(event.type, 'mouseenter'); events.push([slot.portrait, 'replace-menu']); } };
    const dropdown = { querySelector: selector => selector === '.el-dropdown-selfdefine' ? opener : null };
    menus.set(menuId, { querySelectorAll: () => replacementLabels.map(label => ({ innerText: label, click: () => {
      assert.ok(['更换图片', '替换图片'].includes(label), '不能误点编辑、美图或AI图片');
      open(slot);
    } })) });
    const first = { querySelector: selector => selector === '.hasImg-upload > img' ? slot.firstImage
      : selector === '.upload-contain .canUpload' ? slot.firstImage ? null : { click: () => open(slot) }
        : selector === '.hasImg-upload .el-dropdown' && slot.firstImage ? dropdown : null };
    slot.querySelector = selector => {
      if (selector === '.imgUpload') return first;
      if (selector.includes('input')) assert.fail('不能写入营销图外层追加上传 input');
      return null;
    };
  }
  const context = vm.createContext({
    URL, marketingImageLayout, marketingImageSources, assertSameProduct() {},
    panel: { classList: { add() {}, remove() {} } }, refresh() {},
    isVisible: () => true, visibleMarketingEditor: () => null,
    visibleDialog: predicate => activeDialog && (!predicate || predicate(activeDialog)) ? activeDialog : null,
    marketingSlot: portrait => slots[Number(portrait)],
    Event: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    MouseEvent: class { constructor(type) { this.type = type; } },
    DataTransfer: class { constructor() { this.files = []; this.items = { add: file => this.files.push(file) }; } },
    File: class extends Blob { constructor(parts, name, options) { super(parts, options); this.name = name; } },
    fetch: async (url, options) => {
      fetches.push(url);
      assert.equal(options.credentials, 'omit');
      return { ok: buffers.has(url), status: buffers.has(url) ? 200 : 404, blob: async () => new Blob([buffers.get(url)]) };
    },
    createImageBitmap: async blob => {
      const bytes = Buffer.from(await blob.arrayBuffer());
      const meta = await sharp(bytes).metadata();
      const bitmap = { width: meta.width, height: meta.height, bytes, closed: false, close() { this.closed = true; } };
      bitmaps.push(bitmap);
      return bitmap;
    },
    document: {
      getElementById: id => menus.get(id),
      createElement: tag => {
        assert.equal(tag, 'canvas');
        let draw;
        const ctx = { fillStyle: '', fillRect() { assert.equal(this.fillStyle, '#fff'); },
          drawImage(bitmap, x, y, width, height) { draw = { bitmap, x, y, width, height }; } };
        const canvas = { width: 0, height: 0,
          getContext(type, ...options) { assert.equal(type, '2d'); assert.equal(options.length, 0, '不使用实验性 volatile Canvas'); return ctx; },
          toBlob(callback, type) {
            assert.equal(type, 'image/png');
            assert.ok(draw.x >= 0 && draw.y >= 0 && draw.x + draw.width <= canvas.width && draw.y + draw.height <= canvas.height, '完整图像须处于画布内');
            sharp(draw.bitmap.bytes).resize(draw.width, draw.height).png().toBuffer().then(resized =>
              sharp({ create: { width: canvas.width, height: canvas.height, channels: 4, background: '#fff' } })
                .composite([{ input: resized, left: Math.floor(draw.x), top: Math.floor(draw.y) }]).png().toBuffer())
              .then(bytes => callback(new Blob([bytes], { type })), () => callback(null));
          },
        };
        return canvas;
      },
    },
    waitFor: async read => {
      for (let attempt = 0; attempt < 300; attempt++) {
        const result = read();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      return null;
    },
    clickText: (dialog, text) => {
      assert.equal(text, '确认上传');
      assert.equal(dialog, activeDialog);
      assert.ok(dialog.preview);
      events.push([dialog.slot.portrait, 'confirm']);
      dialog.slot.firstImage = { ...dialog.preview, src: 'https://images.example.test/saved.png' };
      activeDialog = null;
    },
  });
  vm.runInContext(code, context);
  return { context, slots, events, fetches, bitmaps };
}

test('生成文件解码后的实际尺寸为800x800和750x1000，白边完整保留原图', async () => {
  const h = harness(new Map([[source768, await png(768, 768)]]));
  for (const portrait of [false, true]) {
    const result = await h.context.makeMarketingImageFile({ src: source768 }, portrait);
    const bytes = Buffer.from(await result.file.arrayBuffer());
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.width, meta.height], portrait ? [750, 1000] : [800, 800]);
    if (portrait) {
      const { data } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([...data.subarray(0, 3)], [255, 255, 255]);
    }
  }
  assert.ok(h.bitmaps.every(bitmap => bitmap.closed));
});

test('相同首图的已观察高清源优先，失败时回退原首图，绝不选择其他产品图', async () => {
  const h = harness(new Map([[source768, await png(768, 768)], [sourceOriginal, await png(1280, 1280)]]));
  const result = await h.context.makeMarketingImageFile({ src: source768, sources: [sourceOriginal, 'https://ae01.aliexpress-media.com/kf/size-chart.jpg'] }, false);
  assert.equal(result.source, sourceOriginal);
  assert.equal(result.width, 1280);
  assert.deepEqual(h.fetches, [sourceOriginal]);
  const fallback = harness(new Map([[source768, await png(768, 768)]]));
  const retry = await fallback.context.makeMarketingImageFile({ src: source768, sources: [sourceOriginal] }, false);
  assert.equal(retry.width, 800);
  assert.deepEqual(fallback.fetches, [sourceOriginal, source768]);
});

test('1799方形首图生成文件仍为1799方图，不截成中心800像素', async () => {
  const h = harness(new Map([[sourceOriginal, await png(1799, 1799)]]));
  const generated = await h.context.makeMarketingImageFile({ src: sourceOriginal }, false);
  const meta = await sharp(Buffer.from(await generated.file.arrayBuffer())).metadata();
  assert.deepEqual([meta.width, meta.height], [1799, 1799]);
  assert.equal(generated.scale, 1);
});

test('真实营销流程将768首图生成两比例并经原生上传确认，保存绑定首项而非后续预览', async () => {
  const h = harness(new Map([[source768, await png(768, 768)]]));
  h.context.firstProductPhoto = () => ({ src: source768 });
  const results = await h.context.fillMarketingImages();
  assert.equal(results.length, 2, JSON.stringify(results));
  assert.ok(results.every(result => result.includes('已填入')));
  assert.deepEqual(h.slots.map(slot => [slot.firstImage.naturalWidth, slot.firstImage.naturalHeight]), [[800, 800], [750, 1000]]);
  assert.equal(h.events.filter(([, event]) => event === 'inner-files').length, 2);
  assert.equal(h.events.filter(([, event]) => event === 'confirm').length, 2);
});

test('已有不合格图片通过该首项自己的替换菜单修复，不删除或追加到后面', async () => {
  const h = harness(new Map([[source768, await png(768, 768)]]), {
    initialSquare: { src: 'https://images.example.test/old.png', complete: true, naturalWidth: 768, naturalHeight: 768 },
  });
  h.context.firstProductPhoto = () => ({ src: source768 });
  const results = await h.context.fillMarketingImages();
  assert.ok(results[0].includes('已填入 800×800'), JSON.stringify(results));
  assert.deepEqual(h.events.slice(0, 2), [[false, 'replace-menu'], [false, 'open']]);
  assert.equal(h.slots[0].firstImage.naturalWidth, 800);
});

test('原生更换图片和旧版替换图片两种菜单文案均可唯一选择并确认上传', async () => {
  const imageBytes = await png(768, 768);
  for (const label of ['更换图片', '替换图片']) {
    const h = harness(new Map([[source768, imageBytes]]), {
      initialSquare: { src: 'https://images.example.test/old.png', complete: true, naturalWidth: 768, naturalHeight: 768 },
      replacementLabels: [label, '编辑图片', '一键美图', 'AI图片'],
    });
    const generated = await h.context.makeMarketingImageFile({ src: source768 }, false);
    await h.context.uploadReplacementImage(h.slots[0], generated.file);
    assert.deepEqual(h.events, [[false, 'replace-menu'], [false, 'open'], [false, 'inner-files'], [false, 'confirm']], label);
    assert.equal(h.slots[0].firstImage.naturalWidth, 800, label);
  }
});

test('同一原生菜单含两个匹配换图选项时拒绝，不能按第一项猜测或改动旧图片', async () => {
  for (const labels of [['更换图片', '替换图片'], ['更换图片', '更换图片'], ['替换图片', '替换图片']]) {
    const original = { src: 'https://images.example.test/old.png', complete: true, naturalWidth: 768, naturalHeight: 768 };
    const h = harness(new Map(), { initialSquare: original, replacementLabels: [...labels, '编辑图片'] });
    await assert.rejects(h.context.uploadReplacementImage(h.slots[0], {}), /原生替换入口未确认/);
    assert.deepEqual(h.events, [[false, 'replace-menu']]);
    assert.equal(h.slots[0].firstImage, original);
    assert.equal(h.slots[0].files, null);
  }
});

test('500首图不会上传或假报成功，不因后续预览是高清图而放行', async () => {
  const h = harness(new Map([[source768, await png(500, 500)]]));
  h.context.firstProductPhoto = () => ({ src: source768 });
  const results = await h.context.fillMarketingImages();
  assert.equal(results.length, 2);
  assert.ok(results.every(result => result.includes('像素不足') && !result.includes('已填入')));
  assert.deepEqual(h.events, []);
  assert.ok(h.slots.every(slot => slot.firstImage === null));
});

test('首图读取只使用首个商品图自身的来源属性，后续2000px尺码图不参与候选', () => {
  const h = harness(new Map());
  const first = { currentSrc: source768, src: source768, naturalWidth: 768, naturalHeight: 768,
    dataset: { original: sourceOriginal, src: 'https://ae01.aliexpress-media.com/kf/other-design.jpg' },
    getAttribute: name => name === 'srcset' ? `${sourceOriginal} 1280w, ${source768} 768w` : null };
  h.context.libraryFieldMode = false;
  h.context.document.querySelectorAll = () => [first, { currentSrc: 'https://ae01.aliexpress-media.com/kf/size-chart.jpg', naturalWidth: 2000 }];
  const selected = h.context.firstProductPhoto();
  assert.equal(selected.src, source768);
  assert.deepEqual(Array.from(selected.sources), [sourceOriginal, source768]);
});
