import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { buildSpecSplitNativeApiAdapter } from './spec-split-native-api.mjs';

function approvedPlan() {
  const sizes = ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'].map((name, i) => ({ id: String(100 + i), name }));
  return { sourceProductId: '28574320', shopId: '400', categoryId: '100', groups: Array.from({ length: 16 }, (_, index) => {
    const design = index + 1, group = String(design).padStart(2, '0');
    const skuProperty = [];
    for (const [colorId, colorName, shade] of [['193', '黑色', 'Black'], ['29', '白色', 'White']]) for (const size of sizes) {
      skuProperty.push({ SkuID: `14:${colorId};5:${size.id}`, SkuCode: `IC28574320-D${group}-${shade}-${size.name}`,
        SkuPrice: 85, CargoPrice: 45, SkuStock: 999, PackageWeight: 0.22, PackageLength: 20, PackageWidth: 20, PackageHeight: 2, OriginalBox: true,
        SkuPropertyList: [
          { SkuPropertyID: '14', SkuPropertyValueID: colorId, SkuPropertyValueName: colorName, PropertyValueDefinitionName: `${shade} ${design}`, SkuImage: `https://images.example.test/design-${group}-${shade}.jpg` },
          { SkuPropertyID: '5', SkuPropertyValueID: size.id, SkuPropertyValueName: size.name, PropertyValueDefinitionName: '' },
        ] });
    }
    return { design, title: `Cotton T-Shirt Style Group ${group}`, sizes: structuredClone(sizes), skuProperty };
  }) };
}
function payload(plan, group = 1) {
  const approved = plan.groups[group - 1];
  return { ShopID: plan.shopId, CategoryID: plan.categoryId, Subject: approved.title,
    SkuProperty: structuredClone(approved.skuProperty),
    MarketImageS: `https://images.example.test/group-${group}-square.png`, MarketImageL: `https://images.example.test/group-${group}-portrait.png`,
    ImageUrls: [...new Set(approved.skuProperty.map(sku => sku.SkuPropertyList[0].SkuImage))] };
}
function harness(options = {}) {
  const plan = approvedPlan(), requests = [], reads = [];
  const editor = { $refs: { baseInfoForm: {} }, form1: {}, infoData: {}, resetData: {}, getAllFormData() {} };
  const native = {
    async AddOrSetProduct(data) {
      requests.push(structuredClone(data));
      if (options.gate) await options.gate;
      if (options.throwSave) throw Error('Connection lost after send');
      return options.response || { data: { Status: true, Data: 9000000 + requests.length } };
    },
    async GetProductDetailById(id) { reads.push(id); return { data: { Status: true, Data: { SeqID: id, Subject: requests[0]?.Subject, SkuProperty: requests[0]?.SkuProperty } } }; },
  };
  const window = { webpackJsonp(_chunks, modules, entries) {
    for (const id of entries) modules[id]({}, {}, name => { assert.equal(name, '6FtA'); return { a: native }; });
  } };
  const location = { href: 'https://erp2.cnfth.com/#/product/aliexpress/add' };
  const context = vm.createContext({ window, location, document: { querySelectorAll: selector => {
    assert.equal(selector, 'div.erp-flex.aliexpress'); return [{ __vue__: editor }];
  } }, URL, URLSearchParams });
  const install = (scope = plan) => vm.runInContext(`(${buildSpecSplitNativeApiAdapter(scope)})()`, context);
  return { plan, editor, location, window, native, requests, reads, install, get adapter() { return window.__erpSpecSplitNative; } };
}

test('合法16SKU只创建一次，返回新草稿回执并可通过原生只读接口核验', async () => {
  const h = harness(); h.install();
  const before = JSON.stringify(h.editor), draft = payload(h.plan);
  const receipt = await h.adapter.create(1, draft);
  assert.equal(receipt.id, '9000001'); assert.equal(receipt.state, 'saved');
  assert.equal(receipt.sourceProductId, '28574320'); assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0], draft);
  const read = await h.adapter.read(receipt.id);
  assert.equal(read.SeqID, receipt.id); assert.equal(read.SkuProperty.length, 16);
  assert.deepEqual(h.reads, ['9000001']); assert.equal(JSON.stringify(h.editor), before);
  await assert.rejects(h.adapter.read('not-an-id'), /Invalid draft ID/);
  assert.equal(h.reads.length, 1);
});

