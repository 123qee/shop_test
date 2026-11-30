/** Offline payload preparation. This module has no HTTP or browser operations. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const built = await build({ entryPoints: [fileURLToPath(new URL('../src/erp/spec-split.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { planSpecSplit } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const assert = (condition, message) => { if (!condition) throw new Error(`拆分新草稿准备：${message}`); };
// Native D.a constructor, ERP app chunk, plus explicit replacement of all content and SKU fields.
const GENERIC_FIELDS = ['CurrencyCode', 'GrossWeight', 'HsCode', 'PackageHeight', 'PackageLength', 'PackageWidth',
  'FreightTemplateID', 'PromiseTemplateID', 'ProductPropertys', 'DeliveryTime', 'IsPackSell', 'BaseUnit',
  'AddUnit', 'AddWeight', 'ReduceStrategy', 'EnableEuQualification', 'Qualifications', 'MsrEuId', 'ManufacturerId',
  'ProductUnit', 'PackageType', 'LotNum', 'BulkDiscount', 'BulkOrder', 'CategoryProperty', 'TaxType', 'LadderPrice'];
const NUMERIC_SKU_FIELDS = ['SkuPrice', 'CargoPrice', 'SkuStock', 'PackageWeight', 'PackageLength', 'PackageWidth', 'PackageHeight'];
const hash = text => createHash('sha256').update(text).digest('hex');
const srcs = html => [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*(['"])(.*?)\1/gi)].map(match => match[2].replaceAll('&amp;', '&'));
const escapeAttr = text => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function imageUrl(value) {
  assert(typeof value === 'string', '图片URL缺失');
  const url = new URL(value);
  assert(url.protocol === 'https:' && !url.username && !url.password, '图片URL必须是无凭据的HTTPS地址');
  return value;
}

/** Source-numbered groups preserve the seller's pairing, without claiming identical prints. */
export function prepareSpecSplitDrafts({ sourceText, splitArtifact, template, marketing = {}, groupNumbers, allowNotReady = false }) {
  const original = JSON.parse(sourceText), record = original.record, plan = splitArtifact.plan;
  template = template?.dto || template;
  assert(hash(sourceText) === splitArtifact.sourceSnapshotSha256, '原始快照SHA256与计划不一致');
  assert(String(original.sourceProductId) === '28574320' && String(record?.SeqID) === '28574320'
    && plan?.sourceProductId === '28574320', '原商品身份不匹配');
  assert(JSON.stringify(record.SkuProperty) === JSON.stringify(original.infoSku), '原SKU双快照不一致');
  assert(String(record.ShopID) === plan.shopId && String(record.CategoryID) === plan.categoryId
    && String(splitArtifact.source.shopId) === plan.shopId && String(splitArtifact.source.categoryId) === plan.categoryId
    && splitArtifact.source.title === record.Subject
    && JSON.stringify(splitArtifact.source.skus) === JSON.stringify(record.SkuProperty), '计划源数据已偏离原始快照');
  const colorMeta = original.priceProperties.find(value => value.PropertyID === 14);
  const target = name => {
    const values = colorMeta.PropertyValues.filter(value => value.PropertyValueNameCn === name && !value.IsDisableEdit);
    assert(values.length === 1, `无法确认唯一原生颜色${name}`);
    return { id: values[0].PropertyValueID, name };
  };
  const recalculated = planSpecSplit(splitArtifact.source, { expectedSourceProductId: '28574320',
    targetColors: { black: target('黑色'), white: target('白色') }, generateMissingCodes: { prefix: 'IC28574320' },
    removeFixedProperties: [{ propertyId: 200007763, name: 'Ships From' }] });
  assert(JSON.stringify(recalculated) === JSON.stringify(plan), '计划已修改或未使用Style Group标题，未准备payload');
  const sourceById = new Map(record.SkuProperty.map(sku => [sku.SkuID, sku]));
  const allMappings = plan.groups.flatMap(group => group.mapping);
  assert(sourceById.size === 256 && allMappings.length === 256
    && new Set(allMappings.map(row => row.sourceSkuId)).size === 256
    && allMappings.every(row => sourceById.has(row.sourceSkuId)), '没有完整覆盖256条原SKU');
  for (const row of allMappings) {
    const sku = sourceById.get(row.sourceSkuId), color = sku.SkuPropertyList.find(property => property.SkuPropertyID === 14);
    const size = sku.SkuPropertyList.find(property => property.SkuPropertyID === 5);
    assert(String(color.SkuPropertyValueID) === row.sourceColorId && color.SkuImage === row.imageUrl
      && String(size.SkuPropertyValueID) === row.sizeId && size.SkuPropertyValueName === row.sizeName,
    '计划映射与真实原SKU/图片/尺码不一致');
    assert(original.newSizeProperties.some(value => String(value.PropertyValueID) === row.sizeId
      && value.PropertyValueNameCn === row.sizeName && !value.IsDisableEdit), '原尺码不能在合法新尺码字典中确认');
  }
  assert(String(template.ShopID) === plan.shopId && String(template.CategoryID) === plan.categoryId, '规范底稿店铺或分类不一致');
  assert(Array.isArray(template.SkuProperty) && template.SkuProperty.length > 0, '规范底稿没有经过填写的SKU');
  const skuDefaults = {};
  for (const key of NUMERIC_SKU_FIELDS) {
    const values = template.SkuProperty.map(sku => Number(sku[key]));
    assert(values.every(value => Number.isFinite(value) && value > 0) && new Set(values).size === 1, `底稿SKU字段${key}没有唯一有效配置值`);
    skuDefaults[key] = values[0];
  }
  assert(template.SkuProperty.every(sku => sku.OriginalBox === true), '底稿原箱字段未确认true');
  assert(Array.isArray(template.SkuProperty[0].LogisticAttrList), '底稿物流属性缺失');
  const web = JSON.parse(record.WebDetail);
  assert(web.version === '2.0.0' && Array.isArray(web.moduleList) && web.moduleList.length > 0
    && web.moduleList.every(module => module.type === 'html' && typeof module.html?.content === 'string'), '原PC详情不是已核对的HTML结构');
  const originalHtml = web.moduleList.map(module => module.html.content).join('');
  const commonDetailImages = srcs(originalHtml), variantImages = new Set(splitArtifact.source.colors.map(color => color.imageUrl));
  assert(commonDetailImages.length === 5 && commonDetailImages.every(url => !variantImages.has(url)), '原PC公共图数量或内容已经变化');
  const sourceMainImages = Array.isArray(record.ImageUrls) ? record.ImageUrls : record.ImageUrls.split(';');
  const commonMainImages = [2, 4, 6].map(index => sourceMainImages[index]); // Reviewed M03 fabric, M05 details, M07 size chart.
  assert(commonMainImages.every(url => commonDetailImages.includes(url)), '已核对的公共主图不是原PC公共图');
  const selected = groupNumbers || plan.groups.map(group => group.design);
  assert(selected.length > 0 && new Set(selected).size === selected.length
    && selected.every(value => Number.isInteger(value) && value >= 1 && value <= 16), '待准备编号组列表无效');
  const marketGroups = marketing.groups || marketing, output = [], marketingOwners = new Map();
  for (const number of selected) {
    const group = plan.groups.find(group => group.design === number), images = marketGroups[number];
    const issues = [];
    let square = '', portrait = '';
    if (!images && allowNotReady) {
      issues.push('尚无本组已上传并确认尺寸的营销图，禁止提交此payload');
    } else {
      assert(images?.sourceImageUrl === group.mainImages[0], `编号组${number}的营销图未绑定本组原黑色图`);
      square = imageUrl(images.squareUrl); portrait = imageUrl(images.portraitUrl);
      assert(Number.isInteger(images.squareWidth) && images.squareWidth >= 800 && images.squareWidth === images.squareHeight,
        `编号组${number}的1:1尺寸不合规`);
      assert(Number.isInteger(images.portraitWidth) && Number.isInteger(images.portraitHeight)
        && images.portraitWidth >= 750 && images.portraitHeight >= 1000 && images.portraitWidth * 4 === images.portraitHeight * 3,
      `编号组${number}的3:4尺寸不合规`);
      assert(square !== portrait, `编号组${number}的两种营销图不能是同一文件`);
      for (const url of [square, portrait]) {
        assert(!marketingOwners.has(url) || marketingOwners.get(url) === group.mainImages[0], '不同编号组误复用同一营销图');
        marketingOwners.set(url, group.mainImages[0]);
      }
    }
    const payload = {};
    for (const key of GENERIC_FIELDS) if (Object.hasOwn(template, key)) payload[key] = structuredClone(template[key]);
    Object.assign(payload, { ShopID: Number(plan.shopId), CategoryID: Number(plan.categoryId), Subject: group.title,
      ProductGroups: [], CustomProductPropertys: [], ImageUrls: [...new Set([...group.mainImages, ...commonMainImages])],
      MarketImageS: square, MarketImageL: portrait, SourceUrls: Array.isArray(record.SourceUrls) ? record.SourceUrls.join(',') : record.SourceUrls || '',
      Multimedia: null, InstallVideo: null, ProductManual: '', SizechartID: '', SizechartIdList: [], IsNewSize: true,
      NationalQuoteConfiguration: null, AlictSkus: null, PopChoiceCountrys: [], PopChoiceJoinStatus: null });
    const intro = group.mainImages.map(url => `<p><img src="${escapeAttr(url)}" /></p>`).join('');
    payload.WebDetail = JSON.stringify({ version: '2.0.0', moduleList: [{ type: 'html', html: { content: intro + originalHtml } }] });
    payload.MobileDetail = JSON.stringify({ version: '2.0.0', moduleList: [...group.mainImages, ...commonDetailImages]
      .map(url => ({ type: 'image', images: [{ url, style: {} }] })) });
    payload.SkuProperty = group.skuProperty.map(sku => ({ ...structuredClone(sku), ...skuDefaults,
      OriginalBox: true, LogisticAttrList: structuredClone(template.SkuProperty[0].LogisticAttrList) }));
    payload.MinPrice = skuDefaults.SkuPrice; payload.MaxPrice = skuDefaults.SkuPrice;
    payload.SkuStock = payload.SkuProperty.reduce((sum, sku) => sum + sku.SkuStock, 0);
    assert(payload.ImageUrls.length <= 6 && payload.ImageUrls.every(url => group.mainImages.includes(url) || commonMainImages.includes(url)), '主图混入非本组素材');
    assert(payload.SkuProperty.length === 16 && new Set(payload.SkuProperty.map(sku => sku.SkuID)).size === 16
      && new Set(payload.SkuProperty.map(sku => sku.SkuCode)).size === 16, '新草稿SKU数量或唯一性失效');
    assert(!Object.keys(payload).some(key => /^(?:SeqID|ProductID|ProductId|Id|from|Gmt.*|.*Publish.*|.*Release.*|.*Schedule.*)$/i.test(key)), 'payload携带旧商品ID或发布字段');
    assert(payload.SkuProperty.every(sku => !Object.hasOwn(sku, 'SeqID') && !Object.hasOwn(sku, 'ProductID')
      && sku.SkuPropertyList.every(property => !Object.hasOwn(property, 'SeqID') && property.SkuPropertyID !== 200007763)), 'SKU仍含旧记录ID或美国发货地');
    output.push({ groupKey: group.key, group: number, readiness: issues.length ? 'NOT_READY' : 'READY',
      readyToCreate: !issues.length, issues, payload, mapping: structuredClone(group.mapping),
      proof: { skuCount: 16, sizeNames: group.sizes.map(size => size.name), sourceColorNames: group.sourceColorNames,
        mainImages: payload.ImageUrls, pcImageCount: 7, mobileImageCount: 7, marketing: images ? structuredClone(images) : null } });
  }
  return { schemaVersion: 1, sourceProductId: plan.sourceProductId, sourceSnapshotSha256: splitArtifact.sourceSnapshotSha256,
    readyToCreate: output.every(group => group.readyToCreate), operation: { endpoint: '/AeProduct/AddOrSetProduct', draftOnly: true },
    preparedGroups: output, audit: { sourceSkuCount: 256, fullPlanCoverage: allMappings.length, preparedSkuCount: output.length * 16,
      removedFixedProperties: plan.removedFixedProperties, sourceCodeMissingCount: allMappings.filter(row => row.sourceSkuCode === null).length,
      sharedTemplateQualifications: structuredClone(template.Qualifications || []),
      grouping: '原Black N/White N编号组，未宣称同一印花；保留来源重复图片',
      intentionallyResetTemplateFields: ['ProductGroups', 'CustomProductPropertys', 'Multimedia', 'InstallVideo', 'ProductManual',
        'SizechartID', 'SizechartIdList', 'NationalQuoteConfiguration', 'AlictSkus', 'PopChoiceCountrys', 'PopChoiceJoinStatus'] } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [sourcePath, planPath, templatePath, marketingPath, outputDir, ...flags] = process.argv.slice(2);
  assert(sourcePath && planPath && templatePath && marketingPath && outputDir
    && flags.every(flag => flag === '--allow-not-ready' || /^--groups=\d+(?:,\d+)*$/.test(flag))
    && flags.filter(flag => flag.startsWith('--groups=')).length <= 1,
    'Usage: node scripts/prepare-spec-split-drafts.mjs SOURCE PLAN TEMPLATE MARKETING OUT_DIR [--groups=1,2] [--allow-not-ready]');
  const [sourceText, planText, templateText, marketingText] = await Promise.all([sourcePath, planPath, templatePath, marketingPath].map(file => fs.readFile(file, 'utf8')));
  const prepared = prepareSpecSplitDrafts({ sourceText, splitArtifact: JSON.parse(planText), template: JSON.parse(templateText),
    marketing: JSON.parse(marketingText), groupNumbers: flags.find(flag => flag.startsWith('--groups='))?.split('=')[1].split(',').map(Number),
    allowNotReady: flags.includes('--allow-not-ready') });
  await fs.mkdir(outputDir, { recursive: true });
  for (const group of prepared.preparedGroups) await fs.writeFile(path.join(outputDir, `group-${String(group.group).padStart(2, '0')}.json`), JSON.stringify(group, null, 2), { flag: 'wx' });
  await fs.writeFile(path.join(outputDir, `manifest-${prepared.preparedGroups.map(group => group.group).join('-')}.json`), JSON.stringify(prepared, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ outputDir, readyToCreate: prepared.readyToCreate,
    groups: prepared.preparedGroups.map(group => ({ group: group.group, readiness: group.readiness })), audit: prepared.audit }));
}
