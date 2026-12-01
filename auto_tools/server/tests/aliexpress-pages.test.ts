import assert from 'node:assert/strict';
import test from 'node:test';
import type { InfringementBrand, InfringementCase } from '../../shared/aliexpress-library';
import {
  attentionSummary,
  attentionText,
  materialMatches,
  parseLibrarySort,
  parseStageFilter,
  readStoredSort,
  sortMaterials,
  stagePriority,
  storeSort,
} from '../../web/src/pages/aliexpress/library-view';
import {
  brandMatchText,
  brandSearchHit,
  brandStatsMap,
  duplicateBrand,
  duplicateCase,
  filterBrands,
  knownShops,
  materialsHittingBrand,
  parseAliases,
  parseBrandSort,
  parseBrandStatus,
  riskTotals,
} from '../../web/src/pages/aliexpress/infringement-model';

const at = (minutes: number) => new Date(Date.parse('2026-11-30T12:00:00Z') - minutes * 60_000).toISOString();

test('素材库：地址栏里的环节和排序，不认识的值回到默认', () => {
  assert.equal(parseStageFilter('attention'), 'attention');
  assert.equal(parseStageFilter('created'), 'created');
  assert.equal(parseStageFilter('bogus'), 'all');
  assert.equal(parseStageFilter(null), 'all');
  assert.equal(parseLibrarySort('priority'), 'priority');
  assert.equal(parseLibrarySort('toString'), 'updated');
  assert.equal(parseLibrarySort(undefined), 'updated');
});

test('素材库：待办优先把待核对排最前，同一环节按最近更新', () => {
  const materials = [
    { id: 'created', name: '已创建', createdAt: at(500), updatedAt: at(1) },
    { id: 'ready', name: '可创建', createdAt: at(400), updatedAt: at(50) },
    { id: 'brand', name: '品牌风险', createdAt: at(300), updatedAt: at(5) },
    { id: 'uncertain', name: '待核对', createdAt: at(200), updatedAt: at(90) },
    { id: 'review-new', name: '待核查新', createdAt: at(100), updatedAt: at(2) },
    { id: 'review-old', name: '待核查旧', createdAt: at(600), updatedAt: at(80) },
  ];
  const stages = new Map([
    ['created', { stage: 'created' as const }],
    ['ready', { stage: 'ready' as const }],
    ['brand', { stage: 'attention' as const, attention: 'brand' as const }],
    ['uncertain', { stage: 'attention' as const, attention: 'uncertain' as const }],
    ['review-new', { stage: 'review' as const }],
    ['review-old', { stage: 'review' as const }],
  ]);
  assert.deepEqual(sortMaterials(materials, 'priority', stages).map(item => item.id), ['uncertain', 'brand', 'ready', 'review-new', 'review-old', 'created']);
  assert.deepEqual(sortMaterials(materials, 'updated', stages).map(item => item.id), ['created', 'review-new', 'brand', 'ready', 'review-old', 'uncertain']);
  assert.deepEqual(sortMaterials(materials, 'created', stages).map(item => item.id)[0], 'review-new');
  assert.equal(materials[0].id, 'created', '排序不改动原数组');
  assert.ok(stagePriority({ stage: 'attention', attention: 'uncertain' }) < stagePriority({ stage: 'attention', attention: 'failed' }));
});

test('素材库：搜索多个词时每个词都要出现', () => {
  const material = { name: '复古日落短袖', title: 'Vintage Sunset Graphic Tee', description: 'Soft cotton tee' };
  assert.equal(materialMatches(material, ''), true);
  assert.equal(materialMatches(material, 'sunset COTTON'), true);
  assert.equal(materialMatches(material, '日落'), true);
  assert.equal(materialMatches(material, 'sunset polyester'), false);
});

