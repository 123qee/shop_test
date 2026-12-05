/** Amazon gives the same gallery photo different IDs for hiRes and thumb/large. */
export interface AmazonGalleryImage {
  variant?: string;
  hiRes?: string | null;
  large?: string | null;
  thumb?: string | null;
  main?: Record<string, unknown>;
}

export interface AmazonImageGallery {
  images: string[];
  aliases: Record<string, string>;
}

export function amazonImageAliasesFromRaw(raw: unknown): unknown {
  return raw && typeof raw === 'object' && 'amazonImageAliases' in raw ? raw.amazonImageAliases : undefined;
}

/** Normalize display sizing only. CLa contains the actual printed artwork and must survive. */
export function normalizeAmazonImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    let url = new URL(value);
    for (let depth = 0; url.hostname === 'wsrv.nl' && depth < 5; depth++) {
      const source = url.searchParams.get('url');
      if (!source) return null;
      url = new URL(source);
    }
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)media-amazon\.com$/i.test(url.hostname)) return null;
    const match = decodeURIComponent(url.pathname).match(/^(\/images\/I\/[^/]+)\.(jpe?g|png|webp)$/i);
    if (!match) return null;
    const [, path, extension] = match;
    const modifier = path.indexOf('._');
    const base = modifier < 0 ? path : path.slice(0, modifier);
    let rendering = modifier < 0 ? '' : path.slice(modifier + 1);
    // Known size/quality suffixes only; do not collapse different designs on the same blank shirt.
    rendering = rendering.replace(/_(?:(?:AC|S[LXYR]\d+(?:,\d+)*|U[LXY]\d+|QL\d+|ML\d+)_?)+$/g, '');
    const result = new URL('https://m.media-amazon.com');
    result.pathname = `${base}.${rendering || ''}_AC_SL1500_.${extension.toLowerCase()}`;
    return result.href;
  } catch {
    return null;
  }
}

/** Read a JS string literal without evaluating any page code. */
function quotedString(text: string): string | null {
  const quote = text[0];
  let out = '';
  for (let i = 1; i < text.length; i++) {
    const char = text[i];
    if (char === quote) return out;
    if (char !== '\\') { out += char; continue; }
    const escaped = text[++i];
    if (escaped === 'u' || escaped === 'x') {
      const length = escaped === 'u' ? 4 : 2;
      const hex = text.slice(i + 1, i + 1 + length);
      if (!new RegExp(`^[0-9a-f]{${length}}$`, 'i').test(hex)) return null;
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += length;
    } else {
      out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' } as Record<string, string>)[escaped] ?? escaped;
    }
  }
  return null;
}

function jsonArray(text: string): string | null {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '[') depth++;
    if (char === ']' && --depth === 0) return text.slice(0, i + 1);
  }
  return null;
}

/** Read a nested JSON object without evaluating Amazon's page scripts. */
function jsonObject(text: string): string | null {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) return text.slice(0, i + 1);
  }
  return null;
}

/** The twister image block provides named colour galleries separately from initial. */
export function amazonVariantImagesFromScripts(scripts: string[]): Record<string, string> {
  const images: Record<string, string> = {};
  for (const script of scripts) {
    for (const match of script.matchAll(/"colorImages"\s*:\s*(?=\{)/g)) {
      const json = jsonObject(script.slice(match.index! + match[0].length));
      if (!json) continue;
      try {
        const galleries = JSON.parse(json) as Record<string, AmazonGalleryImage[]>;
        for (const [color, entries] of Object.entries(galleries)) {
          if (color === 'initial' || !Array.isArray(entries)) continue;
          const entry = entries.find(image => image?.variant === 'MAIN') || entries[0];
          if (!entry || typeof entry !== 'object') continue;
          const main = entry.main && typeof entry.main === 'object' ? Object.keys(entry.main) : [];
          const image = [entry.hiRes, ...main, entry.large, entry.thumb]
            .filter((url): url is string => typeof url === 'string')
            .map(normalizeAmazonImageUrl).find(Boolean);
          if (image) images[color] = image;
        }
      } catch { /* A JS object literal or malformed block is not JSON; try the next block. */ }
    }
  }
  return images;
}

/** Restrict extraction to colorImages.initial, never other colours or recommended products. */
export function amazonGalleryFromScripts(scripts: string[]): AmazonImageGallery {
  for (const script of scripts) {
    const marker = /['"]colorImages['"]\s*:\s*\{\s*['"]initial['"]\s*:\s*(?:A\.\$\.parseJSON\(\s*)?/g;
    for (const match of script.matchAll(marker)) {
      const rest = script.slice(match.index! + match[0].length);
      const json = rest[0] === '[' ? jsonArray(rest) : /['"]/.test(rest[0] ?? '') ? quotedString(rest) : null;
      if (!json) continue;
      try {
        const entries = JSON.parse(json) as AmazonGalleryImage[];
        if (!Array.isArray(entries)) continue;
        const images: string[] = [];
        const aliases = new Map<string, string>();
        const ambiguous = new Set<string>();
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue;
          const main = entry.main && typeof entry.main === 'object' ? Object.keys(entry.main) : [];
          const candidates = [entry.hiRes, ...main, entry.large, entry.thumb].filter((url): url is string => typeof url === 'string');
          const image = candidates.map(normalizeAmazonImageUrl).find(Boolean);
          if (!image) continue;
          images.push(image);
          for (const candidate of candidates) {
            const key = normalizeAmazonImageUrl(candidate);
            if (!key || key === image || ambiguous.has(key)) continue;
            if (aliases.has(key) && aliases.get(key) !== image) {
              aliases.delete(key);
              ambiguous.add(key);
            } else aliases.set(key, image);
          }
        }
        if (images.length) return { images: [...new Set(images)].slice(0, 20), aliases: Object.fromEntries(aliases) };
      } catch { /* Malformed inline data: try the next block, then the DOM fallback. */ }
    }
  }
  return { images: [], aliases: {} };
}

/** Keep the user's order and existing URLs; prefer the hiRes entry when both aliases are present. */
export function dedupeAmazonImageUrls(images: string[], aliases: unknown = {}): string[] {
  const map = new Map<string, string>();
  if (aliases && typeof aliases === 'object' && !Array.isArray(aliases)) {
    for (const [from, to] of Object.entries(aliases)) {
      const key = normalizeAmazonImageUrl(from);
      const target = typeof to === 'string' ? normalizeAmazonImageUrl(to) : null;
      if (key && target) map.set(key, target);
    }
  }
  const out: string[] = [];
  const positions = new Map<string, number>();
  for (const image of images) {
    const normalized = normalizeAmazonImageUrl(image);
    const key = (normalized && map.get(normalized)) || normalized || image;
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, out.length);
      out.push(image);
    } else if (normalized === key && normalizeAmazonImageUrl(out[position]) !== key) {
      out[position] = image;
    }
  }
  return out;
}
