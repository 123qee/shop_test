import { createHash } from 'node:crypto';

/** 平台来源 id 跨设备稳定；不能使用本机授权配置的 shopId。Joom 为订单号，妙手为包裹 id。 */
export function orderCloudKey(platform: string, sourceOrderId: string, lineId: string): string {
  return createHash('sha256').update(JSON.stringify(['order-line-v1', platform, sourceOrderId, lineId])).digest('hex');
}
