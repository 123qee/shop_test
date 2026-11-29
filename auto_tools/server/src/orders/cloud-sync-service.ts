import fs from 'node:fs';
import path from 'node:path';
import type { OrderCloudSyncStatus } from '@shared/orders';
import { config } from '../config/index.js';
import { orderCloudRepository, type OrderCloudRepository, type PendingCloudExport } from '../repositories/order-cloud-repository.js';
import { appendCloudExport, CloudExportConflict, mergeCloudEvents, type CloudExportState } from './cloud-state.js';
import { GitHubOrderCloudStore, type OrderCloudStore } from './github-state-store.js';
import { OrderInputError } from './errors.js';

class MissingPendingFiles extends OrderInputError {
  constructor() { super('未完成导出的本地文件已丢失，此批次已取消，订单可重新导出。', 409); }
}

export class OrderCloudSyncService {
  private queue: Promise<unknown> = Promise.resolve();
  private syncing?: Promise<OrderCloudSyncStatus>;
  private lastSyncedAt?: string;
  private error?: string;
  private notice?: string;

  constructor(
    private readonly repository: string,
    private readonly store: OrderCloudStore | undefined,
    private readonly local: OrderCloudRepository = orderCloudRepository,
    private readonly exportDir = config.orders.exportDir,
  ) {}

  status(): OrderCloudSyncStatus {
    return {
      enabled: Boolean(this.store), repository: this.repository || undefined,
      lastSyncedAt: this.lastSyncedAt, error: this.error, notice: this.notice,
      markCount: this.local.count(this.repository), pendingExports: this.local.pending(this.repository).length,
    };
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work).catch((error: unknown) => {
      this.error = error instanceof OrderInputError ? error.message : '云端标记同步失败，请检查网络和 GitHub 凭证后重试。';
      throw error instanceof OrderInputError ? error : new OrderInputError(this.error, 503);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async update(change: (state: CloudExportState) => void): Promise<CloudExportState> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const snapshot = await this.store!.read();
      this.local.remember(this.repository, snapshot.state);
      const previous = JSON.stringify(snapshot.state);
      change(snapshot.state);
      if (previous === JSON.stringify(snapshot.state) || await this.store!.write(snapshot)) {
        this.local.remember(this.repository, snapshot.state);
        return snapshot.state;
      }
    }
    throw new OrderInputError('其他设备正在更新导出标记，请稍后点击「同步云端标记」重试。', 503);
  }

  /** 预览的频繁选项调整合并到 10 秒内一次；手动同步与每次导出始终读最新版本。 */
  sync(force = false): Promise<OrderCloudSyncStatus> {
    if (!this.store) return Promise.resolve(this.status());
    if (this.syncing) return this.syncing;
    if (!force && !this.error && this.lastSyncedAt && Date.now() - Date.parse(this.lastSyncedAt) < 10000) return Promise.resolve(this.status());
    const run = this.serial(async () => {
      await this.update((state) => mergeCloudEvents(state, this.local.localEvents()));
      let recovered = 0;
      let conflicts = 0;
      let missing = 0;
      for (const pending of this.local.pending(this.repository)) {
        try { await this.publishPending(pending); recovered++; }
        catch (error) {
          if (error instanceof CloudExportConflict) conflicts++;
          else if (error instanceof MissingPendingFiles) missing++;
          else throw error;
        }
      }
      if (recovered || conflicts || missing) this.notice = [
        recovered ? `已恢复 ${recovered} 个导出批次，可在「导出记录」下载文件。` : '',
        conflicts ? `${conflicts} 个待确认批次已被其他设备导出，本机未重复生成导出记录。` : '',
        missing ? `${missing} 个未完成批次的文件已丢失，已取消；这些订单可重新导出。` : '',
      ].filter(Boolean).join(' ');
      this.lastSyncedAt = new Date().toISOString();
      this.error = undefined;
      return this.status();
    });
    this.syncing = run;
    void run.finally(() => { if (this.syncing === run) this.syncing = undefined; }).catch(() => undefined);
    return run;
  }

  /** 文件全部生成之后才开始提交；先落盘恢复日志，再写云端，确认成功才形成可下载的本地记录。 */
  completeExport(pending: PendingCloudExport): Promise<void> {
    return this.serial(async () => {
      this.local.stage(this.repository, pending);
      await this.publishPending(pending);
      this.lastSyncedAt = new Date().toISOString();
      this.error = undefined;
    });
  }

  private async publishPending(pending: PendingCloudExport): Promise<void> {
    const dir = path.join(this.exportDir, pending.record.id);
    const filesExist = pending.record.files.every((file) => fs.existsSync(path.join(dir, `${file.id}.xlsx`)));
    try {
      await this.update((state) => {
        if (!filesExist && !state.exports[pending.record.id]) {
          throw new MissingPendingFiles();
        }
        appendCloudExport(state, pending.record.id, {
          exportedAt: pending.record.createdAt, keys: pending.keys,
        }, pending.record.query.onlyNew);
      });
      if (!filesExist) pending.record.filesExpired = true;
      this.local.finish(pending);
    } catch (error) {
      if (error instanceof CloudExportConflict || error instanceof MissingPendingFiles) {
        this.local.discard(pending.record.id);
        fs.rmSync(dir, { recursive: true, force: true });
      }
      throw error;
    }
  }
}

export const orderCloudSyncService = new OrderCloudSyncService(
  config.orders.cloudRepository,
  config.orders.cloudRepository ? new GitHubOrderCloudStore(config.orders.cloudRepository, config.orders.cloudBranch) : undefined,
);
