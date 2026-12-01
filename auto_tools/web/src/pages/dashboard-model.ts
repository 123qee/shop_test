import type { AuditLogEntry } from '@shared/types';

/** 看板一次取回的操作记录条数，与服务端 dashboard-service 的 limit 一致。 */
export const ACTIVITY_WINDOW = 12;

export interface ActivityGroup {
  /** 这一组里最新的一条 */
  entry: AuditLogEntry;
  count: number;
  /** 这一组里最早一条的时间 */
  earliest: string;
  /** 这一组一直延续到取回窗口末尾：更早的记录里可能还有同样的内容 */
  open: boolean;
}

/**
 * 批量采集会连续写入大量内容相同的记录，按顺序把相邻的同类记录合并成一组，
 * 面板里看到的是不同的事情，而不是同一句话重复几遍。输入按时间从新到旧排列。
 */
export function groupActivity(entries: AuditLogEntry[], windowSize = ACTIVITY_WINDOW): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && last.entry.action === entry.action && last.entry.summary === entry.summary) {
      last.count += 1;
      last.earliest = entry.createdAt;
    } else {
      groups.push({ entry, count: 1, earliest: entry.createdAt, open: false });
    }
  }
  if (groups.length && entries.length >= windowSize) groups[groups.length - 1].open = true;
  return groups;
}

/** 「连续 3 条」；最后一组碰到取回上限时写成「连续 12+ 条」。 */
export function activityCountText(group: Pick<ActivityGroup, 'count' | 'open'>): string {
  return group.count > 1 ? `连续 ${group.count}${group.open ? '+' : ''} 条` : '';
}
