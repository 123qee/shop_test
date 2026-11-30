/** 只匹配完整选项或中英文括号内的名称，避免 summer 命中 Spring And Summer。 */
export function aliasesMatch(value: string, aliases: string[]): boolean {
  const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s/g, '').replace(/（/g, '(').replace(/）/g, ')');
  const actual = normalize(value);
  const parts = value.split(/[（）()]/).map(normalize);
  return aliases.some(alias => {
    const target = normalize(alias);
    return !!target && (actual === target || actual.startsWith(`${target}(`) || parts.includes(target));
  });
}

/** 重名译文只能由更多配置别名或完整选项唯一消歧，不能依赖选项顺序。 */
export function uniqueAliasMatch<T>(options: T[], aliases: string[], text: (option: T) => string): T | null {
  const normalize = (value: string) => value.toLocaleLowerCase().replace(/\s/g, '').replace(/（/g, '(').replace(/）/g, ')');
  const targets = [...new Set(aliases.map(normalize).filter(Boolean))];
  const ranked = options.map(option => {
    const label = text(option);
    return { option, matched: targets.filter(target => aliasesMatch(label, [target])).length,
      exact: targets.includes(normalize(label)) ? 1 : 0 };
  }).filter(candidate => candidate.matched > 0);
  if (!ranked.length) return null;
  const mostMatched = Math.max(...ranked.map(candidate => candidate.matched));
  const mostExact = Math.max(...ranked.filter(candidate => candidate.matched === mostMatched).map(candidate => candidate.exact));
  const best = ranked.filter(candidate => candidate.matched === mostMatched && candidate.exact === mostExact);
  return best.length === 1 ? best[0].option : null;
}

/** ERP 会给运费模板加数量不固定的 copy 前缀；按稳定模板名匹配。 */
export function shippingTemplateMatches(value: string, aliases: string[]): boolean {
  const normalize = (text: string) => text.toLocaleLowerCase()
    .trim()
    .replace(/^(?:copy\s+)+/i, '')
    .replace(/\s/g, '');
  const actual = normalize(value);
  return !!actual && aliases.some(alias => normalize(alias) === actual);
}

/** 多颜色表格通过 rowspan 合并尺码列，物理单元格序号不能当作逻辑列号。 */
export function cellAt(row: Element, index: number): HTMLTableCellElement | null {
  const cells = [...row.querySelectorAll<HTMLTableCellElement>(':scope > td')];
  if (cells.some(cell => cell.hasAttribute('index'))) {
    return cells.find(cell => cell.getAttribute('index') === String(index)) ?? null;
  }
  return cells[index] ?? null;
}

/** 表格的下拉框前面可能有隐藏校验输入，检查时读取用户看到的控件。 */
export function skuInputs(cell: Element | null): HTMLInputElement[] {
  return [...(cell?.querySelectorAll<HTMLInputElement>('input') || [])]
    .filter(input => input.type !== 'hidden' && input.style.display !== 'none' && !input.hidden);
}

/** 只转换已经核实的颜色同义词，其余规格必须在新选项中同名匹配。 */
export function specAliases(value: string): string[] {
  // 规格升级时优先映射到平台中文属性，避免 Black 留在旧的英文值上。
  const colors: Record<string, string[]> = { black: ['黑色', 'Black'], '黑色': ['黑色', 'Black'], white: ['白色', 'White'], '白色': ['白色', 'White'] };
  return colors[value.trim().toLowerCase()] || [value.trim()];
}

/** 按可见字符截断标题，避免在代理对中间切开 emoji。 */
export function truncateTitle(value: string, maxLength = 128): string {
  return Array.from(value).slice(0, maxLength).join('').trimEnd();
}

/** 保存只接受明确的保存回执；错误和警告优先于文案里的“成功”。 */
export function classifyDraftSaveNotice(text: string, className = ''): 'success' | 'failure' | null {
  const normalized = text.replace(/[\s\uE000-\uF8FF]/g, '');
  if (/error|warning/i.test(className)
    || /失败|错误|必填|不能为空|(?:未|没|不).{0,8}成功/.test(normalized)) return 'failure';
  if (/^(?:您的)?产品编辑成功[！!。，,.]*$/.test(normalized)
    || /^(?:草稿|产品|商品|数据)?保存成功(?:[！!。，,.]|$)/.test(normalized)
    || /^操作成功[！!。，,.]*$/.test(normalized)) return 'success';
  return null;
}

/** 使用最大合规裁剪框；已经符合比例的原图保持原尺寸，避免 1799 方图被截成中心 800。 */
export function marketingCrop(width: number, height: number, portrait = height > width * 1.15): { portrait: boolean; width: number; height: number } | null {
  if (portrait) {
    // ERP 的裁剪器可按目标尺寸导出。方形 800px 首图裁成 3:4 后有 600×800，
    // 允许按 750×1000 输出；更小的源图则避免过度放大。
    const sourceUnit = Math.floor(Math.min(width / 3, height / 4));
    return sourceUnit >= 200 ? { portrait: true, width: 750, height: 1000 } : null;
  }
  const unit = Math.floor(Math.min(width, height));
  return unit >= 800 ? { portrait: false, width: unit, height: unit } : null;
}

/** 完整保留首图内容并等比放入营销画布，只允许最多 1.25 倍的有限放大。 */
export function marketingImageLayout(sourceWidth: number, sourceHeight: number, portrait: boolean): {
  portrait: boolean; width: number; height: number; drawWidth: number; drawHeight: number;
  left: number; top: number; scale: number;
} | null {
  if (![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0)
    || Math.min(sourceWidth, sourceHeight) < 600) return null;
  const side = Math.max(800, Math.min(2048, Math.floor(Math.min(sourceWidth, sourceHeight))));
  const width = portrait ? 750 : side;
  const height = portrait ? 1000 : side;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  if (scale > 1.25) return null;
  const drawWidth = Math.min(width, Math.round(sourceWidth * scale));
  const drawHeight = Math.min(height, Math.round(sourceHeight * scale));
  return { portrait, width, height, drawWidth, drawHeight, left: (width - drawWidth) / 2, top: (height - drawHeight) / 2, scale };
}

/** 只使用首图元素给出的同一图片地址，不从后续商品图猜测设计或编造原图 URL。 */
export function marketingImageSources(source: string, observed: string[]): string[] {
  const identity = (url: URL): string => {
    const path = url.pathname.replace(/(\.(?:jpe?g|png|webp))_\d+x\d+(?:q\d+)?(?:\.(?:jpe?g|png|webp))?(?:_\.webp)?$/i, '$1');
    const params = new URLSearchParams(url.search);
    for (const key of ['w', 'h', 'width', 'height', 'q', 'quality', 'format', 'fit', 'resize', 'x-oss-process', 'imageView2', 'imageMogr2']) params.delete(key);
    params.sort();
    return `${url.origin}${path}?${params}`;
  };
  let original: URL;
  try { original = new URL(source); } catch { return []; }
  if (!/^https?:$/.test(original.protocol)) return [];
  const accepted: string[] = [];
  for (const raw of [...observed, source]) {
    try {
      const candidate = new URL(raw, source);
      if (/^https?:$/.test(candidate.protocol) && identity(candidate) === identity(original) && !accepted.includes(candidate.href)) accepted.push(candidate.href);
    } catch { /* 不读取无效或非图片来源。 */ }
  }
  return [...accepted.filter(candidate => candidate !== original.href).slice(0, 7), original.href];
}
