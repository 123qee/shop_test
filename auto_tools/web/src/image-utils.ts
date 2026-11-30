/** wsrv 图床不可用时，使用 Allegro 采集的原图作为前端预览回退。 */
export function allegroOriginalImage(url: string): string | undefined {
  try {
    const current = new URL(url);
    if (current.hostname !== 'wsrv.nl') return;
    const source = current.searchParams.get('url');
    if (!source) return;
    const original = new URL(source);
    if (!/(^|\.)allegroimg\.com$/i.test(original.hostname)) return;
    return original.href;
  } catch {
    return;
  }
}

export function fallbackToAllegroOriginal(image: HTMLImageElement) {
  if (image.dataset.allegroFallbackAttempted === 'true') return;
  const original = allegroOriginalImage(image.currentSrc || image.src);
  if (!original) return;
  image.dataset.allegroFallbackAttempted = 'true';
  image.src = original;
}

/** ASOS 裸图默认只有 313px 左右；查询 CDN 的 1000px 版本，兼容旧记录和历史代理链。 */
function asosHighResolutionImage(url: string, pixels = 1000, depth = 0): string | undefined {
  if (depth > 4) return;
  try {
    const current = new URL(url);
    if (current.hostname === 'wsrv.nl') {
      const source = current.searchParams.get('url');
      return source ? asosHighResolutionImage(source, pixels, depth + 1) : undefined;
    }
    if (!/(^|\.)images\.asos-media\.com$/i.test(current.hostname)) return;
    current.searchParams.set('wid', String(pixels));
    current.searchParams.set('fit', 'constrain');
    return current.href;
  } catch {
    return;
  }
}

export function imagePreviewSource(url: string) {
  return allegroOriginalImage(url) ?? asosHighResolutionImage(url) ?? url;
}

/**
 * 分拣页按用途取尺寸：主图看得清即可，缩略图只有几十像素。
 * 只改显示用的地址，不改保存的图片数据。
 * Ozon、Amazon、速卖通直接取平台 CDN 的缩小版本，不经过境外的 wsrv（实测 wsrv 要 3–30 秒，直连 0.2–1.5 秒）；
 * 发布时服务端仍生成 wsrv 白底方图。其他 wsrv 代理图改 w/h/q 参数；Allegro 原图改成 CDN 的缩小版本（s720 / s256）。
 * ASOS 图床只缓存官网用到的尺寸：自定义宽度每次现场缩放（首字节约 0.9 秒），官网尺寸命中缓存约 0.3 秒。
 */
export type ImageSize = 'preview' | 'thumb';
const SIZE_PRESETS = {
  preview: { px: 800, quality: 80, allegroVariant: 's720', asosQuery: '$n_960w$&wid=952&fit=constrain' },
  thumb: { px: 200, quality: 75, allegroVariant: 's256', asosQuery: '$n_320w$&wid=317&fit=constrain' },
} as const;
type SizePreset = (typeof SIZE_PRESETS)[ImageSize];

/** 平台 CDN 自带等比缩放；路径格式不认识时返回 undefined，沿用原来的地址规则。 */
function cdnSizedImage(href: string, preset: SizePreset): string | undefined {
  try {
    const current = new URL(href);
    const host = current.hostname;
    if (/(^|\.)ozonstatic\.(cn|ru|com)$/i.test(host)) {
      // /s3/multimedia-1-6/123.jpg → /s3/multimedia-1-6/wc800/123.jpg
      const match = current.pathname.match(/^(\/s3\/multimedia-[^/]+\/)(?:wc\d+\/)?([^/]+\.(?:jpe?g|png|webp))$/i);
      if (!match) return;
      current.pathname = `${match[1]}wc${preset.px}/${match[2]}`;
      return current.href;
    }
    if (/(^|\.)media-amazon\.com$/i.test(host)) {
      // 123._AC_SL1500_.jpg → 123._AC_SL800_.jpg；组合图等其他修饰链末尾追加 SL800_，没有修饰时补 ._SL800_
      const match = current.pathname.match(/^(\/images\/I\/[^/.]+)(?:\.([^/]*))?\.(jpe?g|png|webp)$/i);
      if (!match) return;
      const [, base, modifiers = '', extension] = match;
      const scale = `SL${preset.px}_`;
      let next: string;
      if (!modifiers) next = `_${scale}`;
      else if (/_SL\d+_$/i.test(modifiers)) next = modifiers.replace(/SL\d+_$/i, scale);
      else if (modifiers.endsWith('_')) next = `${modifiers}${scale}`;
      else return;
      current.pathname = `${base}.${next}.${extension}`;
      return current.href;
    }
    if (/(^|\.)(aliexpress-media|alicdn)\.com$/i.test(host)) {
      // /kf/S123.jpg（或已有 _640x640.jpg 等后缀）→ /kf/S123.jpg_800x800q80.jpg，CDN 按浏览器支持返回 AVIF/WebP
      const match = current.pathname.match(/^(\/kf\/[^/]+?\.(?:jpe?g|png|webp))(?:_[^/]*)?$/i);
      if (!match) return;
      current.pathname = `${match[1]}_${preset.px}x${preset.px}q${preset.quality}.jpg`;
      return current.href;
    }
  } catch {
    return;
  }
  return;
}

function allegroSizedImage(href: string, variant: string): string {
  try {
    const current = new URL(href);
    if (!/(^|\.)allegroimg\.com$/i.test(current.hostname)) return href;
    if (!current.pathname.startsWith('/original/')) return href;
    current.pathname = current.pathname.replace('/original/', `/${variant}/`);
    return current.href;
  } catch {
    return href;
  }
}

export function sizedImageSource(url: string, size: ImageSize): string {
  const preset = SIZE_PRESETS[size];
  const asos = asosHighResolutionImage(url);
  if (asos) {
    // 缓存按完整查询串区分，必须与官网一字不差；URLSearchParams 会把 $ 编成 %24，所以直接拼接。
    const current = new URL(asos);
    return `${current.origin}${current.pathname}?${preset.asosQuery}`;
  }
  try {
    const current = new URL(url);
    if (current.hostname === 'wsrv.nl') {
      const source = current.searchParams.get('url');
      if (!source) return url;
      const inner = new URL(source);
      // wsrv 对部分 Allegro 原图会 404，Allegro 直接用 CDN 的缩小版本。
      if (/(^|\.)allegroimg\.com$/i.test(inner.hostname)) return allegroSizedImage(inner.href, preset.allegroVariant);
      const direct = cdnSizedImage(inner.href, preset);
      if (direct) return direct;
      current.searchParams.set('w', String(preset.px));
      current.searchParams.set('h', String(preset.px));
      current.searchParams.set('q', String(preset.quality));
      return current.href;
    }
    if (/(^|\.)allegroimg\.com$/i.test(current.hostname)) return allegroSizedImage(url, preset.allegroVariant);
    const direct = cdnSizedImage(url, preset);
    if (direct) return direct;
    if (size === 'preview') return imagePreviewSource(url);
    return url;
  } catch {
    return url;
  }
}

/** 缩小版本不可用时仅回退一次；原始地址始终只用于显示，不写回商品。 */
export function fallbackToSourceImage(image: HTMLImageElement, source: string): boolean {
  const fallback = imagePreviewSource(source);
  if (image.dataset.sourceFallback === source || (image.currentSrc || image.src) === fallback) return false;
  image.dataset.sourceFallback = source;
  image.src = fallback;
  return true;
}
