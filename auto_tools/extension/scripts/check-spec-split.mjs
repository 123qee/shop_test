import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const bundled = await build({ entryPoints: [fileURLToPath(new URL('../src/erp/spec-split.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { planSpecSplit, verifySavedSpecSplit } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

function fixture() {
  const sizes = ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'].map((name, i) => ({ id: String(100 + i), name }));
  const colors = [], skus = [];
  for (let design = 1; design <= 16; design++) for (const shade of ['Black', 'White']) {
    const color = { id: `${shade}-${design}`, name: `${shade} ${design}`, imageUrl: `https://example.test/${shade}-${design}.jpg` };
    colors.push(color);
    for (const size of sizes) skus.push({ SkuID: `14:${color.id};5:${size.id}`, SkuCode: `${shade}-${design}-${size.name}`,
      SeqID: 9000 + skus.length, ProductID: 'online-source', SkuPrice: '109.95', SkuStock: 999, CargoPrice: 0,
      PackageWeight: 0.22, LogisticAttrList: [{ Value: 1983471271 }],
      SkuPropertyList: [
        { SkuPropertyID: '14', SkuPropertyValueID: color.id, SkuPropertyValueName: color.name,
          PropertyValueDefinitionName: color.name, SkuImage: color.imageUrl, SkuImages: [`https://example.test/${shade}-${design}-sku.jpg`], SeqID: 'do-not-copy' },
        { SkuPropertyID: '5', SkuPropertyValueID: size.id, SkuPropertyValueName: size.name, PropertyValueDefinitionName: '' },
      ] });
  }
  return { sourceProductId: '28574320', shopId: 400, categoryId: 100, title: 'ICharlie cotton T-shirt',
    colorPropertyId: 14, sizePropertyId: 5, colors, sizes, skus };
}
const options = () => ({ expectedSourceProductId: '28574320', targetColors: { black: { id: 193, name: '黑色' }, white: { id: 29, name: '白色' } } });
function saved(plan, group) { return { productId: '9990001', shopId: plan.shopId, categoryId: plan.categoryId, title: group.title, skus: structuredClone(group.skuProperty) }; }

test('256原SKU无损分成16组，每组原黑白两色和S–5XL八尺码；原快照不变', () => {
  const source = fixture(), before = JSON.stringify(source), plan = planSpecSplit(source, options());
  assert.equal(plan.groups.length, 16);
  assert.equal(plan.groups.flatMap(group => group.mapping).length, 256);
  assert.equal(new Set(plan.groups.flatMap(group => group.mapping.map(row => row.sourceSkuId))).size, 256);
  for (const group of plan.groups) {
    assert.equal(group.skuProperty.length, 16);
    assert.equal(new Set(group.skuProperty.map(sku => sku.SkuID)).size, 16);
    assert.deepEqual(group.sizes.map(size => size.name), ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL']);
    assert.deepEqual(group.sourceColorNames, [`Black ${group.design}`, `White ${group.design}`]);
    assert.equal(group.mapping[0].skuCode, `Black-${group.design}-S`);
    assert.equal(group.mapping.at(-1).skuCode, `White-${group.design}-5XL`);
    assert.equal(group.skuProperty[0].SkuPropertyList[0].SkuImage, `https://example.test/Black-${group.design}.jpg`);
    assert.deepEqual(verifySavedSpecSplit(plan, group, saved(plan, group)), []);
  }
  assert.equal(JSON.stringify(source), before);
  plan.groups[0].skuProperty[0].LogisticAttrList[0].Value = 1;
  assert.equal(source.skus[0].LogisticAttrList[0].Value, 1983471271);
});

test('仅复制原生SKU序列化字段，不携带源数据库ID；保留编码、数值和SKU图', () => {
  const source = fixture(), group = planSpecSplit(source, options()).groups[0], sku = group.skuProperty[0];
  assert.equal(sku.SeqID, undefined); assert.equal(sku.ProductID, undefined);
  assert.equal(sku.SkuPropertyList[0].SeqID, undefined);
  assert.equal(sku.SkuCode, source.skus[0].SkuCode); assert.equal(sku.SkuPrice, '109.95');
  assert.deepEqual(sku.SkuPropertyList[0].SkuImages, source.skus[0].SkuPropertyList[0].SkuImages);
  assert.deepEqual(sku.SkuPropertyList[1], source.skus[0].SkuPropertyList[1]);
});

test('漏行、重复组合、重复/空编码、错商品和错图均拒绝，不产半份计划', () => {
  const cases = [
    [source => source.skus.pop(), /原SKU数量/],
    [source => { source.skus[1].SkuPropertyList = structuredClone(source.skus[0].SkuPropertyList); }, /组合重复/],
    [source => { source.skus[1].SkuCode = source.skus[0].SkuCode; }, /编码为空或重复/],
    [source => { source.skus[0].SkuCode = ''; }, /编码为空或重复/],
    [source => { source.sourceProductId = '28574321'; }, /身份不匹配/],
    [source => { source.skus[0].SkuPropertyList[0].SkuImage = 'https://example.test/wrong.jpg'; }, /原图/],
    [source => { source.colors[0].imageUrl = ''; }, /缺少原图/],
    [source => { source.colors[0].name = 'Black'; }, /不能确认设计编号/],
  ];
  for (const [change, expected] of cases) { const source = fixture(); change(source); assert.throws(() => planSpecSplit(source, options()), expected); }
});

test('目标色不可复用同ID或把其他标准色伪装成黑白；原尺码缺失也不补全局默认值', () => {
  const target = options(); target.targetColors.white.id = 193;
  assert.throws(() => planSpecSplit(fixture(), target), /颜色ID相同/);
  const wrong = options(); wrong.targetColors.black.name = '蓝色';
  assert.throws(() => planSpecSplit(fixture(), wrong), /原生黑\/白/);
  const source = fixture(); source.sizes.pop();
  assert.throws(() => planSpecSplit(source, options()), /原尺码/);
});

test('明确允许时为原本无编码的SKU生成唯一可追溯新码，并保留原编码缺失事实', () => {
  const source = fixture();
  for (const sku of source.skus) delete sku.SkuCode;
  const before = JSON.stringify(source), opts = { ...options(), generateMissingCodes: { prefix: 'IC28574320' } };
  const plan = planSpecSplit(source, opts), mapping = plan.groups.flatMap(group => group.mapping);
  assert.equal(new Set(mapping.map(row => row.skuCode)).size, 256);
  assert.equal(plan.groups[0].mapping[0].skuCode, 'IC28574320-D01-B-S');
  assert.equal(plan.groups[15].mapping.at(-1).skuCode, 'IC28574320-D16-W-5XL');
  assert.ok(mapping.every(row => row.sourceSkuCode === null && row.codeOrigin === 'generated'));
  assert.equal(JSON.stringify(source), before);
  source.skus[0].SkuCode = 'IC28574320-D01-B-M';
  assert.throws(() => planSpecSplit(source, opts), /新编码重复/);
});

test('以颜色属性中的负ID分组，不解析旧SkuID里已不一致的正颜色ID', () => {
  const source = fixture();
  for (const [i, color] of source.colors.entries()) {
    const oldId = color.id; color.id = -i - 1;
    for (const sku of source.skus) if (sku.SkuPropertyList[0].SkuPropertyValueID === oldId) sku.SkuPropertyList[0].SkuPropertyValueID = color.id;
  }
  const plan = planSpecSplit(source, options());
  assert.equal(plan.groups.length, 16);
  assert.equal(plan.groups[0].mapping[0].sourceColorId, '-1');
  assert.equal(plan.groups[0].skuProperty[0].SkuPropertyList[0].SkuPropertyValueID, 193);
  assert.ok(plan.groups[0].mapping[0].sourceSkuId.includes('Black-1'));
});

test('仅经明确配置移除全部256条一致的固定发货地，记录审计且不合并SKU', () => {
  const source = fixture();
  for (const sku of source.skus) sku.SkuPropertyList.push({ SkuPropertyID: 200007763, SkuPropertyValueID: 201336106, SkuPropertyValueName: '美国' });
  const before = JSON.stringify(source), opts = { ...options(), removeFixedProperties: [{ propertyId: 200007763, name: 'Ships From' }] };
  const plan = planSpecSplit(source, opts);
  assert.deepEqual(plan.removedFixedProperties, [{ propertyId: '200007763', name: 'Ships From', valueId: '201336106', valueName: '美国', sourceSkuCount: 256 }]);
  assert.ok(plan.groups.every(group => group.skuProperty.length === 16 && group.skuProperty.every(sku => sku.SkuPropertyList.length === 2)));
  assert.equal(JSON.stringify(source), before);
  source.skus[1].SkuPropertyList.at(-1).SkuPropertyValueID = 201336100;
  assert.throws(() => planSpecSplit(source, opts), /不是全部原SKU/);
  assert.throws(() => planSpecSplit(fixture(), { ...options(), removeFixedProperties: [{ propertyId: 14, name: 'Color' }] }), /不能移除颜色/);
});

test('重排来源不改变配对，长标题保留唯一设计编号且不切开emoji', () => {
  const source = fixture(); source.colors.reverse(); source.skus.reverse(); source.title = '😀'.repeat(150);
  const groups = planSpecSplit(source, options()).groups;
  assert.equal(new Set(groups.map(group => group.title)).size, 16);
  for (const group of groups) { assert.equal(Array.from(group.title).length, 128); assert.ok(group.title.endsWith(` - Style Group ${String(group.design).padStart(2, '0')}`)); }
});

test('刷新验收拒绝覆盖原商品、SKU/尺码/图片丢失、编码变化及错误店铺', () => {
  const plan = planSpecSplit(fixture(), options()), group = plan.groups[0];
  for (const change of [
    row => { row.productId = plan.sourceProductId; },
    row => { row.shopId = 'wrong-shop'; },
    row => { row.skus.pop(); },
    row => { row.skus[0].SkuCode = 'regenerated-code'; },
    row => { row.skus[0].SkuPropertyList[1].SkuPropertyValueID = 'default-XXS'; },
    row => { row.skus[0].SkuPropertyList[0].SkuImage = 'wrong-design.jpg'; },
  ]) { const actual = saved(plan, group); change(actual); assert.ok(verifySavedSpecSplit(plan, group, actual).length > 0); }
});