test('素材库：需处理提醒按要紧程度列出', () => {
  const summary = attentionSummary([
    { stage: 'attention', attention: 'brand' },
    { stage: 'attention', attention: 'failed' },
    { stage: 'attention', attention: 'uncertain' },
    { stage: 'attention', attention: 'brand' },
    { stage: 'ready' },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(attentionText(summary), '结果待核对 1 · 创建失败 1 · 品牌风险 2');
  assert.equal(attentionText(attentionSummary([{ stage: 'created' }])), '');
});

test('素材库：排序方式记在本地，存储不可用时不报错', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  assert.equal(readStoredSort(storage), 'updated');
  storeSort('priority', storage);
  assert.equal(readStoredSort(storage), 'priority');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(readStoredSort(broken), 'updated');
  assert.doesNotThrow(() => storeSort('name', broken));
});

const brand = (id: string, name: string, status: InfringementBrand['status'], extra: Partial<InfringementBrand> = {}): InfringementBrand => ({
  id, name, status, aliases: [], basis: 'manual', notes: '', referenceImages: [], createdAt: at(1000), updatedAt: at(100), ...extra,
});
const record = (id: string, brandId: string, extra: Partial<InfringementCase> = {}): InfringementCase => ({
  id, brandId, shopId: '速卖通一店', caseId: `IPR-${id}`, productId: '', occurredAt: '2026-08-01', status: 'active', reason: '商标侵权', evidence: '', createdAt: at(500), ...extra,
});

test('侵权管理：状态、排序参数和统计', () => {
  assert.equal(parseBrandStatus('blocked'), 'blocked');
  assert.equal(parseBrandStatus('all'), 'all');
  assert.equal(parseBrandStatus('x'), 'all');
  assert.equal(parseBrandSort('cases'), 'cases');
  assert.equal(parseBrandSort('constructor'), 'recent');
  const brands = [brand('a', 'AC/DC', 'blocked'), brand('n', 'NASA', 'review'), brand('d', 'Disney', 'blocked')];
  const cases = [
    record('1', 'a', { productId: '100', occurredAt: '2026-08-12' }),
    record('2', 'a', { productId: '100', status: 'revoked', occurredAt: '2026-09-01' }),
    record('3', 'a', { productId: '200', shopId: '速卖通二店' }),
    record('4', 'd', { status: 'unknown' }),
  ];
  assert.deepEqual(riskTotals(brands, cases), { brands: 3, blocked: 2, review: 1, cases: 4, activeCases: 2 });
  const stats = brandStatsMap(cases);
  assert.deepEqual(stats.get('a'), { total: 3, active: 2, products: 2, lastAt: '2026-09-01' }, '同店同商品只算一次');
  assert.deepEqual(stats.get('d'), { total: 1, active: 0, products: 0, lastAt: '2026-08-01' });
  assert.equal(stats.get('n'), undefined);
});

test('侵权管理：搜索也查违规编号和商品 ID，并说明命中位置', () => {
  const acdc = brand('a', 'AC/DC', 'blocked', { aliases: ['Highway to Hell'] });
  const cases = [record('7', 'a', { caseId: 'IPR-2026-0812-001', productId: '1005007001' })];
  assert.deepEqual(brandSearchHit(acdc, cases, ''), { via: 'brand' });
  assert.deepEqual(brandSearchHit(acdc, cases, 'highway'), { via: 'brand' });
  assert.deepEqual(brandSearchHit(acdc, cases, '1005007001'), { via: 'case', record: cases[0] });
  assert.equal(brandSearchHit(acdc, cases, 'pikachu'), null);

  const brands = [
    brand('a', 'AC/DC', 'blocked', { updatedAt: at(10) }),
    brand('n', 'NASA', 'review', { updatedAt: at(5) }),
    brand('d', 'Disney', 'blocked', { updatedAt: at(50) }),
  ];
  const all = [record('1', 'd'), record('2', 'd'), record('3', 'a', { status: 'revoked' })];
  assert.deepEqual(filterBrands(brands, all, { query: '', status: 'all', sort: 'recent' }).map(row => row.brand.id), ['n', 'a', 'd']);
  assert.deepEqual(filterBrands(brands, all, { query: '', status: 'all', sort: 'cases' }).map(row => row.brand.id), ['d', 'a', 'n'], '生效记录多的在前');
  assert.deepEqual(filterBrands(brands, all, { query: '', status: 'blocked', sort: 'name' }).map(row => row.brand.id), ['a', 'd']);
  assert.deepEqual(filterBrands(brands, all, { query: 'IPR-3', status: 'all', sort: 'recent' }).map(row => [row.brand.id, row.hit.via]), [['a', 'case']]);
});

test('侵权管理：命中素材、别名解析和重复检查', () => {
  const materials = [
    { id: 'm1', name: '乐队短袖', risk: { matches: [{ brandId: 'a', name: 'AC/DC', term: 'AC/DC', field: 'title', status: 'blocked' as const }] } },
    { id: 'm2', name: '日落短袖', risk: { matches: [] } },
    { id: 'm3', name: '米奇短袖', risk: { matches: [{ brandId: 'd', name: 'Disney', term: '米奇', field: 'name', status: 'blocked' as const }] } },
  ];
  assert.deepEqual(materialsHittingBrand(materials, 'a').map(item => item.material.id), ['m1']);
  assert.deepEqual(materialsHittingBrand(materials, 'x'), []);

  assert.equal(brandMatchText({ name: 'AC/DC', term: 'AC/DC' }), 'AC/DC', '命中词就是品牌名时不重复');
  assert.equal(brandMatchText({ name: 'AC/DC', term: 'ac dc' }), 'AC/DC', '只差大小写和符号也算同一个词');
  assert.equal(brandMatchText({ name: 'Disney', term: '米奇' }), 'Disney（米奇）');

  assert.deepEqual(parseAliases(' Mickey Mouse \n米奇，Minnie, 米奇\n\n'), ['Mickey Mouse', '米奇', 'Minnie']);

  const brands = [brand('a', 'AC/DC', 'blocked'), brand('p', 'Pokémon', 'blocked')];
  assert.equal(duplicateBrand('ac dc', brands)?.id, 'a', '大小写和符号不同也算同一个品牌');
  assert.equal(duplicateBrand('AC/DC', brands, 'a'), undefined, '编辑自己时不算重复');
  assert.equal(duplicateBrand('  ', brands), undefined);

  const cases = [record('1', 'a', { shopId: '一店', caseId: 'IPR-1' }), record('2', 'a', { shopId: '二店', caseId: 'IPR-1' }), record('3', 'a', { shopId: '一店', caseId: 'IPR-2' })];
  assert.equal(duplicateCase(cases, ' 一店 ', 'IPR-1')?.id, '1');
  assert.equal(duplicateCase(cases, '一店', 'IPR-1', '1'), undefined);
  assert.equal(duplicateCase(cases, '三店', 'IPR-1'), undefined);
  assert.deepEqual(knownShops(cases), ['一店', '二店']);
});
