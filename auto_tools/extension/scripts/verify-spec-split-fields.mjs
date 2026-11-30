/** Read-only checks of the prepared native DTO against its independent saved read. No network. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const payloadHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
export const deepSame = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export function sameSavedAsset(expected, actual) {
  if (expected === actual) return true;
  try {
    const a = new URL(expected), b = new URL(actual), name = a.pathname.split('/').at(-1);
    return a.protocol === 'https:' && b.protocol === 'https:' && a.origin === b.origin
      && a.pathname.includes('/image/') && b.pathname.includes('/image/')
      && a.pathname.split('/image/')[0] === b.pathname.split('/image/')[0]
      && /^[a-f0-9]{24,}\.(?:jpe?g|png|webp)$/i.test(name) && name === b.pathname.split('/').at(-1);
  } catch { return false; }
}
const OMITTED_EMPTY_FIELDS = new Set(['ProductPropertys', 'DeliveryTime', 'BaseUnit', 'AddUnit', 'AddWeight', 'ProductUnit',
  'LotNum', 'BulkDiscount', 'BulkOrder', 'ProductGroups', 'CustomProductPropertys', 'Multimedia', 'InstallVideo',
  'SizechartID', 'NationalQuoteConfiguration', 'PopChoiceCountrys']);
const empty = value => value === null || value === '' || (value && typeof value === 'object' && Object.keys(value).length === 0);
const idParts = value => typeof value === 'string' ? value.split(';').sort() : value;

export function verifySpecSplitFields(prepared, result) {
  const payload = prepared?.payload, fresh = result?.fresh, issues = [], checks = [], normalizations = [];
  const check = (condition, field, reason = 'saved value differs') => {
    checks.push(field); if (!condition) issues.push({ field, reason });
  };
  if (!payload || !fresh) return { passed: false, issues: [{ field: 'receipt', reason: 'prepared payload or fresh read missing' }], checks, normalizations };
  check(prepared.readiness === 'READY' && prepared.readyToCreate === true, 'prepared.readiness');
  check(result.payloadHash === payloadHash(payload), 'receipt.payloadHash');
  check(result.receipt?.state === 'saved' && Number(result.receipt.group) === prepared.group
    && String(result.receipt.sourceProductId) === '28574320', 'receipt.identity');
  check(/^\d+$/.test(String(fresh.SeqID)) && String(fresh.SeqID) === String(result.receipt?.id)
    && !['28574320', '28574315'].includes(String(fresh.SeqID)), 'fresh.SeqID');
  check(Number(fresh.ProductID) <= 0 && ['CollectionBox', 'ReadyRelease'].includes(fresh.ProductStatusType), 'fresh.unpublished');
  check(!Object.keys(payload).some(key => /^(?:SeqID|ProductID|from|Gmt.*|.*Publish.*|.*Release.*|.*Schedule.*)$/i.test(key)), 'payload.draftOnly');
  for (const [key, expected] of Object.entries(payload)) {
    const actual = fresh[key];
    if (key === 'SkuProperty') continue;
    if (key === 'ImageUrls') {
      const actualImages = typeof actual === 'string' ? actual.split(';') : actual;
      check(deepSame(expected, actualImages), key);
      check(fresh.ImageUrl === expected[0], 'ImageUrl');
      normalizations.push({ field: key, rule: 'native semicolon-separated image list compared in original order' });
    } else if (key === 'WebDetail' || key === 'MobileDetail') {
      try { check(deepSame(JSON.parse(expected), JSON.parse(actual)), key); }
      catch { check(false, key, 'description is missing or invalid JSON'); }
    } else if (key === 'MarketImageS' || key === 'MarketImageL') {
      check(sameSavedAsset(expected, actual), key);
      if (expected !== actual) normalizations.push({ field: key, rule: 'same HTTPS company directory and content-hash filename after native asset relocation' });
    } else if (key === 'Qualifications') {
      check(Array.isArray(actual) && actual.length === expected.length, key);
      for (const item of expected) {
        const matches = Array.isArray(actual) ? actual.filter(value => value.Key === item.Key) : [];
        check(matches.length === 1 && item.Type === matches[0].Type
          && (item.Type === 'image' && item.Value ? sameSavedAsset(item.Value, matches[0].Value) : deepSame(item.Value, matches[0].Value)), `${key}.${item.Key}`);
        if (matches[0] && item.Value !== matches[0].Value) normalizations.push({ field: `${key}.${item.Key}`, rule: 'same company and content-hash filename after native relocation' });
      }
    } else if (key === 'CategoryProperty') {
      const category = structuredClone(actual || {});
      if (!Object.hasOwn(expected, 'CarModelsTotal') && category.CarModelsTotal === 0) {
        delete category.CarModelsTotal; normalizations.push({ field: 'CategoryProperty.CarModelsTotal', rule: 'server adds zero count' });
      }
      for (const item of category.CategoryPropertyDetails || []) {
        const expectedItem = expected.CategoryPropertyDetails.find(value => value.PropertyID === item.PropertyID);
        if (expectedItem && !Object.hasOwn(expectedItem, 'Customize') && item.Customize === false) delete item.Customize;
      }
      check(deepSame(expected, category), key);
      normalizations.push({ field: 'CategoryPropertyDetails.Customize', rule: 'only absent -> false server defaults are removed; all property IDs, values, percentages, custom text and units compared' });
    } else if (key === 'AlictSkus' && expected === null && Array.isArray(actual) && !actual.length) {
      check(true, key); normalizations.push({ field: key, rule: 'native null -> empty list' });
    } else if (key === 'PopChoiceJoinStatus' && expected === null && actual === 'CannotJoin' && !payload.PopChoiceCountrys?.length) {
      check(true, key); normalizations.push({ field: key, rule: 'native computes CannotJoin for non-joined draft' });
    } else if (actual === undefined && OMITTED_EMPTY_FIELDS.has(key) && empty(expected)) {
      check(true, key); normalizations.push({ field: key, rule: 'native read omits this unfilled empty DTO field' });
    } else check(deepSame(expected, actual), key);
  }
  check(Array.isArray(fresh.SkuProperty) && fresh.SkuProperty.length === payload.SkuProperty.length, 'SkuProperty.count');
  const byCode = new Map((fresh.SkuProperty || []).map(sku => [sku.SkuCode, sku]));
  check(byCode.size === payload.SkuProperty.length, 'SkuProperty.uniqueCodes');
  for (const expected of payload.SkuProperty) {
    const actual = byCode.get(expected.SkuCode);
    if (!actual) { check(false, `SkuProperty.${expected.SkuCode}`, 'saved SKU missing'); continue; }
    check(String(actual.SeqID) === String(fresh.SeqID), `SkuProperty.${expected.SkuCode}.SeqID`);
    for (const [key, value] of Object.entries(expected)) {
      check(key === 'SkuID' ? deepSame(idParts(value), idParts(actual[key])) : deepSame(value, actual[key]), `SkuProperty.${expected.SkuCode}.${key}`);
    }
    check(!actual.PairProductId || actual.PairProductId === '00000000-0000-0000-0000-000000000000', `SkuProperty.${expected.SkuCode}.warehouseLink`);
  }
  return { passed: issues.length === 0, productId: String(fresh.SeqID), group: prepared.group,
    checkedFieldCount: checks.length, checks, normalizations, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [preparedFile, receiptFile, output] = process.argv.slice(2);
  if (!preparedFile || !receiptFile) throw Error('Usage: node scripts/verify-spec-split-fields.mjs PREPARED RECEIPT [OUTPUT_JSON]');
  const [prepared, result] = await Promise.all([preparedFile, receiptFile].map(async file => JSON.parse(await fs.readFile(file, 'utf8'))));
  const verification = verifySpecSplitFields(prepared, result);
  if (output) await fs.writeFile(output, JSON.stringify(verification, null, 2));
  console.log(JSON.stringify({ passed: verification.passed, group: verification.group, productId: verification.productId,
    checkedFieldCount: verification.checkedFieldCount, issues: verification.issues }));
  if (!verification.passed) process.exitCode = 1;
}
