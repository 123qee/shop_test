/** 按 / 聚焦页面搜索框：正在输入、弹窗打开或带修饰键时不处理。多个列表页共用。 */
export function shouldFocusSearch(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing'>, target: EventTarget | null): boolean {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  const el = target as (Element & { isContentEditable?: boolean }) | null;
  if (!el || typeof el.closest !== 'function') return true;
  if (el.isContentEditable) return false;
  return !el.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], dialog');
}
