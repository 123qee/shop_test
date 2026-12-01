import type { ProductIndexItem } from '@shared/product-catalog';
import { useProductCards } from '../product-cards';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ProductRecord } from '@shared/types';
import { formatChinaDateTime } from '@shared/orders';
import { api } from '../api';
import { groupLabel, PRODUCT_GROUPS, PRODUCT_MATERIALS } from '@shared/product-grouping';
import { ProductGroupingBadges } from './ProductGroupingPanel';
import { fallbackToSourceImage, sizedImageSource } from '../image-utils';
import { shouldFocusSearch } from '../search-shortcut';
import { sorterSourceName } from '../sorter-progress';
import { shortChinaDateTime } from './orders/order-ui';
import {
  countBy,
  filterLibrary,
  LIBRARY_PAGE_SIZE,
  pageCount as countPages,
  parsePageInput,
  readLibraryFilters,
  writeLibraryFilters,
} from './source-library-model';

type Preview = { product: ProductRecord; index: number };

function productImages(product: ProductRecord) {
  return [...new Set([
    ...product.collected.images,
    ...product.collected.variants.map((variant) => variant.image).filter((image): image is string => Boolean(image)),
  ])];
}

/** 列表只显示缩小图；缩小图打不开时回退一次原图，仍失败才显示占位。 */
function handleThumbError(image: HTMLImageElement, source: string) {
  if (fallbackToSourceImage(image, source)) return;
  image.style.display = 'none';
  image.parentElement?.classList.add('failed');
}

