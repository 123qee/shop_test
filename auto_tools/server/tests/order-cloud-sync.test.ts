import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { OrderExportRecord, UnifiedOrder } from '../../shared/orders';
import { orderCloudKey } from '../src/orders/cloud-key';
import { emptyCloudState, latestCloudMarks, parseCloudState, type CloudExportState } from '../src/orders/cloud-state';
import type { CloudSnapshot, OrderCloudStore } from '../src/orders/github-state-store';
import type { PendingCloudExport } from '../src/repositories/order-cloud-repository';

test('私有云端标记：设备互通、并发防重、持久化恢复与失败保护', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'order-cloud-test-'));
  process.env.DB_PATH = join(dir, 'test.db');
  process.env.ORDER_EXPORT_DIR = join(dir, 'exports');
  process.env.ORDER_EXPORT_CLOUD_REPOSITORY = 'test/state';
  process.env.ORDER_EXPORT_GITHUB_TOKEN = 'test-only-credential';
  const { OrderCloudSyncService, orderCloudSyncService } = await import('../src/orders/cloud-sync-service');
  const { OrderCloudRepository, orderCloudRepository } = await import('../src/repositories/order-cloud-repository');
  const { orderExportService } = await import('../src/orders/export-service');
  const { orderExportRepository } = await import('../src/repositories/order-export-repository');
  const { orderRepository } = await import('../src/repositories/order-repository');
  const { orderSourceRegistry } = await import('../src/orders/registry');
  const { GitHubOrderCloudStore } = await import('../src/orders/github-state-store');
  const { OrderInputError } = await import('../src/orders/errors');
  const { getDb } = await import('../src/db');
  const exportDir = process.env.ORDER_EXPORT_DIR;
  const at = '2026-11-29T01:00:00.000Z';
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; getDb().close(); rmSync(dir, { recursive: true, force: true }); });

  class MemoryStore implements OrderCloudStore {
    state = emptyCloudState();
    version = 0;
    offline = false;
    loseWriteResponse = false;
    async read(): Promise<CloudSnapshot> {
      if (this.offline) throw new OrderInputError('测试：网络断开', 503);
      return { state: structuredClone(this.state), revision: String(this.version) };
    }
    async write(snapshot: CloudSnapshot): Promise<boolean> {
      if (snapshot.revision !== String(this.version)) return false;
      if (this.offline) throw new OrderInputError('测试：网络断开', 503);
      this.state = structuredClone(snapshot.state);
      this.version++;
      if (this.loseWriteResponse) { this.loseWriteResponse = false; throw new OrderInputError('测试：已写入但响应丢失', 503); }
      return true;
    }
  }

  class Device extends OrderCloudRepository {
    staged = new Map<string, PendingCloudExport>();
    records: OrderExportRecord[] = [];
    events: CloudExportState['exports'] = {};
    cache = emptyCloudState();
    localEvents() { return this.events; }
    remember(_repository: string, state: CloudExportState) { this.cache = structuredClone(state); }
    stage(_repository: string, pending: PendingCloudExport) { this.staged.set(pending.record.id, structuredClone(pending)); }
    pending() { return [...this.staged.values()]; }
    hasPending(id: string) { return this.staged.has(id); }
    finish(pending: PendingCloudExport) {
      this.records.push(structuredClone(pending.record));
      this.events[pending.record.id] = { exportedAt: pending.record.createdAt, keys: pending.keys };
      this.discard(pending.record.id);
    }
    discard(id: string) { this.staged.delete(id); }
    count() { return latestCloudMarks(this.cache).length; }
  }

  function pending(id: string, order = id, onlyNew = true): PendingCloudExport {
    const folder = join(exportDir, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '1.xlsx'), 'generated fixture');
    return {
      record: {
        id, profileId: 'daily', profileName: '日常', createdAt: at,
        query: { shops: [{ platform: 'joom', shopId: 'local-a', shopName: 'A' }], statuses: ['to_ship'], onlyNew },
        summary: [], files: [{ id: '1', name: 'one.xlsx', sheets: ['棉'], orderCount: 1, quantity: 1, size: 17 }],
        zipName: 'one.zip', filesExpired: false,
      },
      marks: [{ lineUid: `joom:local-a:${order}#main`, material: 'cotton' }],
      keys: [orderCloudKey('joom', order, 'main')],
    };
  }

  await t.test('同时导出同一商品仅一个成功；不同商品合并且不覆盖', async () => {
    const remote = new MemoryStore();
    const a = new Device(); const b = new Device();
    const sa = new OrderCloudSyncService('test/state', remote, a, exportDir);
    const sb = new OrderCloudSyncService('test/state', remote, b, exportDir);
    const result = await Promise.allSettled([sa.completeExport(pending('same-a', 'same')), sb.completeExport(pending('same-b', 'same'))]);
    assert.equal(result.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(result.filter((item) => item.status === 'rejected').length, 1);
    assert.equal(a.records.length + b.records.length, 1);
    assert.equal(a.staged.size + b.staged.size, 0);
    assert.equal(Object.keys(remote.state.exports).length, 1);
    assert.equal(existsSync(join(exportDir, 'same-a')) !== existsSync(join(exportDir, 'same-b')), true);
    await Promise.all([sa.completeExport(pending('unique-a')), sb.completeExport(pending('unique-b'))]);
    assert.equal(Object.keys(remote.state.exports).length, 3);
    await sa.sync(true);
    assert.equal(a.count(), 3);
  });

  await t.test('云端成功但响应丢失：重启后恢复原批次和文件，不新增导出', async () => {
    const remote = new MemoryStore(); remote.loseWriteResponse = true;
    const device = new Device();
    const service = new OrderCloudSyncService('test/state', remote, device, exportDir);
    await assert.rejects(service.completeExport(pending('lost-response')));
    assert.equal(device.records.length, 0);
    assert.equal(device.pending().length, 1);
    assert.ok(existsSync(join(exportDir, 'lost-response', '1.xlsx')));
    const restarted = new OrderCloudSyncService('test/state', remote, device, exportDir);
    const status = await restarted.sync(true);
    assert.equal(device.records.length, 1);
    assert.equal(device.pending().length, 0);
    assert.match(status.notice!, /已恢复 1/);
    assert.equal(Object.keys(remote.state.exports).length, 1);
    await restarted.sync(true);
    assert.equal(device.records.length, 1);
  });

  await t.test('断网待确认后另一设备先导出：恢复时舍弃未交付的重复文件', async () => {
    const remote = new MemoryStore(); remote.offline = true;
    const a = new Device(); const b = new Device();
    const sa = new OrderCloudSyncService('test/state', remote, a, exportDir);
    const sb = new OrderCloudSyncService('test/state', remote, b, exportDir);
    await assert.rejects(sa.completeExport(pending('offline-a', 'same-after-offline')));
    remote.offline = false;
    await sb.completeExport(pending('offline-b', 'same-after-offline'));
    const result = await sa.sync(true);
    assert.equal(a.records.length, 0);
    assert.equal(a.pending().length, 0);
    assert.equal(existsSync(join(exportDir, 'offline-a')), false);
    assert.match(result.notice!, /其他设备/);
  });

  await t.test('历史记录迁移可重试；明确关闭跳过后允许重新导出', async () => {
    const remote = new MemoryStore();
    const device = new Device();
    device.events.legacy = { exportedAt: at, keys: [orderCloudKey('joom', 'legacy', 'main')] };
    const service = new OrderCloudSyncService('test/state', remote, device, exportDir);
    await service.sync(true);
    await service.sync(true);
    assert.equal(remote.version, 1, '没有新标记时不写 GitHub 提交');
    await service.completeExport(pending('reexport', 'legacy', false));
    assert.equal(Object.keys(remote.state.exports).length, 2);
    assert.equal(latestCloudMarks(remote.state).length, 1);
  });

  await t.test('未完成文件丢失可取消，已写云端的标记仍保留', async () => {
    const remote = new MemoryStore(); const device = new Device();
    const first = pending('missing-unsent');
    device.stage('test/state', first);
    rmSync(join(exportDir, first.record.id), { recursive: true });
    const service = new OrderCloudSyncService('test/state', remote, device, exportDir);
    await service.sync(true);
    assert.equal(device.pending().length, 0);
    assert.equal(Object.keys(remote.state.exports).length, 0);
    const sent = pending('missing-sent');
    device.stage('test/state', sent);
    remote.state.exports[sent.record.id] = { exportedAt: at, keys: sent.keys };
    rmSync(join(exportDir, sent.record.id), { recursive: true });
    await service.sync(true);
    assert.equal(device.records[0].filesExpired, true);
    assert.equal(device.count(), 1);
  });

  let cloud = emptyCloudState();
  let revision = 0;
  let privateRepo = true;
  let offline = false;
  let imageDownloads = 0;
  const image = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#abcdef' } }).png().toBuffer();
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'cloud-order.test') { imageDownloads++; return new Response(image); }
    if (url.hostname !== 'api.github.com') return originalFetch(input, init);
    if (offline) throw new Error('test offline');
    if (url.pathname.endsWith('/test/state')) return Response.json({ private: privateRepo });
    if (url.pathname.endsWith('/branches/main')) return Response.json({ name: 'main' });
    assert.ok(url.pathname.endsWith('/contents/exports.json'));
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body as string);
      if ((body.sha ?? '0') !== String(revision)) return Response.json({}, { status: 409 });
      cloud = parseCloudState(JSON.parse(Buffer.from(body.content, 'base64').toString()));
      revision++;
      return Response.json({ content: { sha: String(revision) } });
    }
    return revision ? Response.json({ type: 'file', sha: String(revision), encoding: 'base64', content: Buffer.from(JSON.stringify(cloud)).toString('base64') }) : Response.json({}, { status: 404 });
  };

  await t.test('公开仓库拒绝读写；云端格式异常不会当作空标记', async () => {
    privateRepo = false;
    await assert.rejects(new GitHubOrderCloudStore('test/state', 'main').read(), /必须为私有/);
    privateRepo = true;
    assert.throws(() => parseCloudState({ version: 2, exports: {} }), /格式不正确/);
    assert.throws(() => parseCloudState({ version: 1, exports: { bad: { exportedAt: at, keys: ['buyer-data'] } } }), /格式不正确/);
  });

  await t.test('真实导出和 SQLite：换本机店铺编号仍匹配云端，只有标记跨设备', async () => {
    orderSourceRegistry.register({ platform: 'cloud-order', label: '测试', listShops: () => [], async *fetchOrders() {} });
    const order: UnifiedOrder = {
      platform: 'cloud-order', shopId: 'computer-a-shop', shopName: '店铺 A', orderId: 'stable-order',
      status: 'to_ship', rawStatus: 'approved', orderedAt: at, updatedAt: at,
      address: { name: 'PRIVATE BUYER', phone: 'PRIVATE PHONE', country: 'CN', line1: 'PRIVATE ADDRESS' },
      lines: [{ lineId: 'main', quantity: 1, materialHint: 'cotton', imageUrl: 'https://cloud-order.test/item.png' }],
    };
    orderRepository.upsertOrders([order]);
    const query = { profileId: 'daily', shops: [{ platform: order.platform, shopId: order.shopId }], statuses: ['to_ship'] as const, onlyNew: true };
    const record = await orderExportService.export({ ...query, statuses: [...query.statuses] });
    assert.equal(orderExportRepository.get(record.id)?.id, record.id);
    assert.equal(Object.keys(cloud.exports).length, 1);
    assert.equal(orderCloudRepository.pending('test/state').length, 0);
    assert.equal(imageDownloads, 1);
    const wire = JSON.stringify(cloud);
    for (const secret of ['PRIVATE', 'stable-order', 'computer-a-shop', '店铺 A', 'test-only-credential']) assert.ok(!wire.includes(secret));

    // 模拟另一台电脑：不具备本机导出记录，店铺授权配置 id 也不同。
    getDb().prepare('DELETE FROM order_exports').run();
    getDb().prepare('DELETE FROM order_export_marks').run();
    getDb().prepare('DELETE FROM order_export_cloud_marks').run();
    orderRepository.upsertOrders([{ ...order, shopId: 'computer-b-shop' }]);
    await orderCloudSyncService.sync(true);
    const onB = { ...query, shops: [{ platform: order.platform, shopId: 'computer-b-shop' }], statuses: [...query.statuses], showExported: true };
    const lines = orderExportService.preview(onB).buckets.flatMap((bucket) => bucket.lines);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].exportId, record.id);
    assert.equal(lines[0].exportRecordLocal, false);
    assert.equal(lines[0].exportSelected, false);
    await assert.rejects(orderExportService.export(onB), /没有需要导出的订单/);
    assert.equal(imageDownloads, 1);
    orderRepository.upsertOrders([{ ...order, shopId: 'computer-b-shop', updatedAt: '2026-11-29T02:00:00.000Z' }]);
    assert.equal(orderExportService.preview(onB).buckets.flatMap((bucket) => bucket.lines)[0].exportSelected, false);
    assert.deepEqual(orderRepository.queryLines({ ...onB, onlyNew: true }), []);

    offline = true;
    await assert.rejects(orderExportService.export({ ...onB, onlyNew: false }), /无法连接云端/);
    assert.equal(imageDownloads, 1, '无法确认云端时，在生成文件前阻止导出，即使关闭了跳过已导出');
    offline = false;
  });

  await t.test('平台和包裹/商品行参与标识，避免不同订单互相覆盖', () => {
    assert.notEqual(orderCloudKey('joom', 'one', 'main'), orderCloudKey('mercadolibre', 'one', 'main'));
    assert.notEqual(orderCloudKey('mercadolibre', 'package:1', 'item:1'), orderCloudKey('mercadolibre', 'package:2', 'item:1'));
    assert.notEqual(orderCloudKey('joom', 'one', 'main'), orderCloudKey('joom', 'one', 'gift'));
  });
});
