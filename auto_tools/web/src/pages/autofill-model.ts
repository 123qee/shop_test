import type { AliExpressFillField } from '@shared/aliexpress-auto-fill';

export type AutoFillView = 'all' | 'missing' | 'disabled';

export const AUTO_FILL_VIEWS: Array<{ id: AutoFillView; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'missing', label: '待填写' },
  { id: 'disabled', label: '已停用' },
];

type FieldState = Pick<AliExpressFillField, 'enabled' | 'value'>;

/** 已启用但值为空：扩展会按空值处理（如新建商品没有目标店铺），需要提醒补上。 */
export function needsValue(field: FieldState): boolean {
  return field.enabled && !String(field.value ?? '').trim();
}

export function inAutoFillView(field: FieldState, view: AutoFillView): boolean {
  if (view === 'missing') return needsValue(field);
  if (view === 'disabled') return !field.enabled;
  return true;
}

export function autoFillViewCounts(fields: FieldState[]): Record<AutoFillView, number> {
  return {
    all: fields.length,
    missing: fields.filter(needsValue).length,
    disabled: fields.filter((field) => !field.enabled).length,
  };
}

/**
 * 切换到「待填写」「已停用」时记下当时符合条件的字段：边填边看时，填好的字段不会立刻从列表里消失。
 * 选「全部」返回 null，表示不限制。
 */
export function snapshotView(fields: Array<FieldState & { id: string }>, view: AutoFillView): Set<string> | null {
  if (view === 'all') return null;
  return new Set(fields.filter((field) => inAutoFillView(field, view)).map((field) => field.id));
}