export function SourceProductLibrary() {
  const [items, setItems] = useState<ProductIndexItem[]>([]);
  const [params, setParams] = useSearchParams();
  const filters = readLibraryFilters(params);
  const { source, group, material } = filters;
  // 输入框单独保存文字，地址栏同步更新；从侧栏重新进入（地址被清空）时跟着清空。
  const [query, setQuery] = useState(filters.query);
  useEffect(() => { setQuery((current) => current === filters.query ? current : filters.query); }, [filters.query]);
  const searchRef = useRef<HTMLInputElement>(null);
  const [loadingPreviewId, setLoadingPreviewId] = useState('');
  const previewRequest = useRef(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [brokenPreview, setBrokenPreview] = useState('');

  function updateFilters(patch: Parameters<typeof writeLibraryFilters>[1]) {
    setParams((current) => writeLibraryFilters(current, patch), { replace: true });
  }

  async function load(silent = false) {
    if (silent) setRefreshing(true); else setLoading(true);
    try {
      setItems(await api.productIndex());
      setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); setRefreshing(false); }
  }

  useEffect(() => {
    void load();
    return () => { previewRequest.current++; };
  }, []);

  // 按 / 直接搜索；输入框、弹窗里不拦截。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (preview || !shouldFocusSearch(event, event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  async function openPreview(id: string) {
    const request = ++previewRequest.current;
    setLoadingPreviewId(id);
    try {
      const { record } = await api.getProduct(id);
      if (request === previewRequest.current && productImages(record).length) setPreview({ product: record, index: 0 });
    } catch (err) {
      if (request === previewRequest.current) setError((err as Error).message);
    } finally {
      if (request === previewRequest.current) setLoadingPreviewId('');
    }
  }

  const visible = useMemo(() => filterLibrary(items, filters), [items, filters.query, source, group, material]);
  const filtering = Boolean(filters.query.trim() || source !== 'all' || group !== 'all' || material !== 'all');
  // 下拉里的数量跟着上一级筛选走：选了来源后，分组只统计这个来源的商品，依此类推。
  const sources = useMemo(() => countBy(items, (item) => item.collected.source), [items]);
  const inSource = useMemo(() => source === 'all' ? items : items.filter((item) => item.collected.source === source), [items, source]);
  const groupCounts = useMemo(() => new Map(countBy(inSource, (item) => item.grouping.groupId)), [inSource]);
  const materialCounts = useMemo(() => new Map(countBy(
    group === 'all' ? inSource : inSource.filter((item) => item.grouping.groupId === group),
    (item) => item.grouping.material,
  )), [inSource, group]);

  const totalPages = countPages(visible.length);
  const currentPage = Math.min(filters.page, totalPages);
  const pageRows = useMemo(() => visible.slice((currentPage - 1) * LIBRARY_PAGE_SIZE, currentPage * LIBRARY_PAGE_SIZE), [visible, currentPage]);
  const cardPage = useProductCards(pageRows);

  function goToPage(page: number) {
    if (page === currentPage) return;
    updateFilters({ page: String(page) });
    // 在表格底部翻页时回到顶部，从新一页的第一件开始看。
    if (window.scrollY > 120) window.scrollTo({ top: 0 });
  }

  function movePreview(offset: number) {
    if (!preview) return;
    const images = productImages(preview.product);
    setPreview({ ...preview, index: (preview.index + offset + images.length) % images.length });
  }

  useEffect(() => {
    if (!preview) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setPreview(null);
      if (event.key === 'ArrowLeft') movePreview(-1);
      if (event.key === 'ArrowRight') movePreview(1);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  return <div className="source-library">
    {error && <div className="error" role="alert">{error}</div>}
    <div className="toolbar source-library-toolbar">
      <div className="search-control source-search">
        <span aria-hidden="true">⌕</span>
        <input ref={searchRef} value={query} aria-label="搜索母库商品" placeholder="搜索标题、来源商品 ID 或店铺"
          onChange={(e) => { setQuery(e.target.value); updateFilters({ q: e.target.value.trim() ? e.target.value : '' }); }} />
        {query
          ? <button type="button" aria-label="清除搜索" onClick={() => { setQuery(''); updateFilters({ q: '' }); searchRef.current?.focus(); }}>×</button>
          : <kbd aria-hidden="true" title="按 / 快速搜索">/</kbd>}
      </div>
      <select className="sort-select" aria-label="采集来源" value={source} onChange={(e) => updateFilters({ source: e.target.value })}>
        <option value="all">全部来源</option>
        {sources.map(([id, count]) => <option key={id} value={id}>{sorterSourceName(id)}（{count}）</option>)}
        {source !== 'all' && !sources.some(([id]) => id === source) && <option value={source}>{sorterSourceName(source)}（0）</option>}
      </select>
      <select className="sort-select" aria-label="母库商品分组" value={group} onChange={(e) => updateFilters({ group: e.target.value, material: '' })}>
        <option value="all">全部分组</option>
        {PRODUCT_GROUPS.filter((g) => groupCounts.has(g.id) || g.id === group).map((g) => <option key={g.id} value={g.id}>{g.label}（{groupCounts.get(g.id) ?? 0}）</option>)}
      </select>
      <select className="sort-select" aria-label="母库商品材质" value={material} onChange={(e) => updateFilters({ material: e.target.value })}>
        <option value="all">全部材质</option>
        {PRODUCT_MATERIALS.filter((m) => materialCounts.has(m.id) || m.id === material).map((m) => <option key={m.id} value={m.id}>{m.label}（{materialCounts.get(m.id) ?? 0}）</option>)}
      </select>
      {filtering && <button type="button" className="text-button" onClick={() => { setQuery(''); setParams(new URLSearchParams(), { replace: true }); }}>清除筛选</button>}
      {group !== 'all' && <Link className="ghost" to={`/joom?group=${group}${material !== 'all' ? `&material=${material}` : ''}&templateState=pending`}>去处理{groupLabel(group)}预设</Link>}
      <div className="toolbar-spacer" />
      <span className="toolbar-count">{filtering ? `找到 ${visible.length} / ${items.length} 个商品` : `共 ${items.length} 个采集商品`}</span>
      <button type="button" className="button secondary small" onClick={() => void load(true)} disabled={loading || refreshing}>{refreshing ? '刷新中…' : '刷新'}</button>
    </div>
    {cardPage.error && <div className="error">{cardPage.error} <button className="ghost" onClick={cardPage.retry}>重试本页</button></div>}
    {(loading || cardPage.loading) && <div className="empty-state"><strong>正在加载母库…</strong></div>}
    {!loading && !visible.length && <div className="empty-state"><strong>{filtering ? '没有找到匹配商品' : '母库暂无商品'}</strong><p>{filtering ? '试试调整来源、分组、材质或搜索内容。' : '先使用现有采集流程采集商品，采集结果会出现在这里。'}</p></div>}
    {!loading && cardPage.cards.length > 0 && <div className="source-table-card"><div className="table-wrap"><table className="source-table"><thead><tr><th>商品与主图</th><th>来源</th><th>素材</th><th>采集时间</th><th>平台入口</th></tr></thead><tbody>{cardPage.cards.map((item) => {
      const mainImage = item.sourceImage;
      return <tr key={item.id}>
        <td><div className="source-product-cell">
          <button type="button" className="source-thumb" onClick={() => void openPreview(item.id)} disabled={!mainImage || loadingPreviewId === item.id} aria-label={mainImage ? `预览 ${item.collected.title} 图片` : '暂无商品图片'}>
            {mainImage ? <img src={sizedImageSource(mainImage, 'thumb')} alt="" loading="lazy" decoding="async" onError={(event) => handleThumbError(event.currentTarget, mainImage)} /> : <span>暂无图片</span>}
            {item.imageCount > 1 && <i>+{item.imageCount - 1}</i>}
          </button>
          <div className="source-product-copy"><strong title={item.collected.title}>{item.collected.title}</strong><ProductGroupingBadges product={item} /><small className="muted">{item.collected.sourceProductId}</small></div>
        </div></td>
        <td className="source-origin-cell">{sorterSourceName(item.collected.source)}{item.collected.store?.name ? <small className="muted" title={item.collected.store.name}>{item.collected.store.name}</small> : null}</td>
        <td><button type="button" className="source-gallery-link" onClick={() => void openPreview(item.id)} disabled={!item.imageCount || loadingPreviewId === item.id}>{item.imageCount} 张图片 <span>·</span> {item.variantCount} 个变体</button></td>
        <td className="time-cell" title={formatChinaDateTime(item.createdAt)}>{shortChinaDateTime(item.createdAt)}</td>
        <td><div className="modal-actions"><Link className="ghost" to={`/products/${item.id}`}>打开 Joom 草稿</Link><Link className="ghost" to={`/mercadolibre?productId=${encodeURIComponent(item.id)}`}>创建 Mercado Libre 草稿</Link></div></td>
      </tr>;
    })}</tbody></table></div></div>}

    {totalPages > 1 && <div className="pagination">
      <span>共 {visible.length} 件</span>
      <button className="ghost" disabled={currentPage <= 1} onClick={() => goToPage(1)}>首页</button>
      <button className="ghost" disabled={currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>上一页</button>
      <PageJump page={currentPage} total={totalPages} onChange={goToPage} />
      <button className="ghost" disabled={currentPage >= totalPages} onClick={() => goToPage(currentPage + 1)}>下一页</button>
      <button className="ghost" disabled={currentPage >= totalPages} onClick={() => goToPage(totalPages)}>末页</button>
    </div>}
    {preview && (() => {
      const images = productImages(preview.product);
      const currentImage = images[preview.index];
      return <div className="source-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreview(null); }}>
        <section className="source-preview" role="dialog" aria-modal="true" aria-label="商品图片预览">
          <header><div><strong title={preview.product.collected.title}>{preview.product.collected.title}</strong><span>{preview.index + 1} / {images.length} 张图片</span></div><button type="button" className="modal-close" onClick={() => setPreview(null)} aria-label="关闭">×</button></header>
          <div className={`source-preview-stage${brokenPreview === currentImage ? ' failed' : ''}`}>
            {images.length > 1 && <button type="button" className="source-preview-arrow previous" onClick={() => movePreview(-1)} aria-label="上一张">‹</button>}
            {brokenPreview !== currentImage && <img key={currentImage} src={sizedImageSource(currentImage, 'preview')} alt={`${preview.product.collected.title} 图片 ${preview.index + 1}`}
              onError={(event) => { if (!fallbackToSourceImage(event.currentTarget, currentImage)) setBrokenPreview(currentImage); }} />}
            {images.length > 1 && <button type="button" className="source-preview-arrow next" onClick={() => movePreview(1)} aria-label="下一张">›</button>}
          </div>
          <div className="source-preview-thumbnails">{images.map((image, index) => <button type="button" key={`${image}-${index}`} className={index === preview.index ? 'on' : ''} onClick={() => setPreview({ ...preview, index })} aria-label={`查看第 ${index + 1} 张图片`}><img src={sizedImageSource(image, 'thumb')} alt="" loading="lazy" decoding="async" onError={(event) => { fallbackToSourceImage(event.currentTarget, image); }} /></button>)}</div>
        </section>
      </div>;
    })()}
  </div>;
}

/** 「第 [ 3 ] / 397 页」：输入页码后回车或移开焦点跳转，超出范围时取最近的有效页。 */
function PageJump({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => { setDraft(String(page)); }, [page]);
  function commit() {
    const next = parsePageInput(draft, total);
    if (next === undefined) setDraft(String(page));
    else { setDraft(String(next)); onChange(next); }
  }
  return <label className="page-jump">
    第 <input type="number" inputMode="numeric" min={1} max={total} value={draft} aria-label="跳到页码"
      onChange={(event) => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} /> / {total} 页
  </label>;
}
