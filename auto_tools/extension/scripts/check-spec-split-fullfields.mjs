import assert from 'node:assert/strict';
import { test } from 'node:test';
import { payloadHash, verifySpecSplitFields } from './verify-spec-split-fields.mjs';
import { compareOriginalSource } from './report-spec-split.mjs';

const asset = 'https://erp.test/company/image/temp/abcdef0123456789abcdef0123456789.jpg';
function fixture() {
  const payload = { ShopID: 1, CategoryID: 2, Subject: 'Style Group 01', GrossWeight: 0.22, FreightTemplateID: 3,
    ProductGroups: [], ImageUrls: ['https://source.test/black.png', 'https://source.test/white.png'],
    MarketImageS: asset, MarketImageL: asset.replace('abcdef0', 'fedcba0'),
    WebDetail: JSON.stringify({ version: '2.0.0', moduleList: [{ type: 'html', html: { content: '<p>exact</p>' } }] }),
    MobileDetail: JSON.stringify({ version: '2.0.0', moduleList: [{ type: 'image', images: [{ url: 'https://source.test/black.png' }] }] }),
    CategoryProperty: { CarModels: [], CategoryPropertyDetails: [{ PropertyID: 10, PropertyValues: [{ Id: 47, Percent: 100 }] }] },
    Qualifications: [{ Key: 'textile_label', Type: 'image', Value: asset }],
    SkuProperty: [{ SkuID: '14:193;5:100', SkuCode: 'new-code', SkuPrice: 85, SkuStock: 999,
      SkuPropertyList: [{ SkuPropertyID: 14, SkuPropertyValueID: 193, SkuPropertyValueName: '黑色', PropertyValueDefinitionName: 'Black  1', SkuImage: 'https://source.test/black.png' }] }] };
  const fresh = structuredClone(payload);
  Object.assign(fresh, { SeqID: 9000001, ProductID: -1, ProductStatusType: 'ReadyRelease', ImageUrl: payload.ImageUrls[0], ImageUrls: payload.ImageUrls.join(';') });
  delete fresh.ProductGroups;
  fresh.CategoryProperty.CarModelsTotal = 0; fresh.CategoryProperty.CategoryPropertyDetails[0].Customize = false;
  fresh.MarketImageS = fresh.MarketImageS.replace('/temp/', '/9000001/'); fresh.MarketImageL = fresh.MarketImageL.replace('/temp/', '/9000001/');
  fresh.Qualifications[0].Value = fresh.Qualifications[0].Value.replace('/temp/', '/9000001/');
  fresh.SkuProperty[0].SeqID = 9000001; fresh.SkuProperty[0].SkuID = '5:100;14:193';
  return { prepared: { readiness: 'READY', readyToCreate: true, group: 1, payload }, result: {
    receipt: { state: 'saved', group: 1, sourceProductId: '28574320', id: '9000001' }, fresh, payloadHash: payloadHash(payload) } };
}
test('全字段允许已观察的原生序列化差异且不修改证据', () => {
  const input = fixture(), before = JSON.stringify(input), result = verifySpecSplitFields(input.prepared, input.result);
  assert.equal(result.passed, true); assert.ok(result.checkedFieldCount > 20); assert.equal(JSON.stringify(input), before);
});
test('主图、PC、无线、类目百分比、资格图片、运费重量或原自定义标签变动均被独立拒绝', () => {
  for (const mutate of [
    f => { f.ImageUrls = f.ImageUrls.split(';').reverse().join(';'); },
    f => { f.WebDetail = '{}'; }, f => { delete f.MobileDetail; },
    f => { f.CategoryProperty.CategoryPropertyDetails[0].PropertyValues[0].Percent = 90; },
    f => { f.CategoryProperty.CategoryPropertyDetails[0].Customize = true; },
    f => { f.Qualifications[0].Value = f.Qualifications[0].Value.replace('erp.test', 'wrong.test'); },
    f => { f.GrossWeight = 0.23; }, f => { f.FreightTemplateID = 4; },
    f => { f.SkuProperty[0].SkuPropertyList[0].PropertyValueDefinitionName = 'Other'; },
  ]) { const input = fixture(); mutate(input.result.fresh); assert.equal(verifySpecSplitFields(input.prepared, input.result).passed, false); }
});
test('错误回执身份、hash或未回显的非空字段不能被空值兼容掩盖', () => {
  for (const mutate of [
    x => { x.result.receipt.id = '9000002'; }, x => { x.result.payloadHash = 'tampered'; },
    x => { x.result.fresh.SeqID = 28574320; },
    x => { x.prepared.payload.ProductGroups = [123]; x.result.payloadHash = payloadHash(x.prepared.payload); },
    x => { x.prepared.payload.PublishStatus = 1; x.result.payloadHash = payloadHash(x.prepared.payload); },
  ]) { const input = fixture(); mutate(input); assert.equal(verifySpecSplitFields(input.prepared, input.result).passed, false); }
});
test('原商品比较仅剔除5个精确客户端路径，视频URL/类目实值/非预期封面改变仍失败', () => {
  const record = { SeqID: 28574320, SkuProperty: [], GmtModified: 'same', CategoryProperty: { CarModels: [], value: 1 },
    Multimedia: { MultimediaUrl: 'https://source.test/original.mp4', FileName: null,
      CoverImageUrl: 'https://erp2-product.cnfth.com/file/C3A3A301FC54FDF65198ECA4B573B5B2/image/ErpProductImageTemp/719059b00c8344eb9a88c231fd2344f5/3159a7ee17d01f87fa5164505e6aa121.jpg' }, from: 'box', EnableEuQualification: true };
  const final = structuredClone(record); delete final.CategoryProperty.CarModels; delete final.Multimedia.FileName;
  delete final.Multimedia.CoverImageUrl; delete final.from; delete final.EnableEuQualification;
  const verified = compareOriginalSource({ record }, { record: final });
  assert.equal(verified.passed, true); assert.equal(verified.excludedClientFields.length, 5);
  for (const mutate of [r => { r.Multimedia.MultimediaUrl = 'changed'; }, r => { r.CategoryProperty.value = 2; }, r => { r.GmtModified = 'new'; }]) {
    const changed = structuredClone(final); mutate(changed); assert.equal(compareOriginalSource({ record }, { record: changed }).passed, false);
  }
  const bad = structuredClone(record); bad.Multimedia.CoverImageUrl = 'unapproved';
  assert.equal(compareOriginalSource({ record: bad }, { record: final }).passed, false);
});
