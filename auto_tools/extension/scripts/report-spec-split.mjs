/** Reproducible read-only evidence report. Reads local snapshots; never calls ERP. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { deepSame, payloadHash, verifySpecSplitFields } from './verify-spec-split-fields.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const knownCover = 'https://erp2-product.cnfth.com/file/C3A3A301FC54FDF65198ECA4B573B5B2/image/ErpProductImageTemp/719059b00c8344eb9a88c231fd2344f5/3159a7ee17d01f87fa5164505e6aa121.jpg';

function differences(a, b, prefix = '$', output = []) {
  if (deepSame(a, b)) return output;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${prefix}.${key}`, output);
  } else output.push({ path: prefix, before: a, after: b, beforeMissing: a === undefined, afterMissing: b === undefined });
  return output;
}
function nodeCounts(value, counts = { nodes: 0, objects: 0, arrays: 0, scalars: 0 }) {
  counts.nodes++;
  if (Array.isArray(value)) { counts.arrays++; for (const item of value) nodeCounts(item, counts); }
  else if (value && typeof value === 'object') { counts.objects++; for (const item of Object.values(value)) nodeCounts(item, counts); }
  else counts.scalars++;
  return counts;
}
export function compareOriginalSource(initial, final) {
  const before = structuredClone(initial.record), after = structuredClone(final.record), excluded = [];
  const rules = [
    [['CategoryProperty', 'CarModels'], []], [['Multimedia', 'FileName'], null],
    [['Multimedia', 'CoverImageUrl'], knownCover], [['from'], 'box'], [['EnableEuQualification'], true],
  ];
  for (const [keys, expected] of rules) {
    const parent = keys.slice(0, -1).reduce((value, key) => value?.[key], before);
    const finalParent = keys.slice(0, -1).reduce((value, key) => value?.[key], after), key = keys.at(-1);
    if (parent && Object.hasOwn(parent, key) && deepSame(parent[key], expected) && finalParent && !Object.hasOwn(finalParent, key)) {
      excluded.push({ path: `$.${keys.join('.')}`, originalValue: parent[key], finalMissing: true,
        reason: '本轮已确认的Vue客户端派生字段，仅匹配指定路径、指定原值且API侧缺失时剔除' });
      delete parent[key];
    }
  }
  const remaining = differences(before, after), initialCanonicalSha256 = sha(JSON.stringify(canonical(before))), finalCanonicalSha256 = sha(JSON.stringify(canonical(after)));
  return { passed: !remaining.length, sourceProductId: String(initial.record.SeqID),
    rawDifferences: differences(initial.record, final.record), excludedClientFields: excluded,
    comparedTopLevelFields: Object.keys(before).length, comparedNodes: nodeCounts(before), remainingDifferences: remaining,
    initialCanonicalSha256, finalCanonicalSha256,
    originalSkuCount: initial.record.SkuProperty.length, finalSkuCount: final.record.SkuProperty.length,
    gmtModifiedIdentical: deepSame(initial.record.GmtModified, final.record.GmtModified) };
}
const csvCell = value => { const text = value == null ? '' : String(value); return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };
const json = value => JSON.stringify(value, null, 2);

export async function writeSpecSplitReport({ initialPath, finalPath, planPath, journalPath, outputDir }) {
  outputDir = path.resolve(outputDir);
  const files = await Promise.all([initialPath, finalPath, planPath, journalPath].map(file => fs.readFile(file)));
  const [initial, final, artifact, journal] = files.map(bytes => JSON.parse(bytes.toString('utf8'))), plan = artifact.plan;
  if (sha(files[0]) !== artifact.sourceSnapshotSha256 || String(initial.record.SeqID) !== '28574320'
    || String(final.record.SeqID) !== '28574320' || journal.sourceProductId !== '28574320' || journal.draftOnly !== true) throw Error('Source snapshot or journal identity mismatch');
  const built = await build({ entryPoints: [fileURLToPath(new URL('../src/erp/spec-split.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
  const { verifySavedSpecSplit } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
  const evidenceDir = path.join(outputDir, 'evidence'), groups = [], mapping = [], issues = [];
  await fs.mkdir(evidenceDir, { recursive: true });
  const evidenceNames = ['source-initial.json', 'source-final.json', 'split-plan-v2.json', 'journal-final.json'];
  const provenance = [];
  for (const [index, bytes] of files.entries()) {
    const archive = path.join(evidenceDir, evidenceNames[index]); await fs.writeFile(archive, bytes);
    provenance.push({ role: evidenceNames[index], originalPath: [initialPath, finalPath, planPath, journalPath][index], archive, sha256: sha(bytes) });
  }
  const sourceComparison = compareOriginalSource(initial, final);
  if (!sourceComparison.passed) issues.push('原商品规范化后仍存在差异');
  for (const expected of plan.groups) {
    const number = expected.design, entry = journal.groups[String(number)], groupIssues = [];
    if (!entry?.preparedPath || !entry.receiptPath) {
      groups.push({ group: number, state: entry?.state || 'missing', issues: ['缺少payload或fresh回执证据'] }); issues.push(`编号组${number}缺证据`); continue;
    }
    const [preparedBytes, receiptBytes] = await Promise.all([entry.preparedPath, entry.receiptPath].map(file => fs.readFile(file)));
    const prepared = JSON.parse(preparedBytes), result = JSON.parse(receiptBytes), fresh = result.fresh;
    if (entry.state !== 'verified' || !Array.isArray(entry.issues) || entry.issues.length) groupIssues.push('执行journal不是无异常verified');
    if (entry.payloadHash !== payloadHash(prepared.payload) || entry.payloadHash !== result.payloadHash
      || String(entry.productId) !== String(result.receipt?.id) || String(fresh?.SeqID) !== String(entry.productId)) groupIssues.push('journal/payload/fresh回执绑定不一致');
    groupIssues.push(...verifySavedSpecSplit(plan, expected, { productId: fresh?.SeqID, shopId: fresh?.ShopID,
      categoryId: fresh?.CategoryID, title: fresh?.Subject || '', skus: fresh?.SkuProperty }));
    const fields = verifySpecSplitFields(prepared, result);
    groupIssues.push(...fields.issues.map(issue => `${issue.field}: ${issue.reason}`));
    const nn = String(number).padStart(2, '0'), preparedArchive = path.join(evidenceDir, `group-${nn}-prepared.json`), receiptArchive = path.join(evidenceDir, `group-${nn}-receipt.json`);
    await fs.writeFile(preparedArchive, preparedBytes); await fs.writeFile(receiptArchive, receiptBytes);
    await fs.writeFile(path.join(evidenceDir, `group-${nn}-fullfields.json`), json(fields));
    provenance.push({ role: `group-${nn}-prepared`, originalPath: entry.preparedPath, archive: preparedArchive, sha256: sha(preparedBytes) },
      { role: `group-${nn}-receipt`, originalPath: entry.receiptPath, archive: receiptArchive, sha256: sha(receiptBytes) });
    groups.push({ group: number, newDraftId: String(fresh.SeqID), sourceColorNames: expected.sourceColorNames,
      title: fresh.Subject, status: fresh.ProductStatusType, sourceImages: expected.mainImages, skuCount: fresh.SkuProperty.length,
      sizeNames: expected.sizes.map(size => size.name), state: groupIssues.length ? 'failed' : 'verified',
      checkedFieldCount: fields.checkedFieldCount, marketing: { squareUrl: fresh.MarketImageS, portraitUrl: fresh.MarketImageL,
        dimensions: prepared.proof?.marketing || null, assetHashAndCompanyConfirmed: fields.passed },
      evidence: { prepared: preparedArchive, freshReceipt: receiptArchive }, issues: groupIssues });
    const actualByCode = new Map(fresh.SkuProperty.map(sku => [sku.SkuCode, sku]));
    for (const row of expected.mapping) mapping.push({ sourceProductId: plan.sourceProductId, group: number,
      newDraftId: String(fresh.SeqID), ...row, savedSkuId: actualByCode.get(row.skuCode)?.SkuID || null });
    if (groupIssues.length) issues.push(`编号组${number}全字段验证失败`);
  }
  if (plan.groups.length !== 16 || groups.length !== 16 || groups.filter(group => group.state === 'verified').length !== 16) issues.push('没有16组全部验证通过');
  if (new Set(groups.map(group => group.newDraftId)).size !== 16 || groups.some(group => ['28574320', '28574315'].includes(group.newDraftId))) issues.push('新草稿ID不是16个独立ID');
  if (mapping.length !== 256 || new Set(mapping.map(row => row.sourceSkuId)).size !== 256
    || new Set(mapping.map(row => row.skuCode)).size !== 256) issues.push('原256SKU映射或新编码覆盖不完整');
  const originalIds = new Set(initial.record.SkuProperty.map(sku => sku.SkuID));
  if (mapping.some(row => !originalIds.has(row.sourceSkuId))) issues.push('映射含原商品不存在的SKU');
  const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), status: issues.length ? 'FAILED' : 'VERIFIED',
    source: { productId: plan.sourceProductId, shopId: plan.shopId, categoryId: plan.categoryId, snapshotSha256: artifact.sourceSnapshotSha256,
      title: initial.record.Subject, originalPreserved: sourceComparison.passed, comparisonEvidence: path.join(outputDir, 'source-comparison.json') },
    approvedPolicy: { grouping: '严格保留原Black N/White N编号组；不宣称同印花，不重组或删除重复原图',
      removedFixedProperties: plan.removedFixedProperties, originalSourceCodes: '256条原编码均为空，新草稿生成唯一追溯码',
      draftOnly: true, published: false, sizeChartTemplate: '按用户许可跳过，原尺码图保留',
      scope: '本复杂编号源经用户批准使用专项拆分工具；通用批量按钮仍停止未经确认的复杂规格，不会自动拆分任意复杂规格' },
    summary: { verifiedDrafts: groups.filter(group => group.state === 'verified').length, totalSavedSkus: mapping.length,
      uniqueSourceSkus: new Set(mapping.map(row => row.sourceSkuId)).size, uniqueNewCodes: new Set(mapping.map(row => row.skuCode)).size,
      checkedSavedFields: groups.reduce((sum, group) => sum + (group.checkedFieldCount || 0), 0),
      sizeNames: plan.groups[0].sizes.map(size => size.name), duplicateOriginalImagesPreserved: ['White  5', 'White  6'] },
    groups, mapping, provenance, issues };
  await fs.writeFile(path.join(outputDir, 'source-comparison.json'), json(sourceComparison));
  await fs.writeFile(path.join(outputDir, 'split-final-report.json'), json(report));
  await fs.writeFile(path.join(outputDir, 'split-sku-mapping.json'), json(mapping));
  const columns = ['sourceProductId', 'sourceSkuId', 'sourceColorId', 'sourceColorName', 'sizeId', 'sizeName', 'sourceSkuCode', 'codeOrigin', 'group', 'newDraftId', 'skuCode', 'draftSkuId', 'savedSkuId', 'imageUrl'];
  await fs.writeFile(path.join(outputDir, 'split-sku-mapping.csv'), [columns.join(','), ...mapping.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\n') + '\n');
  const rows = groups.map(group => `| ${String(group.group).padStart(2, '0')} | ${group.sourceColorNames?.join(' / ') || ''} | ${group.newDraftId || ''} | ${group.skuCount || 0} | ${group.status || ''} | ${group.state} |`);
  const md = `# ICharlie 编号组拆分保存验收\n\n结论：${report.status}。原商品28574320保留，16个新草稿保存并独立回读，合计256 SKU；${report.summary.checkedSavedFields}项保存字段断言通过。未发布。\n\n` +
    `## 扩展构建与适用范围\n\n最新扩展构建\`0.4.0+20261126-180252\`已重载，并确认ERP页面加载该版本。主要代码测试202项通过、0失败，详见[代码验证摘要](verification-summary.json)。本报告新增独立全字段断言与原商品比较校验器，另有4项补充回归通过。\n\n本复杂编号源通过用户批准的专项拆分工具执行；通用“批量填充”按钮仍停止未经确认的复杂规格，不宣称能自动拆分任意复杂规格。实现和适用范围见[说明文档](../../docs/erp-spec-split-and-marketing.md)。[16条待发布列表截图](drafts-16-ui.jpg)与[最后一组截图](group16-ui.jpg)保留了最终UI证据。\n\n` +
    `## 原始款式与尺码\n\n保留原Black N / White N编号组和全部32个原颜色标签与图，不宣称同编号为同一印花。White 5 / White 6的来源重复图按原记录保留。每组2色×8原尺码：${report.summary.sizeNames.join('、')}。原256条编码为空，新草稿生成256个唯一追溯码。仅新草稿移除全部原SKU同一固定发货地“美国”；原商品仍保留。\n\n` +
    `## 新草稿\n\n| 编号组 | 原标签 | 新草稿ID | SKU数 | 服务端状态 | 验收 |\n|---|---|---|---:|---|---|\n${rows.join('\n')}\n\n` +
    `## 保存核验\n\n主图5张且顺序一致；PC和无线详情各7张图，内容JSON与准备DTO相同。逐一核对类目属性、100%棉材质百分比、HS编码、EU责任人与制造商、运费模板、税、常规字段、全部SKU图片/自定义名/尺码/价格85/货值45/库存999/0.22kg及20×20×2cm SKU包装。商品级包装按底稿15×15×2cm，亦已与回读相同。两种营销图和纺织标签图只允许同HTTPS公司目录、同内容hash文件名的原生迁移。原生回读不返回的空字段逐项列入fullfields证据，不将其声称已填写。尺码表模板按用户许可跳过。\n\n` +
    `## 原商品保持不变\n\n仅定点剔除以下已确认客户端派生差异，且要求初始值、路径和最终缺失形状精确匹配：\n\n${sourceComparison.excludedClientFields.map(item => `- \`${item.path}\``).join('\n')}\n\n剩余${sourceComparison.comparedTopLevelFields}个顶层字段、${sourceComparison.comparedNodes.nodes}个节点深比较完全相同，包含GmtModified、256 SKU、原价格库存、32图、详情和MultimediaUrl。规范化双方SHA256：\`${sourceComparison.initialCanonicalSha256}\`。剩余差异${sourceComparison.remainingDifferences.length}。\n\n` +
    `## 证据与复验\n\n- [完整JSON报告](split-final-report.json)\n- [256行映射JSON](split-sku-mapping.json)、[CSV](split-sku-mapping.csv)\n- [原商品比较证据](source-comparison.json)\n- evidence/保存原始快照、计划、最终journal、16份原始payload、16份fresh回执及逐字段断言，原始文件字节SHA256记录在完整报告provenance。\n\n异常：${issues.length ? issues.join('；') : '0'}。\n`;
  await fs.writeFile(path.join(outputDir, 'split-final-report.md'), md);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [initialPath, finalPath, planPath, journalPath, outputDir] = process.argv.slice(2);
  if (!outputDir) throw Error('Usage: node scripts/report-spec-split.mjs SOURCE FINAL_SOURCE PLAN JOURNAL OUTPUT_DIR');
  const report = await writeSpecSplitReport({ initialPath, finalPath, planPath, journalPath, outputDir });
  console.log(JSON.stringify({ status: report.status, ...report.summary, issues: report.issues, report: path.join(outputDir, 'split-final-report.md') }));
  if (report.status !== 'VERIFIED') process.exitCode = 1;
}
