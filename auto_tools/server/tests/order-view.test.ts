import assert from 'node:assert/strict';
import test from 'node:test';
import type { OrderPreviewBucket, OrderPreviewLine } from '../../shared/orders';
import {
  defaultExportFilter,
  isExportable,
  lineTooltip,
  matchesExportFilter,
  matchesMaterialFilter,
  NEED_TYPE_FILTER,
  needsMaterial,
  needsPolyesterType,
  previewFacets,
  type OrderItem,
} from '../../web/src/pages/orders/order-view';
import { isStaleSync, recentTime, relativeTime } from '../../web/src/pages/orders/order-ui';

function line(uid: string, extra: Partial<OrderPreviewLine> = {}): OrderPreviewLine {
  return {
    uid, exportSelected: true, platform: 'joom', shopId: 's1', shopName: '一店', orderId: `O-${uid}`, orderedAt: '2026-11-29T00:00:00Z',
    status: 'shipped', rawStatus: 'shipped', imageUrls: [], selectedImages: [], quantity: 1, isGift: false,
    material: 'cotton', materialSource: 'title', materialEvidence: '', ...extra,
  };
}
function bucket(key: string, lines: OrderPreviewLine[], excluded = false): OrderPreviewBucket {
  return { key, label: key === 'unknown' ? '待确认' : key === 'cotton' ? '棉' : '聚酯纤维', kind: key === 'unknown' ? 'unknown' : 'material', excluded, orderCount: lines.length, quantity: lines.length, lines };
}

const cotton = bucket('cotton', [line('c1'), line('c2', { exportedAt: '2026-11-20T00:00:00Z' })]);
const polyester = bucket('polyester', [
  line('p1', { material: 'polyester' }),
  line('p2', { material: 'polyester', polyesterType: 'flat' }),
  line('p3', { material: 'polyester', exportedAt: '2026-11-20T00:00:00Z' }),
]);
const unknown = bucket('unknown', [line('u1', { material: 'unknown' }), line('u2', { material: 'unknown', exportedAt: '2026-11-20T00:00:00Z' })], true);
const buckets = [cotton, polyester, unknown];
const items: OrderItem[] = buckets.flatMap((b) => b.lines.map((l) => ({ line: l, bucket: b })));
const find = (uid: string) => items.find((item) => item.line.uid === uid)!;

test('订单行能否导出：已导出的行在跳过已导出时不算，待确认材质始终不导出', () => {
  assert.equal(isExportable(find('c1'), true), true);
  assert.equal(isExportable(find('c2'), true), false);
  assert.equal(isExportable(find('c2'), false), true);
  assert.equal(isExportable(find('u1'), false), false);
  assert.equal(needsMaterial(find('u1'), true), true);
  assert.equal(needsMaterial(find('u2'), true), false, '已导出且跳过的待确认行不用处理');
  assert.equal(needsMaterial(find('u2'), false), true);
});

test('缺聚酯类型：只算已勾选、可导出、还没选平板或针眼的聚酯行', () => {
  const none = new Set<string>();
  assert.equal(needsPolyesterType(find('p1'), true, none), true);
  assert.equal(needsPolyesterType(find('p2'), true, none), false);
  assert.equal(needsPolyesterType(find('p3'), true, none), false, '已导出并跳过');
  assert.equal(needsPolyesterType(find('p3'), false, none), true, '允许重复导出时也要选');
  assert.equal(needsPolyesterType(find('p1'), true, new Set(['p1'])), false, '本次取消勾选的不拦');
  assert.equal(matchesMaterialFilter(find('p1'), NEED_TYPE_FILTER, true, none), true);
  assert.equal(matchesMaterialFilter(find('p2'), NEED_TYPE_FILTER, true, none), false);
  assert.equal(matchesMaterialFilter(find('c1'), 'cotton', true, none), true);
  assert.equal(matchesMaterialFilter(find('c1'), 'all', true, none), true);
});

test('导出状态筛选：跳过已导出时默认只看未导出', () => {
  assert.equal(defaultExportFilter(true), 'new');
  assert.equal(defaultExportFilter(false), 'all');
  assert.equal(matchesExportFilter({ exportedAt: undefined }, 'new'), true);
  assert.equal(matchesExportFilter({ exportedAt: '2026-11-20T00:00:00Z' }, 'new'), false);
  assert.equal(matchesExportFilter({ exportedAt: '2026-11-20T00:00:00Z' }, 'exported'), true);
  assert.equal(matchesExportFilter({ exportedAt: '2026-11-20T00:00:00Z' }, 'all'), true);
});

test('筛选标签上的数字：材质按导出状态计数，导出状态按材质计数', () => {
  const excluded = new Set<string>();
  const facets = previewFacets(items, buckets, { materialFilter: 'all', exportFilter: 'new', onlyNew: true, excluded });
  assert.equal(facets.all, 4);
  assert.deepEqual(facets.materials.map((item) => [item.key, item.count, item.pending]), [['cotton', 1, 0], ['polyester', 2, 0], ['unknown', 1, 1]]);
  assert.equal(facets.needType, 1);
  assert.deepEqual(facets.exportCounts, { all: 7, new: 4, exported: 3 });

  const polyesterOnly = previewFacets(items, buckets, { materialFilter: 'polyester', exportFilter: 'all', onlyNew: true, excluded });
  assert.deepEqual(polyesterOnly.exportCounts, { all: 3, new: 2, exported: 1 });
  assert.equal(polyesterOnly.all, 7);
});

test('同步时间：一周内显示「N 天前」，更早显示日期；超过 12 小时算旧', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(relativeTime(undefined, now), '从未同步');
  assert.equal(relativeTime('2026-11-30T11:59:30Z', now), '刚刚');
  assert.equal(relativeTime('2026-11-30T11:15:00Z', now), '45 分钟前');
  assert.equal(relativeTime('2026-11-30T02:00:00Z', now), '10 小时前');
  assert.equal(relativeTime('2026-11-29T02:15:00Z', now), '1 天前');
  assert.equal(relativeTime('2026-11-17T06:58:40Z', now), '2026-11-17');
  assert.equal(relativeTime('bogus', now), '');
  assert.equal(recentTime('2026-11-29T02:15:00Z', now), '1 天前');
  assert.equal(recentTime('2026-11-17T06:58:40Z', now), '', '超过一周不再重复写日期');
  assert.equal(recentTime('bogus', now), '');
  assert.equal(isStaleSync('2026-11-30T02:00:00Z', now), false);
  assert.equal(isStaleSync('2026-11-29T02:15:00Z', now), true);
  assert.equal(isStaleSync(undefined, now), false);
});

test('商品标题悬停提示带上 SKU 和变体', () => {
  assert.equal(lineTooltip({ title: 'Cotton Tee', productSku: 'SKU1', variantSku: 'SKU1-RED-M', isGift: false }), 'Cotton Tee\nSKU：SKU1\n变体：SKU1-RED-M');
  assert.equal(lineTooltip({ title: '', isGift: true }), '未命名商品（赠品）');
});
