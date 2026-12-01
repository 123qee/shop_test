import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CategoryRequirements, CollectDefaults, PresetsConfig } from '@shared/types';
import { api } from '../../api';
import { CategoryPicker } from '../../CategoryPicker';
import { categoryLabelFor, splitCategoryPath, type CatOption } from '../../categories';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { showFeedback } from '../../feedback';
import {
  ADULT_SIZES,
  KIDS_SIZES,
  SEVERITY_LABEL,
  hasSize,
  isKnownColor,
  isStandardSize,
  mergeSizes,
  newLocalId,
  normalizePresetSize,
  parseTargetSizes,
  previewPrice,
  sameSizes,
  severityKind,
  sizeKey,
  sizeSummary,
  sortBySeverity,
  toggleSize,
  type TemplateErrors,
} from './settings-model';
import { Card, Field, MapEditor, NumberInput, Segmented, errorText } from './settings-ui';

export type DefaultsPatch = Partial<CollectDefaults> | ((defaults: CollectDefaults) => Partial<CollectDefaults>);

interface SectionProps {
  defaults: CollectDefaults;
  errors: TemplateErrors;
  onPatch: (patch: DefaultsPatch) => void;
}

interface LibraryProps {
  config: PresetsConfig;
  onConfigChange: (updater: (config: PresetsConfig) => PresetsConfig) => void;
}

// ---- 价格与币种 ----

const CURRENCIES = ['USD', 'EUR', 'GBP', 'RUB', 'CNY'];
const SAMPLE_SOURCE_PRICE = 100;

export function PriceSection({ defaults: d, errors, onPatch }: SectionProps) {
  const id = useId();
  const hiddenError = d.priceMode === 'fixed' ? errors.priceMultiplier : errors.fixedPrice;
  return (
    <Card id="jset-sec-price" title="价格与币种" description="新采集的商品按这里的规则生成每个变体的售价">
      <div className="jset-grid">
        <Field label="定价方式" wide error={hiddenError}>
          <Segmented
            label="定价方式"
            value={d.priceMode}
            onChange={(priceMode) => onPatch({ priceMode })}
            options={[
              { value: 'multiply', label: '采集价 × 倍率' },
              { value: 'fixed', label: '统一固定价' },
            ]}
          />
        </Field>
        {d.priceMode === 'fixed' ? (
          <Field label="固定价格" htmlFor={`${id}-fixed`} error={errors.fixedPrice} help="所有变体使用同一个售价">
            <NumberInput id={`${id}-fixed`} value={d.fixedPrice} suffix={d.currency} invalid={Boolean(errors.fixedPrice)} onChange={(v) => v !== undefined && onPatch({ fixedPrice: v })} />
          </Field>
        ) : (
          <Field label="倍率" hint="含汇率和利润" htmlFor={`${id}-mul`} error={errors.priceMultiplier} help="例：MXN → USD 约 0.05，再加价 1.5 倍，就填 0.075">
            <NumberInput id={`${id}-mul`} value={d.priceMultiplier} prefix="×" invalid={Boolean(errors.priceMultiplier)} onChange={(v) => v !== undefined && onPatch({ priceMultiplier: v })} />
          </Field>
        )}
        <Field label="币种" hint="须与 Joom 账户币种一致" htmlFor={`${id}-cur`} error={errors.currency}>
          <input
            id={`${id}-cur`}
            className={`jset-input jset-mono${errors.currency ? ' invalid' : ''}`}
            list={`${id}-currencies`}
            autoComplete="off"
            value={d.currency}
            onChange={(e) => onPatch({ currency: e.target.value.toUpperCase().trim() })}
          />
          <datalist id={`${id}-currencies`}>
            {CURRENCIES.map((c) => <option key={c} value={c} />)}
          </datalist>
        </Field>
        <Field label="建议零售价" hint="msrPrice · 可选" htmlFor={`${id}-msr`} error={errors.msrPrice} help="设置后覆盖采集到的建议零售价">
          <NumberInput id={`${id}-msr`} optional value={d.msrPrice} suffix={d.currency} placeholder="不设置" invalid={Boolean(errors.msrPrice)} onChange={(v) => onPatch({ msrPrice: v })} />
        </Field>
      </div>
      <div className="jset-preview" aria-live="polite">
        <span className="jset-preview-label">售价预览</span>
        {d.priceMode === 'fixed' ? (
          <span>每个变体 <b>{previewPrice(d, 0).toFixed(2)} {d.currency}</b></span>
        ) : (
          <span>采集价 <b>{SAMPLE_SOURCE_PRICE}</b> → 售价 <b>{previewPrice(d, SAMPLE_SOURCE_PRICE).toFixed(2)} {d.currency}</b></span>
        )}
        {d.msrPrice !== undefined && <span className="jset-preview-extra">建议零售价 {d.msrPrice} {d.currency}</span>}
      </div>
    </Card>
  );
}

