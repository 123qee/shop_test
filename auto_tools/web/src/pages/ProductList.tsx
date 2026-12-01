import type { ProductIndexItem, ProductListCard, ProductSortCandidate } from '@shared/product-catalog';
import { lastSorterBatch, leaveSorterBatch, saveSorterProgress } from '../sorter-progress';
import { useProductCards } from '../product-cards';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type MouseEvent } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { AiTitleMaterial, BatchOperation, BatchOperationItem, BatchPublishItem, BatchRemoveRemoteItem, JoomRemoveReason, JoomShopStatusSummary, JoomShopSyncResult, JoomStatus, PublishJob, PublishReviewAction } from '@shared/types';
import { QUALITY_GRADE_META } from '@shared/quality';
import { JOOM_REVIEW_REASON_META, summarizeJoomIssues, type JoomReviewReasonKey } from '@shared/joom-review';
import { PlannerIcon, type IconName } from './planner/PlannerIcon';
import {
  activeFilterChips,
  formatCount,
  groupFilterCount,
  listingBadge,
  PAGE_SIZES,
  parseListingParam,
  parsePublishFilter,
  parseQualityFilter,
  parseReviewReasonFilter,
  productBucketForShop,
  QUALITY_GRADES,
  readStoredPageSize,
  readToolsOpen,
  REVIEW_REASON_KEYS,
  shouldFocusSearch,
  storePageSize,
  storeToolsOpen,
  type FilterChipKey,
  type ListingFilter,
  type PublishFilter,
  type QualityFilter,
  type ReviewReasonFilter,
} from './product-list/product-list-model';
import { FilterChips, ListSkeleton, Pager, ProductImage, ReviewDiagnostic, StatusStrip } from './product-list/ProductListParts';
import './product-list/product-list.css';
import { api } from '../api';
import { imagePreviewSource } from '../image-utils';
import { lookupProductsByIds, parseProductIds, type IdLookupHit } from '../id-lookup';
import { compareProductQueue, isRecentlyEdited, isUnpublished, productSku, productTitle } from '../product-queue';
import { ConfirmPopover } from '../components/ConfirmPopover';
import { ErrorSummary } from '../components/ErrorSummary';
import { AiTitleDialog } from './AiTitleDialog';
import type { GroupTemplateBinding, PresetTemplate, ProductGroupId, ProductMaterial } from '@shared/types';
import { isProductGroup, isProductMaterial, PRODUCT_GROUPS } from '@shared/product-grouping';
import { EMPTY_GROUP_FILTERS, matchesGroupFilters, ProductGroupingBadges, ProductGroupingPanel, type GroupFilters } from './ProductGroupingPanel';
import { needsTemplateDecision, TemplateSorter } from './TemplateSorter';
import { useNativePrompt } from '../components/NativePromptProvider';
import { showFeedback } from '../feedback';
import {
  PRODUCT_ACTION_LISTS_CHANGED,
  addProductsToActionList,
  pruneProductActionLists,
  readProductActionLists,
  removeProductsFromActionList,
  type ProductActionListKind,
  type ProductActionLists,
  type ProductActionListsChangedDetail,
} from '../product-action-lists';

const STATUS_LABEL: Record<string, string> = {
  collected: '已采集',
  edited: '已编辑',
  publishing: '发布中',
  published: '已发布',
  failed: '发布失败',
  discarded: '废弃箱',
};

type BatchResult =
  | { kind: 'publish'; items: BatchPublishItem[] }
  | { kind: 'operation'; items: BatchOperationItem[] }
  | { kind: 'ai-title'; items: BatchOperationItem[] }
  | { kind: 'remove-remote'; items: BatchRemoveRemoteItem[] };

/** 本地商品状态的颜色（发布任务进行中的商品统一显示为 publishing）。 */
const STATUS_TONE: Record<string, string> = {
  collected: 'muted',
  edited: 'warn',
  publishing: 'info',
  published: 'ok',
  failed: 'bad',
  discarded: 'muted',
};

function hasActiveItems(job: PublishJob) {
  return job.items.some((item) => item.status === 'queued' || item.status === 'running');
}

function orderPublishJobs(jobs: PublishJob[]) {
  const unique = [...new Map(jobs.map((job) => [job.id, job])).values()];
  return unique.sort((a, b) => {
    const aActive = hasActiveItems(a);
    const bActive = hasActiveItems(b);
    if (aActive !== bActive) return aActive ? -1 : 1;
    return aActive
      ? a.createdAt.localeCompare(b.createdAt)
      : b.createdAt.localeCompare(a.createdAt);
  });
}
type ListView = 'grid' | 'table';

const VIEW_KEY = 'auto_tools.listView';
/** 发布清单里「待核对」默认只列前几件，其余点开再看，避免把清单挤到很下面。 */
const REVIEW_PREVIEW_COUNT = 5;

function matchesQuality(p: ProductIndexItem, filter: QualityFilter) {
  if (filter === 'all') return true;
  const grade = p.qualityGrade;
  if (filter === 'weak') return grade === 'attention' || grade === 'risk';
  return grade === filter;
}

function matchesReviewReason(p: ProductIndexItem, filter: ReviewReasonFilter) {
  return filter === 'all' || p.reviewReasons.includes(filter);
}

function matchesSearch(p: ProductIndexItem, q: string) {
  if (!q) return true;
  const hay = [productTitle(p), productSku(p), p.joomProductId ?? '', p.collected.sourceProductId, p.collected.store?.name ?? '']
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((token) => hay.includes(token));
}

/** 多个值、Joom 长 ID 或商品 SKU 自动进入精确 ID 查找；普通文字走模糊搜索。 */
function looksLikeIdLookup(raw: string, items: ProductIndexItem[]): boolean {
  const parsed = parseProductIds(raw);
  if (!parsed.ids.length) return false;
  const isIdToken = (rawToken: string) => {
    const token = rawToken.toLowerCase();
    return items.some((product) => product.joomProductId?.toLowerCase() === token || product.edited?.sku?.toLowerCase() === token)
      || /^[a-f\d]{20,}$/i.test(token)
      || /^\d{12,}$/.test(token);
  };
  return parsed.ids.every(isIdToken);
}

function deleteConfirmDescription(title: string) {
  const shortTitle = title.length > 34 ? `${title.slice(0, 34)}…` : title;
  return `「${shortTitle}」将从本地采集箱删除，不影响 Joom 线上商品。`;
}

function clickedSelectionControl(event: MouseEvent<HTMLElement>) {
  return event.target instanceof Element && Boolean(event.target.closest(
    'a, button, input, select, textarea, label, summary, details, [role="button"], [contenteditable="true"]',
  ));
}

function readStoredView(): ListView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'grid';
  } catch {
    return 'grid';
  }
}