test('16个已批准分组可各创建一次，原商品不被改写且不出现发布指令', async () => {
  const h = harness(); h.install();
  const ids = [];
  for (let group = 1; group <= 16; group++) ids.push((await h.adapter.create(group, payload(h.plan, group))).id);
  assert.equal(h.requests.length, 16); assert.equal(new Set(ids).size, 16);
  assert.ok(ids.every(id => id !== h.plan.sourceProductId && id !== '28574315'));
  assert.ok(h.requests.every(data => !('SeqID' in data) && !('PublishStatus' in data) && !('InstallVideoPublishStatus' in data)));
});

test('已有商品路由及任一原生编辑器旧ID均在网络前拒绝', async t => {
  for (const route of ['https://example.test/#/product/aliexpress/add', 'https://erp2.cnfth.com/#/product/aliexpress/add?id=28574320', 'https://erp2.cnfth.com/#/product/aliexpress/acquisition/box']) {
    await t.test(route, () => { const h = harness(); h.location.href = route; assert.throws(() => h.install(), /blank editor/); assert.equal(h.requests.length, 0); });
  }
  for (const field of ['form1', 'infoData', 'resetData', 'self']) {
    await t.test(field, async () => {
      const h = harness(); h.install();
      (field === 'self' ? h.editor : h.editor[field]).SeqID = '28574320';
      await assert.rejects(h.adapter.create(1, payload(h.plan)), /existing product/); assert.equal(h.requests.length, 0);
    });
  }
});

test('旧产品ID、发布字段、源SKU引用和未批准分组均0次网络', async t => {
  const mutations = [
    ...['SeqID', 'ProductID', 'PublishStatus', 'InstallVideoPublishStatus', 'ProductStatusType', 'IsAutoGenerateImageAndDetail'].map(key => [key, data => { data[key] = key.includes('ID') ? '28574320' : false; }]),
    ...['SeqID', 'ProductID', 'PairProductId'].map(key => [`sku.${key}`, data => { data.SkuProperty[0][key] = '28574320'; }]),
    ['wrong shop', data => { data.ShopID = '401'; }], ['wrong category', data => { data.CategoryID = '101'; }],
  ];
  for (const [name, mutate] of mutations) await t.test(name, async () => {
    const h = harness(); h.install(); const data = payload(h.plan); mutate(data);
    await assert.rejects(h.adapter.create(1, data)); assert.equal(h.requests.length, 0);
  });
  for (const group of [0, 17, 1.5, '1']) await t.test(`group ${group}`, async () => {
    const h = harness(); h.install(); await assert.rejects(h.adapter.create(group, payload(h.plan)), /Unapproved/); assert.equal(h.requests.length, 0);
  });
});

test('重复或缺失SKU、组合缺口、编码错配、尺码改名和设计图变更均0次网络', async t => {
  const mutations = [
    ['duplicate id', data => { data.SkuProperty[1].SkuID = data.SkuProperty[0].SkuID; }],
    ['duplicate code', data => { data.SkuProperty[1].SkuCode = data.SkuProperty[0].SkuCode; }],
    ['missing sku', data => { data.SkuProperty.pop(); }],
    ['duplicate size/color pair', data => { data.SkuProperty[0].SkuPropertyList[1].SkuPropertyValueID = data.SkuProperty[1].SkuPropertyList[1].SkuPropertyValueID; }],
    ['swapped approved codes', data => { [data.SkuProperty[0].SkuCode, data.SkuProperty[1].SkuCode] = [data.SkuProperty[1].SkuCode, data.SkuProperty[0].SkuCode]; }],
    ['unapproved size id', data => { data.SkuProperty[0].SkuPropertyList[1].SkuPropertyValueID = 'outside'; }],
    ['changed size name', data => { data.SkuProperty[0].SkuPropertyList[1].SkuPropertyValueName = 'XXS'; }],
    ['changed color name', data => { data.SkuProperty[0].SkuPropertyList[0].SkuPropertyValueName = '红色'; }],
    ['changed source design', data => { data.SkuProperty[0].SkuPropertyList[0].PropertyValueDefinitionName = 'Another design'; }],
    ['other design image', data => { data.SkuProperty[0].SkuPropertyList[0].SkuImage = 'https://images.example.test/other-design.jpg'; }],
  ];
  for (const [name, mutate] of mutations) await t.test(name, async () => {
    const h = harness(); h.install(); const data = payload(h.plan); mutate(data);
    await assert.rejects(h.adapter.create(1, data)); assert.equal(h.requests.length, 0);
  });
});