// ---- 类目与属性 ----

const requirementsCache = new Map<string, Promise<CategoryRequirements>>();

function loadRequirements(categoryId: string): Promise<CategoryRequirements> {
  let pending = requirementsCache.get(categoryId);
  if (!pending) {
    pending = api.joomCategoryRequirements(categoryId);
    requirementsCache.set(categoryId, pending);
    pending.catch(() => requirementsCache.delete(categoryId));
  }
  return pending;
}

export function CategorySection({ defaults, onPatch, config, onConfigChange, categories }: SectionProps & LibraryProps & { categories: CatOption[] }) {
  const nativePrompt = useNativePrompt();
  const id = useId();
  const categoryId = defaults.categoryId;
  const favorites = config.categoryFavorites ?? [];
  const attributeTemplates = config.categoryAttributeTemplates ?? [];
  const values = defaults.attributes ?? {};
  const [requirements, setRequirements] = useState<CategoryRequirements | null>(null);
  const [loadState, setLoadState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [showOptional, setShowOptional] = useState(false);
  // 已经显示出来的可选属性在本次编辑中保持可见，避免清空输入时字段突然消失
  const pinned = useRef(new Set<string>());

  useEffect(() => {
    pinned.current = new Set();
    if (!categoryId) {
      setRequirements(null);
      setLoadState('idle');
      return;
    }
    let cancelled = false;
    setLoadState('loading');
    loadRequirements(categoryId)
      .then((result) => {
        if (cancelled) return;
        setRequirements(result);
        setLoadState('idle');
      })
      .catch((error) => {
        if (cancelled) return;
        setRequirements(null);
        setLoadError(errorText(error));
        setLoadState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [categoryId, reloadKey]);

  const attributes = useMemo(() => sortBySeverity(requirements?.attributes ?? []), [requirements]);
  const visible = attributes.filter((a) => {
    const show = showOptional || severityKind(a.severity) !== 'optional' || Boolean(values[a.attributeId]) || pinned.current.has(a.attributeId);
    if (show) pinned.current.add(a.attributeId);
    return show;
  });
  const hiddenCount = attributes.length - visible.length;
  const required = attributes.filter((a) => severityKind(a.severity) === 'required');
  const requiredDone = required.filter((a) => values[a.attributeId]?.trim()).length;
  const filledCount = attributes.filter((a) => values[a.attributeId]?.trim()).length;

  function setAttribute(attributeId: string, value: string) {
    onPatch((d) => {
      const next = { ...(d.attributes ?? {}) };
      if (value) next[attributeId] = value;
      else delete next[attributeId];
      return { attributes: Object.keys(next).length ? next : undefined };
    });
  }

  async function saveFavorite() {
    if (!categoryId) return;
    if (favorites.some((f) => f.categoryId === categoryId)) {
      showFeedback('这个类目已经在常用类目里了', 'info');
      return;
    }
    const known = categories.some((c) => c.id === categoryId);
    const suggested = known ? splitCategoryPath(categoryLabelFor(categories, categoryId)).leaf : '';
    const name = (await nativePrompt.prompt('给这个类目起个好记的名字，如「男装衬衫」', suggested))?.trim();
    if (!name) return;
    onConfigChange((c) => ({ ...c, categoryFavorites: [...(c.categoryFavorites ?? []), { id: newLocalId('fav'), name, categoryId }] }));
    showFeedback(`已收藏「${name}」，保存后生效`);
  }

  function removeFavorite(favoriteId: string, name: string) {
    onConfigChange((c) => ({ ...c, categoryFavorites: (c.categoryFavorites ?? []).filter((f) => f.id !== favoriteId) }));
    showFeedback(`已移除常用类目「${name}」，保存后生效`, 'info');
  }

  async function saveAttributeTemplate() {
    const attrs = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
    if (!Object.keys(attrs).length) return;
    const name = (await nativePrompt.prompt('属性模板名称，如「男士纯棉 T 恤」'))?.trim();
    if (!name) return;
    onConfigChange((c) => ({
      ...c,
      categoryAttributeTemplates: [...(c.categoryAttributeTemplates ?? []), { id: newLocalId('attr'), name, categoryId, attributes: attrs }],
    }));
    showFeedback(`已存为属性模板「${name}」，保存后生效`);
  }

  function applyAttributeTemplate(attrs: Record<string, string>, name: string) {
    onPatch((d) => ({ attributes: { ...(d.attributes ?? {}), ...attrs } }));
    showFeedback(`已套用属性模板「${name}」`);
  }

  function removeAttributeTemplate(templateId: string, name: string) {
    onConfigChange((c) => ({ ...c, categoryAttributeTemplates: (c.categoryAttributeTemplates ?? []).filter((t) => t.id !== templateId) }));
    showFeedback(`已移除属性模板「${name}」，保存后生效`, 'info');
  }

  const attributeName = (attributeId: string) => attributes.find((a) => a.attributeId === attributeId)?.attributeName ?? attributeId;

  return (
    <Card id="jset-sec-category" title="类目与属性" description="新采集的商品默认放进这个类目，并自动填好下面的属性（编辑页仍可修改）">
      <div className="jset-cat">
        <CategoryPicker categories={categories} value={categoryId} onChange={(next) => onPatch({ categoryId: next })} />
      </div>

      <div className="jset-subhead">
        <div>
          <strong>常用类目</strong>
          <small>点击切换</small>
        </div>
        <button type="button" className="ghost jset-btn-sm" onClick={() => void saveFavorite()} disabled={!categoryId}>☆ 收藏当前类目</button>
      </div>
      <div className="jset-chips">
        {favorites.map((f) => (
          <span key={f.id} className={`jset-chip removable${f.categoryId === categoryId ? ' on' : ''}`}>
            <button type="button" className="jset-chip-main" title={`${categoryLabelFor(categories, f.categoryId)} · ${f.categoryId}`} onClick={() => onPatch({ categoryId: f.categoryId })}>
              {f.name}
            </button>
            <button type="button" className="jset-chip-x" aria-label={`移除常用类目「${f.name}」`} title="移除" onClick={() => removeFavorite(f.id, f.name)}>×</button>
          </span>
        ))}
        {!favorites.length && <span className="jset-muted">收藏常用类目后，可以在这里一键切换</span>}
      </div>

      <div className="jset-divider" />

      <div className="jset-subhead">
        <div>
          <strong>类目属性默认值</strong>
          {requirements && attributes.length > 0 && (
            <small>
              已填 {filledCount} / {attributes.length} 项{required.length > 0 && <>，必填 <b className={requiredDone < required.length ? 'jset-warn-text' : undefined}>{requiredDone}/{required.length}</b></>}
            </small>
          )}
        </div>
        <button type="button" className="ghost jset-btn-sm" onClick={() => void saveAttributeTemplate()} disabled={!Object.values(values).some((v) => v.trim())}>
          存为属性模板
        </button>
      </div>

      {!categoryId && <p className="jset-muted">先选择类目，再设置属性默认值。</p>}
      {categoryId && loadState === 'loading' && <p className="jset-muted" role="status">正在读取该类目的属性要求…</p>}
      {categoryId && loadState === 'error' && (
        <div className="jset-notice" data-tone="error">
          <span>属性要求读取失败：{loadError}。确认当前店铺已连接 Joom 后重试。</span>
          <button type="button" className="ghost jset-btn-sm" onClick={() => { requirementsCache.delete(categoryId); setReloadKey((n) => n + 1); }}>重试</button>
        </div>
      )}
      {categoryId && loadState === 'idle' && requirements && !attributes.length && <p className="jset-muted">这个类目没有需要设置的属性。</p>}

      {visible.length > 0 && (
        <div className="jset-grid jset-attr-grid">
          {visible.map((a) => {
            const kind = severityKind(a.severity);
            const inputId = `${id}-attr-${a.attributeId}`;
            const listId = a.allowedValues?.length ? `${inputId}-values` : undefined;
            return (
              <div className="jset-field" key={a.attributeId}>
                <label className="jset-label" htmlFor={inputId}>
                  <span className="jset-attr-name" title={a.attributeName}>{a.attributeName}</span>
                  <span className={`jset-tag ${kind}`}>{SEVERITY_LABEL[kind] === '其他' ? a.severity : SEVERITY_LABEL[kind]}</span>
                </label>
                <input
                  id={inputId}
                  className="jset-input"
                  list={listId}
                  autoComplete="off"
                  value={values[a.attributeId] ?? ''}
                  placeholder={a.goodDescriptionSamples?.[0] ?? '填写默认值'}
                  onChange={(e) => setAttribute(a.attributeId, e.target.value)}
                />
                {listId && (
                  <datalist id={listId}>
                    {a.allowedValues!.map((v) => <option key={v} value={v} />)}
                  </datalist>
                )}
              </div>
            );
          })}
        </div>
      )}
      {(hiddenCount > 0 || showOptional) && attributes.some((a) => severityKind(a.severity) === 'optional') && (
        <button
          type="button"
          className="jset-link-btn"
          onClick={() => {
            if (showOptional) pinned.current = new Set();
            setShowOptional(!showOptional);
          }}
        >
          {showOptional ? '收起未填写的可选属性' : `显示其余 ${hiddenCount} 个可选属性`}
        </button>
      )}

      {(attributeTemplates.length > 0 || Object.keys(values).length > 0) && (
        <div className="jset-chips jset-attr-templates">
          <span className="jset-chips-label">属性模板</span>
          {attributeTemplates.map((t) => (
            <span key={t.id} className="jset-chip removable">
              <button
                type="button"
                className="jset-chip-main"
                title={Object.entries(t.attributes).map(([k, v]) => `${attributeName(k)}：${v}`).join('\n')}
                onClick={() => applyAttributeTemplate(t.attributes, t.name)}
              >
                {t.name}
                {t.categoryId && t.categoryId !== categoryId && <small>其他类目</small>}
              </button>
              <button type="button" className="jset-chip-x" aria-label={`删除属性模板「${t.name}」`} title="删除" onClick={() => removeAttributeTemplate(t.id, t.name)}>×</button>
            </span>
          ))}
          {!attributeTemplates.length && <span className="jset-muted">把常用的材质、性别、季节组合存为模板，编辑商品时可一键套用</span>}
        </div>
      )}

      <details className="jset-advanced" open={Boolean(defaults.storeId)}>
        <summary>高级：指定店铺 storeId</summary>
        <Field label="店铺 storeId" hint="可选" htmlFor={`${id}-store`} help="一般留空，跟随当前店铺档案里的 storeId">
          <input
            id={`${id}-store`}
            className="jset-input jset-mono"
            autoComplete="off"
            value={defaults.storeId ?? ''}
            placeholder="留空则跟随当前店铺"
            onChange={(e) => onPatch({ storeId: e.target.value.trim() || undefined })}
          />
        </Field>
      </details>
    </Card>
  );
}

// ---- 目标尺码 ----

function SizeRow({ label, options, sizes, onToggle }: { label: string; options: string[]; sizes: string[]; onToggle: (size: string) => void }) {
  return (
    <div className="jset-size-row">
      <span className="jset-size-label">{label}</span>
      <div className="jset-sizes" role="group" aria-label={`${label}尺码`}>
        {options.map((size) => {
          const on = hasSize(sizes, size);
          return (
            <button key={size} type="button" className={`jset-size${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onToggle(size)}>
              {size}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SizeSection({ defaults, errors, onPatch, config, onConfigChange }: SectionProps & LibraryProps) {
  const nativePrompt = useNativePrompt();
  const sizes = defaults.targetSizes ?? [];
  const sizeTemplates = config.sizeTemplates ?? [];
  const [input, setInput] = useState('');
  const parsed = input.trim() ? parseTargetSizes(input) : [];
  const custom = sizes.filter((size) => !isStandardSize(normalizePresetSize(size)));
  const setSizes = (next: string[]) => onPatch({ targetSizes: next });

  function addFromInput() {
    if (!parsed.length) return;
    setSizes(mergeSizes(sizes, parsed));
    setInput('');
  }

  async function saveAsTemplate() {
    if (!sizes.length) return;
    const name = (await nativePrompt.prompt('尺码模板名称，如「男装 2XS-3XL」', sizeSummary(sizes)))?.trim();
    if (!name) return;
    onConfigChange((c) => ({ ...c, sizeTemplates: [...(c.sizeTemplates ?? []), { id: newLocalId('size'), name, sizes: [...sizes] }] }));
    showFeedback(`已存为尺码模板「${name}」，保存后生效`);
  }

  function removeTemplate(templateId: string, name: string) {
    onConfigChange((c) => ({ ...c, sizeTemplates: (c.sizeTemplates ?? []).filter((t) => t.id !== templateId) }));
    showFeedback(`已移除尺码模板「${name}」，保存后生效`, 'info');
  }

  return (
    <Card
      id="jset-sec-sizes"
      title="目标尺码"
      description="按每个款式（颜色 + 款式图 + 其他规格）删除模板外的尺码、补齐缺少的尺码"
      actions={sizes.length > 0 ? <button type="button" className="ghost jset-btn-sm" onClick={() => setSizes([])}>清空</button> : undefined}
    >
      <div className={`jset-size-summary${sizes.length ? '' : ' empty'}`}>
        {sizes.length ? (
          <>
            <strong>已选 {sizes.length} 个</strong>
            <span>{sizes.join(' · ')}</span>
          </>
        ) : (
          <>
            <strong>未设置</strong>
            <span>保留采集到的全部尺码，不删除也不补齐</span>
          </>
        )}
      </div>

      <div className="jset-size-rows">
        <SizeRow label="成人" options={ADULT_SIZES} sizes={sizes} onToggle={(size) => setSizes(toggleSize(sizes, size))} />
        <SizeRow label="童装" options={KIDS_SIZES} sizes={sizes} onToggle={(size) => setSizes(toggleSize(sizes, size))} />
        <div className="jset-size-row">
          <span className="jset-size-label">其他</span>
          <div className="jset-sizes">
            {custom.map((size) => (
              <span key={size} className="jset-chip on removable">
                <span className="jset-chip-main">{size}</span>
                <button type="button" className="jset-chip-x" aria-label={`移除尺码 ${size}`} title="移除" onClick={() => setSizes(sizes.filter((s) => sizeKey(s) !== sizeKey(size)))}>×</button>
              </span>
            ))}
            <form className="jset-size-add" onSubmit={(e) => { e.preventDefault(); addFromInput(); }}>
              <input
                className="jset-input"
                value={input}
                placeholder="自定义尺码或范围，如 One Size、2XS-3XL"
                aria-label="添加尺码"
                onChange={(e) => setInput(e.target.value)}
              />
              <button type="submit" className="ghost jset-btn-sm" disabled={!parsed.length}>添加</button>
            </form>
          </div>
        </div>
      </div>
      {parsed.length > 1 && <p className="jset-help jset-size-parse">将添加 {parsed.length} 个：{parsed.join('、')}</p>}
      {errors.targetSizes && <p className="jset-error-text">{errors.targetSizes}</p>}

      <div className="jset-divider" />

      <div className="jset-subhead">
        <div>
          <strong>尺码模板库</strong>
          <small>点击套用，会替换当前已选尺码；所有模板共用</small>
        </div>
        <button type="button" className="ghost jset-btn-sm" onClick={() => void saveAsTemplate()} disabled={!sizes.length}>存为尺码模板</button>
      </div>
      <div className="jset-chips">
        {sizeTemplates.map((t) => (
          <span key={t.id} className={`jset-chip removable${sameSizes(t.sizes, sizes) ? ' on' : ''}`}>
            <button type="button" className="jset-chip-main" title={t.sizes.join(', ')} onClick={() => setSizes([...t.sizes])}>
              {t.name}
              <small>{t.sizes.length} 码</small>
            </button>
            <button type="button" className="jset-chip-x" aria-label={`删除尺码模板「${t.name}」`} title="删除" onClick={() => removeTemplate(t.id, t.name)}>×</button>
          </span>
        ))}
        {!sizeTemplates.length && <span className="jset-muted">还没有尺码模板，选好尺码后点「存为尺码模板」</span>}
      </div>
    </Card>
  );
}

// ---- 尺码 / 颜色映射 ----

export function MappingSection({ defaults, onPatch, joomColors }: SectionProps & { joomColors: string[] }) {
  const id = useId();
  const colorListId = `${id}-colors`;
  return (
    <Card id="jset-sec-mapping" title="尺码与颜色映射" description="把采集到的写法统一成 Joom 认可的值；点已有的一行可以修改">
      <div className="jset-grid">
        <div className="jset-field">
          <span className="jset-label">尺码映射</span>
          <MapEditor
            entries={defaults.sizeMap}
            onChange={(sizeMap) => onPatch({ sizeMap })}
            fromLabel="采集尺码"
            toLabel="Joom 尺码"
            fromPlaceholder="如 均码"
            toPlaceholder="如 One Size"
            emptyText="暂无尺码映射"
          />
        </div>
        <div className="jset-field">
          <span className="jset-label">
            颜色映射
            <small>常见俄语 / 中文色名已内置，只需补充遗漏的</small>
          </span>
          <MapEditor
            entries={defaults.colorMap}
            onChange={(colorMap) => onPatch({ colorMap })}
            fromLabel="采集颜色"
            toLabel="Joom 色名"
            fromPlaceholder="如 черный"
            toPlaceholder="如 Black"
            emptyText="暂无自定义颜色映射"
            toListId={colorListId}
            warn={(color) => (isKnownColor(color, joomColors) ? undefined : '不在 Joom 色表中')}
          />
          <datalist id={colorListId}>
            {joomColors.map((c) => <option key={c} value={c} />)}
          </datalist>
        </div>
      </div>
    </Card>
  );
}

// ---- 库存与物流 ----

export function LogisticsSection({ defaults: d, errors, onPatch }: SectionProps) {
  const id = useId();
  const dimensionError = errors.shippingLength ?? errors.shippingWidth ?? errors.shippingHeight;
  return (
    <Card id="jset-sec-logistics" title="库存与物流" description="可选项留空时不填充默认值">
      <div className="jset-grid three">
        <Field label="默认库存" htmlFor={`${id}-inv`} error={errors.inventory}>
          <NumberInput id={`${id}-inv`} integer value={d.inventory} suffix="件" invalid={Boolean(errors.inventory)} onChange={(v) => v !== undefined && onPatch({ inventory: v })} />
        </Field>
        <Field label="履约天数" hint="1~7 · 可选" htmlFor={`${id}-days`} error={errors.committedFulfillmentDays}>
          <NumberInput id={`${id}-days`} integer optional value={d.committedFulfillmentDays} suffix="天" placeholder="不设置" invalid={Boolean(errors.committedFulfillmentDays)} onChange={(v) => onPatch({ committedFulfillmentDays: v })} />
        </Field>
        <Field label="默认运费" hint="可选" htmlFor={`${id}-ship`} error={errors.shippingPrice} help="变体没有运费时填充">
          <NumberInput id={`${id}-ship`} optional value={d.shippingPrice} suffix={d.currency} placeholder="不设置" invalid={Boolean(errors.shippingPrice)} onChange={(v) => onPatch({ shippingPrice: v })} />
        </Field>
        <Field label="毛重" hint="可选" htmlFor={`${id}-weight`} error={errors.shippingWeight}>
          <NumberInput id={`${id}-weight`} optional value={d.shippingWeight} suffix="kg" placeholder="不设置" invalid={Boolean(errors.shippingWeight)} onChange={(v) => onPatch({ shippingWeight: v })} />
        </Field>
        <Field label="包装尺寸" hint="长 × 宽 × 高 · 可选" wide error={dimensionError}>
          <div className="jset-dims">
            <NumberInput optional value={d.shippingLength} suffix="cm" ariaLabel="长 cm" placeholder="长" onChange={(v) => onPatch({ shippingLength: v })} />
            <span aria-hidden="true">×</span>
            <NumberInput optional value={d.shippingWidth} suffix="cm" ariaLabel="宽 cm" placeholder="宽" onChange={(v) => onPatch({ shippingWidth: v })} />
            <span aria-hidden="true">×</span>
            <NumberInput optional value={d.shippingHeight} suffix="cm" ariaLabel="高 cm" placeholder="高" onChange={(v) => onPatch({ shippingHeight: v })} />
          </div>
        </Field>
      </div>
    </Card>
  );
}

// ---- 产品描述 ----

export function DescriptionSection({ defaults, onPatch }: SectionProps) {
  const text = defaults.description ?? '';
  return (
    <Card
      id="jset-sec-description"
      title="产品描述"
      description="填写后覆盖采集到的描述（纯文本）；留空则使用采集描述"
      actions={<span className="jset-count">{text.length} 字</span>}
    >
      <textarea
        className="jset-textarea jset-desc"
        rows={14}
        value={text}
        placeholder="留空则使用采集到的描述"
        aria-label="产品描述"
        onChange={(e) => onPatch({ description: e.target.value || undefined })}
      />
    </Card>
  );
}
