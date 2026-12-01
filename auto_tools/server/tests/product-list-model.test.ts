import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeFilterChips,
  DEFAULT_PAGE_SIZE,
  formatAge,
  formatCount,
  formatSyncTime,
  groupFilterCount,
  listingBadge,
  pageWindow,
  parseListingParam,
  parsePublishFilter,
  parseQualityFilter,
  parseReviewReasonFilter,
  readStoredPageSize,
  readToolsOpen,
  shouldFocusSearch,
  storePageSize,
  storeToolsOpen,
} from '../../web/src/pages/product-list/product-list-model';

const NO_GROUP = { group: 'all', material: 'all', template: 'all' } as const;

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    data,
  };
}

test('URL 里的筛选参数：合法值保留，其余回到「全部」', () => {
  assert.equal(parsePublishFilter('failed'), 'failed');
  assert.equal(parsePublishFilter('recent'), 'recent');
  assert.equal(parsePublishFilter('constructor'), 'all', '原型链上的属性名不能当成筛选值');
  assert.equal(parsePublishFilter(null), 'all');
  assert.equal(parseListingParam('error'), 'error');
  assert.equal(parseListingParam('pending'), 'pending');
  assert.equal(parseListingParam('unsynced'), 'unsynced');
  assert.equal(parseListingParam('bogus'), 'all');
  assert.equal(parseQualityFilter('weak'), 'weak');
  assert.equal(parseQualityFilter('risk'), 'risk');
  assert.equal(parseQualityFilter('great'), 'all');
  assert.equal(parseReviewReasonFilter('image'), 'image');
  assert.equal(parseReviewReasonFilter('toString'), 'all');
});

test('生效的筛选条件逐条列出，没有筛选时为空', () => {
  assert.deepEqual(activeFilterChips({ search: '  ', publish: 'all', listing: 'all', quality: 'all', reason: 'all', grouping: NO_GROUP }), []);
  const chips = activeFilterChips({
    search: ' tee ',
    publish: 'failed',
    listing: 'error',
    quality: 'weak',
    reason: 'image',
    grouping: { group: 'men-short', material: 'cotton', template: 'pending' },
  });
  assert.deepEqual(chips.map((chip) => chip.key), ['search', 'status', 'listing', 'quality', 'reason', 'group', 'material', 'template']);
  assert.deepEqual(chips.map((chip) => chip.label), [
    '搜索“tee”',
    '状态：发布失败',
    '店铺状态：出错',
    '质量：待完善',
    '审核原因：图片不符合要求',
    '分组：男装短袖',
    '材质：棉',
    '待确认预设',
  ]);
  assert.equal(activeFilterChips({ search: '', publish: 'all', listing: 'unsynced', quality: 'excellent', reason: 'all', grouping: NO_GROUP })
    .map((chip) => chip.label).join('|'), '店铺状态：未同步|质量：优秀');
  assert.equal(groupFilterCount(NO_GROUP), 0);
  assert.equal(groupFilterCount({ group: 'pants', material: 'all', template: 'confirmed' }), 2);
});

test('页码按钮：首末页常驻，中间折叠成省略号，只差一页时直接显示', () => {
  assert.deepEqual(pageWindow(1, 1), [1]);
  assert.deepEqual(pageWindow(1, 5), [1, 2, 'gap', 5]);
  assert.deepEqual(pageWindow(3, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(10, 588), [1, 'gap', 9, 10, 11, 'gap', 588]);
  assert.deepEqual(pageWindow(588, 588), [1, 'gap', 587, 588]);
  assert.deepEqual(pageWindow(4, 588), [1, 2, 3, 4, 5, 'gap', 588]);
  assert.deepEqual(pageWindow(999, 3), [1, 2, 3], '超出范围的页码会被收回');
});

test('数字和同步时间的显示', () => {
  assert.equal(formatCount(11746), '11,746');
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(Number.NaN), '0');
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(formatSyncTime('2026-11-30T11:59:40Z', now), '刚刚');
  assert.equal(formatSyncTime('2026-11-30T11:58:00Z', now), '2 分钟前');
  assert.equal(formatSyncTime('2026-11-30T09:00:00Z', now), '3 小时前');
  assert.equal(formatSyncTime('not a date', now), 'not a date');
});

