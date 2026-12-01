import { useLayoutEffect } from 'react';

/**
 * 把吸顶元素占用的高度写进根元素的 CSS 变量，下面的吸顶工具栏、侧栏据此排在它下方，不被遮住。
 * - `bottom`：吸顶位置 + 自身高度（顶部栏用，窄屏时它会排在菜单下方）
 * - `height`：只写自身高度（页面工具栏用，位置由 CSS 接在顶部栏后面）
 * 传入元素本身（配合 `ref={setElement}`）：页面先显示加载状态、稍后才渲染工具栏时也能测到。
 * 元素换行变高、窗口尺寸变化时自动更新；元素卸载时移除变量，CSS 回到默认值。
 */
export function useStickyOffset(element: HTMLElement | null, name: `--${string}`, mode: 'bottom' | 'height') {
  useLayoutEffect(() => {
    if (!element) return;
    const root = document.documentElement;
    const update = () => {
      const top = mode === 'bottom' ? Number.parseFloat(getComputedStyle(element).top) || 0 : 0;
      root.style.setProperty(name, `${Math.round(top + element.offsetHeight)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty(name);
    };
  }, [element, name, mode]);
}
