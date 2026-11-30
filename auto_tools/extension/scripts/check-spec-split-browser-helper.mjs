import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { buildSpecSplitAssetHelper } from './spec-split-browser-helper.mjs';

const source = await buildSpecSplitAssetHelper({ expectedShop: 136934, expectedCategory: 200000783 });

function harness({ href = 'https://erp2.cnfth.com/#/product/aliexpress/add', seqId = null, from = null,
  resetId, shopId = 136934, categoryId = 200000783 } = {}) {
  let fetches = 0, dtoReads = 0;
  const editor = {
    form1: { SeqID: seqId, ShopID: shopId, CategoryID: categoryId }, from,
    $data: { resetData: resetId == null ? {} : { SeqID: resetId }, infoData: {} },
    $refs: { baseInfoForm: { formData: {
      MarketImageS: 'https://images.example.test/previous-square.png',
      MarketImageL: 'https://images.example.test/previous-portrait.png',
    } } },
    getAllFormData() { dtoReads++; assert.fail('素材助手不能调用保存DTO生成器'); },
  };
  const root = { __vue__: editor };
  const slots = [false, true].map(portrait => {
    const image = { src: portrait ? editor.$refs.baseInfoForm.formData.MarketImageL : editor.$refs.baseInfoForm.formData.MarketImageS,
      complete: true, naturalWidth: portrait ? 750 : 800, naturalHeight: portrait ? 1000 : 800 };
    return { innerText: portrait ? '3:4场景图' : '1:1白底图',
      querySelector: selector => selector === '.imgUpload' ? { querySelector: selector => selector === '.hasImg-upload > img' ? image : null } : null };
  });
  const context = vm.createContext({
    URL, URLSearchParams, location: { href }, window: {},
    document: { querySelectorAll: selector => {
      if (selector === 'div.erp-flex.aliexpress,.new-product' || selector === 'div') return [root];
      if (selector === '#baseInfoForm .AcqHandel') return slots;
      if (selector === '.el-dialog') return [];
      assert.fail(`意外访问页面区域：${selector}`);
    } },
    fetch: async () => { fetches++; throw new Error('test: first image download failed'); },
    setTimeout, clearTimeout,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '1' }),
  });
  return {
    editor, root, context,
    install: () => vm.runInContext(`(${source})()`, context),
    api: () => context.window.__erpSpecSplitAssets,
    counts: () => ({ fetches, dtoReads }),
  };
}

test('生成自含普通函数字符串，复用真实上传与尺寸函数，不包含动态代码执行或保存发布', () => {
  assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/);
  assert.doesNotMatch(source, /\.AddOrSetProduct\s*\(|\.save\s*\(|\.publish\s*\(/);
  const h = harness();
  const installed = h.install();
  assert.equal(installed.installed, true);
  assert.equal(installed.savesOrPublishes, false);
  assert.ok(installed.reusedFunctions.includes('fillMarketingImages'));
  assert.ok(installed.reusedFunctions.includes('uploadReplacementImage'));
  assert.deepEqual(h.counts(), { fetches: 0, dtoReads: 0 });
});

test('只允许无id的全新native编辑页；URL空白但旧VM/from/resetData仍必须拒绝', () => {
  for (const options of [
    { href: 'https://erp2.cnfth.com/#/product/aliexpress/add?id=28574320' },
    { href: 'https://erp2.cnfth.com/#/product/aliexpress/add?id=' },
    { href: 'https://other.example.test/#/product/aliexpress/add' },
    { seqId: 28574320 }, { from: 'box', seqId: 0 }, { resetId: 28574315 },
  ]) {
    const h = harness(options);
    assert.throws(h.install, /全新|已有商品|新创建状态/);
    assert.equal(h.api(), undefined);
    assert.deepEqual(h.counts(), { fetches: 0, dtoReads: 0 });
  }
});

test('预期店铺或类目不符时不安装，组件切换后也不能上传', async () => {
  assert.throws(harness({ shopId: 1 }).install, /店铺/);
  assert.throws(harness({ categoryId: 1 }).install, /类目/);
  const h = harness();
  h.install();
  h.root.__vue__ = { ...h.editor };
  await assert.rejects(h.api().uploadGroup({ key: '1', blackImageUrl: 'https://images.example.test/black-1.png' }), /组件已切换/);
  assert.deepEqual(h.counts(), { fetches: 0, dtoReads: 0 });
});

test('上一组合格尺寸图片不能直接复用；首次下载失败即停止，不继续第二比例或后续组', async () => {
  const h = harness();
  h.install();
  await assert.rejects(h.api().uploadGroup({ key: '1', blackImageUrl: 'https://images.example.test/black-1.png' }), /first image download failed/);
  assert.deepEqual(h.counts(), { fetches: 1, dtoReads: 0 }, '必须为本组读取新设计，但失败后不能继续下一比例');
  const status = h.api().getStatus();
  assert.equal(status.busy, false);
  assert.match(status.stopped, /first image download failed/);
  await assert.rejects(h.api().uploadGroup({ key: '2', blackImageUrl: 'https://images.example.test/black-2.png' }), /上一组上传失败/);
  assert.deepEqual(h.counts(), { fetches: 1, dtoReads: 0 });
});

test('安装后URL出现商品id时，即使组件还未更新也不能再上传', async () => {
  const h = harness();
  h.install();
  h.context.location.href += '?id=28574320';
  await assert.rejects(h.api().uploadGroup({ key: '1', blackImageUrl: 'https://images.example.test/black-1.png' }), /无商品ID/);
  assert.deepEqual(h.counts(), { fetches: 0, dtoReads: 0 });
});