test('两类营销图、原图或SKU图片缺失均0次网络', async t => {
  const mutations = [
    ['missing square', data => { delete data.MarketImageS; }], ['missing portrait', data => { delete data.MarketImageL; }],
    ['same marketing image', data => { data.MarketImageL = data.MarketImageS; }],
    ['missing source color photo', data => { data.ImageUrls.pop(); }],
    ['source photos replaced', data => { data.ImageUrls = ['https://images.example.test/a.jpg', 'https://images.example.test/b.jpg']; }],
    ['missing sku photo', data => { delete data.SkuProperty[0].SkuPropertyList[0].SkuImage; }],
  ];
  for (const [name, mutate] of mutations) await t.test(name, async () => {
    const h = harness(); h.install(); const data = payload(h.plan); mutate(data);
    await assert.rejects(h.adapter.create(1, data)); assert.equal(h.requests.length, 0);
  });
});

test('同组并发提交、保存后重复提交及同scope重装均不重复请求', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ gate }); h.install(); const adapter = h.adapter;
  const first = adapter.create(1, payload(h.plan));
  await assert.rejects(adapter.create(1, payload(h.plan)), /already submitted/); assert.equal(h.requests.length, 1);
  const reused = h.install(); assert.equal(reused.reused, true); assert.equal(h.adapter, adapter);
  await assert.rejects(h.adapter.create(1, payload(h.plan)), /already submitted/); assert.equal(h.requests.length, 1);
  release(); await first;
  await assert.rejects(h.adapter.create(1, payload(h.plan)), /already submitted/); assert.equal(h.requests.length, 1);
});

test('不同scope不能覆盖既有任务或清空其回执', async () => {
  const h = harness(); h.install(); await h.adapter.create(1, payload(h.plan)); const adapter = h.adapter;
  const changed = structuredClone(h.plan); changed.groups[0].title += ' Changed';
  assert.throws(() => h.install(changed), /different split job/); assert.equal(h.adapter, adapter);
  await assert.rejects(h.adapter.create(1, payload(h.plan)), /already submitted/); assert.equal(h.requests.length, 1);
});

test('网络不确定、原生拒绝和返回源ID时保留已提交记录，不允许重复创建', async t => {
  for (const [name, options] of [
    ['transport error', { throwSave: true }], ['native rejected', { response: { data: { Status: false, ErrorMessage: 'Rejected' } } }],
    ['source id returned', { response: { data: { Status: true, Data: '28574320' } } }],
    ['other existing id returned', { response: { data: { Status: true, Data: '28574315' } } }],
    ['invalid id returned', { response: { data: { Status: true, Data: 'not-an-id' } } }],
  ]) await t.test(name, async () => {
    const h = harness(options); h.install(); await assert.rejects(h.adapter.create(1, payload(h.plan)));
    assert.equal(h.requests.length, 1); await assert.rejects(h.adapter.create(1, payload(h.plan)), /already submitted/);
    assert.equal(h.requests.length, 1); assert.equal(h.adapter.receipts().length, 1);
  });
});

test('缺少16组已批准源计划时不能构建适配器', () => {
  const plan = approvedPlan();
  assert.throws(() => buildSpecSplitNativeApiAdapter({ ...plan, groups: undefined }), /sixteen-group/);
  assert.throws(() => buildSpecSplitNativeApiAdapter({ ...plan, groups: plan.groups.slice(0, 15) }), /sixteen-group/);
});
