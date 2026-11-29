import { z } from 'zod';
import { OrderInputError } from './errors.js';

const eventSchema = z.object({
  exportedAt: z.string().datetime(),
  keys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(50000),
}).strict();
const stateSchema = z.object({
  version: z.literal(1),
  exports: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), eventSchema),
}).strict();

export type CloudExportEvent = z.infer<typeof eventSchema>;
export type CloudExportState = z.infer<typeof stateSchema>;
export interface CloudMark { key: string; exportId: string; exportedAt: string }
export const emptyCloudState = (): CloudExportState => ({ version: 1, exports: {} });

export function parseCloudState(value: unknown): CloudExportState {
  const result = stateSchema.safeParse(value);
  if (!result.success) throw new OrderInputError('云端导出标记格式不正确，已停止同步，请检查私有仓库中的 exports.json。', 503);
  return result.data;
}

export function latestCloudMarks(state: CloudExportState): CloudMark[] {
  const latest = new Map<string, CloudMark>();
  for (const [exportId, event] of Object.entries(state.exports)) {
    for (const key of event.keys) {
      const old = latest.get(key);
      if (!old || event.exportedAt > old.exportedAt || (event.exportedAt === old.exportedAt && exportId > old.exportId)) {
        latest.set(key, { key, exportId, exportedAt: event.exportedAt });
      }
    }
  }
  return [...latest.values()];
}

/** 历史导出只合并、不覆盖其他电脑的数据。 */
export function mergeCloudEvents(state: CloudExportState, events: CloudExportState['exports']): void {
  for (const [id, event] of Object.entries(events)) {
    const old = state.exports[id];
    if (old && old.exportedAt !== event.exportedAt) throw new OrderInputError('云端导出批次发生冲突，请检查后重试。', 409);
    state.exports[id] = { exportedAt: event.exportedAt, keys: [...new Set([...(old?.keys ?? []), ...event.keys])].sort() };
  }
}

export class CloudExportConflict extends OrderInputError {
  constructor() { super('这些订单已在另一台设备导出，本次未重复导出。请刷新预览后导出剩余订单。', 409); }
}

/** SHA 条件写入前重新检查，两个设备同时导出同一订单时只允许一个成功。 */
export function appendCloudExport(state: CloudExportState, id: string, event: CloudExportEvent, onlyNew: boolean): void {
  if (state.exports[id]) {
    const old = state.exports[id];
    if (old.exportedAt !== event.exportedAt || JSON.stringify([...old.keys].sort()) !== JSON.stringify([...event.keys].sort())) {
      throw new OrderInputError('导出批次标识冲突，请检查云端记录。', 409);
    }
    return; // 网络响应丢失后的幂等恢复
  }
  const occupied = new Set(latestCloudMarks(state).map((mark) => mark.key));
  if (onlyNew && event.keys.some((key) => occupied.has(key))) throw new CloudExportConflict();
  state.exports[id] = { exportedAt: event.exportedAt, keys: [...new Set(event.keys)].sort() };
}
