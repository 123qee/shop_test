import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  compareOrderLines,
  formatChinaDateTime,
  ORDER_RANGE_PRESETS,
  ORDER_STATUSES,
  ORDER_STATUS_LABELS,
  POLYESTER_TYPE_LABELS,
  rangeForPreset,
  type OrderExportProfile,
  type OrderCloudSyncStatus,
  type OrderExportRecord,
  type OrderPreview,
  type OrderPreviewLine,
  type OrderQueryInput,
  type OrderRangePreset,
  type OrderSourceShopInfo,
  type OrderSourcesResponse,
  type OrderStatus,
  type OrderSyncJob,
  type OrderSortOrder,
  type PolyesterType,
} from '@shared/orders';
import type { ProductMaterial } from '@shared/types';
import { OrderItems } from './OrderItems';
import { retryOrderExportFile, startOrderExport } from './export-task';
import { materialLabel } from '@shared/product-grouping';
import { api } from '../../api';
import { showFeedback } from '../../feedback';
import { PlannerIcon } from '../planner/PlannerIcon';
import {
  describeProfile,
  errorMessage,
  fileSize,
  isStaleSync,
  parseShopKey,
  PROFILE_STORAGE_KEY,
  readStored,
  relativeTime,
  shopRefKey,
  writeStored,
} from './order-ui';
import {
  defaultExportFilter,
  matchesExportFilter,
  matchesMaterialFilter,
  NEED_TYPE_FILTER,
  previewFacets,
  type ExportFilter,
} from './order-view';

const REMEMBER_KEY = 'auto_tools.orders.rememberMaterial';
const POLL_MS = 800;

interface Props {
  profiles: OrderExportProfile[];
  active: boolean;
  exporting: boolean;
  exportedId?: string;
  onManageProfiles: () => void;
}