test('卡片上的同步时间用短格式，超过一天显示天数', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(formatAge('2026-11-30T11:59:40Z', now), '刚刚');
  assert.equal(formatAge('2026-11-30T11:15:00Z', now), '45 分钟前');
  assert.equal(formatAge('2026-11-30T02:00:00Z', now), '10 小时前');
  assert.equal(formatAge('2026-11-08T02:19:39Z', now), '22 天前');
  assert.match(formatAge('2024-03-05T08:00:00Z', now), /^2024-03-0[45]$/);
  assert.equal(formatAge('bogus', now), '');
});

test('店铺状态标签按当前店铺显示；只在别的店有刊登时标「本店未刊登」', () => {
  const names = new Map([['shop-a', '一店'], ['shop-b', '二店']]);
  const base = { joomProductId: 'p1', status: 'published' as const, joomState: undefined as string | undefined, joomInventory: undefined as number | undefined, joomHasActiveVersion: undefined };
  const badge = (product: Partial<typeof base> & { listings: Array<{ shopId: string; bucket?: 'active' | 'error' }> }, shopId?: string) =>
    listingBadge({ ...base, ...product } as Parameters<typeof listingBadge>[0], shopId, names);

  const own = badge({ listings: [{ shopId: 'shop-b', bucket: 'error' }, { shopId: 'shop-a', bucket: 'active' }] }, 'shop-b');
  assert.deepEqual([own?.label, own?.tone], ['出错', 'bad']);

  const elsewhere = badge({ listings: [{ shopId: 'shop-a', bucket: 'error' }] }, 'shop-b');
  assert.equal(elsewhere?.label, '本店未刊登');
  assert.match(elsewhere?.title ?? '', /其他店铺：一店：出错/);

  assert.equal(badge({ listings: [{ shopId: 'shop-b' }, { shopId: 'shop-a', bucket: 'active' }] }, 'shop-b')?.label, '未同步', '本店有刊登但状态未知时不算「本店未刊登」');
  assert.equal(badge({ listings: [] }, 'shop-b')?.label, '未同步');
  assert.equal(badge({ listings: [], joomProductId: undefined, status: 'collected' as never }, 'shop-b'), null);
  assert.equal(badge({ listings: [], joomState: 'active', joomInventory: 5 })?.label, '活性', '还没拿到当前店铺时按商品上的 Joom 状态判断');
});

test('每页数量和「分组与模板」开关记在本地，非法值回到默认', () => {
  const storage = memoryStorage();
  assert.equal(readStoredPageSize(storage), DEFAULT_PAGE_SIZE);
  storePageSize(48, storage);
  assert.equal(readStoredPageSize(storage), 48);
  assert.equal(readStoredPageSize(memoryStorage({ 'auto_tools.listPageSize': '37' })), DEFAULT_PAGE_SIZE);
  assert.equal(readStoredPageSize(undefined), DEFAULT_PAGE_SIZE);
  assert.equal(readToolsOpen(storage), false);
  storeToolsOpen(true, storage);
  assert.equal(readToolsOpen(storage), true);
  storeToolsOpen(false, storage);
  assert.equal(readToolsOpen(storage), false);
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(readStoredPageSize(broken), DEFAULT_PAGE_SIZE);
  assert.doesNotThrow(() => storePageSize(24, broken));
});

test('按 / 聚焦搜索：输入框、弹窗里和带修饰键时不触发', () => {
  const key = (overrides: Partial<KeyboardEvent> = {}) => ({ key: '/', metaKey: false, ctrlKey: false, altKey: false, isComposing: false, ...overrides });
  const element = (blockedBy: string | null) => ({ closest: (selector: string) => (blockedBy && selector.includes(blockedBy) ? {} : null) }) as unknown as EventTarget;
  assert.equal(shouldFocusSearch(key(), element(null)), true);
  assert.equal(shouldFocusSearch(key(), null), true);
  assert.equal(shouldFocusSearch(key({ key: 'a' }), element(null)), false);
  assert.equal(shouldFocusSearch(key({ metaKey: true }), element(null)), false);
  assert.equal(shouldFocusSearch(key({ isComposing: true }), element(null)), false);
  assert.equal(shouldFocusSearch(key(), element('input')), false);
  assert.equal(shouldFocusSearch(key(), element('[role="dialog"]')), false);
});
