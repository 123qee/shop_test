import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { prepareSpecSplitDrafts } from './prepare-spec-split-drafts.mjs';

const built = await build({ entryPoints: [fileURLToPath(new URL('../src/erp/spec-split.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { planSpecSplit } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const digest = text => createHash('sha256').update(text).digest('hex');
function fixture() {
  const sizes = ['S', 'M', 'L', 'XL', 'XXL', 'XXXL', '4XL', '5XL'].map((name, i) => ({ id: 100 + i, name }));
  const colors = [], skus = [];
  for (let group = 1; group <= 16; group++) for (const [shade, offset] of [['Black', 0], ['White', 16]]) {
    const color = { id: -group - offset, name: `${shade}  ${group}`, imageUrl: `https://source.test/${shade}-${group}.png` };
    colors.push(color);
    for (const size of sizes) skus.push({ SeqID: 9000 + skus.length, SkuID: `14:old-${-color.id};5:${size.id};200007763:201336106`,
      SkuPrice: 19, SkuStock: 0, SkuPropertyList: [
        { SkuPropertyID: 14, SkuPropertyValueID: color.id, SkuPropertyValueName: color.name, SkuImage: color.imageUrl },
        { SkuPropertyID: 5, SkuPropertyValueID: size.id, SkuPropertyValueName: size.name },
        { SkuPropertyID: 200007763, SkuPropertyValueID: 201336106, SkuPropertyValueName: '美国' },
      ] });
  }
  const common = ['cotton', 'blank', 'detail', 'lifestyle', 'size'].map(name => `https://source.test/${name}.jpg`);
  const record = { SeqID: 28574320, ShopID: 136934, CategoryID: 200000783, Subject: 'Source ICharlie Cotton T-shirt',
    SkuProperty: skus, ImageUrls: [colors.at(-2).imageUrl, colors.at(-1).imageUrl, common[0], common[1], common[2], common[3], common[4]].join(';'),
    WebDetail: JSON.stringify({ version: '2.0.0', moduleList: [{ type: 'html', html: { content: common.map(url => `<p><img src="${url}" /></p>`).join('') } }] }),
    SourceUrls: 'https://source.test/original-product' };
  const original = { sourceProductId: 28574320, record, infoSku: structuredClone(skus),
    priceProperties: [{ PropertyID: 14, PropertyValues: [{ PropertyValueID: 193, PropertyValueNameCn: '黑色' }, { PropertyValueID: 29, PropertyValueNameCn: '白色' }] }],
    newSizeProperties: sizes.map(size => ({ PropertyValueID: size.id, PropertyValueNameCn: size.name })) };
  const source = { sourceProductId: 28574320, shopId: record.ShopID, categoryId: record.CategoryID, title: record.Subject,
    colorPropertyId: 14, sizePropertyId: 5, colors, sizes, skus };
  const plan = planSpecSplit(source, { expectedSourceProductId: '28574320', targetColors: { black: { id: 193, name: '黑色' }, white: { id: 29, name: '白色' } },
    generateMissingCodes: { prefix: 'IC28574320' }, removeFixedProperties: [{ propertyId: 200007763, name: 'Ships From' }] });
  const sourceText = JSON.stringify(original), splitArtifact = { sourceSnapshotSha256: digest(sourceText), source, plan };
  const template = { SeqID: 28574315, ProductID: 'foreign-online', ShopID: record.ShopID, CategoryID: record.CategoryID,
    Subject: 'FOREIGN TITLE', ImageUrls: ['https://foreign.test/main.jpg'], WebDetail: 'foreign-details', MobileDetail: 'foreign-mobile',
    PublishStatus: 1, InstallVideoPublishStatus: 1, from: 'edit', GmtModified: 'old-date',
    CurrencyCode: 'USD', FreightTemplateID: 312, CategoryProperty: { CategoryPropertyDetails: [{ PropertyID: 10, PropertyValues: [{ Id: 47, Percent: 100 }] }], CarModels: [] },
    Qualifications: [{ Key: 'fiber_composition', Type: 'text', Value: '100% cotton' }],
    SkuProperty: [{ SkuPrice: 85, CargoPrice: 45, SkuStock: 999, PackageWeight: 0.22, PackageLength: 20, PackageWidth: 20, PackageHeight: 2,
      OriginalBox: true, LogisticAttrList: [{ Value: 1983471271 }], SkuCode: 'foreign-code', PairProductId: 'foreign-pair' }] };
  const marketing = { groups: Object.fromEntries(plan.groups.map(group => [group.design, { sourceImageUrl: group.mainImages[0],
    squareUrl: `https://uploaded.test/group-${group.design}-square.jpg`, portraitUrl: `https://uploaded.test/group-${group.design}-portrait.jpg`,
    squareWidth: 800, squareHeight: 800, portraitWidth: 750, portraitHeight: 1000 }])) };
  return { sourceText, splitArtifact, template: { dto: template }, marketing };
}

test('规范DTO仅复用通用填写值，每组保留原尺寸/图/自定义名和16唯一新码，剔除所有旧商品及发布字段', () => {
  const input = fixture(), before = JSON.stringify(input), prepared = prepareSpecSplitDrafts(input);
  assert.equal(prepared.readyToCreate, true); assert.equal(prepared.preparedGroups.length, 16);
  assert.equal(prepared.audit.fullPlanCoverage, 256); assert.equal(prepared.audit.sourceCodeMissingCount, 256);
  assert.equal(new Set(prepared.preparedGroups.flatMap(group => group.mapping.map(row => row.sourceSkuId))).size, 256);
  for (const group of prepared.preparedGroups) {
    const dto = group.payload;
    assert.equal(group.readiness, 'READY'); assert.equal(dto.Subject, input.splitArtifact.plan.groups[group.group - 1].title);
    assert.equal(dto.ImageUrls.length, 5); assert.ok(!JSON.stringify(dto).includes('foreign'));
    for (const key of ['SeqID', 'ProductID', 'PublishStatus', 'InstallVideoPublishStatus', 'from', 'GmtModified']) assert.ok(!Object.hasOwn(dto, key));
    assert.equal(dto.SkuProperty.length, 16); assert.equal(new Set(dto.SkuProperty.map(sku => sku.SkuCode)).size, 16);
    assert.deepEqual(dto.SkuProperty.slice(0, 8).map(sku => sku.SkuPropertyList[1].SkuPropertyValueName), ['S', 'M', 'L', 'XL', 'XXL', 'XXXL', '4XL', '5XL']);
    assert.equal(dto.SkuProperty[0].SkuPropertyList[0].PropertyValueDefinitionName, `Black  ${group.group}`);
    assert.equal(dto.SkuProperty[8].SkuPropertyList[0].PropertyValueDefinitionName, `White  ${group.group}`);
    assert.ok(dto.SkuProperty.every(sku => sku.SkuPropertyList.length === 2 && sku.SkuPrice === 85 && sku.CargoPrice === 45 && sku.SkuStock === 999 && sku.PackageWeight === 0.22));
    assert.equal(dto.SkuStock, 15984); assert.equal(JSON.parse(dto.MobileDetail).moduleList.length, 7);
    assert.equal([...JSON.parse(dto.WebDetail).moduleList[0].html.content.matchAll(/<img\b/g)].length, 7);
    assert.equal(dto.MarketImageS, input.marketing.groups[group.group].squareUrl);
    assert.equal(dto.MarketImageL, input.marketing.groups[group.group].portraitUrl);
  }
  assert.equal(JSON.stringify(input), before);
});

test('缺营销图仅显式预览模式产NOT_READY，任何错误来源或尺寸即使预览也拒绝', () => {
  const missing = fixture(); missing.marketing = {};
  assert.throws(() => prepareSpecSplitDrafts(missing), /营销图未绑定/);
  const p = prepareSpecSplitDrafts({ ...missing, allowNotReady: true, groupNumbers: [1] });
  assert.equal(p.readyToCreate, false); assert.equal(p.preparedGroups[0].readiness, 'NOT_READY');
  assert.equal(p.preparedGroups[0].readyToCreate, false); assert.equal(p.preparedGroups[0].payload.MarketImageS, '');
  assert.ok(p.preparedGroups[0].issues.length);
  for (const alter of [image => { image.sourceImageUrl = 'https://wrong.test/image.jpg'; }, image => { image.squareHeight = 799; },
    image => { image.portraitWidth = 600; }, image => { image.squareUrl = 'http://insecure.test/a.jpg'; }]) {
    const input = fixture(); alter(input.marketing.groups[1]);
    assert.throws(() => prepareSpecSplitDrafts({ ...input, allowNotReady: true }), /营销图未绑定|尺寸不合规|HTTPS/);
  }
});

test('快照篡改、计划漏映射、原尺码被禁用和底稿身份/价格漂移均拒绝', () => {
  const changes = [
    input => { input.sourceText += ' '; },
    input => { input.splitArtifact.plan.groups[0].mapping.pop(); },
    input => { input.template.dto.ShopID++; },
    input => { input.template.dto.CategoryID++; },
    input => { input.template.dto.SkuProperty[0].CargoPrice = 0; },
    input => { const raw = JSON.parse(input.sourceText); raw.newSizeProperties[0].IsDisableEdit = true; input.sourceText = JSON.stringify(raw); input.splitArtifact.sourceSnapshotSha256 = digest(input.sourceText); },
  ];
  for (const change of changes) { const input = fixture(); change(input); assert.throws(() => prepareSpecSplitDrafts(input)); }
});

test('严格验证本组营销图不重复，也拒绝跨组复用另组上传图；选择首组不会改变全256覆盖审计', () => {
  const single = prepareSpecSplitDrafts({ ...fixture(), groupNumbers: [1] });
  assert.equal(single.preparedGroups.length, 1); assert.equal(single.audit.preparedSkuCount, 16); assert.equal(single.audit.fullPlanCoverage, 256);
  const same = fixture(); same.marketing.groups[1].portraitUrl = same.marketing.groups[1].squareUrl;
  assert.throws(() => prepareSpecSplitDrafts(same), /同一文件/);
  const reused = fixture(); reused.marketing.groups[2].squareUrl = reused.marketing.groups[1].squareUrl;
  assert.throws(() => prepareSpecSplitDrafts(reused), /不同编号组误复用/);
});

test('保留原公共HTML，拒绝PC新增不在已核对五图范围的变体或额外图片', () => {
  const input = fixture(), originalHtml = JSON.parse(JSON.parse(input.sourceText).record.WebDetail).moduleList[0].html.content;
  const first = prepareSpecSplitDrafts({ ...input, groupNumbers: [1] }).preparedGroups[0];
  assert.ok(JSON.parse(first.payload.WebDetail).moduleList[0].html.content.endsWith(originalHtml));
  const raw = JSON.parse(input.sourceText), web = JSON.parse(raw.record.WebDetail);
  web.moduleList[0].html.content += '<img src="https://source.test/Black-16.png" />'; raw.record.WebDetail = JSON.stringify(web);
  input.sourceText = JSON.stringify(raw); input.splitArtifact.sourceSnapshotSha256 = digest(input.sourceText);
  assert.throws(() => prepareSpecSplitDrafts(input), /原PC公共图数量或内容/);
});
