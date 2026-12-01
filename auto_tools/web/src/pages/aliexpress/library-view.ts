import type { LibraryMaterial } from '@shared/aliexpress-library';
import type { AttentionKind, MaterialStage, MaterialStageInfo, StageFilter } from './library-state';

// 素材库页面的筛选、排序与提醒。只放纯函数并且只引用类型，服务端测试可直接引入。

export const STAGE_FILTER_KEYS: StageFilter[] = ['all', 'preparing', 'ready', 'creating', 'attention', 'created'];

/** 地址栏 ?stage= 的值；不认识的值回到「全部」。 */
export function parseStageFilter(value: string | null | undefined): StageFilter {
  return STAGE_FILTER_KEYS.includes(value as StageFilter) ? value as StageFilter : 'all';
}

export type LibrarySort = 'updated' | 'priority' | 'created' | 'name';
export const LIBRARY_SORTS: Array<{ key: LibrarySort; label: string }> = [
  { key: 'updated', label: '最近更新' },
  { key: 'priority', label: '待办优先' },
  { key: 'created', label: '最近新建' },
  { key: 'name', label: '按名称' },
];

export function parseLibrarySort(value: string | null | undefined): LibrarySort {
  return LIBRARY_SORTS.some(item => item.key === value) ? value as LibrarySort : 'updated';
}

type StageLike = Pick<MaterialStageInfo, 'stage' | 'attention'>;

export const ATTENTION_KINDS: AttentionKind[] = ['uncertain', 'stale_queue', 'brand', 'failed'];
export const ATTENTION_LABEL: Record<AttentionKind, string> = {
  uncertain: '结果待核对',
  stale_queue: '旧任务排队',
  brand: '品牌风险',
  failed: '创建失败',
};

/** 待核对的任务最要紧（可能已经建好商品），其次是排队中的旧任务、失败和品牌风险。 */
const ATTENTION_RANK: Record<AttentionKind, number> = { uncertain: 0, stale_queue: 1, failed: 2, brand: 3 };
const STAGE_RANK: Record<Exclude<MaterialStage, 'attention'>, number> = { ready: 10, review: 11, incomplete: 12, creating: 20, created: 30 };

/** 「待办优先」排序用的先后：需处理 → 可创建 → 待核查 → 待完善 → 创建中 → 已创建。 */
export function stagePriority(info: StageLike): number {
  return info.stage === 'attention' ? ATTENTION_RANK[info.attention ?? 'failed'] : STAGE_RANK[info.stage];
}

type SortableMaterial = Pick<LibraryMaterial, 'id' | 'name' | 'createdAt' | 'updatedAt'>;

export function sortMaterials<T extends SortableMaterial>(items: readonly T[], sort: LibrarySort, stages: ReadonlyMap<string, StageLike>): T[] {
  const byUpdated = (a: T, b: T) => b.updatedAt.localeCompare(a.updatedAt);
  const rank = (item: T) => {
    const info = stages.get(item.id);
    return info ? stagePriority(info) : 99;
  };
  const compare: Record<LibrarySort, (a: T, b: T) => number> = {
    updated: byUpdated,
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    name: (a, b) => a.name.localeCompare(b.name, 'zh-CN'),
    priority: (a, b) => rank(a) - rank(b) || byUpdated(a, b),
  };
  return [...items].sort(compare[sort]);
}

/** 搜索素材名、标题和描述，不区分大小写；输入多个词时每个词都要出现。 */
export function materialMatches(material: Pick<LibraryMaterial, 'name' | 'title' | 'description'>, query: string): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = `${material.name} ${material.title} ${material.description}`.toLocaleLowerCase();
  return words.every(word => text.includes(word));
}

export type AttentionSummary = Record<AttentionKind, number> & { total: number };

export function attentionSummary(infos: Iterable<StageLike>): AttentionSummary {
  const summary: AttentionSummary = { total: 0, uncertain: 0, stale_queue: 0, brand: 0, failed: 0 };
  for (const info of infos) {
    if (info.stage !== 'attention') continue;
    summary.total++;
    summary[info.attention ?? 'failed']++;
  }
  return summary;
}

/** 例如「结果待核对 1 · 品牌风险 2」，按要紧程度排列。 */
export function attentionText(summary: AttentionSummary): string {
  return ATTENTION_KINDS
    .slice()
    .sort((a, b) => ATTENTION_RANK[a] - ATTENTION_RANK[b])
    .filter(kind => summary[kind] > 0)
    .map(kind => `${ATTENTION_LABEL[kind]} ${summary[kind]}`)
    .join(' · ');
}

const SORT_KEY = 'auto_tools.aeLibrarySort';
type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

function defaultStorage(): (ReadableStorage & WritableStorage) | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readStoredSort(storage: ReadableStorage | undefined = defaultStorage()): LibrarySort {
  try {
    return parseLibrarySort(storage?.getItem(SORT_KEY));
  } catch {
    return 'updated';
  }
}

export function storeSort(sort: LibrarySort, storage: WritableStorage | undefined = defaultStorage()) {
  try {
    storage?.setItem(SORT_KEY, sort);
  } catch {
    /* 本地存储不可用时只在本次页面生效 */
  }
}