export function OrderExportTab({ profiles, active, exporting, exportedId, onManageProfiles }: Props) {
  const [sources, setSources] = useState<OrderSourcesResponse | null>(null);
  const [sourcesError, setSourcesError] = useState('');
  const [profileId, setProfileId] = useState(() => readStored(PROFILE_STORAGE_KEY));
  const profile = profiles.find((item) => item.id === profileId) ?? profiles[0];
  const [shopKeys, setShopKeys] = useState<Set<string>>(new Set());
  const [rangePreset, setRangePreset] = useState<OrderRangePreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [statuses, setStatuses] = useState<Set<OrderStatus>>(new Set(['to_ship']));
  const [onlyNew, setOnlyNew] = useState(true);
  const [overrides, setOverrides] = useState<Record<string, ProductMaterial>>({});
  const [polyesterTypes, setPolyesterTypes] = useState<Record<string, PolyesterType | null>>({});
  const [selectedImages, setSelectedImages] = useState<Record<string, string[]>>({});
  const [excludedLineUids, setExcludedLineUids] = useState<Set<string>>(new Set());
  const [sortOrder, setSortOrder] = useState<OrderSortOrder>('platform');
  const [savingMaterial, setSavingMaterial] = useState(false);
  const [previewQueryKey, setPreviewQueryKey] = useState('');
  const [remember, setRemember] = useState(() => readStored(REMEMBER_KEY) !== '0');
  const [syncJob, setSyncJob] = useState<OrderSyncJob | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [cloudSync, setCloudSync] = useState<OrderCloudSyncStatus | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const mounted = useRef(true);
  const previewSeq = useRef(0);
  const appliedProfile = useRef<OrderExportProfile>();
  const hasPreview = useRef(false);

  // 挂载时也要置 true：开发模式的 StrictMode 会先模拟一次卸载再挂载
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadSources = useCallback(async () => {
    try {
      const data = await api.orderSources();
      if (!mounted.current) return;
      setSources(data);
      setSourcesError('');
    } catch (error) {
      if (mounted.current) setSourcesError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    if (active) void loadSources();
  }, [active, exportedId, loadSources]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    async function load() {
      try {
        const status = exporting ? await api.orderCloudStatus() : await api.syncOrderCloud();
        if (alive) setCloudSync(status);
      } catch (error) {
        if (alive) setCloudSync((old) => ({ enabled: true, markCount: 0, pendingExports: 0, ...old, error: errorMessage(error) }));
      }
    }
    void load();
    return () => { alive = false; };
  }, [active, exportedId, exporting]);

  useEffect(() => {
    if (!active) return;
    const stored = readStored(PROFILE_STORAGE_KEY);
    if (stored && profiles.some((item) => item.id === stored)) setProfileId(stored);
  }, [active, profiles]);

  const allShops = useMemo(() => sources?.platforms.flatMap((platform) => platform.shops) ?? [], [sources]);

  // 初次进入或切换方案时，Joom 默认全选已授权店铺；其他平台沿用方案记忆。
  // 同一方案导出后更新默认值时，保留本次手动选择的店铺范围。
  useEffect(() => {
    if (!profile || !sources) return;
    const previous = appliedProfile.current;
    appliedProfile.current = profile;
    const sameProfile = previous?.id === profile.id;
    if (sameProfile && JSON.stringify(previous.defaults) === JSON.stringify(profile.defaults)) return;
    const connected = allShops.filter((shop) => shop.connected).map(shopRefKey);
    const remembered = profile.defaults.shops.map(shopRefKey).filter((key) => connected.includes(key));
    const defaultJoomShops = sameProfile ? [] : allShops.filter((shop) => shop.connected && shop.platform === 'joom').map(shopRefKey);
    setShopKeys(new Set([...(remembered.length ? remembered : connected), ...defaultJoomShops]));
    setStatuses(new Set(profile.defaults.statuses));
    setOnlyNew(profile.defaults.onlyNew);
    if (sameProfile) return;
    setOverrides({});
    setPolyesterTypes({});
    setSelectedImages({});
    setExcludedLineUids(new Set());
    previewSeq.current++;
    hasPreview.current = false;
    setPreview(null);
    setPreviewing(false);
    setPreviewError('');
    setSyncJob(null);
  }, [profile, sources, allShops]);

  const range = useMemo(
    () => (rangePreset === 'custom' ? { from: customFrom || undefined, to: customTo || undefined } : rangeForPreset(rangePreset)),
    [rangePreset, customFrom, customTo],
  );

  const query = useMemo<OrderQueryInput | null>(() => {
    if (!profile) return null;
    return {
      profileId: profile.id,
      shops: [...shopKeys].map(parseShopKey),
      statuses: ORDER_STATUSES.filter((status) => statuses.has(status)),
      ...(range.from ? { from: range.from } : {}),
      ...(range.to ? { to: range.to } : {}),
      onlyNew,
      showExported: true,
      overrides,
      polyesterTypes,
      selectedImages,
      excludedLineUids: [...excludedLineUids],
      sortOrder,
    };
  }, [profile, shopKeys, statuses, range, onlyNew, overrides, polyesterTypes, selectedImages, excludedLineUids, sortOrder]);
  const queryKey = JSON.stringify([query, profile?.updatedAt, exportedId]);

  const invalidReason = !query
    ? '请先在「高级设置」里创建导出方案'
    : !query.shops.length
      ? '请至少选择一家店铺'
      : !query.statuses.length
        ? '请至少选择一个订单状态'
        : range.from && range.to && range.from > range.to
          ? '开始日期不能晚于结束日期'
          : '';

  const runPreview = useCallback(async (input: OrderQueryInput) => {
    const seq = ++previewSeq.current;
    setPreviewing(true);
    setPreviewError('');
    try {
      const data = await api.previewOrders(input);
      if (seq === previewSeq.current && mounted.current) {
        setPreview(data);
        if (data.cloudSync) setCloudSync(data.cloudSync);
        setPreviewQueryKey(JSON.stringify([input, profile?.updatedAt, exportedId]));
      }
    } catch (error) {
      if (seq === previewSeq.current && mounted.current) setPreviewError(errorMessage(error));
    } finally {
      if (seq === previewSeq.current && mounted.current) setPreviewing(false);
    }
  }, [profile?.updatedAt, exportedId]);

  async function syncCloudMarks() {
    setCloudBusy(true);
    try {
      const status = await api.syncOrderCloud();
      if (!mounted.current) return;
      setCloudSync(status);
      if (query && !invalidReason && hasPreview.current) await runPreview(query);
    } catch (error) {
      if (mounted.current) setCloudSync((old) => ({ enabled: true, markCount: 0, pendingExports: 0, ...old, error: errorMessage(error) }));
    } finally {
      if (mounted.current) setCloudBusy(false);
    }
  }

  // 页面重新回到前台，以及停留期间，每分钟更新一次已导出标记。
  useEffect(() => {
    if (!active || exporting || !query || invalidReason || !preview) return;
    const refresh = () => { if (!document.hidden) void runPreview(query); };
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [active, exporting, query, invalidReason, Boolean(preview), runPreview]);

  useEffect(() => {
    hasPreview.current = Boolean(preview);
  }, [preview]);

  // 店铺和方案就绪后自动读取本机已同步订单；进入页面、修改条件或导出结束都会更新。
  // 不触发平台订单同步，刷新页面也无需再次手动点击「查看已同步订单」。
  useEffect(() => {
    if (!active || exporting || !query || invalidReason) return;
    setPreviewing(true);
    const timer = window.setTimeout(() => void runPreview(query), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, queryKey, exporting]);

  async function syncAndPreview() {
    if (!query || invalidReason) {
      showFeedback(invalidReason, 'error');
      return;
    }
    setSyncing(true);
    try {
      let job = await api.syncOrders(query.shops, query.from);
      setSyncJob(job);
      while ((job.status === 'queued' || job.status === 'running') && mounted.current) {
        await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
        job = await api.orderSyncJob(job.id);
        if (mounted.current) setSyncJob(job);
      }
      if (!mounted.current) return;
      if (job.status === 'failed') showFeedback('同步失败，下面列出了各店铺的原因；预览用的是之前同步的数据', 'error');
      else if (job.status === 'partial') showFeedback('部分店铺同步失败，其余店铺已更新', 'info');
      void loadSources();
      await runPreview(query);
    } catch (error) {
      showFeedback(errorMessage(error), 'error');
    } finally {
      if (mounted.current) setSyncing(false);
    }
  }

  async function previewLocal() {
    if (!query || invalidReason) {
      showFeedback(invalidReason, 'error');
      return;
    }
    await runPreview(query);
  }

  async function changeMaterial(lines: OrderPreviewLine[], material: ProductMaterial) {
    const line = lines[0];
    setOverrides((current) => ({ ...current, ...Object.fromEntries(lines.map((item) => [item.uid, material])) }));
    setPolyesterTypes((current) => ({ ...current, ...Object.fromEntries(lines.map((item) => [item.uid, null])) }));
    if (!remember || material === 'unknown' || !(line.productId || line.productSku)) return;
    setSavingMaterial(true);
    try {
      await api.saveOrderMaterialRule({
        platform: line.platform, productId: line.productId, productSku: line.productSku, title: line.title, material, polyesterType: null,
      });
      showFeedback(`已记住：这个商品以后按「${materialLabel(material)}」导出`);
    } catch (error) {
      showFeedback(errorMessage(error), 'error');
    } finally { if (mounted.current) setSavingMaterial(false); }
  }

  async function changePolyesterType(lines: OrderPreviewLine[], polyesterType: PolyesterType | null) {
    if (!lines.length) return;
    setPolyesterTypes((current) => ({ ...current, ...Object.fromEntries(lines.map((line) => [line.uid, polyesterType])) }));
    const label = polyesterType ? `设为「${POLYESTER_TYPE_LABELS[polyesterType]}」` : '清除聚酯类型';
    const products = [...new Map(lines.filter((line) => line.productId || line.productSku)
      .map((line) => [JSON.stringify([line.platform, line.productId ? 'id' : 'sku', line.productId || line.productSku]), line])).values()];
    if (!remember || !products.length) {
      showFeedback(`本次已为 ${lines.length} 行商品${label}`);
      return;
    }
    setSavingMaterial(true);
    try {
      await api.saveOrderMaterialRules(products.map((line) => ({
        platform: line.platform, productId: line.productId, productSku: line.productSku, title: line.title,
        material: 'polyester', polyesterType,
      })));
      showFeedback(`已为 ${lines.length} 行商品${label}，并记住 ${products.length} 个商品的选择`);
    } catch (error) {
      showFeedback(`本次选择已应用，但未能记住：${errorMessage(error)}`, 'error');
    } finally { if (mounted.current) setSavingMaterial(false); }
  }

  function changeImages(lines: OrderPreviewLine[], images: string[]) {
    setSelectedImages((current) => ({ ...current, ...Object.fromEntries(lines.map((line) => [line.uid, images])) }));
  }

  function changeExport(lines: OrderPreviewLine[], checked: boolean) {
    setExcludedLineUids((current) => {
      const next = new Set(current);
      for (const line of lines) {
        if (checked) next.delete(line.uid);
        else next.add(line.uid);
      }
      return next;
    });
  }

  function toggleShop(key: string, on: boolean) {
    setShopKeys((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleStatus(status: OrderStatus) {
    setStatuses((current) => {
      const next = new Set(current);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  }

  const busy = syncing || exporting;
  const cloudBlocked = !cloudSync ? '正在检查云端导出标记…'
    : cloudSync.enabled ? cloudSync.error || (cloudSync.pendingExports ? '有导出批次待确认，请先同步云端标记。' : !cloudSync.lastSyncedAt ? '请先同步云端标记。' : '') : '';

  // 云端标记正常时只在筛选卡片里显示一行状态；同步失败或有待确认批次时才单独提醒。
  const cloudAlert = Boolean(cloudSync?.enabled && (cloudSync.error || cloudSync.pendingExports));

  return (
    <div className="orders-export" hidden={!active}>
      {cloudAlert && cloudSync && (
        <section className="orders-card orders-cloud-alert" role="alert">
          <div>
            <h3>{cloudSync.error ? '云端导出标记未同步，暂不能导出' : `有 ${cloudSync.pendingExports} 个导出批次待确认`}</h3>
            {cloudSync.error && <p>{cloudSync.error}（仍可查看本机订单）</p>}
            {Boolean(cloudSync.pendingExports) && <p>有 {cloudSync.pendingExports} 个批次待确认；文件已保留，同步成功后可到「导出记录」下载。</p>}
            {cloudSync.notice && <p>{cloudSync.notice}</p>}
          </div>
          <button type="button" className="ghost" disabled={cloudBusy || busy} onClick={() => void syncCloudMarks()}>{cloudBusy ? '正在同步…' : '同步云端标记'}</button>
        </section>
      )}
      <section className="orders-card orders-filters" aria-label="导出条件">
        <div className="orders-filter-row">
          <span className="orders-filter-label">店铺</span>
          <div className="orders-shop-groups" role="group" aria-label="店铺">
            {sourcesError && <span className="orders-error-text">{sourcesError}</span>}
            {!sources && !sourcesError && <span className="orders-hint">正在读取店铺…</span>}
            {sources?.platforms.map((platform) => (
              <div key={platform.platform} className="orders-shop-group">
                <span className="orders-platform">{platform.label}</span>
                {platform.error && <span className="orders-error-text">读取店铺失败：{platform.error}</span>}
                {platform.shops.length === 0 && <span className="orders-hint">还没有店铺</span>}
                {platform.shops.map((shop) => (
                  <ShopOption
                    key={shopRefKey(shop)}
                    shop={shop}
                    checked={shopKeys.has(shopRefKey(shop))}
                    disabled={busy}
                    onToggle={(on) => toggleShop(shopRefKey(shop), on)}
                  />
                ))}
                {/* 连接设置只在读取失败、没有店铺或同步失败时出现 */}
                {platform.platform === 'mercadolibre'
                  && (Boolean(platform.error) || !platform.shops.length || platform.shops.some((shop) => Boolean(shop.lastError)))
                  && <Link className="orders-shop-link" to="/miaoshou/settings">妙手连接设置</Link>}
              </div>
            ))}
          </div>
          <div className="orders-filters-side">
            <button
              type="button"
              className="orders-sync-button"
              disabled={busy || Boolean(invalidReason)}
              title={`从平台拉取最新订单；首次同步回溯 ${sources?.lookbackDays ?? 30} 天，选更早的日期会自动补拉`}
              onClick={() => void syncAndPreview()}
            >
              <span className={syncing ? 'orders-spin' : undefined} aria-hidden="true"><PlannerIcon name="repeat" size={14} /></span>
              {syncing ? '正在同步…' : '同步订单'}
            </button>
            {invalidReason
              ? <span className="orders-error-text">{invalidReason}</span>
              : !cloudAlert && <CloudStatus status={cloudSync} busy={cloudBusy} disabled={busy} onSync={() => void syncCloudMarks()} />}
          </div>
        </div>

        <div className="orders-filter-row">
          <span className="orders-filter-label">条件</span>
          <div className="orders-conditions">
            <div className="orders-condition">
              <span className="orders-condition-name" id="orders-profile-label">方案</span>
              <select
                className="orders-select"
                aria-labelledby="orders-profile-label"
                title={profile ? describeProfile(profile) : undefined}
                value={profile?.id ?? ''}
                onChange={(event) => {
                  setProfileId(event.target.value);
                  writeStored(PROFILE_STORAGE_KEY, event.target.value);
                }}
              >
                {profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button type="button" className="orders-text-button" onClick={onManageProfiles}>管理方案</button>
            </div>
            <div className="orders-condition">
              <span className="orders-condition-name">下单时间</span>
              <div className="orders-segmented" role="group" aria-label="下单时间">
                {ORDER_RANGE_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={rangePreset === item.id}
                    className={rangePreset === item.id ? 'on' : ''}
                    onClick={() => setRangePreset(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {rangePreset === 'custom' && (
                <span className="orders-dates">
                  <input type="date" value={customFrom} max={customTo || undefined} onChange={(event) => setCustomFrom(event.target.value)} aria-label="开始日期" />
                  <span>至</span>
                  <input type="date" value={customTo} min={customFrom || undefined} onChange={(event) => setCustomTo(event.target.value)} aria-label="结束日期" />
                </span>
              )}
              {rangePreset !== 'custom' && range.from && (
                <span className="orders-hint" title="北京时间">{range.from === range.to ? range.from : `${range.from} 至 ${range.to}`}</span>
              )}
            </div>
            <div className="orders-condition">
              <span className="orders-condition-name">订单状态</span>
              <div className="orders-chips" role="group" aria-label="订单状态">
                {ORDER_STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={statuses.has(status)}
                    className={`orders-chip${statuses.has(status) ? ' on' : ''}`}
                    onClick={() => toggleStatus(status)}
                  >
                    {ORDER_STATUS_LABELS[status]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
        {!cloudAlert && cloudSync?.notice && <p className="orders-hint orders-cloud-notice">{cloudSync.notice}</p>}

        {syncJob && <SyncProgress job={syncJob} />}
      </section>

      {/* 已同步订单会在进入页面、修改条件和每分钟自动刷新，只在读取失败时提供手动重试 */}
      {previewError && (
        <div className="error">
          读取已同步订单失败：{previewError}{' '}
          <button type="button" className="ghost orders-small" disabled={busy || previewing} onClick={() => void previewLocal()}>重试</button>
        </div>
      )}
      {!preview && previewing && <div className="orders-loading">正在读取本机已同步订单…</div>}

      {preview && (
        <PreviewPanel
          preview={preview}
          active={active}
          refreshing={previewing || previewQueryKey !== queryKey || savingMaterial}
          blockedReason={invalidReason || previewError || cloudBlocked}
          exporting={exporting}
          remember={remember}
          onlyNew={onlyNew}
          onOnlyNewChange={setOnlyNew}
          selectedImages={selectedImages}
          excludedLineUids={excludedLineUids}
          sortOrder={sortOrder}
          onSortChange={setSortOrder}
          onChangeExport={changeExport}
          onRememberChange={(value) => {
            setRemember(value);
            writeStored(REMEMBER_KEY, value ? '1' : '0');
          }}
          onChangeMaterial={(lines, material) => void changeMaterial(lines, material)}
          onChangePolyesterType={(lines, type) => void changePolyesterType(lines, type)}
          onChangeImages={changeImages}
          disabled={busy || savingMaterial}
          onExport={() => { if (query && !invalidReason) void startOrderExport(query); }}
        />
      )}

    </div>
  );
}

function ShopOption({ shop, checked, disabled, onToggle }: {
  shop: OrderSourceShopInfo;
  checked: boolean;
  disabled: boolean;
  onToggle: (on: boolean) => void;
}) {
  const stale = shop.connected && !shop.lastError && isStaleSync(shop.lastSyncedAt);
  const status = !shop.connected
    ? shop.configured ? '未授权' : '缺凭证'
    : shop.lastError
      ? '上次同步失败'
      : shop.lastSyncedAt
        ? `${shop.orderCount} 单 · ${relativeTime(shop.lastSyncedAt)}同步`
        : '还没同步过';
  const title = shop.lastError
    ? `上次同步失败：${shop.lastError}`
    : shop.lastSyncedAt ? `上次同步 ${formatChinaDateTime(shop.lastSyncedAt)}（北京时间）${stale ? '，已经超过 12 小时，导出前建议先同步订单' : ''}` : undefined;
  return (
    <label
      className={`orders-shop${checked ? ' on' : ''}${shop.connected ? '' : ' off'}${shop.lastError ? ' warn' : ''}${stale ? ' stale' : ''}`}
      title={title}
    >
      <input type="checkbox" checked={checked} disabled={disabled || !shop.connected} onChange={(event) => onToggle(event.target.checked)} />
      <span className="orders-shop-name">{shop.shopName}</span>
      <small>{status}</small>
      {!shop.connected && <Link className="orders-shop-link" to={shop.platform === 'mercadolibre' ? '/miaoshou/settings' : '/settings?tab=shops'}>去授权</Link>}
    </label>
  );
}

function SyncProgress({ job }: { job: OrderSyncJob }) {
  const text = (shop: OrderSyncJob['shops'][number]) => {
    switch (shop.status) {
      case 'pending': return '等待中';
      case 'running': return `正在拉取… 已获取 ${shop.fetched} 单`;
      case 'succeeded': return shop.fetched ? `完成，更新了 ${shop.fetched} 单` : '完成，没有新变化';
      default: return `失败：${shop.error ?? '未知原因'}`;
    }
  };
  return (
    <div className="orders-sync" aria-live="polite">
      {job.shops.map((shop) => (
        <div key={`${shop.platform}::${shop.shopId}`} className={`orders-sync-row ${shop.status}`}>
          <span className="orders-sync-dot" />
          <span className="orders-sync-shop">{shop.shopName}</span>
          <span>{text(shop)}</span>
        </div>
      ))}
    </div>
  );
}

/** 云端导出标记正常时的一行状态；出错或有待确认批次时由顶部提醒卡片显示。 */
function CloudStatus({ status, busy, disabled, onSync }: {
  status: OrderCloudSyncStatus | null;
  busy: boolean;
  disabled: boolean;
  onSync: () => void;
}) {
  if (!status) return <span className="orders-hint">正在检查云端导出标记…</span>;
  if (!status.enabled) return <span className="orders-hint" title="已导出标记只保存在这台电脑">云端共享未启用，导出标记仅存本机</span>;
  return (
    <span
      className="orders-cloud-line"
      title={`共 ${status.markCount} 条订单商品标记；其他设备导出过的订单会自动跳过。Excel 文件保存在导出时使用的电脑上。${status.lastSyncedAt ? `\n上次同步 ${formatChinaDateTime(status.lastSyncedAt)}` : ''}`}
    >
      <i aria-hidden="true" data-on={status.lastSyncedAt ? '' : undefined} />
      {status.lastSyncedAt ? `导出标记已同步 · ${relativeTime(status.lastSyncedAt)}` : '导出标记尚未同步'}
      <button type="button" className="orders-text-button" disabled={busy || disabled} onClick={onSync}>{busy ? '同步中…' : '同步'}</button>
    </span>
  );
}

function PreviewPanel({ preview, active, refreshing, blockedReason, exporting, remember, onlyNew, onOnlyNewChange, selectedImages,
  excludedLineUids, sortOrder, onSortChange, onChangeExport,
  onRememberChange, onChangeMaterial, onChangePolyesterType, onChangeImages, onExport, disabled,
}: {
  preview: OrderPreview;
  active: boolean;
  refreshing: boolean;
  blockedReason: string;
  exporting: boolean;
  remember: boolean;
  onlyNew: boolean;
  onOnlyNewChange: (value: boolean) => void;
  selectedImages: Record<string, string[]>;
  excludedLineUids: Set<string>;
  sortOrder: OrderSortOrder;
  onSortChange: (value: OrderSortOrder) => void;
  onChangeExport: (lines: OrderPreviewLine[], checked: boolean) => void;
  onRememberChange: (value: boolean) => void;
  onChangeMaterial: (lines: OrderPreviewLine[], material: ProductMaterial) => void;
  onChangePolyesterType: (lines: OrderPreviewLine[], type: PolyesterType | null) => void;
  onChangeImages: (lines: OrderPreviewLine[], images: string[]) => void;
  onExport: () => void;
  disabled: boolean;
}) {
  const [view, setView] = useState<'list' | 'cards'>('list');
  const [materialFilter, setMaterialFilter] = useState('all');
  const [exportFilter, setExportFilter] = useState<ExportFilter>(() => defaultExportFilter(onlyNew));
  const listTop = useRef<HTMLDivElement>(null);
  useEffect(() => { if (active) setView('list'); }, [active]);
  // 跳过已导出时默认只看还没导出的行；允许重复导出时显示全部。
  useEffect(() => { setExportFilter(defaultExportFilter(onlyNew)); }, [onlyNew]);
  const items = useMemo(() => preview.buckets.flatMap((bucket) => bucket.lines.map((line) => ({ line, bucket })))
    .sort((a, b) => compareOrderLines(a.line, b.line, sortOrder)), [preview, sortOrder]);
  const facets = useMemo(
    () => previewFacets(items, preview.buckets, { materialFilter, exportFilter, onlyNew, excluded: excludedLineUids }),
    [items, preview.buckets, materialFilter, exportFilter, onlyNew, excludedLineUids],
  );
  const filtered = items.filter((item) => matchesMaterialFilter(item, materialFilter, onlyNew, excludedLineUids)
    && matchesExportFilter(item.line, exportFilter));
  const canSelect = ({ bucket, line }: typeof items[number]) => !bucket.excluded && (!onlyNew || !line.exportedAt);
  const eligible = filtered.filter(canSelect).map(({ line }) => line);
  const ready = items.filter(canSelect);
  const pending = items.filter(({ bucket, line }) => bucket.excluded && (!onlyNew || !line.exportedAt)).length;
  const selected = ready.filter(({ line }) => !excludedLineUids.has(line.uid));
  const missingTypes = selected.filter(({ line }) => line.material === 'polyester' && !line.polyesterType).length;
  const quantity = selected.reduce((sum, { line }) => sum + line.quantity, 0);
  const orders = new Set(selected.map(({ line }) => JSON.stringify([line.platform, line.shopId, line.orderId]))).size;
  const skipped = ready.length - selected.length;
  const exportedCount = items.filter(({ line }) => line.exportedAt).length;
  const bulkPolyester = eligible.filter((line) => line.material === 'polyester' && !excludedLineUids.has(line.uid));
  const checkedEligible = eligible.filter((line) => !excludedLineUids.has(line.uid)).length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = checkedEligible > 0 && checkedEligible < eligible.length;
  });
  const exportDetail = preview.files.length && selected.length
    ? [
      `将生成 ${preview.files.length} 个 Excel`,
      pending ? `${pending} 行待确认材质，不导出` : '',
      onlyNew && exportedCount ? `已跳过已导出 ${exportedCount} 行` : '',
      skipped ? `本次跳过 ${skipped} 行` : '',
    ].filter(Boolean).join(' · ')
    : ready.length ? '请勾选需要导出的商品'
      : exportedCount && !pending ? '这些订单已经导出，可到「导出记录」下载原文件'
        : '没有可导出的订单，请先确认材质';
  const unknownBucket = preview.buckets.find((bucket) => bucket.excluded && bucket.lines.length);

  function showRows(material: string, status: ExportFilter = exportFilter) {
    setMaterialFilter(material);
    setExportFilter(status);
    window.requestAnimationFrame(() => listTop.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  return (
    <section className={`orders-card orders-preview${refreshing ? ' refreshing' : ''}`} aria-label="导出预览">
      {preview.warnings.length > 0 && <ul className="orders-warnings">{preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      {(pending > 0 || missingTypes > 0) && (
        <div className="orders-todo" role="status">
          <strong>导出前还要处理</strong>
          {pending > 0 && unknownBucket && (
            <button type="button" className="orders-todo-item" onClick={() => showRows(unknownBucket.key, defaultExportFilter(onlyNew))}>
              <b>{pending}</b> 行材质待确认 <span>只看这些 →</span>
            </button>
          )}
          {missingTypes > 0 && (
            <button type="button" className="orders-todo-item" onClick={() => showRows(NEED_TYPE_FILTER, defaultExportFilter(onlyNew))}>
              <b>{missingTypes}</b> 行聚酯纤维没选平板 / 针眼 <span>只看这些 →</span>
            </button>
          )}
        </div>
      )}
      <div className="orders-item-toolbar" ref={listTop}>
        <div className="orders-chips" role="group" aria-label="筛选商品材质">
          <button type="button" className={`orders-chip${materialFilter === 'all' ? ' on' : ''}`} aria-pressed={materialFilter === 'all'} onClick={() => setMaterialFilter('all')}>全部 {facets.all}</button>
          {facets.materials.filter((facet) => preview.buckets.find((bucket) => bucket.key === facet.key)?.lines.length).map((facet) => (
            <button
              type="button"
              key={facet.key}
              className={`orders-chip${materialFilter === facet.key ? ' on' : ''}${facet.pending ? ' attention' : ''}`}
              aria-pressed={materialFilter === facet.key}
              title={facet.pending ? `${facet.pending} 行要先确认材质才能导出` : undefined}
              onClick={() => setMaterialFilter(facet.key)}
            >
              {facet.label} {facet.count}
            </button>
          ))}
          {(facets.needType > 0 || materialFilter === NEED_TYPE_FILTER) && (
            <button
              type="button"
              className={`orders-chip attention${materialFilter === NEED_TYPE_FILTER ? ' on' : ''}`}
              aria-pressed={materialFilter === NEED_TYPE_FILTER}
              title="已勾选的聚酯纤维商品要选平板或针眼才能导出"
              onClick={() => setMaterialFilter(NEED_TYPE_FILTER)}
            >
              缺聚酯类型 {facets.needType}
            </button>
          )}
        </div>
        <div className="orders-item-toolbar-controls">
          <select className="orders-select" aria-label="按导出状态筛选" value={exportFilter} onChange={(event) => setExportFilter(event.target.value as ExportFilter)}>
            <option value="all">全部状态 {facets.exportCounts.all}</option>
            <option value="new">未导出 {facets.exportCounts.new}</option>
            <option value="exported">已导出 {facets.exportCounts.exported}</option>
          </select>
          <select className="orders-select" aria-label="订单时间排序" value={sortOrder} disabled={disabled} onChange={(event) => onSortChange(event.target.value as OrderSortOrder)}>
            <option value="platform">平台顺序（Joom 批准时间 ↓）</option><option value="oldest">最早下单在前</option><option value="newest">最新下单在前</option>
          </select>
          <div className="orders-segmented" role="group" aria-label="订单视图">
            <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}>列表</button>
            <button type="button" className={view === 'cards' ? 'on' : ''} aria-pressed={view === 'cards'} onClick={() => setView('cards')}>卡片</button>
          </div>
        </div>
      </div>
      <div className="orders-bulk-bar">
        {eligible.length > 0 && (
          <label className="orders-check" title="勾选或取消当前筛选下所有可导出的商品；导出时包含所有材质中已勾选的商品">
            <input ref={selectAll} type="checkbox" checked={checkedEligible === eligible.length} disabled={disabled} onChange={(event) => onChangeExport(eligible, event.target.checked)} />
            全选当前筛选（{eligible.length} 行）
          </label>
        )}
        {filtered.some(({ line }) => line.material === 'polyester') && (
          <div className="orders-bulk-polyester" role="group" aria-label="批量设置聚酯类型" title="作用于当前筛选中已勾选的聚酯商品，设置后仍可逐行修改">
            <span>已勾选聚酯 {bulkPolyester.length} 行，一键设为</span>
            <button type="button" className="ghost orders-small" disabled={disabled || refreshing || !bulkPolyester.length} onClick={() => onChangePolyesterType(bulkPolyester, 'pinhole')}>针眼</button>
            <button type="button" className="ghost orders-small" disabled={disabled || refreshing || !bulkPolyester.length} onClick={() => onChangePolyesterType(bulkPolyester, 'flat')}>平板</button>
          </div>
        )}
        <label className="orders-check orders-bulk-push" title="其他方案或其他电脑导出过的订单也会自动跳过">
          <input type="checkbox" checked={onlyNew} disabled={disabled} onChange={(event) => onOnlyNewChange(event.target.checked)} />跳过已导出订单
        </label>
        <label className="orders-check" title="修改材质或聚酯类型后记住，以后同一商品自动使用">
          <input type="checkbox" checked={remember} disabled={disabled} onChange={(event) => onRememberChange(event.target.checked)} />记住商品材质
        </label>
      </div>
      {!onlyNew && <p className="orders-warn-text" role="status">当前允许重复导出，已导出的商品也会参与勾选。仅需再次下载时，请直接到「导出记录」下载原文件。</p>}
      {filtered.length > 0 && <OrderItems key={`${materialFilter}:${exportFilter}:${view}`} items={filtered} view={view} onlyNew={onlyNew} sortOrder={sortOrder} excludedLineUids={excludedLineUids} selectedImages={selectedImages} onChangeExport={onChangeExport} onChangeMaterial={onChangeMaterial} onChangePolyesterType={onChangePolyesterType} onChangeImages={onChangeImages} disabled={disabled} />}
      {items.length > 0 && filtered.length === 0 && (
        <div className="orders-empty">
          {materialFilter === NEED_TYPE_FILTER ? '已勾选的聚酯商品都选好了平板或针眼。' : '当前筛选下没有商品。'}
          <button type="button" className="orders-text-button" onClick={() => { setMaterialFilter('all'); setExportFilter(defaultExportFilter(onlyNew)); }}>查看全部</button>
        </div>
      )}
      {preview.totals.lines === 0 && <div className="orders-empty">没有符合条件的订单，请检查店铺、日期和订单状态。</div>}
      <div className="orders-export-bar">
        <div className="orders-export-files" role="status">
          <strong>已选 {orders} 单 · {quantity} 件{refreshing ? <span className="orders-refreshing"> · 正在更新…</span> : null}</strong>
          <span title={preview.files.map((file) => file.name).join('\n')}>{exportDetail}</span>
          {blockedReason && <span className="orders-warn-text">{blockedReason}</span>}
        </div>
        {missingTypes > 0 && !exporting
          ? (
            <button type="button" className="orders-export-button attention" disabled={disabled} onClick={() => showRows(NEED_TYPE_FILTER, defaultExportFilter(onlyNew))} title="已勾选的聚酯商品要选平板或针眼才能导出，点这里只看这些行">
              先选 {missingTypes} 行聚酯类型
            </button>
          )
          : (
            <button type="button" className="orders-export-button" disabled={disabled || exporting || refreshing || Boolean(blockedReason) || !selected.length || !preview.files.length} onClick={onExport}>
              <PlannerIcon name="download" size={15} />
              {exporting ? '正在下载图片并导出…' : `导出已选商品（${quantity} 件）`}
            </button>
          )}
      </div>
    </section>
  );
}

export function ExportResult({ record, downloading, downloadFailedIds }: { record: OrderExportRecord; downloading: boolean; downloadFailedIds: string[] }) {
  return (
    <section className="orders-card orders-result">
      <div className="orders-result-head">
        <span className="orders-result-icon" aria-hidden="true">✓</span>
        <div>
          <h3 role="status">{`已生成 ${record.files.length} 个 Excel 文件`}{downloading ? ' · 正在下载' : downloadFailedIds.length ? ` · ${downloadFailedIds.length} 个下载失败` : ' · 已开始下载'}</h3>
          <span className="orders-hint">
            {formatChinaDateTime(record.createdAt)} · 方案「{record.profileName}」 · 这些订单已标记为导出过
          </span>
        </div>
        {record.files.length > 1 && (
          <a className="orders-link-button ghost" href={api.orderExportZipUrl(record.id)} download={record.zipName} title="把这次的所有 Excel 打成一个压缩包下载">
            <PlannerIcon name="download" size={14} />打包下载全部
          </a>
        )}
      </div>
      {record.files.some((file) => file.lowResolutionImages) && <p className="orders-hint">部分所选源图不足 240 像素，已保留现有清晰度。可重新同步获取高清图，或另选更清晰的图片后再次导出。</p>}
      <ul className="orders-files">
        {record.files.map((file) => (
          <li key={file.id}>
            <span className="orders-file-name">{file.name}</span>
            <span className="orders-hint">{file.orderCount} 单 · {file.quantity} 件 · {fileSize(file.size)}{file.lowResolutionImages ? ` · ${file.lowResolutionImages} 张源图偏小` : ''}</span>
            {downloadFailedIds.includes(file.id)
              ? <button type="button" className="ghost orders-small" disabled={downloading} onClick={() => void retryOrderExportFile(file)}>重试下载</button>
              : <a className="orders-link-button ghost" href={api.orderExportFileUrl(record.id, file.id)} download={file.name}>下载文件</a>}
          </li>
        ))}
      </ul>
    </section>
  );
}
