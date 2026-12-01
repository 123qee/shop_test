import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuditLogEntry } from '../../shared/types';
import type { ProductIndexItem } from '../../shared/product-catalog';
import { activityCountText, groupActivity } from '../../web/src/pages/dashboard-model';
import {
  countBy,
  filterLibrary,
  pageCount,
  parsePageInput,
  readLibraryFilters,
  writeLibraryFilters,
} from '../../web/src/pages/source-library-model';
import { autoFillViewCounts, inAutoFillView, needsValue, snapshotView } from '../../web/src/pages/autofill-model';

function entry(id: string, summary: string, minute: number, action = 'collect.template'): AuditLogEntry {
  return { id, action, summary, createdAt: `2026-11-30T15:${String(minute).padStart(2, '0')}:00.000Z` };
}

test('工作台：相邻的同类记录合并，不相邻的保持分开', () => {
  const groups = groupActivity([
    entry('a', '待确认', 59), entry('b', '待确认', 58), entry('c', '已发布', 57), entry('d', '待确认', 56),
  ]);
  assert.deepEqual(groups.map((group) => [group.entry.id, group.count]), [['a', 2], ['c', 1], ['d', 1]]);
  assert.equal(groups[0].earliest, '2026-11-30T15:58:00.000Z');
  assert.equal(groups.some((group) => group.open), false, '没取满窗口时不加「+」');
});

test('工作台：同类记录延续到取回上限时，次数标成「N+」', () => {
  const entries = Array.from({ length: 12 }, (_, index) => entry(String(index), '待确认', 59 - index));
  const [group] = groupActivity(entries);
  assert.equal(group.count, 12);
  assert.equal(group.open, true);
  assert.equal(activityCountText(group), '连续 12+ 条');
  assert.equal(activityCountText({ count: 3, open: false }), '连续 3 条');
  assert.equal(activityCountText({ count: 1, open: true }), '');
  assert.deepEqual(groupActivity([]), []);
});

function item(id: string, source: string, groupId: string, material: string, title = `商品 ${id}`): ProductIndexItem {
  return {
    id, status: 'collected', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
    collected: { title, source, sourceProductId: `SRC-${id}`, generatedSku: id, store: { name: `店铺 ${id}` } },
    edited: null, grouping: { groupId, material }, listingBuckets: [], hasShopListings: false, reviewReasons: [],
  } as unknown as ProductIndexItem;
}

test('采集母库：地址参数解析，不认识的分组、材质和页码按默认处理', () => {
  assert.deepEqual(readLibraryFilters(new URLSearchParams('q=hoodie&source=asos&group=kids-sweat&material=cotton&page=4')),
    { query: 'hoodie', source: 'asos', group: 'kids-sweat', material: 'cotton', page: 4 });
  assert.deepEqual(readLibraryFilters(new URLSearchParams('group=nope&material=silk&page=-2')),
    { query: '', source: 'all', group: 'all', material: 'all', page: 1 });
  assert.equal(readLibraryFilters(new URLSearchParams('page=abc')).page, 1);
});

test('采集母库：改筛选回到第 1 页，空值和「全部」不写进地址', () => {
  const current = new URLSearchParams('source=asos&page=5&q=tee');
  assert.equal(writeLibraryFilters(current, { group: 'kids-top' }).toString(), 'source=asos&q=tee&group=kids-top');
  assert.equal(writeLibraryFilters(current, { source: 'all', q: '' }).toString(), '');
  assert.equal(writeLibraryFilters(current, { page: '6' }).toString(), 'source=asos&page=6&q=tee');
  assert.equal(writeLibraryFilters(current, { page: '1' }).toString(), 'source=asos&q=tee');
  assert.equal(current.toString(), 'source=asos&page=5&q=tee', '不修改传入的参数');
});

test('采集母库：来源、分组、材质与关键词同时生效，计数按数量排序', () => {
  const items = [
    item('1', 'asos', 'kids-sweat', 'cotton', 'Kids Hoodie'),
    item('2', 'asos', 'kids-sweat', 'polyester'),
    item('3', 'amazon', 'kids-sweat', 'cotton'),
    item('4', 'asos', 'men-top', 'cotton'),
  ];
  const base = { query: '', source: 'all', group: 'all', material: 'all' } as const;
  assert.deepEqual(filterLibrary(items, { ...base, source: 'asos', group: 'kids-sweat', material: 'cotton' }).map((p) => p.id), ['1']);
  assert.deepEqual(filterLibrary(items, { ...base, query: '  HOODIE ' }).map((p) => p.id), ['1']);
  assert.deepEqual(filterLibrary(items, { ...base, query: 'src-3' }).map((p) => p.id), ['3'], '可按来源商品 ID 搜索');
  assert.deepEqual(filterLibrary(items, { ...base, query: '店铺 4' }).map((p) => p.id), ['4'], '可按店铺搜索');
  assert.deepEqual(countBy(items, (p) => p.collected.source), [['asos', 3], ['amazon', 1]]);
});

test('采集母库：页数与跳页输入', () => {
  assert.equal(pageCount(0), 1);
  assert.equal(pageCount(30), 1);
  assert.equal(pageCount(31), 2);
  assert.equal(pageCount(11895), 397);
  assert.equal(parsePageInput('12', 397), 12);
  assert.equal(parsePageInput(' 999 ', 397), 397);
  assert.equal(parsePageInput('0', 397), 1);
  assert.equal(parsePageInput('', 397), undefined);
  assert.equal(parsePageInput('abc', 397), undefined);
});

test('自动填充：已启用但为空的字段算待填写，停用的不算', () => {
  const fields = [
    { id: 'shop', enabled: true, value: '  ' },
    { id: 'brand', enabled: true, value: 'NONE' },
    { id: 'weight', enabled: false, value: '' },
  ];
  assert.equal(needsValue(fields[0]), true);
  assert.equal(needsValue(fields[2]), false);
  assert.deepEqual(autoFillViewCounts(fields), { all: 3, missing: 1, disabled: 1 });
  assert.equal(inAutoFillView(fields[1], 'all'), true);
  assert.equal(inAutoFillView(fields[1], 'missing'), false);
  assert.deepEqual([...snapshotView(fields, 'missing')!], ['shop']);
  assert.deepEqual([...snapshotView(fields, 'disabled')!], ['weight']);
  assert.equal(snapshotView(fields, 'all'), null);
});