function replaceListSearch(patch: {
  grouping?: GroupFilters;
  listing?: ListingFilter;
  joomIds?: string[] | null;
  q?: string | null;
  quality?: QualityFilter;
  reason?: ReviewReasonFilter;
  status?: PublishFilter;
}) {
  const params = new URLSearchParams(window.location.search);
  if (patch.grouping) {
    for (const [key, value] of Object.entries({ group: patch.grouping.group, material: patch.grouping.material, templateState: patch.grouping.template })) {
      if (value === 'all') params.delete(key);
      else params.set(key, value);
    }
  }
  if (patch.listing !== undefined) {
    if (patch.listing === 'all') params.delete('listing');
    else params.set('listing', patch.listing);
  }
  if (patch.joomIds !== undefined) {
    if (!patch.joomIds?.length) params.delete('joomIds');
    else params.set('joomIds', patch.joomIds.join(','));
  }
  if (patch.q !== undefined) {
    if (!patch.q?.trim()) params.delete('q');
    else params.set('q', patch.q.trim());
  }
  if (patch.quality !== undefined) {
    if (patch.quality === 'all') params.delete('quality');
    else params.set('quality', patch.quality);
  }
  if (patch.reason !== undefined) {
    if (patch.reason === 'all') params.delete('reason');
    else params.set('reason', patch.reason);
  }
  if (patch.status !== undefined) {
    if (patch.status === 'all') params.delete('status');
    else params.set('status', patch.status);
  }
  const search = params.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${search ? `?${search}` : ''}`);
}

export type ProductListMode = 'browse' | 'publish' | 'remove';

export function ProductList({ mode = 'browse' }: { mode?: ProductListMode }) {
  const nativePrompt = useNativePrompt();
  const { joom } = useOutletContext<{ joom: JoomStatus | null }>();
  const actionListScope = joom?.shopId ?? 'default';
  const shopLabel = joom?.shopName || joom?.shopId || '目标店铺';
  const shopNames = useMemo(() => new Map((joom?.shops ?? []).map((shop) => [shop.id, shop.name])), [joom?.shops]);
  const actionListScopeRef = useRef(actionListScope);
  actionListScopeRef.current = actionListScope;
  const [items, setItems] = useState<ProductIndexItem[]>([]);
  const [groupFilters, setGroupFilters] = useState<GroupFilters>(() => {
    const params = new URLSearchParams(window.location.search);
    const group = params.get('group');
    const material = params.get('material');
    const template = params.get('templateState');
    return { group: isProductGroup(group) ? group : 'all', material: isProductMaterial(material) ? material : 'all', template: template === 'pending' || template === 'confirmed' ? template : 'all' };
  });
  const [groupBindings, setGroupBindings] = useState<GroupTemplateBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [actionLists, setActionLists] = useState<ProductActionLists>(readProductActionLists);
  const [actionListNotice, setActionListNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [result, setResult] = useState<BatchResult | null>(null);
  const [publishJobs, setPublishJobs] = useState<PublishJob[]>([]);
  const [submittingId, setSubmittingId] = useState('');
  const [pausingJobId, setPausingJobId] = useState('');
  const [refreshingJobs, setRefreshingJobs] = useState(false);
  const [reviewingId, setReviewingId] = useState('');
  const [reviewError, setReviewError] = useState<{ id: string; message: string } | null>(null);
  const [showAllReviews, setShowAllReviews] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [publishFilter, setPublishFilter] = useState<PublishFilter>(() =>
    parsePublishFilter(new URLSearchParams(window.location.search).get('status')),
  );
  const [listingFilter, setListingFilter] = useState<ListingFilter>(() => parseListingParam(new URLSearchParams(window.location.search).get('listing')));
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>(() =>
    parseQualityFilter(new URLSearchParams(window.location.search).get('quality')),
  );
  const [reasonFilter, setReasonFilter] = useState<ReviewReasonFilter>(() =>
    parseReviewReasonFilter(new URLSearchParams(window.location.search).get('reason')),
  );
  const [searchInput, setSearchInput] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [searchQ, setSearchQ] = useState(() => (new URLSearchParams(window.location.search).get('q') ?? '').trim().toLowerCase());
  const [view, setView] = useState<ListView>(readStoredView);
  const [batchPanel, setBatchPanel] = useState<null | 'template' | 'price' | 'inventory' | 'remove-remote'>(null);
  const [publishNotice, setPublishNotice] = useState<{ jobId: string; count: number } | null>(null);
  /** 「分组与模板」面板：打开时卡片上的模板按钮才可直接套用，避免点选商品时误改模板。 */
  const [toolsOpen, setToolsOpen] = useState(readToolsOpen);
  const searchRef = useRef<HTMLInputElement>(null);
  const [removeReason, setRemoveReason] = useState<JoomRemoveReason>('stopSelling');
  const [removeDeleteLocal, setRemoveDeleteLocal] = useState(false);
  const [removeIncludeMissed, setRemoveIncludeMissed] = useState(true);
  const [priceMode, setPriceMode] = useState<'set' | 'multiply'>('set');
  const [priceValue, setPriceValue] = useState('9.99');
  const [inventoryValue, setInventoryValue] = useState('999');
  const [syncRemoteOp, setSyncRemoteOp] = useState(false);
  const [appliedIds, setAppliedIds] = useState<string[] | null>(null);
  const [lookupTruncated, setLookupTruncated] = useState(false);
  const [idLookupHint, setIdLookupHint] = useState('');
  const [copiedMissed, setCopiedMissed] = useState(false);
  const [shopSync, setShopSync] = useState<JoomShopSyncResult | null>(null);
  const [joomStatusSummary, setJoomStatusSummary] = useState<JoomShopStatusSummary | null>(null);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageSize, setPageSize] = useState(readStoredPageSize);
  const [operationBusy, setOperationBusy] = useState(false);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string }>>([]);
  /** 完整预设（含默认值），分拣时据此核对和推荐。 */
  const [presetTemplates, setPresetTemplates] = useState<PresetTemplate[]>([]);
  const [sorterSession, setSorterSession] = useState<{ products: ProductSortCandidate[]; scope: string; excluded: Set<string>; batchId?: string } | null>(null);
  const [batchLoadError, setBatchLoadError] = useState<{ id: string; scope: string; message: string } | null>(null);
  const [sorterLoading, setSorterLoading] = useState(false);
  const [sorterReady, setSorterReady] = useState(false);
  const requestedSorter = useRef(new URLSearchParams(window.location.search).get('sort') === '1');
  const mounted = useRef(false);
  const [presetId, setPresetId] = useState('');
  const [defaultTemplateId, setDefaultTemplateId] = useState('');
  const [quickTemplateBusy, setQuickTemplateBusy] = useState(false);
  const [quickTemplateFeedback, setQuickTemplateFeedback] = useState('');
  const [quickTemplateDoneIds, setQuickTemplateDoneIds] = useState<Set<string>>(new Set());
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMaterial, setAiMaterial] = useState<AiTitleMaterial>('polyester');
  const [aiPreview, setAiPreview] = useState(true);
  const [imagePreview, setImagePreview] = useState<{ src: string; x: number; y: number } | null>(null);
  const autoSyncTried = useRef(false);
  const pendingUrlSelect = useRef(false);
  const quickTemplateTimer = useRef<number | null>(null);
  const listRequest = useRef<Promise<ProductIndexItem[] | undefined> | null>(null);
  const listRequestNumber = useRef(0);
  const jobsRefreshing = useRef(false);
  const jobItemVersions = useRef<Map<string, string> | null>(null);

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  function load(opts?: { silent?: boolean; preservePage?: boolean; reusePending?: boolean }) {
    if (opts?.reusePending && listRequest.current) return listRequest.current;
    const requestNumber = ++listRequestNumber.current;
    const request = loadList(requestNumber, opts);
    listRequest.current = request;
    void request.finally(() => { if (listRequest.current === request) listRequest.current = null; });
    return request;
  }

  async function loadList(requestNumber: number, opts?: { silent?: boolean; preservePage?: boolean }) {
    if (!opts?.silent) setLoading(true);
    try {
      const list = await api.productIndex();
      if (!mounted.current || requestNumber !== listRequestNumber.current) return;
      setItems(list);
      const currentScope = actionListScopeRef.current;
      setActionLists(pruneProductActionLists(readProductActionLists(currentScope), list.map((p) => p.id), currentScope));
      // 清理已不存在的选中项
      const existingIds = new Set(list.map((p) => p.id));
      setSelected((prev) => new Set([...prev].filter((id) => existingIds.has(id))));
      // 刚编完切回列表时回到第 1 页，避免还停在旧页找不到
      if (opts?.silent && !opts.preservePage && list.some((p) => isRecentlyEdited(p))) setPage(1);
      setError('');
      return list;
    } catch (e) {
      if (mounted.current && requestNumber === listRequestNumber.current) setError((e as Error).message);
    } finally {
      if (mounted.current && requestNumber === listRequestNumber.current) setLoading(false);
    }
  }

  async function refreshList() {
    const list = await load();
    if (list) showFeedback(`数据已刷新，共 ${list.length} 件商品`);
  }

  async function refreshPublishJobs(showBusy = false) {
    if (jobsRefreshing.current) return;
    jobsRefreshing.current = true;
    if (showBusy) setRefreshingJobs(true);
    try {
      // 等初次列表落地后再记录任务版本，避免加载期间完成的商品漏更新。
      if (listRequest.current) await listRequest.current;
      const jobs = await api.listPublishJobs();
      const previous = jobItemVersions.current;
      const versions = new Map<string, string>();
      const changedIds = new Set<string>();
      for (const job of jobs) {
        for (const item of job.items) {
          const key = `${job.id}:${item.productId}`;
          const version = JSON.stringify([item.status, item.joomProductId, item.error]);
          versions.set(key, version);
          // 首次进度由列表加载；后续只更新有变化的商品，避免不断下载全库。
          if (previous && (previous.has(key) ? previous.get(key) !== version : item.status !== 'queued')) changedIds.add(item.productId);
        }
      }
      if (changedIds.size) await load({ silent: true, preservePage: true });
      jobItemVersions.current = versions;
      setPublishJobs(orderPublishJobs(jobs));
      if (showBusy) showFeedback('发布进度已刷新');
    } catch (error) {
      // 自动轮询失败时保留旧版本；手动刷新则明确告诉用户。
      if (showBusy) showFeedback((error as Error).message || '发布进度刷新失败', 'error');
    }
    finally {
      jobsRefreshing.current = false;
      if (showBusy) setRefreshingJobs(false);
    }
  }

  useEffect(() => {
    const parsed = parseProductIds(new URLSearchParams(window.location.search).get('joomIds') ?? '');
    if (parsed.ids.length) {
      setSearchInput(parsed.ids.join(', '));
      setAppliedIds(parsed.ids);
      setLookupTruncated(parsed.truncated);
      pendingUrlSelect.current = true;
      replaceListSearch({ joomIds: parsed.ids });
    }
    mounted.current = true;
    const initialIndex = load({ reusePending: true });
    const initialJobs = refreshPublishJobs();
    api.joomShopStatusSummary().then(setJoomStatusSummary).catch(() => {});
    const onVisible = () => {
      if (document.visibilityState === 'visible') load({ silent: true, preservePage: true, reusePending: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    const templatesRequest = api
      .getSettings()
      .then((config) => {
        const nextTemplates = config.templates.map((t) => ({ id: t.id, name: t.name }));
        setTemplates(nextTemplates);
        setPresetTemplates(config.templates);
        setDefaultTemplateId(config.activeId);
        setPresetId((current) => current || config.activeId || nextTemplates[0]?.id || '');
      })
      .catch((e) => setError((e as Error).message));
    api
      .getAiConfig()
      .then((c) => {
        setAiMaterial(c.material);
        setAiPreview(c.preview);
      })
      .catch(() => {});
    const bindingsRequest = api.getGroupTemplateBindings().then(setGroupBindings).catch((e) => setError((e as Error).message));
    void Promise.all([templatesRequest, bindingsRequest, initialIndex, initialJobs]).then(() => {
      if (mounted.current) setSorterReady(true);
    });
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      if (quickTemplateTimer.current) window.clearTimeout(quickTemplateTimer.current);
    };
  }, []);

  useEffect(() => {
    const onListsChanged = (event: Event) => {
      const detail = (event as CustomEvent<ProductActionListsChangedDetail>).detail;
      if (!detail || detail.scope === actionListScope) setActionLists(detail?.lists ?? readProductActionLists(actionListScope));
    };
    window.addEventListener(PRODUCT_ACTION_LISTS_CHANGED, onListsChanged);
    return () => window.removeEventListener(PRODUCT_ACTION_LISTS_CHANGED, onListsChanged);
  }, [actionListScope]);

  useEffect(() => {
    setActionLists(readProductActionLists(actionListScope));
  }, [actionListScope]);

  useEffect(() => {
    setSelected(new Set());
    setBatchPanel(null);
    setActionListNotice('');
    setPage(1);
  }, [mode, actionListScope]);

  const publishStatusById = useMemo(() => {
    const statuses = new Map<string, 'queued' | 'running'>();
    for (const job of publishJobs) {
      for (const item of job.items) {
        if (item.status === 'queued' || item.status === 'running') statuses.set(item.productId, item.status);
      }
    }
    return statuses;
  }, [publishJobs]);
  const activePublishIds = useMemo(() => new Set(publishStatusById.keys()), [publishStatusById]);
  const shopJobs = useMemo(() => publishJobs.filter((job) => job.shopId === actionListScope), [publishJobs, actionListScope]);
  const activePublishJobs = useMemo(() => shopJobs.filter(hasActiveItems), [shopJobs]);
  const activePublishItems = useMemo(() => activePublishJobs.flatMap((job) => job.items), [activePublishJobs]);
  const shownPublishJob = activePublishJobs[0] ?? shopJobs[0];
  const pendingReviews = shopJobs.flatMap((job) => job.items.filter((item) => item.status === 'needs_review').map((item) => ({ job, item })));
  const hasActivePublishJobs = activePublishJobs.length > 0;
  const displayedPublishItems = hasActivePublishJobs ? activePublishItems : (shownPublishJob?.items ?? []);
  const displayedPublishCompleted = displayedPublishItems.filter((item) => item.status === 'succeeded' || item.status === 'failed').length;
  const displayedPublishQueued = displayedPublishItems.filter((item) => item.status === 'queued').length;
  const displayedPublishSucceeded = displayedPublishItems.filter((item) => item.status === 'succeeded').length;
  const displayedPublishFailed = displayedPublishItems.filter((item) => item.status === 'failed').length;
  const pollingNeeded = activePublishIds.size > 0;
  useEffect(() => {
    if (!pollingNeeded) return;
    let stopped = false;
    let timer: number;
    const poll = async () => {
      if (document.visibilityState === 'visible') await refreshPublishJobs();
      if (!stopped) timer = window.setTimeout(poll, 2500);
    };
    timer = window.setTimeout(poll, 2500);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [pollingNeeded]);

  useEffect(() => {
    if (autoSyncTried.current || loading || !joomStatusSummary) return;
    const connectedShops = joom?.shops?.filter((shop) => shop.connected) ?? [];
    if (!connectedShops.length && !joom?.connected) return;
    const shopsToCheck = connectedShops.length ? connectedShops : [{ id: joom?.shopId ?? 'default', name: joom?.shopName ?? 'Joom', connected: true }];
    const stale = shopsToCheck.some((shop) => {
      const snapshot = joomStatusSummary.shops.find((entry) => entry.shopId === shop.id);
      return !snapshot?.lastSyncedAt || Date.now() - Date.parse(snapshot.lastSyncedAt) > 15 * 60 * 1000;
    });
    if (!stale) return;
    autoSyncTried.current = true;
    void syncShop(false);
  }, [joom?.connected, joom?.shops, joomStatusSummary, loading]);

  const titleOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of items) m.set(p.id, p.edited?.title ?? p.collected.title);
    return (id: string) => m.get(id) ?? id;
  }, [items]);

  const idLookupActive = Boolean(appliedIds?.length);
  const idLookup = useMemo(
    () => (appliedIds?.length ? lookupProductsByIds(items, appliedIds) : null),
    [items, appliedIds],
  );
  const lookupByProduct = useMemo(() => {
    const map = new Map<string, IdLookupHit>();
    if (!idLookup) return map;
    for (const hit of idLookup.matched) map.set(hit.product.id, hit);
    return map;
  }, [idLookup]);

  useEffect(() => {
    if (!pendingUrlSelect.current || !appliedIds?.length || loading) return;
    pendingUrlSelect.current = false;
    setSelected(new Set(lookupProductsByIds(items, appliedIds).matched.map((hit) => hit.product.id)));
  }, [appliedIds, items, loading]);

  /** ID 检索时按粘贴顺序展示；否则未发布优先，同组内刚编辑的排前面。 */
  const filteredItems = useMemo(() => {
    if (idLookup) return idLookup.matched.map((hit) => hit.product);
    const filtered = items.filter((p) => {
      if (publishFilter === 'published') return p.status === 'published';
      if (publishFilter === 'discarded') return p.status === 'discarded';
      if (publishFilter === 'unpublished') return isUnpublished(p.status);
      if (publishFilter === 'nonEnglish') return Boolean(p.languageRisk);
      if (publishFilter === 'failed') return p.status === 'failed';
      if (publishFilter === 'recent') return isRecentlyEdited(p);
      return true;
    }).filter((p) => {
      if (listingFilter === 'all') return true;
      if (listingFilter === 'unsynced') {
        return !p.hasShopListings
          && Boolean(p.joomProductId || p.status === 'published');
      }
      return p.listingBuckets.includes(listingFilter);
    }).filter((p) => matchesQuality(p, qualityFilter)).filter((p) => matchesReviewReason(p, reasonFilter)).filter((p) => matchesSearch(p, searchQ));
    return filtered.sort(compareProductQueue);
  }, [items, publishFilter, listingFilter, qualityFilter, reasonFilter, searchQ, idLookup]);

  const visibleItems = useMemo(() => {
    const grouped = idLookupActive ? filteredItems : filteredItems.filter((p) => matchesGroupFilters(p, groupFilters));
    if (mode === 'browse') {
      const assigned = new Set([...actionLists.publish, ...actionLists.remove]);
      return grouped.filter((p) => !assigned.has(p.id) && !activePublishIds.has(p.id) && p.status !== 'publishing');
    }
    const queued = new Set(mode === 'publish' ? actionLists.publish : actionLists.remove);
    return grouped.filter((p) => queued.has(p.id));
  }, [filteredItems, groupFilters, idLookupActive, mode, actionLists, activePublishIds]);

  function changeGroupFilters(filters: GroupFilters) {
    if (idLookupActive) return;
    setGroupFilters(filters);
    setSelected(new Set());
    setPage(1);
    replaceListSearch({ grouping: filters });
  }

  async function bindGroupTemplate(binding: Omit<GroupTemplateBinding, 'templateId'> & { templateId: string | null }) {
    setOperationBusy(true);
    try {
      setGroupBindings(await api.saveGroupTemplateBinding(binding));
      showQuickTemplateFeedback(binding.templateId ? '已保存此组常用预设，下次可直接套用' : '已取消此组常用预设', []);
      setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setOperationBusy(false); }
  }

  const publishedCount = useMemo(() => items.filter((p) => p.status === 'published').length, [items]);
  const discardedCount = useMemo(() => items.filter((p) => p.status === 'discarded').length, [items]);
  const unpublishedCount = items.length - publishedCount - discardedCount;
  const nonEnglishCount = useMemo(() => items.filter((p) => p.languageRisk).length, [items]);
  const failedCount = useMemo(() => items.filter((p) => p.status === 'failed').length, [items]);
  const templateNameById = useMemo(() => new Map(templates.map((template) => [template.id, template.name])), [templates]);
  // 发布中、已在发布清单或删除清单里的商品，不再出现在分拣队列里。
  const sorterExcludedIds = useMemo(
    () => new Set([...activePublishIds, ...actionLists.publish, ...actionLists.remove]),
    [activePublishIds, actionLists],
  );
  const sortableCount = useMemo(() => items.filter((p) => needsTemplateDecision(p, sorterExcludedIds)).length, [items, sorterExcludedIds]);

  async function openSorter(batchId?: string) {
    if (sorterLoading) return;
    if (!joom) {
      showFeedback('尚未获取当前店铺信息，请刷新后再分拣', 'error');
      return;
    }
    const scope = actionListScope;
    const lists = readProductActionLists(scope);
    const excluded = new Set([...activePublishIds, ...lists.publish, ...lists.remove]);
    if (!presetTemplates.length) {
      showFeedback('请先配置分拣模板');
      return;
    }
    setBatchLoadError(null);
    setSorterLoading(true);
    try {
      const sortableIds = batchId
        ? (await api.collectBatchProducts(batchId)).productIds.filter((id) => !excluded.has(id))
        : items.filter((p) => needsTemplateDecision(p, excluded)).map((p) => p.id);
      const records: ProductSortCandidate[] = [];
      for (let start = 0; start < sortableIds.length; start += 100) {
        if (!mounted.current) return;
        records.push(...await api.sortCandidates(sortableIds.slice(start, start + 100)));
      }
      if (!mounted.current) return;
      if (scope !== actionListScopeRef.current) showFeedback('当前店铺已切换，请重新开始分拣');
      else if (records.length) setSorterSession({ products: records, scope, excluded, batchId });
      else {
        saveSorterProgress(scope, batchId, null);
        showFeedback(batchId ? '这批已入库的商品里没有待分拣商品' : '没有待分拣的商品');
      }
    } catch (error) {
      if (mounted.current && scope === actionListScopeRef.current) {
        const message = `分拣队列加载失败：${(error as Error).message}`;
        if (batchId) setBatchLoadError({ id: batchId, scope, message });
        else showFeedback(message, 'error');
      }
    } finally {
      if (mounted.current) setSorterLoading(false);
    }
  }

  useEffect(() => {
    if (!requestedSorter.current || !sorterReady || !joom || loading || mode !== 'browse') return;
    requestedSorter.current = false;
    const url = new URL(window.location.href);
    const batchId = url.searchParams.get('batch') ?? lastSorterBatch(actionListScope);
    url.searchParams.delete('sort');
    url.searchParams.delete('batch');
    window.history.replaceState(window.history.state, '', url);
    if (batchId === '') showFeedback('采集批次链接缺少批次编号', 'error');
    else void openSorter(batchId);
  }, [sorterReady, joom, loading, mode]);
  const selectedTemplate = templates.find((template) => template.id === presetId) ?? templates[0];
  const recentCount = useMemo(() => items.filter((p) => isRecentlyEdited(p)).length, [items]);
  const qualityCounts = useMemo(() => {
    const counts: Record<string, number> = { excellent: 0, good: 0, attention: 0, risk: 0, weak: 0 };
    for (const p of items) {
      const grade = p.qualityGrade;
      if (grade) counts[grade] += 1;
      if (grade === 'attention' || grade === 'risk') counts.weak += 1;
    }
    return counts;
  }, [items]);
  const reviewReasonCounts = useMemo(() => {
    const counts: Partial<Record<JoomReviewReasonKey, number>> = {};
    for (const p of items) {
      for (const key of p.reviewReasons) counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [items]);
  const listingCounts = useMemo(() => {
    const counts: Record<string, number> = {
      ...(joomStatusSummary?.byListing ?? { active: 0, oos: 0, error: 0, optimize: 0, pending: 0, offline: 0, unknown: 0 }),
      unsynced: 0,
    };
    counts.unsynced = items.filter((product) =>
      !product.hasShopListings
      && Boolean(product.joomProductId || product.status === 'published'),
    ).length;
    return counts;
  }, [items, joomStatusSummary]);
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => visibleItems.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [visibleItems, currentPage, pageSize],
  );
  const cardPage = useProductCards(pageItems);
  const selectedPages = useMemo(() => {
    const pages = new Set<number>();
    visibleItems.forEach((p, index) => { if (selected.has(p.id)) pages.add(Math.floor(index / pageSize)); });
    return pages.size;
  }, [visibleItems, selected, pageSize]);
  const noticeJob = shopJobs.find((job) => job.id === publishNotice?.jobId);
  const noticeCompleted = noticeJob?.items.filter((item) => item.status === 'succeeded' || item.status === 'failed').length ?? 0;
  const dockVisible = selected.size > 0 || batchPanel === 'remove-remote' || Boolean(noticeJob);
  const listTopRef = useRef<HTMLDivElement>(null);

  // 按 / 直接聚焦搜索框（输入中、弹窗或分拣打开时不处理）
  const searchShortcutBlocked = Boolean(sorterSession) || aiOpen;
  useEffect(() => {
    if (searchShortcutBlocked) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldFocusSearch(event, event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchShortcutBlocked]);

  function toggleTools() {
    const next = !toolsOpen;
    setToolsOpen(next);
    storeToolsOpen(next);
  }

  /** 底部翻页后回到列表顶部，直接看到新一页的第一行（列表头已在视野里时不滚动）。 */
  function goToPage(target: number, scroll = false) {
    setPage(Math.min(totalPages, Math.max(1, target)));
    if (scroll && listTopRef.current && listTopRef.current.getBoundingClientRect().top < 80) {
      listTopRef.current.scrollIntoView({ block: 'start' });
    }
  }

  function clearSelection() {
    setSelected(new Set());
    setBatchPanel(null);
  }

  function addSelectedToActionList(kind: ProductActionListKind) {
    const ids = [...selected];
    if (!ids.length) return;
    setActionLists(addProductsToActionList(actionLists, kind, ids, actionListScope));
    setSelected(new Set());
    setBatchPanel(null);
    const message = `已将 ${ids.length} 件商品加入${kind === 'publish' ? '发布清单' : '删除清单'}`;
    setActionListNotice(`${message}，并从当前浏览列表移除`);
    showFeedback(message);
  }

  function removeSelectedFromCurrentList() {
    if (mode === 'browse') return;
    const ids = [...selected];
    if (!ids.length) return;
    const kind: ProductActionListKind = mode === 'publish' ? 'publish' : 'remove';
    setActionLists(removeProductsFromActionList(actionLists, kind, ids, actionListScope));
    setSelected(new Set());
    setBatchPanel(null);
    const message = `已从${mode === 'publish' ? '发布清单' : '删除清单'}移出 ${ids.length} 件商品`;
    setActionListNotice(message);
    showFeedback(message);
  }

  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
    setPageInput(String(currentPage));
  }, [page, currentPage]);

  async function remove(id: string) {
    setDeletingId(id);
    try {
      await api.deleteProduct(id);
      setActionLists(removeProductsFromActionList(readProductActionLists(actionListScope), 'remove', [id], actionListScope));
      setError('');
      await load({ silent: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeletingId('');
    }
  }

  async function restore(id: string) {
    if (!await nativePrompt.confirm('确定将这个商品从废弃箱恢复到未发布列表？')) return;
    try {
      await api.restoreProduct(id);
      setError('');
      await load({ silent: true });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const visibleIds = pageItems.map((p) => p.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const matchingIds = visibleItems.map((p) => p.id);
  const allMatchingSelected = matchingIds.length > 0 && matchingIds.every((id) => selected.has(id));
  const toggleAll = () => {
    showFeedback(allSelected ? `已取消选择本页 ${visibleIds.length} 件商品` : `已选择本页 ${visibleIds.length} 件商品`, 'info');
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };
  const toggleAllMatching = () => {
    showFeedback(allMatchingSelected ? `已取消选择全部 ${matchingIds.length} 件商品` : `已选择全部 ${matchingIds.length} 件商品`, 'info');
    setSelected((prev) => {
      const next = new Set(prev);
      if (allMatchingSelected) matchingIds.forEach((id) => next.delete(id));
      else matchingIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const changeFilter = (value: PublishFilter) => {
    if (idLookupActive) return;
    setPublishFilter(value);
    setPage(1);
    setSelected(new Set());
    replaceListSearch({ status: value });
  };

  const changeQualityFilter = (value: QualityFilter) => {
    if (idLookupActive) return;
    setQualityFilter(value);
    setPage(1);
    setSelected(new Set());
    replaceListSearch({ quality: value });
  };

  const changeReasonFilter = (value: ReviewReasonFilter) => {
    if (idLookupActive) return;
    setReasonFilter(value);
    setPage(1);
    setSelected(new Set());
    // 选择审核原因时自动退出店铺状态筛选，避免两个筛选条件叠加后用户误以为没有数据。
    if (value !== 'all') {
      setListingFilter('all');
      setPublishFilter('all');
      replaceListSearch({ reason: value, listing: 'all', status: 'all' });
    } else {
      replaceListSearch({ reason: value });
    }
  };

  const applySearch = (raw: string) => {
    const next = raw.trim().toLowerCase();
    setAppliedIds(null);
    setLookupTruncated(false);
    setIdLookupHint('');
    setSearchQ(next);
    setPage(1);
    setSelected(new Set());
    replaceListSearch({ q: next || null, joomIds: null });
  };

  function applyUnifiedSearch(raw: string) {
    if (!raw.trim()) {
      clearUnifiedSearch();
      return;
    }
    if (mode === 'browse' && looksLikeIdLookup(raw, items)) {
      applyIdLookup(raw);
      return;
    }
    applySearch(raw);
  }

  function clearUnifiedSearch() {
    setSearchInput('');
    setSearchQ('');
    setAppliedIds(null);
    setLookupTruncated(false);
    setIdLookupHint('');
    setCopiedMissed(false);
    setSelected(new Set());
    setPage(1);
    replaceListSearch({ q: null, joomIds: null });
  }

  const clearFilters = () => {
    if (idLookupActive) return;
    setPublishFilter('all');
    setQualityFilter('all');
    setReasonFilter('all');
    setListingFilter('all');
    setSearchInput('');
    setSearchQ('');
    setSelected(new Set());
    setPage(1);
    replaceListSearch({ status: 'all', quality: 'all', reason: 'all', listing: 'all', q: null });
  };

  const changeView = (next: ListView) => {
    setImagePreview(null);
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  };

  const changeListingFilter = (value: ListingFilter) => {
    if (idLookupActive) return;
    const next = listingFilter === value ? 'all' : value;
    setListingFilter(next);
    if (next !== 'all') {
      setPublishFilter('all');
      replaceListSearch({ listing: next, status: 'all' });
    } else {
      replaceListSearch({ listing: next });
    }
    setPage(1);
    setSelected(new Set());
  };

  function applyParsedIds(ids: string[], truncated: boolean) {
    setAppliedIds(ids);
    setLookupTruncated(truncated);
    setIdLookupHint('');
    setSearchQ('');
    setPage(1);
    setSelected(new Set(lookupProductsByIds(items, ids).matched.map((hit) => hit.product.id)));
    replaceListSearch({ joomIds: ids, q: null });
  }

  function applyIdLookup(raw: string) {
    const parsed = parseProductIds(raw);
    if (!parsed.ids.length) {
      setIdLookupHint('没有识别到有效 ID');
      return;
    }
    applyParsedIds(parsed.ids, parsed.truncated);
  }

  function clearIdLookup() {
    setAppliedIds(null);
    setLookupTruncated(false);
    setIdLookupHint('');
    setSearchInput('');
    setCopiedMissed(false);
    setSelected(new Set());
    setPage(1);
    replaceListSearch({ joomIds: null });
  }

  function dropLookupToken(token: string) {
    if (!appliedIds) return;
    const next = appliedIds.filter((id) => id.toLowerCase() !== token.toLowerCase());
    setSearchInput(next.join(', '));
    if (!next.length) {
      clearIdLookup();
      return;
    }
    applyParsedIds(next, false);
  }

  async function copyMissedIds(ids: string[]) {
    try {
      await navigator.clipboard.writeText(ids.join('\n'));
      setCopiedMissed(true);
      setTimeout(() => setCopiedMissed(false), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  function onUnifiedSearchPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData('text');
    if (mode !== 'browse' || !pasted.trim() || !looksLikeIdLookup(pasted, items)) return;
    const el = e.currentTarget;
    const start = el.selectionStart ?? searchInput.length;
    const end = el.selectionEnd ?? searchInput.length;
    const next = `${searchInput.slice(0, start)}${pasted}${searchInput.slice(end)}`;
    if (!looksLikeIdLookup(next, items)) return;
    e.preventDefault();
    setSearchInput(next.replace(/[\r\n]+/g, ', '));
    const parsed = parseProductIds(next);
    if (parsed.ids.length) applyParsedIds(parsed.ids, parsed.truncated);
  }

  const changePageSize = (value: number) => {
    setPageSize(value);
    storePageSize(value);
    setPage(1);
    setPageInput('1');
    setSelected(new Set());
  };

  function jumpToPage(raw: string = pageInput) {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(currentPage));
      return;
    }
    const target = Math.min(totalPages, Math.max(1, parsed));
    setPage(target);
    setPageInput(String(target));
  }

  async function batchDelete() {
    const ids = [...selected];
    if (!ids.length) return;
    if (!await nativePrompt.confirm(`从采集箱删除选中的 ${ids.length} 个商品?仅删除本地记录,不影响已发布到 Joom 的商品。`)) return;
    setBusy(`删除中…(0/${ids.length})`);
    setResult(null);
    let done = 0;
    try {
      for (const id of ids) {
        await api.deleteProduct(id);
        done++;
        setBusy(`删除中…(${done}/${ids.length})`);
      }
      setError('');
      setSelected(new Set());
      setActionLists(removeProductsFromActionList(readProductActionLists(actionListScope), 'remove', ids, actionListScope));
      await load({ silent: true });
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      showFeedback(message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function submitRemoveRemote() {
    const ids = [...selected];
    const extra = removeIncludeMissed && idLookupActive ? (idLookup?.missed ?? []) : [];
    if (!ids.length && !extra.length) return;
    if (!joom?.connected || !joom.shopId) {
      setError('请先在右上角连接 Joom，才能删除线上商品。');
      return;
    }
    const extraHint = extra.length ? `\n同时删除检索未命中的 ${extra.length} 个 Joom ID。` : '';
    const localHint = removeDeleteLocal ? '同时从采集箱删除本地记录' : '在其他店铺还有刊登的商品将保留，其余本地记录移入废弃箱。';
    if (
      !await nativePrompt.confirm(
        `确定从 Joom 店铺「${shopLabel}」删除选中的线上商品及全部变体？删除后无法恢复。${extraHint}\n${localHint}`,
      )
    ) {
      return;
    }
    setBusy(`正在从 Joom 删除…(${ids.length + extra.length} 个)`);
    setResult(null);
    try {
      const items = await api.batchRemoveRemote({
        shopId: joom.shopId,
        ids,
        remoteIds: extra.length ? extra : undefined,
        reason: removeReason,
        deleteLocal: removeDeleteLocal,
      });
      setResult({ kind: 'remove-remote', items });
      const removedIds = items.filter((item) => item.ok).map((item) => item.id);
      if (removedIds.length) setActionLists(removeProductsFromActionList(readProductActionLists(actionListScope), 'remove', removedIds, actionListScope));
      setError('');
      setSelected(new Set());
      setBatchPanel(null);
      await load({ silent: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function batchPublish() {
    const ids = [...selected];
    if (!ids.length || !joom?.shopId) return;
    if (!await nativePrompt.confirm(`确定将这 ${ids.length} 件商品提交到 Joom 店铺「${shopLabel}」？新商品会进入审核，已刊登的商品会更新。`)) return;
    setBusy('提交发布任务…');
    setResult(null);
    try {
      const job = await api.enqueuePublish(ids, joom.shopId);
      setPublishJobs((current) => orderPublishJobs([job, ...current]));
      setPublishNotice({ jobId: job.id, count: ids.length });
      removeProductsFromActionList(readProductActionLists(job.shopId), 'publish', ids, job.shopId);
      setBatchPanel(null);
      setSelected(new Set());
      setError('');
      showFeedback(job.aheadCount > 0
        ? `已追加到发布队列末尾，前面还有 ${job.aheadCount} 件，完成后会自动执行`
        : `已加入发布队列，${ids.length} 件商品将按顺序发布`);
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      showFeedback(message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function publishOne(id: string) {
    if (!joom?.shopId || !await nativePrompt.confirm(`确认将「${titleOf(id)}」提交到 Joom 店铺「${shopLabel}」？`)) return;
    setSubmittingId(id);
    try {
      const job = await api.enqueuePublish([id], joom.shopId);
      setPublishJobs((current) => orderPublishJobs([job, ...current]));
      removeProductsFromActionList(readProductActionLists(job.shopId), 'publish', [id], job.shopId);
      setError('');
      showFeedback(job.aheadCount > 0
        ? `已追加到队列末尾，前面还有 ${job.aheadCount} 件`
        : '已加入后台发布队列');
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      showFeedback(message, 'error');
    } finally {
      setSubmittingId('');
    }
  }

  async function reviewPublish(job: PublishJob, id: string, action: PublishReviewAction) {
    if (action === 'release' && !await nativePrompt.confirm(`已在「${shopLabel}」人工核对该商品？结束本次任务后可重新提交。`)) return;
    if (action === 'confirm-update' && !await nativePrompt.confirm(`已在「${shopLabel}」确认本次修改的字段全部生效？将把任务标记为成功。`)) return;
    setReviewingId(id);
    setReviewError(null);
    try {
      const result = await api.reconcilePublish(job.id, id, job.shopId, action);
      setPublishJobs((current) => orderPublishJobs([result.job, ...current.filter((other) => other.id !== job.id)]));
      const outcome = result.job.items.find((item) => item.productId === id);
      if (outcome?.status === 'failed' && items.some((p) => p.id === id && p.status !== 'discarded')) {
        addProductsToActionList(readProductActionLists(job.shopId), 'publish', [id], job.shopId);
      }
      await load({ silent: true, preservePage: true });
      showFeedback(result.message);
    } catch (error) {
      setReviewError({ id, message: (error as Error).message });
    } finally { setReviewingId(''); }
  }

  async function pausePublishJob(jobId: string) {
    setPausingJobId(jobId);
    try {
      const job = await api.pausePublishJob(jobId);
      setPublishJobs((current) => orderPublishJobs([job, ...current.filter((item) => item.id !== job.id)]));
      const pausedIds = job.items.filter((item) => item.status === 'paused').map((item) => item.productId);
      if (pausedIds.length) {
        addProductsToActionList(readProductActionLists(job.shopId), 'publish', pausedIds, job.shopId);
        setActionListNotice(`已暂停发布，${pausedIds.length} 件尚未开始的商品已放回发布清单`);
        showFeedback(`已暂停任务，${pausedIds.length} 件商品已放回发布清单`, 'info');
      }
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPausingJobId('');
    }
  }

  async function pauseAllPublishJobs() {
    if (!activePublishJobs.length) return;
    setPausingJobId('all');
    try {
      const pausedJobs: PublishJob[] = [];
      for (const job of activePublishJobs) pausedJobs.push(await api.pausePublishJob(job.id));
      const pausedIds = pausedJobs.flatMap((job) => job.items.filter((item) => item.status === 'paused').map((item) => item.productId));
      setPublishJobs((current) => orderPublishJobs([
        ...pausedJobs,
        ...current.filter((item) => !pausedJobs.some((paused) => paused.id === item.id)),
      ]));
      if (pausedIds.length) {
        addProductsToActionList(readProductActionLists(actionListScope), 'publish', pausedIds, actionListScope);
        setActionListNotice(`已暂停全部发布任务，${pausedIds.length} 件尚未开始的商品已放回发布清单`);
      }
      setError('');
      showFeedback(`已暂停全部任务，${pausedIds.length} 件商品已放回发布清单`, 'info');
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      showFeedback(message, 'error');
    } finally {
      setPausingJobId('');
    }
  }

  function returnPublishJobToList(job: PublishJob) {
    const ids = job.items
      .filter((item) => item.status === 'paused' || item.status === 'failed')
      .map((item) => item.productId);
    if (!ids.length) return;
    setActionLists(addProductsToActionList(readProductActionLists(actionListScope), 'publish', ids, actionListScope));
    setActionListNotice(`已将 ${ids.length} 件暂停或失败的商品放回发布清单`);
    showFeedback(`已放回发布清单：${ids.length} 件商品`);
  }

  async function batchSync() {
    const ids = [...selected];
    if (!ids.length) return;
    setBusy(`同步 Joom 状态中…`);
    try {
      await api.batchSync(ids);
      setSelected(new Set());
      setJoomStatusSummary(await api.joomShopStatusSummary());
      await load({ silent: true });
      setError('');
      showFeedback(`已同步 ${ids.length} 件商品的 Joom 状态`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function syncShop(notifyOnSuccess = true) {
    const hasConnectedShop = joom?.shops?.some((shop) => shop.connected) ?? joom?.connected ?? false;
    if (!hasConnectedShop) {
      setError('请先连接至少一个 Joom 店铺，才能同步店铺状态。');
      return;
    }
    setBusy('正在同步所有已连接的 Joom 店铺…这不会改本地草稿。');
    setShopSync(null);
    try {
      const summary = await api.syncShop();
      setShopSync(summary);
      setJoomStatusSummary(summary.overview);
      await load({ silent: true });
      setError('');
      if (notifyOnSuccess || summary.failed) {
        showFeedback(`店铺状态同步完成：匹配 ${summary.ok} 个商品${summary.failed ? `，失败 ${summary.failed} 个` : ''}`, summary.failed ? 'info' : 'success');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function syncOne(id: string) {
    if (!joom?.connected) {
      setError('请先连接 Joom，才能获取审核原因。');
      return;
    }
    setBusy('正在获取商品审核原因…');
    try {
      await api.syncProduct(id);
      setJoomStatusSummary(await api.joomShopStatusSummary());
      await load({ silent: true });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function showQuickTemplateFeedback(message: string, ids: string[]) {
    setQuickTemplateFeedback(message);
    setQuickTemplateDoneIds(new Set(ids));
    if (quickTemplateTimer.current) window.clearTimeout(quickTemplateTimer.current);
    quickTemplateTimer.current = window.setTimeout(() => {
      setQuickTemplateFeedback('');
      setQuickTemplateDoneIds(new Set());
    }, 4000);
  }

  async function applyQuickTemplate(ids: string[], templateId: string) {
    const template = templates.find((item) => item.id === templateId);
    if (!ids.length || !template || quickTemplateBusy || operationBusy) return;
    setPresetId(templateId);
    setQuickTemplateBusy(true);
    setOperationBusy(true);
    setBusy('正在套用预设…');
    setResult(null);
    try {
      const results = await api.batchOperate(ids, { type: 'template', templateId }, false);
      const succeeded = results.filter((item) => item.ok).map((item) => item.id);
      const failed = results.filter((item) => !item.ok);
      if (succeeded.length) {
        showQuickTemplateFeedback(
          succeeded.length === 1
            ? `已套用「${template.name}」`
            : `已为 ${succeeded.length} 件商品套用「${template.name}」`,
          succeeded,
        );
        // 套用后选择会被清掉，底部操作条随之收起，用提示告诉结果；在打开的模板面板里点卡片单件套用时，卡片自己会显示「已更换」。
        if (ids.length > 1 || !toolsOpen) showFeedback(`已为 ${succeeded.length} 件商品套用「${template.name}」${failed.length ? `，${failed.length} 件失败` : ''}`, failed.length ? 'info' : 'success');
      }
      if (failed.length) setError(failed.map((item) => item.error || `${item.id} 套用失败`).join('\n'));
      else setError('');
      setSelected((previous) => new Set([...previous].filter((id) => !succeeded.includes(id))));
      const list = await load({ silent: true });
      if (failed.length) setError(failed.map((item) => item.error || `${item.id} 套用失败`).join('\n'));
      // 待确认视图处理完整组后，直接进入下一组；部分失败留在当前组。
      if (list && !failed.length && groupFilters.template === 'pending' && groupFilters.group !== 'all') {
        const latest = new Map(list.map((p) => [p.id, p]));
        const remaining = filteredItems.map((p) => latest.get(p.id)).filter((p): p is ProductIndexItem => Boolean(p && !p.templateConfirmed && p.status !== 'discarded' && p.status !== 'publishing' && !activePublishIds.has(p.id)));
        if (!remaining.some((p) => matchesGroupFilters(p, groupFilters))) {
          if (remaining.some((p) => p.grouping.groupId === groupFilters.group)) {
            changeGroupFilters({ ...groupFilters, material: 'all' });
          } else {
            const next = PRODUCT_GROUPS.find((g) => remaining.some((p) => p.grouping.groupId === g.id));
            if (next) changeGroupFilters({ group: next.id, material: 'all', template: 'pending' });
          }
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setQuickTemplateBusy(false);
      setOperationBusy(false);
      setBusy('');
    }
  }

  function chooseQuickTemplate(templateId: string) {
    setPresetId(templateId);
    if (selected.size > 0) void applyQuickTemplate([...selected], templateId);
  }

  function persistAiPrefs(next: { material?: AiTitleMaterial; preview?: boolean }) {
    const material = next.material ?? aiMaterial;
    const preview = next.preview ?? aiPreview;
    setAiMaterial(material);
    setAiPreview(preview);
    api.saveAiConfig({ material, preview }).catch(() => {});
  }

  async function startAiTitles() {
    const ids = [...selected];
    if (!ids.length || operationBusy) return;
    persistAiPrefs({});
    if (aiPreview) {
      setAiOpen(true);
      return;
    }
    const name = aiMaterial === 'cotton' ? '棉' : '聚酯纤维';
    if (!await nativePrompt.confirm(`将用「${name}」提示词直接改写 ${ids.length} 个标题，不再逐条预览。继续？`)) return;
    setOperationBusy(true);
    setBusy(`AI 改标题中…(0/${ids.length})`);
    setResult(null);
    try {
      const generated = await api.batchAiTitles({ ids, material: aiMaterial, includeTags: true });
      const ok = generated.filter((item) => item.ok && item.title?.trim());
      if (!ok.length) {
        setResult({
          kind: 'ai-title',
          items: generated.map((item) => ({ id: item.id, ok: item.ok, error: item.error || '未生成标题' })),
        });
        setError('这次没有生成成功的标题，请检查 DeepSeek 配置或换几个商品再试。');
        return;
      }
      const syncRemote = await nativePrompt.confirm(`已生成 ${ok.length}/${ids.length} 条。是否同时把已发布商品提交到 Joom 店铺「${shopLabel}」？未发布商品只保存本地草稿。`);
      const results = await api.batchOperate(
        ok.map((item) => item.id),
        {
          type: 'title',
          items: ok.map((item) => ({ id: item.id, title: item.title!.trim(), tags: item.tags?.length ? item.tags : undefined })),
        },
        syncRemote,
        joom?.shopId,
      );
      const failedGen = generated.filter((item) => !item.ok).map((item) => ({ id: item.id, ok: false, error: item.error }));
      setResult({ kind: 'ai-title', items: [...results, ...failedGen] });
      setSelected(new Set());
      await load({ silent: true });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOperationBusy(false);
      setBusy('');
    }
  }

  async function applyAiTitles(items: Array<{ id: string; title: string; tags?: string[] }>, syncRemote: boolean) {
    const ids = items.map((item) => item.id);
    if (!ids.length || operationBusy) return;
    setOperationBusy(true);
    setBusy(`写入 AI 标题中…(${ids.length} 个)`);
    setResult(null);
    try {
      const results = await api.batchOperate(ids, { type: 'title', items }, syncRemote, joom?.shopId);
      setResult({ kind: 'ai-title', items: results });
      setSelected(new Set());
      setAiOpen(false);
      await load({ silent: true });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOperationBusy(false);
      setBusy('');
    }
  }

  async function batchNormalizeColors() {
    const ids = [...selected];
    if (!ids.length || operationBusy) return;
    if (!await nativePrompt.confirm(`将选中的 ${ids.length} 个商品的变体颜色映射为 Joom 英文色名（如 черный → Black）。不会改变体 SKU。`)) return;
    const syncRemote = await nativePrompt.confirm(`是否同时把已发布商品的修改提交到 Joom 店铺「${shopLabel}」？未发布商品只保存本地草稿。`);
    setOperationBusy(true);
    setBusy(`规范化颜色中…(${ids.length} 个)`);
    setResult(null);
    try {
      const items = await api.batchOperate(ids, { type: 'normalizeColors' }, syncRemote, joom?.shopId);
      setResult({ kind: 'operation', items });
      setSelected(new Set());
      await load({ silent: true });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOperationBusy(false);
      setBusy('');
    }
  }

  async function batchDiscard() {
    const ids = [...selected];
    if (!ids.length) return;
    if (!await nativePrompt.confirm(`将选中的 ${ids.length} 个商品移入废弃箱？只改本地列表，不影响已发布到 Joom 的商品，之后可恢复。`)) return;
    setBusy(`移入废弃箱…(0/${ids.length})`);
    setResult(null);
    let done = 0;
    try {
      for (const id of ids) {
        await api.discardProduct(id);
        done++;
        setBusy(`移入废弃箱…(${done}/${ids.length})`);
      }
      setError('');
      setSelected(new Set());
      await load({ silent: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function runBatchOperation(operation: BatchOperation, syncRemote: boolean) {
    const ids = [...selected];
    if (!ids.length || operationBusy) return;
    setOperationBusy(true);
    setBusy('批量更新本地草稿…');
    setResult(null);
    try {
      const items = await api.batchOperate(ids, operation, syncRemote, joom?.shopId);
      setResult({ kind: 'operation', items });
      setSelected(new Set());
      setBatchPanel(null);
      await load({ silent: true });
      setError('');
      const succeeded = items.filter((item) => item.ok).length;
      showFeedback(`批量操作完成：成功 ${succeeded}/${items.length}`, succeeded === items.length ? 'success' : 'info');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOperationBusy(false);
      setBusy('');
    }
  }

  async function submitPrice() {
    const value = Number(priceValue);
    if (!Number.isFinite(value) || value <= 0) {
      setError('请输入大于 0 的价格或倍率');
      return;
    }
    await runBatchOperation({ type: 'price', mode: priceMode, value }, syncRemoteOp);
  }

  async function submitInventory() {
    const value = Number(inventoryValue);
    if (!Number.isInteger(value) || value < 0) {
      setError('库存须为大于等于 0 的整数');
      return;
    }
    await runBatchOperation({ type: 'inventory', value }, syncRemoteOp);
  }

  const okCount = result ? result.items.filter((i) => i.ok).length : 0;
  const matchedCount = idLookup?.matched.length ?? 0;
  const missedIds = idLookup?.missed ?? [];
  const listTotal = mode === 'publish' ? actionLists.publish.length : mode === 'remove' ? actionLists.remove.length : visibleItems.length;
  const canSyncShops = joom?.shops?.some((shop) => shop.connected) ?? joom?.connected ?? false;
  const syncingShops = busy.startsWith('正在同步所有');
  /** 只有打开「分组与模板」时，卡片上的模板按钮才能直接套用。 */
  const quickApply = mode === 'browse' && toolsOpen && templates.length > 0;
  const activeGroupFilters = groupFilterCount(groupFilters);
  const filterChips = idLookupActive ? [] : activeFilterChips({
    search: searchQ,
    publish: publishFilter,
    listing: listingFilter,
    quality: qualityFilter,
    reason: reasonFilter,
    grouping: groupFilters,
  });
  const lockedTitle = '请先退出 ID 检索';

  function removeFilterChip(key: FilterChipKey) {
    if (key === 'search') clearUnifiedSearch();
    else if (key === 'status') changeFilter('all');
    else if (key === 'listing') changeListingFilter('all');
    else if (key === 'quality') changeQualityFilter('all');
    else if (key === 'reason') changeReasonFilter('all');
    else if (key === 'group') changeGroupFilters({ ...groupFilters, group: 'all' });
    else if (key === 'material') changeGroupFilters({ ...groupFilters, material: 'all' });
    else changeGroupFilters({ ...groupFilters, template: 'all' });
  }

  function clearAllFilters() {
    clearFilters();
    if (activeGroupFilters) changeGroupFilters(EMPTY_GROUP_FILTERS);
  }

  function togglePanel(panel: 'template' | 'price' | 'inventory' | 'remove-remote') {
    setBatchPanel((current) => (current === panel ? null : panel));
  }

  const templateNameOf = (p: ProductListCard) => templateNameById.get(p.templateId ?? defaultTemplateId) ?? '未指定';
  const statusOf = (p: ProductListCard) => {
    const running = publishStatusById.get(p.id);
    return {
      label: running === 'queued' ? '排队中' : running === 'running' ? '发布中' : STATUS_LABEL[p.status] ?? p.status,
      tone: running ? 'info' : STATUS_TONE[p.status] ?? 'muted',
    };
  };
  const quickApplyDisabled = (p: ProductListCard) =>
    !selectedTemplate || quickTemplateBusy || operationBusy || p.status === 'discarded' || activePublishIds.has(p.id);
  const quickApplyTitle = (p: ProductListCard) =>
    `当前模板：${templateNameOf(p)}；${p.status === 'discarded' ? '废弃箱商品不能套用模板' : `点击套用「${selectedTemplate?.name ?? '已选快捷模板'}」`}`;
  const quickApplyAction = (p: ProductListCard) => {
    if (quickTemplateDoneIds.has(p.id)) return '✓ 已更换';
    if (quickTemplateBusy) return '应用中…';
    if ((p.templateId ?? defaultTemplateId) === selectedTemplate?.id) return '重新套用';
    return `换成 ${selectedTemplate?.name ?? '已选模板'}`;
  };

  const empty: { icon: IconName; title: string; hint?: string } = items.length === 0
    ? { icon: 'package', title: '还没有采集的商品', hint: '用浏览器插件在 AliExpress / Allegro / ASOS / Joom 等来源页点采集，商品会出现在这里。' }
    : mode === 'publish' && actionLists.publish.length === 0
      ? { icon: 'upload', title: '发布清单还是空的', hint: '到「商品浏览」勾选商品，点「加入发布清单」。' }
      : mode === 'remove' && actionLists.remove.length === 0
        ? { icon: 'trash', title: '删除清单还是空的', hint: '到「商品浏览」勾选不再需要的商品，点「加入删除清单」。' }
        : idLookupActive
          ? { icon: 'search', title: '采集箱中没有这些 ID', hint: '可能未采集、已删除，或非本工具发布。' }
          : reasonFilter !== 'all'
            ? { icon: 'filter', title: `没有匹配「${JOOM_REVIEW_REASON_META[reasonFilter].label}」的商品` }
            : searchQ
              ? { icon: 'search', title: `没有匹配「${searchInput.trim() || searchQ}」的商品` }
              : { icon: 'filter', title: '当前筛选条件下没有商品' };

  const jobProgress = displayedPublishItems.length ? Math.round((displayedPublishCompleted / displayedPublishItems.length) * 100) : 0;
  const noticeProgress = publishNotice?.count ? Math.round((noticeCompleted / publishNotice.count) * 100) : 0;

  return (
    <div className={`plx-page plx-mode-${mode}`}>
      {mode !== 'browse' && (
        <section className="plx-intro" data-tone={mode === 'remove' ? 'danger' : 'default'}>
          <span className="plx-intro-icon" aria-hidden="true"><PlannerIcon name={mode === 'publish' ? 'upload' : 'trash'} size={18} /></span>
          <div className="plx-intro-copy">
            <strong>{mode === 'publish' ? '发布前检查区' : '删除前复核区'}</strong>
            <span>
              {mode === 'publish'
                ? `清单中有 ${formatCount(actionLists.publish.length)} 件商品，确认内容后再提交发布。`
                : `清单中有 ${formatCount(actionLists.remove.length)} 件商品，加入清单不会立即删除。`}
            </span>
          </div>
          <Link className="plx-btn" to="/joom">继续浏览商品</Link>
        </section>
      )}

      {actionListNotice && (
        <div className="plx-notice" data-tone="success" role="status">
          <span>{actionListNotice}</span>
          <button type="button" className="plx-notice-close" aria-label="关闭提示" onClick={() => setActionListNotice('')}><PlannerIcon name="close" size={13} /></button>
        </div>
      )}

      {mode === 'browse' && batchLoadError?.scope === actionListScope && (
        <div className="plx-notice" data-tone="error" role="alert">
          <span>{batchLoadError.message}</span>
          <span className="plx-notice-actions">
            <button type="button" className="ghost" onClick={() => void openSorter(batchLoadError.id)}>重试本批</button>
            <button type="button" className="ghost" onClick={() => {
              leaveSorterBatch(actionListScope, batchLoadError.id);
              setBatchLoadError(null);
            }}>返回商品列表</button>
          </span>
        </div>
      )}

      {mode === 'browse' && sortableCount > 0 && presetTemplates.length > 0 && (
        <section className="plx-sorter" aria-label="分拣模板">
          <span className="plx-sorter-icon" aria-hidden="true"><PlannerIcon name="collection" size={18} /></span>
          <div className="plx-sorter-copy">
            <strong>{formatCount(sortableCount)} 件商品还没确认模板</strong>
            <span>
              一次看一件大图：<kbd>Enter</kbd> 确认模板并进发布清单 · <kbd>X</kbd> 进删除清单 · <kbd>1–9</kbd> 换模板 · <kbd>Z</kbd> 撤销
            </span>
          </div>
          <button type="button" onClick={() => void openSorter()} disabled={loading || operationBusy || sorterLoading || !sorterReady}>
            {sorterLoading ? '正在加载分拣队列…' : '开始分拣'}
          </button>
        </section>
      )}

      {mode === 'browse' && (
        <StatusStrip
          counts={listingCounts}
          active={listingFilter}
          locked={idLookupActive}
          summary={joomStatusSummary}
          lastSync={shopSync}
          syncing={syncingShops}
          syncDisabled={!!busy || !canSyncShops}
          onPick={changeListingFilter}
          onSync={() => void syncShop()}
        />
      )}

      <section className="plx-toolbar" aria-label="搜索与筛选">
        <div className="plx-toolbar-row">
          <form
            className={`plx-search${idLookupActive ? ' id-mode' : ''}`}
            role="search"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              applyUnifiedSearch(searchInput);
            }}
          >
            <span className="plx-search-icon" aria-hidden="true"><PlannerIcon name="search" size={15} /></span>
            <input
              ref={searchRef}
              value={searchInput}
              placeholder={mode === 'browse' ? '搜索标题、SKU、来源店，或粘贴 Joom 商品 ID' : '搜索标题、SKU 或来源店'}
              aria-label="搜索商品，或按 Joom 商品 ID 查找"
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (idLookupHint) setIdLookupHint('');
                if (!e.target.value.trim() && (searchQ || idLookupActive)) clearUnifiedSearch();
              }}
              onPaste={onUnifiedSearchPaste}
            />
            {!searchInput && <kbd className="plx-search-key" title="按 / 快速聚焦搜索框">/</kbd>}
            {(idLookupActive || searchQ || searchInput) && (
              <button type="button" className="plx-search-clear" onClick={clearUnifiedSearch} disabled={!!busy} aria-label="清除搜索" title="清除搜索">
                <PlannerIcon name="close" size={14} />
              </button>
            )}
            <button type="submit" className="plx-search-submit" disabled={!!busy}>搜索</button>
          </form>

          <div className="plx-filters">
            <select
              className={`plx-select${publishFilter !== 'all' ? ' on' : ''}`}
              value={publishFilter}
              onChange={(e) => changeFilter(e.target.value as PublishFilter)}
              disabled={idLookupActive}
              title={idLookupActive ? lockedTitle : '按本地商品状态筛选'}
              aria-label="商品状态"
            >
              <option value="all">全部状态（{formatCount(items.length)}）</option>
              <option value="unpublished">未发布（{formatCount(unpublishedCount)}）</option>
              <option value="recent">刚编辑（{formatCount(recentCount)}）</option>
              <option value="failed">发布失败（{formatCount(failedCount)}）</option>
              <option value="published">已发布（{formatCount(publishedCount)}）</option>
              <option value="discarded">废弃箱（{formatCount(discardedCount)}）</option>
              <option value="nonEnglish">含非英文（{formatCount(nonEnglishCount)}）</option>
            </select>
            <select
              className={`plx-select${qualityFilter !== 'all' ? ' on' : ''}`}
              value={qualityFilter}
              onChange={(e) => changeQualityFilter(e.target.value as QualityFilter)}
              disabled={idLookupActive}
              title={idLookupActive ? lockedTitle : '按发布准备度筛选'}
              aria-label="质量筛选"
            >
              <option value="all">全部质量</option>
              <option value="weak">待完善（{formatCount(qualityCounts.weak)}）</option>
              {QUALITY_GRADES.map((grade) => (
                <option key={grade} value={grade}>{QUALITY_GRADE_META[grade].label}（{formatCount(qualityCounts[grade] ?? 0)}）</option>
              ))}
            </select>
            <select
              className={`plx-select${reasonFilter !== 'all' ? ' on' : ''}`}
              value={reasonFilter}
              onChange={(e) => changeReasonFilter(e.target.value as ReviewReasonFilter)}
              disabled={idLookupActive}
              title={idLookupActive ? lockedTitle : '按 Joom 审核失败原因筛选'}
              aria-label="审核原因"
            >
              <option value="all">全部审核原因</option>
              {REVIEW_REASON_KEYS.map((key) => (
                <option key={key} value={key} disabled={!reviewReasonCounts[key]}>
                  {JOOM_REVIEW_REASON_META[key].label}（{formatCount(reviewReasonCounts[key] ?? 0)}）
                </option>
              ))}
            </select>
          </div>

          <div className="plx-toolbar-end">
            {mode === 'browse' && (
              <button
                type="button"
                className={`plx-tool-btn${toolsOpen ? ' on' : ''}`}
                aria-expanded={toolsOpen}
                aria-controls="plx-tools"
                onClick={toggleTools}
                title={toolsOpen ? '收起分组与快捷模板' : '按商品类型分组、套用快捷模板'}
              >
                <PlannerIcon name="collection" size={15} />
                分组与模板
                {activeGroupFilters > 0 && <b>{activeGroupFilters}</b>}
              </button>
            )}
            <button
              type="button"
              className="plx-icon-btn"
              onClick={() => void refreshList()}
              disabled={!!busy || loading}
              title={loading ? '刷新中…' : '刷新商品数据'}
              aria-label="刷新商品数据"
            >
              <span className={loading ? 'plx-spin' : undefined}><PlannerIcon name="repeat" size={15} /></span>
            </button>
          </div>
        </div>
        <FilterChips chips={filterChips} onRemove={removeFilterChip} onClear={clearAllFilters} />
      </section>

      {mode === 'browse' && toolsOpen && (
        <section className="plx-tools" id="plx-tools" aria-label="分组与快捷模板">
          <ProductGroupingPanel
            key={`${groupFilters.group}:${groupFilters.material}`}
            items={filteredItems} visible={visibleItems} filters={groupFilters} onChange={changeGroupFilters}
            templates={templates} bindings={groupBindings} onBind={bindGroupTemplate}
            onApply={(ids, templateId) => void applyQuickTemplate(ids, templateId)}
            onSelect={(ids) => setSelected(new Set(ids))}
            onCorrect={(groupId: ProductGroupId, material?: ProductMaterial) => void runBatchOperation({ type: 'grouping', groupId, material }, false)}
            selectedCount={selected.size} activeIds={activePublishIds}
            disabled={loading || !!busy || quickTemplateBusy || operationBusy} locked={idLookupActive}
          />
          {templates.length > 0 && (
            <div className="plx-quick" aria-label="快捷模板">
              <div className="plx-quick-head">
                <strong>快捷模板</strong>
                <span>
                  {selected.size > 0
                    ? `已选 ${formatCount(selected.size)} 件，点击模板立即批量套用`
                    : `当前「${selectedTemplate?.name ?? '默认模板'}」· 点商品卡片上的模板按钮即可连续套用`}
                </span>
                <small>更新价格、库存、尺码等预设字段；标题、SKU、图片保持不变</small>
              </div>
              <div className="plx-quick-list" role="group" aria-label="选择快捷模板">
                {templates.map((template, index) => (
                  <button
                    key={template.id}
                    type="button"
                    className={presetId === template.id ? 'on' : ''}
                    aria-pressed={presetId === template.id}
                    disabled={quickTemplateBusy || operationBusy}
                    onClick={() => chooseQuickTemplate(template.id)}
                  >
                    <span>{index + 1}</span>
                    <b>{template.name}</b>
                    {template.id === defaultTemplateId && <small>默认</small>}
                  </button>
                ))}
              </div>
              {quickTemplateFeedback && <div className="plx-quick-feedback" role="status">✓ {quickTemplateFeedback}</div>}
            </div>
          )}
        </section>
      )}

      {idLookupHint && <div className="plx-notice" data-tone="info">{idLookupHint}</div>}
      {!loading && idLookupActive && idLookup && (
        <div className="plx-idbar">
          <span>
            按 <strong>{appliedIds?.length}</strong> 个 ID 查找 · 命中 <strong>{matchedCount}</strong>
            {missedIds.length ? ` · 未找到 ${missedIds.length}` : ''}
            {lookupTruncated ? ' · 最多一次 100 个，已忽略其余' : ''}
            {matchedCount > 0 ? ' · 已勾选，可直接批量操作' : ''}
            <small>ID 检索期间不使用其他筛选条件</small>
          </span>
          <button type="button" className="ghost" onClick={clearIdLookup}>退出 ID 检索</button>
        </div>
      )}
      {!loading && idLookupActive && missedIds.length > 0 && (
        <div className="plx-missed">
          <div className="plx-missed-head">
            <strong>未命中 {missedIds.length} 个</strong>
            <span>采集箱中没有这些 ID。可能未采集、已删除，或非本工具发布。</span>
            <button type="button" className="ghost" onClick={() => copyMissedIds(missedIds)}>
              {copiedMissed ? '已复制' : '复制未命中'}
            </button>
            <button
              type="button"
              className="ghost danger"
              disabled={!!busy || !joom?.connected}
              title={joom?.connected ? '调用 Joom POST /products/remove，不可恢复' : '请先连接 Joom'}
              onClick={() => {
                setRemoveIncludeMissed(true);
                setBatchPanel('remove-remote');
              }}
            >
              从 Joom 删除未命中
            </button>
          </div>
          <div className="plx-missed-list">
            {missedIds.map((id) => (
              <span className="plx-missed-chip" key={id}>
                <code>{id}</code>
                <button type="button" onClick={() => dropLookupToken(id)} aria-label={`从检索中移除 ${id}`}>×</button>
              </span>
            ))}
          </div>
        </div>
      )}

      {mode === 'publish' && pendingReviews.length > 0 && (
        <section className="plx-panel" data-tone="warn" aria-label="发布结果待核对">
          <header className="plx-panel-head">
            <strong>发布结果待核对 · {shopLabel}</strong>
            <span>{pendingReviews.length} 件 · Joom 回执不明确，核对线上结果后再决定是否重新提交</span>
          </header>
          <ul className="plx-joblist">
            {(showAllReviews ? pendingReviews : pendingReviews.slice(0, REVIEW_PREVIEW_COUNT)).map(({ job, item }) => (
              <li key={job.id + item.productId}>
                <Link to={`/products/${item.productId}`} target="_blank">{titleOf(item.productId)}</Link>
                <ErrorSummary message={reviewError?.id === item.productId ? reviewError.message : item.error || '发布回执不明确'} />
                <div className="plx-joblist-actions">
                  {items.some((p) => p.id === item.productId && p.status === 'discarded') ?
                    <button type="button" className="ghost" onClick={() => void restore(item.productId)}>从废弃箱恢复后核对</button> :
                    <button type="button" disabled={!!reviewingId} onClick={() => void reviewPublish(job, item.productId, 'check')}>
                      {reviewingId === item.productId ? '核对中…' : '核对原店线上结果'}
                    </button>}
                  {item.joomProductId && <button type="button" className="ghost" disabled={!!reviewingId} onClick={() => void reviewPublish(job, item.productId, 'confirm-update')}>已确认更新生效</button>}
                  <button type="button" className="ghost" disabled={!!reviewingId} onClick={() => void reviewPublish(job, item.productId, 'release')}>人工核对后结束</button>
                </div>
              </li>
            ))}
          </ul>
          {pendingReviews.length > REVIEW_PREVIEW_COUNT && (
            <button type="button" className="plx-link plx-panel-more" aria-expanded={showAllReviews} onClick={() => setShowAllReviews((open) => !open)}>
              {showAllReviews ? '只显示前 5 件' : `显示全部 ${pendingReviews.length} 件`}
            </button>
          )}
        </section>
      )}

      {mode === 'publish' && shownPublishJob && (
        <section className="plx-panel" role="status" aria-live="polite" aria-label="发布进度">
          <header className="plx-panel-head">
            <strong>
              {hasActivePublishJobs
                ? `后台发布队列${activePublishJobs.length > 1 ? `（${activePublishJobs.length} 个任务）` : ''}`
                : shownPublishJob.items.some((item) => item.status === 'needs_review')
                  ? '最近一次发布待核对'
                  : shownPublishJob.items.some((item) => item.status === 'paused')
                    ? '发布已暂停'
                    : '最近一次发布已完成'}
            </strong>
            <span>
              完成 {displayedPublishCompleted}/{displayedPublishItems.length}
              {displayedPublishQueued > 0 && ` · 排队 ${displayedPublishQueued}`}
              {shownPublishJob.items.some((item) => item.status === 'paused') && ` · 暂停 ${shownPublishJob.items.filter((item) => item.status === 'paused').length}`}
              {' · '}成功 {displayedPublishSucceeded}
              {' · '}失败 {displayedPublishFailed}
            </span>
            <span className="plx-panel-actions">
              {hasActivePublishJobs && displayedPublishQueued > 0 && (
                <button type="button" className="ghost danger" disabled={pausingJobId === 'all'} onClick={() => void pauseAllPublishJobs()}>
                  {pausingJobId === 'all' ? '暂停中…' : '暂停全部'}
                </button>
              )}
              {shownPublishJob.items.some((item) => item.status === 'paused') && !shownPublishJob.items.some((item) => item.status === 'queued' || item.status === 'running') && (
                <button type="button" className="ghost" onClick={() => returnPublishJobToList(shownPublishJob)}>
                  放回发布清单（{shownPublishJob.items.filter((item) => item.status === 'paused' || item.status === 'failed').length}）
                </button>
              )}
              <button type="button" className="ghost" disabled={refreshingJobs} onClick={() => void refreshPublishJobs(true)}>{refreshingJobs ? '刷新中…' : '刷新进度'}</button>
            </span>
          </header>
          <div className="plx-progress" aria-hidden="true"><i style={{ width: `${jobProgress}%` }} /></div>
          {activePublishJobs.length > 1 && (
            <div className="plx-jobqueue">
              {activePublishJobs.map((job, index) => {
                const completed = job.items.filter((item) => item.status === 'succeeded' || item.status === 'failed').length;
                const running = job.items.some((item) => item.status === 'running');
                return (
                  <div key={job.id} className={running ? 'running' : ''}>
                    <b>{running ? '正在执行' : `等待任务 ${index + 1}`}</b>
                    <span>{completed}/{job.items.length}</span>
                    {!running && job.aheadCount > 0 && <small>前面还有 {job.aheadCount} 件</small>}
                  </div>
                );
              })}
              <p>新提交的商品会追加到队尾，前面的任务完成后自动继续。</p>
            </div>
          )}
          {displayedPublishItems.some((item) => item.status === 'failed') && (
            <ul className="plx-joblist">
              {displayedPublishItems.filter((item) => item.status === 'failed').slice(0, 8).map((item) => (
                <li key={item.productId}>
                  <Link to={`/products/${item.productId}`} target="_blank">{titleOf(item.productId)}</Link>
                  <ErrorSummary message={item.error || '发布失败'} />
                  <div className="plx-joblist-actions">
                    <button type="button" className="ghost" disabled={!!submittingId || activePublishIds.has(item.productId)} onClick={() => void publishOne(item.productId)}>重试</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {busy && (
        <div className="plx-notice" data-tone="info" role="status">
          <span className="plx-spinner" aria-hidden="true" />
          <span>{busy}</span>
        </div>
      )}
      {error && (
        <div className="plx-notice" data-tone="error">
          <ErrorSummary message={error} />
          <button type="button" className="plx-notice-close" aria-label="关闭错误提示" onClick={() => setError('')}><PlannerIcon name="close" size={13} /></button>
        </div>
      )}

      {result && (
        <section className="plx-result" aria-label="批量操作结果">
          <header>
            <strong>
              {result.kind === 'publish'
                ? '批量发布结果'
                : result.kind === 'ai-title'
                  ? '批量 AI 改标题结果'
                  : result.kind === 'remove-remote'
                    ? '从 Joom 删除结果'
                    : '批量操作结果'}
            </strong>
            <span data-tone={okCount === result.items.length ? 'ok' : okCount ? 'warn' : 'bad'}>成功 {okCount}/{result.items.length}</span>
            <button type="button" className="plx-link" onClick={() => setResult(null)}>收起</button>
          </header>
          <ul>
            {result.items.map((it) => (
              <li key={it.id} className={it.ok ? ('unresolved' in it && it.unresolved?.length ? 'iss-warning' : 'iss-ok') : 'iss-error'}>
                <span className="tag">{it.ok ? ('unresolved' in it && it.unresolved?.length ? '部分' : 'OK') : '失败'}</span>
                {result.kind === 'remove-remote' && 'deletedLocal' in it && it.deletedLocal ? (
                  <span>{titleOf(it.id)}</span>
                ) : result.kind === 'remove-remote' && !items.some((p) => p.id === it.id) ? (
                  <code>{it.id}</code>
                ) : (
                  <Link to={`/products/${it.id}`} target="_blank" rel="noopener noreferrer">{titleOf(it.id)}</Link>
                )}
                {result.kind === 'publish' && it.ok && 'joomProductId' in it && (
                  <code>{(it as BatchPublishItem).joomProductId}</code>
                )}
                {result.kind === 'remove-remote' && it.ok && (
                  <span className="reason ok">
                    {'alreadyGone' in it && it.alreadyGone ? '线上已不存在' : '已删除'}
                    {'deletedLocal' in it && it.deletedLocal ? ' · 已删本地' : 'discarded' in it && it.discarded ? ' · 已入废弃箱' : ''}
                  </span>
                )}
                {!it.ok && renderReason(it)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="plx-listhead" ref={listTopRef}>
        <div className="plx-listhead-start">
          {visibleItems.length > 0 && (
            <>
              <button
                type="button"
                className={`plx-check-btn${allSelected ? ' on' : ''}`}
                aria-pressed={allSelected}
                disabled={!!busy}
                onClick={toggleAll}
                title={allSelected ? '取消选择本页商品' : '选择本页全部商品'}
              >
                <span className="plx-checkbox" aria-hidden="true" />
                本页 {pageItems.length} 件
              </button>
              <button
                type="button"
                className="plx-text-btn"
                aria-pressed={allMatchingSelected}
                disabled={!!busy}
                onClick={toggleAllMatching}
                title="选择当前筛选下的全部商品"
              >
                {allMatchingSelected ? '取消全选' : `选择全部 ${formatCount(visibleItems.length)} 件`}
              </button>
            </>
          )}
          <span className="plx-count">
            {loading ? '正在加载…' : (
              <>
                共 <b>{formatCount(visibleItems.length)}</b> 件
                {mode !== 'browse' && listTotal !== visibleItems.length ? `（清单 ${formatCount(listTotal)} 件）` : ''}
              </>
            )}
          </span>
        </div>
        <div className="plx-listhead-end">
          {cardPage.refreshing && <span className="plx-refreshing" role="status"><span className="plx-spinner" aria-hidden="true" />更新中</span>}
          {visibleItems.length > 0 && (
            <div className="plx-seg" role="group" aria-label="列表视图">
              <button type="button" className={view === 'grid' ? 'on' : ''} aria-pressed={view === 'grid'} onClick={() => changeView('grid')} title="卡片视图">
                <PlannerIcon name="grid" size={14} />卡片
              </button>
              <button type="button" className={view === 'table' ? 'on' : ''} aria-pressed={view === 'table'} onClick={() => changeView('table')} title="列表视图">
                <PlannerIcon name="list" size={14} />列表
              </button>
            </div>
          )}
          {totalPages > 1 && <Pager compact page={currentPage} total={totalPages} onPage={(target) => goToPage(target)} />}
        </div>
      </div>

      {cardPage.error ? (
        <div className="plx-notice" data-tone="error" role="alert">
          <span>{cardPage.error}</span>
          <span className="plx-notice-actions"><button type="button" className="ghost" onClick={cardPage.retry}>重试本页</button></span>
        </div>
      ) : loading || cardPage.loading ? (
        <ListSkeleton view={view} count={Math.min(pageSize, 12)} />
      ) : visibleItems.length === 0 ? (
        <div className="plx-empty">
          <span className="plx-empty-icon" aria-hidden="true"><PlannerIcon name={empty.icon} size={22} /></span>
          <strong>{empty.title}</strong>
          {empty.hint && <p>{empty.hint}</p>}
          <div className="plx-empty-actions">
            {filterChips.length > 0 && <button type="button" className="ghost" onClick={clearAllFilters}>清除全部筛选</button>}
            {idLookupActive && <button type="button" className="ghost" onClick={clearIdLookup}>退出 ID 检索</button>}
            {mode !== 'browse' && listTotal === 0 && <Link className="plx-btn" to="/joom">去商品浏览挑选</Link>}
          </div>
        </div>
      ) : view === 'table' ? (
        <div className="plx-table-wrap">
          <table className="plx-table">
            <thead>
              <tr>
                <th className="plx-col-check">
                  <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="全选当前页" />
                </th>
                <th className="plx-col-img">图</th>
                <th>商品</th>
                <th className="plx-col-price">价格</th>
                <th className="plx-col-status">状态</th>
                <th className="plx-col-template">模板</th>
                <th className="plx-col-score">质量</th>
                <th className="plx-col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {cardPage.cards.map((p) => {
                const title = productTitle(p);
                const isSel = selected.has(p.id);
                const status = statusOf(p);
                const bucket = productBucketForShop(p, joom?.shopId);
                const templateName = templateNameOf(p);
                return (
                  <tr
                    key={p.id}
                    className={isSel ? 'sel' : undefined}
                    onClick={(event) => { if (!clickedSelectionControl(event)) toggle(p.id); }}
                  >
                    <td className="plx-col-check">
                      <input type="checkbox" checked={isSel} onChange={() => toggle(p.id)} aria-label={`选择商品：${title}`} />
                    </td>
                    <td className="plx-col-img">
                      <ProductImage
                        src={p.image}
                        className="plx-thumb"
                        fallbackClassName="plx-thumb plx-thumb-empty"
                        failedText="加载失败"
                        onPreview={(e) => setImagePreview(e && p.image ? { src: imagePreviewSource(p.image), x: e.clientX, y: e.clientY } : null)}
                      />
                    </td>
                    <td className="plx-col-main">
                      <div className="plx-row-title" title={title}>{title}</div>
                      <div className="plx-row-tags">
                        {isRecentlyEdited(p) && <span className="plx-badge" data-tone="teal">刚编辑</span>}
                        {p.languageRisk && <span className="plx-badge" data-tone="bad">含非英文</span>}
                        <ProductGroupingBadges product={p} />
                      </div>
                      {(bucket === 'error' || bucket === 'optimize' || p.joomIssues) && (
                        <div className="plx-row-issue" title={p.joomIssues || undefined}>
                          审核：{summarizeJoomIssues(p.joomIssueDetails, p.joomIssues)[0]?.meta.label ?? 'Joom 审核异常'}
                        </div>
                      )}
                      {(p.status === 'failed' || p.status === 'discarded') && p.lastError && !p.joomIssues && <ErrorSummary message={p.lastError} />}
                      {p.joomProductId && <code className="plx-row-id" title={`Joom 商品 id：${p.joomProductId}`}>{p.joomProductId}</code>}
                    </td>
                    <td className="plx-col-price"><b>{p.price}</b> <small>{p.currency}</small></td>
                    <td className="plx-col-status">
                      <span className="plx-badge" data-tone={status.tone}>{status.label}</span>
                      <ListingBadge p={p} shopId={joom?.shopId} shopNames={shopNames} />
                    </td>
                    <td className="plx-col-template">
                      {quickApply ? (
                        <button
                          type="button"
                          className={`plx-tpl-btn${quickTemplateDoneIds.has(p.id) ? ' done' : ''}`}
                          disabled={quickApplyDisabled(p)}
                          onClick={() => selectedTemplate && void applyQuickTemplate([p.id], selectedTemplate.id)}
                          title={quickApplyTitle(p)}
                        >
                          <b>{templateName}</b>
                          <small>{quickApplyAction(p)}</small>
                        </button>
                      ) : (
                        <span className="plx-tpl-name" title={`当前模板：${templateName}`}>{templateName}</span>
                      )}
                    </td>
                    <td className="plx-col-score">
                      {p.qualityGrade ? <span className="plx-score" data-grade={p.qualityGrade} title={`质量分：${QUALITY_GRADE_META[p.qualityGrade].label}`}>{p.score}</span> : <span className="plx-faint">—</span>}
                    </td>
                    <td className="plx-col-actions">
                      <div className="plx-row-actions">
                        {p.status === 'discarded' ? (
                          <button type="button" className="plx-btn-sm" onClick={() => restore(p.id)}>恢复</button>
                        ) : (
                          <>
                            <Link className="plx-btn-sm" to={`/products/${p.id}`} target="_blank" rel="noopener noreferrer">编辑</Link>
                            {mode === 'publish' && (
                              <button type="button" className="plx-btn-sm primary" disabled={!joom?.connected || !!submittingId || activePublishIds.has(p.id)} onClick={() => void publishOne(p.id)}>
                                {activePublishIds.has(p.id) ? '发布中' : submittingId === p.id ? '提交中' : p.joomProductId ? '更新' : '发布'}
                              </button>
                            )}
                          </>
                        )}
                        {mode === 'remove' && (
                          <ConfirmPopover
                            title="删除这个商品？"
                            description={deleteConfirmDescription(title)}
                            disabled={deletingId === p.id || activePublishIds.has(p.id)}
                            onConfirm={() => remove(p.id)}
                          >
                            <button className="plx-btn-sm danger" type="button" disabled={deletingId === p.id || activePublishIds.has(p.id)}>
                              {deletingId === p.id ? '删除中…' : '删除'}
                            </button>
                          </ConfirmPopover>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="plx-grid">
          {cardPage.cards.map((p) => {
            const title = productTitle(p);
            const isSel = selected.has(p.id);
            const status = statusOf(p);
            const bucket = productBucketForShop(p, joom?.shopId);
            const flagged = bucket === 'error' || bucket === 'optimize' || Boolean(p.joomIssues);
            const hit = lookupByProduct.get(p.id);
            const templateName = templateNameOf(p);
            return (
              <article
                className={`plx-card${isSel ? ' sel' : ''}`}
                key={p.id}
                onClick={(event) => { if (!clickedSelectionControl(event)) toggle(p.id); }}
              >
                <div className="plx-card-media">
                  <ProductImage src={p.image} fallbackClassName="plx-card-noimg" />
                  <label className="plx-card-check" title={isSel ? '取消选择' : '选择这件商品'}>
                    <input type="checkbox" checked={isSel} onChange={() => toggle(p.id)} aria-label={`选择商品：${title}`} />
                  </label>
                </div>
                <div className="plx-card-body">
                  <div className="plx-card-badges">
                    <span className="plx-badge" data-tone={status.tone}>{status.label}</span>
                    <ListingBadge p={p} shopId={joom?.shopId} shopNames={shopNames} />
                    {isRecentlyEdited(p) && <span className="plx-badge" data-tone="teal">刚编辑</span>}
                    {p.languageRisk && <span className="plx-badge" data-tone="bad">含非英文</span>}
                    {hit?.via === 'sku' && <span className="plx-badge" data-tone="warn">{hit.collision ? 'SKU 重复' : 'SKU 命中'}</span>}
                  </div>
                  <div className="plx-card-title" title={title}>{title}</div>
                  <ProductGroupingBadges product={p} />
                  <div className="plx-card-price">
                    <span><b>{p.price}</b> <small>{p.currency}</small></span>
                    {p.qualityGrade && (
                      <span className="plx-score" data-grade={p.qualityGrade} title={`质量分 ${p.score}：${QUALITY_GRADE_META[p.qualityGrade].label}`}>
                        质量 {p.score}
                      </span>
                    )}
                  </div>
                  {flagged && (
                    <ReviewDiagnostic
                      tone={bucket === 'error' ? 'error' : 'warn'}
                      title={bucket === 'error' ? (p.joomHasActiveVersion ? '当前版本未通过 · 旧版本仍在售' : '审核未通过') : '店铺提示'}
                      syncedAt={p.lastSyncedAt}
                      details={p.joomIssueDetails}
                      fallback={p.joomIssues || undefined}
                      onRefresh={!p.joomIssueDetails?.length && (bucket === 'error' || bucket === 'optimize') ? () => void syncOne(p.id) : undefined}
                      refreshDisabled={!!busy}
                    />
                  )}
                  {(p.status === 'failed' || p.status === 'discarded') && p.lastError && !p.joomIssues && (
                    <div className="plx-card-error"><ErrorSummary message={p.lastError} /></div>
                  )}
                  {quickApply ? (
                    <button
                      type="button"
                      className={`plx-card-tpl${quickTemplateDoneIds.has(p.id) ? ' done' : ''}`}
                      disabled={quickApplyDisabled(p)}
                      onClick={() => selectedTemplate && void applyQuickTemplate([p.id], selectedTemplate.id)}
                      title={quickApplyTitle(p)}
                    >
                      <span className="plx-card-tpl-name">{templateName}</span>
                      <span className="plx-card-tpl-action">{quickApplyAction(p)}</span>
                    </button>
                  ) : (
                    <div className="plx-card-line" title={`当前模板：${templateName}`}>
                      <span>模板</span>
                      <b>{templateName}</b>
                    </div>
                  )}
                  {p.joomProductId && (
                    <div className="plx-card-line plx-card-id" title={`Joom 商品 id：${p.joomProductId}`}>
                      <span>Joom</span>
                      <code>{p.joomProductId}</code>
                      <button type="button" className="plx-copy" onClick={() => copyId(p.joomProductId!)}>
                        {copiedId === p.joomProductId ? '已复制' : '复制'}
                      </button>
                    </div>
                  )}
                  {hit?.via === 'sku' && p.edited?.sku && (
                    <div className="plx-card-line plx-card-id" title={`SKU：${p.edited.sku}`}>
                      <span>SKU</span>
                      <code>{p.edited.sku}</code>
                    </div>
                  )}
                  {typeof p.joomInventory === 'number' && (p.joomProductId || p.lastSyncedAt) && (
                    <div className="plx-card-line"><span>店铺库存</span><b>{formatCount(p.joomInventory)}</b></div>
                  )}
                </div>
                <div className="plx-card-actions">
                  {p.status === 'discarded' ? (
                    <button type="button" className="plx-btn-sm" onClick={() => restore(p.id)}>恢复商品</button>
                  ) : (
                    <>
                      <Link className="plx-btn-sm" to={`/products/${p.id}`} target="_blank" rel="noopener noreferrer">
                        <PlannerIcon name="edit" size={13} />编辑
                      </Link>
                      {mode === 'publish' && (
                        <button
                          type="button"
                          className="plx-btn-sm primary"
                          disabled={!joom?.connected || !!submittingId || activePublishIds.has(p.id)}
                          title={!joom?.connected ? '请先连接 Joom' : undefined}
                          onClick={() => void publishOne(p.id)}
                        >
                          {activePublishIds.has(p.id) ? '发布中' : submittingId === p.id ? '提交中' : p.joomProductId ? '更新 Joom' : '直接发布'}
                        </button>
                      )}
                    </>
                  )}
                  {mode === 'remove' && (
                    <ConfirmPopover
                      title="删除这个商品？"
                      description={deleteConfirmDescription(title)}
                      disabled={deletingId === p.id || activePublishIds.has(p.id)}
                      onConfirm={() => remove(p.id)}
                    >
                      <button className="plx-btn-sm danger" type="button" disabled={deletingId === p.id || activePublishIds.has(p.id)}>
                        {deletingId === p.id ? '删除中…' : '删除'}
                      </button>
                    </ConfirmPopover>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {visibleItems.length > 0 && !loading && (
        <nav className="plx-pager" aria-label="分页">
          <span className="plx-pager-info">共 {formatCount(visibleItems.length)} 件 · 第 {formatCount(currentPage)}/{formatCount(totalPages)} 页</span>
          {totalPages > 1 && <Pager page={currentPage} total={totalPages} onPage={(target) => goToPage(target, true)} />}
          <span className="plx-pager-tools">
            <label>
              每页
              <select aria-label="每页商品数量" value={pageSize} onChange={(e) => changePageSize(Number(e.target.value))}>
                {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} 件</option>)}
              </select>
            </label>
            {totalPages > 1 && (
              <label>
                跳到
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => jumpToPage()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      jumpToPage();
                    }
                  }}
                  aria-label="跳转到页码"
                />
                页
              </label>
            )}
          </span>
        </nav>
      )}

      {dockVisible && (
        <div className="plx-dock" role="region" aria-label={selected.size ? '已选商品批量操作' : batchPanel === 'remove-remote' ? '从 Joom 删除' : '发布进度'}>
          {selected.size > 0 && (
            <div className="plx-dock-bar">
              <div className="plx-dock-sel">
                <span className="plx-dock-count">已选 <b>{formatCount(selected.size)}</b> 件</span>
                <small title={joom?.connected ? `发布、同步都会使用「${joom.shopName || '当前 Joom 店铺'}」` : undefined}>
                  {selectedPages > 1 ? `跨 ${selectedPages} 页 · ` : ''}
                  {joom?.connected ? `店铺：${joom.shopName || '当前 Joom 店铺'}` : '请先连接 Joom 店铺'}
                </small>
                <button type="button" className="plx-link" onClick={clearSelection} disabled={!!busy}>清空</button>
              </div>
              {mode !== 'remove' ? (
                <div className="plx-dock-tools" role="group" aria-label="批量处理工具">
                  <button type="button" className="plx-dock-tool" onClick={() => void batchSync()} disabled={!!busy}>同步 Joom</button>
                  {templates.length > 0 && (
                    <button type="button" className="plx-dock-tool" aria-pressed={batchPanel === 'template'} onClick={() => togglePanel('template')} disabled={!!busy}>套用模板</button>
                  )}
                  <button type="button" className="plx-dock-tool" aria-pressed={batchPanel === 'price'} onClick={() => togglePanel('price')} disabled={!!busy}>改价</button>
                  <button type="button" className="plx-dock-tool" aria-pressed={batchPanel === 'inventory'} onClick={() => togglePanel('inventory')} disabled={!!busy}>库存</button>
                  <button type="button" className="plx-dock-tool" onClick={() => void batchNormalizeColors()} disabled={!!busy}>规范颜色</button>
                  <span className="plx-dock-ai" role="group" aria-label="AI 改标题">
                    <span className="plx-mini-seg" role="group" aria-label="AI 标题面料">
                      <button type="button" className={aiMaterial === 'cotton' ? 'on' : ''} aria-pressed={aiMaterial === 'cotton'} disabled={!!busy} onClick={() => persistAiPrefs({ material: 'cotton' })}>棉</button>
                      <button type="button" className={aiMaterial === 'polyester' ? 'on' : ''} aria-pressed={aiMaterial === 'polyester'} disabled={!!busy} onClick={() => persistAiPrefs({ material: 'polyester' })}>聚酯</button>
                    </span>
                    <label className="plx-mini-check" title="生成后先逐条预览，确认再写入">
                      <input type="checkbox" checked={aiPreview} disabled={!!busy} onChange={(e) => persistAiPrefs({ preview: e.target.checked })} />
                      预览
                    </label>
                    <button type="button" className="plx-dock-tool" onClick={() => void startAiTitles()} disabled={!!busy}>AI 改标题</button>
                  </span>
                </div>
              ) : (
                <div className="plx-dock-tools" role="group" aria-label="删除清单工具">
                  <span className="plx-dock-hint">需要同时删除线上商品？</span>
                  <button
                    type="button"
                    className="plx-dock-tool danger"
                    aria-pressed={batchPanel === 'remove-remote'}
                    onClick={() => togglePanel('remove-remote')}
                    disabled={!!busy || !joom?.connected}
                    title={joom?.connected ? '删除线上商品及全部变体，不可恢复' : '请先连接 Joom'}
                  >
                    从 Joom 删除
                  </button>
                </div>
              )}
              <div className="plx-dock-primary">
                {mode === 'browse' ? (
                  <>
                    <button type="button" className="plx-dock-secondary danger" onClick={() => addSelectedToActionList('remove')} disabled={!!busy}>加入删除清单</button>
                    <button type="button" className="plx-dock-main" onClick={() => addSelectedToActionList('publish')} disabled={!!busy}>加入发布清单（{formatCount(selected.size)}）</button>
                  </>
                ) : mode === 'publish' ? (
                  <>
                    <button type="button" className="plx-dock-secondary" onClick={removeSelectedFromCurrentList} disabled={!!busy}>移出清单</button>
                    <button
                      type="button"
                      className="plx-dock-main"
                      onClick={() => void batchPublish()}
                      disabled={!!busy || !joom?.connected || !joom.shopId || [...selected].some((id) => activePublishIds.has(id))}
                      title={!joom?.connected ? '请先连接 Joom' : [...selected].some((id) => activePublishIds.has(id)) ? '选中的商品里有正在发布的，先取消勾选' : undefined}
                    >
                      {busy === '提交发布任务…' ? '提交中…' : `发布 ${formatCount(selected.size)} 件到「${shopLabel}」`}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="plx-dock-secondary" onClick={removeSelectedFromCurrentList} disabled={!!busy}>移出清单</button>
                    <button type="button" className="plx-dock-main danger" onClick={() => void batchDelete()} disabled={!!busy}>
                      {busy.startsWith('删除中') ? busy : `确认删除（${formatCount(selected.size)}）`}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {selected.size > 0 && batchPanel === 'template' && (
            <div className="plx-dock-panel">
              <strong>套用模板</strong>
              <span className="plx-dock-panel-hint">点一个模板，立即套用到选中的 {formatCount(selected.size)} 件；只更新价格、库存、尺码等预设字段，标题、SKU、图片保持不变</span>
              <div className="plx-quick-list" role="group" aria-label="选择要套用的模板">
                {templates.map((template, index) => (
                  <button
                    key={template.id}
                    type="button"
                    className={presetId === template.id ? 'on' : ''}
                    disabled={quickTemplateBusy || operationBusy}
                    onClick={() => {
                      setBatchPanel(null);
                      chooseQuickTemplate(template.id);
                    }}
                  >
                    <span>{index + 1}</span>
                    <b>{template.name}</b>
                    {template.id === defaultTemplateId && <small>默认</small>}
                  </button>
                ))}
              </div>
              <button type="button" className="ghost" onClick={() => setBatchPanel(null)}>取消</button>
            </div>
          )}
          {selected.size > 0 && batchPanel === 'price' && (
            <div className="plx-dock-panel">
              <strong>批量改价</strong>
              <select value={priceMode} onChange={(e) => setPriceMode(e.target.value as 'set' | 'multiply')} aria-label="改价方式">
                <option value="set">统一设为</option>
                <option value="multiply">乘以倍率</option>
              </select>
              <input
                type="number"
                min="0"
                step="0.01"
                value={priceValue}
                onChange={(e) => setPriceValue(e.target.value)}
                placeholder={priceMode === 'set' ? '例如 9.99' : '例如 1.1'}
                aria-label={priceMode === 'set' ? '统一价格' : '价格倍率'}
              />
              <label className="plx-mini-check">
                <input type="checkbox" checked={syncRemoteOp} onChange={(e) => setSyncRemoteOp(e.target.checked)} />
                已发布的同时提交到「{shopLabel}」
              </label>
              <span className="plx-dock-panel-end">
                <button type="button" className="ghost" onClick={() => setBatchPanel(null)} disabled={!!busy}>取消</button>
                <button type="button" onClick={() => void submitPrice()} disabled={!!busy}>执行</button>
              </span>
            </div>
          )}
          {selected.size > 0 && batchPanel === 'inventory' && (
            <div className="plx-dock-panel">
              <strong>批量库存</strong>
              <input
                type="number"
                min="0"
                step="1"
                value={inventoryValue}
                onChange={(e) => setInventoryValue(e.target.value)}
                placeholder="例如 999"
                aria-label="库存数量"
              />
              <label className="plx-mini-check">
                <input type="checkbox" checked={syncRemoteOp} onChange={(e) => setSyncRemoteOp(e.target.checked)} />
                已发布的同时提交到「{shopLabel}」
              </label>
              <span className="plx-dock-panel-end">
                <button type="button" className="ghost" onClick={() => setBatchPanel(null)} disabled={!!busy}>取消</button>
                <button type="button" onClick={() => void submitInventory()} disabled={!!busy}>执行</button>
              </span>
            </div>
          )}
          {batchPanel === 'remove-remote' && (
            <div className="plx-dock-panel" data-tone="danger">
              <strong>从 Joom 删除</strong>
              <span className="plx-dock-panel-hint">不可恢复，会删除线上商品及全部变体。不要用于临时下架。</span>
              <select value={removeReason} onChange={(e) => setRemoveReason(e.target.value as JoomRemoveReason)} aria-label="删除原因" disabled={!!busy}>
                <option value="stopSelling">停止销售</option>
                <option value="legalRequirement">法规要求</option>
              </select>
              <label className="plx-mini-check">
                <input type="checkbox" checked={removeDeleteLocal} disabled={!!busy} onChange={(e) => setRemoveDeleteLocal(e.target.checked)} />
                同时删除本地采集箱记录
              </label>
              {idLookupActive && missedIds.length > 0 && (
                <label className="plx-mini-check">
                  <input type="checkbox" checked={removeIncludeMissed} disabled={!!busy} onChange={(e) => setRemoveIncludeMissed(e.target.checked)} />
                  同时删除未命中的 {missedIds.length} 个 Joom ID
                </label>
              )}
              <span className="plx-dock-panel-end">
                <button type="button" className="ghost" onClick={() => setBatchPanel(null)} disabled={!!busy}>取消</button>
                <button type="button" className="ghost danger" onClick={() => void submitRemoveRemote()} disabled={!!busy}>确认删除</button>
              </span>
            </div>
          )}
          {selected.size > 0 && busy && (
            <div className="plx-dock-progress" role="status"><span className="plx-spinner" aria-hidden="true" />{busy}</div>
          )}
          {!selected.size && publishNotice && noticeJob && (
            <div className="plx-dock-notice" role="status">
              <div>
                <strong>
                  {noticeCompleted === publishNotice.count
                    ? '本次发布已完成'
                    : noticeJob.items.some((item) => item.status === 'paused')
                      ? '本次发布已暂停'
                      : noticeJob.aheadCount
                        ? '已追加到发布队列末尾'
                        : '已加入后台发布队列'}
                </strong>
                <span>
                  {publishNotice.count} 件商品 · 完成 {noticeCompleted}/{publishNotice.count}
                  {` · 失败 ${noticeJob.items.filter((item) => item.status === 'failed').length}`}
                  {noticeJob.items.some((item) => item.status === 'paused') && ` · 暂停 ${noticeJob.items.filter((item) => item.status === 'paused').length}`}
                  {noticeJob.aheadCount ? ` · 前面还有 ${noticeJob.aheadCount} 件` : ''}
                  {' · '}可以继续选品
                </span>
                <div className="plx-progress" aria-hidden="true"><i style={{ width: `${noticeProgress}%` }} /></div>
              </div>
              {noticeJob.items.some((item) => item.status === 'queued') && (
                <button type="button" className="ghost danger" disabled={pausingJobId === noticeJob.id} onClick={() => void pausePublishJob(noticeJob.id)}>
                  {pausingJobId === noticeJob.id ? '暂停中…' : '暂停发布'}
                </button>
              )}
              <button type="button" className="ghost" onClick={() => setPublishNotice(null)}>收起</button>
            </div>
          )}
        </div>
      )}

      {aiOpen && (
        <AiTitleDialog
          ids={[...selected]}
          material={aiMaterial}
          busy={operationBusy}
          onClose={() => setAiOpen(false)}
          onApply={applyAiTitles}
        />
      )}

      {view === 'table' && imagePreview && (
        <div
          className="hover-preview"
          style={{
            left: Math.min(imagePreview.x + 24, Math.max(12, window.innerWidth - 340)),
            top: Math.min(imagePreview.y + 16, Math.max(12, window.innerHeight - 340)),
          }}
        >
          <img src={imagePreview.src} alt="商品大图预览" />
        </div>
      )}
      {sorterSession && (
        <TemplateSorter
          products={sorterSession.products}
          templates={presetTemplates}
          bindings={groupBindings}
          activeIds={sorterSession.excluded}
          scope={sorterSession.scope}
          batchId={sorterSession.batchId}
          onClose={(updated) => {
            setSorterSession(null);
            if (!updated.length) return;
            void load({ silent: true, preservePage: true });
            showFeedback(`分拣已保存，更新了 ${updated.length} 件商品`);
          }}
        />
      )}
    </div>
  );
}

/** 失败原因:校验问题清单或错误信息 */
function renderReason(it: BatchPublishItem | BatchOperationItem | BatchRemoveRemoteItem) {
  if ('unresolved' in it && it.unresolved?.length) {
    const mapped = 'mappedCount' in it && it.mappedCount ? `已映射 ${it.mappedCount} 个；` : '';
    const defaulted = 'defaultedCount' in it && it.defaultedCount ? `自动补齐 ${it.defaultedCount} 个；` : '';
    return <span className="reason">{mapped}{defaulted}未识别：{it.unresolved.join('、')}</span>;
  }
  if ('defaultedCount' in it && it.ok && it.defaultedCount) {
    const mapped = 'mappedCount' in it && it.mappedCount ? `，映射 ${it.mappedCount} 个` : '';
    return <span className="reason" style={{ color: '#166534' }}>自动补齐 {it.defaultedCount} 个颜色{mapped}</span>;
  }
  if ('mappedCount' in it && it.ok && it.mappedCount) {
    return <span className="reason" style={{ color: '#166534' }}>映射 {it.mappedCount} 个颜色</span>;
  }
  if ('issues' in it && it.issues && it.issues.length) {
    return <ErrorSummary message={it.issues.map((i) => `${i.field ? `${i.field}: ` : ''}${i.message}`).join('；')} />;
  }
  if ('error' in it && it.error) return <ErrorSummary message={it.error} />;
  return null;
}

function ListingBadge({ p, shopId, shopNames }: { p: ProductListCard; shopId?: string; shopNames: ReadonlyMap<string, string> }) {
  const badge = listingBadge(p, shopId, shopNames);
  if (!badge) return null;
  return <span className="plx-badge listing" data-tone={badge.tone} title={badge.title}>{badge.label}</span>;
}
