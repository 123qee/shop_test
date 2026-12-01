import { useEffect, useMemo, useRef, useState } from 'react';
import type { CollectDefaults, PresetsConfig, PresetTemplate } from '@shared/types';
import { splitCategoryPath, type CatOption } from '../../categories';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { showFeedback } from '../../feedback';
import {
  FACTORY_DEFAULTS,
  newLocalId,
  nextAvailableName,
  nextCopyName,
  priceSummary,
  sizeSummary,
  templateErrors,
  templateStatuses,
  type TemplateErrors,
  type TemplateField,
  type TemplateStatus,
} from './settings-model';
import { Pill } from './settings-ui';
import {
  CategorySection,
  DescriptionSection,
  LogisticsSection,
  MappingSection,
  PriceSection,
  SizeSection,
  type DefaultsPatch,
} from './TemplateSections';

const SECTIONS: Array<{ id: string; label: string; fields: TemplateField[] }> = [
  { id: 'jset-sec-price', label: '价格', fields: ['currency', 'priceMultiplier', 'fixedPrice', 'msrPrice'] },
  { id: 'jset-sec-category', label: '类目与属性', fields: [] },
  { id: 'jset-sec-sizes', label: '尺码', fields: ['targetSizes'] },
  { id: 'jset-sec-mapping', label: '映射', fields: [] },
  { id: 'jset-sec-logistics', label: '库存物流', fields: ['inventory', 'committedFulfillmentDays', 'shippingPrice', 'shippingWeight', 'shippingLength', 'shippingWidth', 'shippingHeight'] },
  { id: 'jset-sec-description', label: '描述', fields: [] },
];

type ConfigUpdater = (updater: (config: PresetsConfig) => PresetsConfig) => void;

export function TemplateSettings({ config, saved, selectedId, onSelect, onConfigChange, categories, joomColors, initialSection }: {
  config: PresetsConfig;
  saved: PresetsConfig;
  selectedId: string;
  onSelect: (id: string) => void;
  onConfigChange: ConfigUpdater;
  categories: CatOption[];
  joomColors: string[];
  initialSection?: string;
}) {
  const nativePrompt = useNativePrompt();
  const [query, setQuery] = useState('');
  const [focusNameFor, setFocusNameFor] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const template = config.templates.find((t) => t.id === selectedId) ?? config.templates[0];
  const statuses = useMemo(() => templateStatuses(config, saved), [config, saved]);
  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.localizedLabel ?? c.label])), [categories]);

  const categoryLeaf = (categoryId?: string) => {
    const label = categoryId ? categoryNames.get(categoryId) : undefined;
    return label ? splitCategoryPath(label).leaf : '';
  };

  const q = query.trim().toLowerCase();
  const visible = q
    ? config.templates.filter((t) => t.name.toLowerCase().includes(q) || categoryLeaf(t.defaults.categoryId).toLowerCase().includes(q))
    : config.templates;

  // 选中项不在列表可视范围时，只滚动列表本身，不带动整页
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(`[data-template-id="${CSS.escape(selectedId)}"]`);
    if (!list || !item) return;
    const box = list.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    if (rect.top < box.top) list.scrollTop -= box.top - rect.top + 6;
    else if (rect.bottom > box.bottom) list.scrollTop += rect.bottom - box.bottom + 6;
  }, [selectedId]);

  useEffect(() => {
    if (!initialSection) return;
    const timer = window.setTimeout(() => document.getElementById(initialSection)?.scrollIntoView({ block: 'start' }), 80);
    return () => window.clearTimeout(timer);
  }, [initialSection]);

  if (!template) return null;

  function addTemplate() {
    const next: PresetTemplate = {
      id: newLocalId('tpl'),
      name: nextAvailableName('新模板', config.templates.map((t) => t.name)),
      defaults: structuredClone(FACTORY_DEFAULTS),
    };
    onConfigChange((c) => ({ ...c, templates: [...c.templates, next] }));
    setQuery('');
    setFocusNameFor(next.id);
    onSelect(next.id);
  }

  function duplicateTemplate(source: PresetTemplate) {
    const next: PresetTemplate = {
      id: newLocalId('tpl'),
      name: nextCopyName(source.name, config.templates.map((t) => t.name)),
      defaults: structuredClone(source.defaults),
    };
    onConfigChange((c) => {
      const index = c.templates.findIndex((t) => t.id === source.id);
      const templates = [...c.templates];
      templates.splice(index >= 0 ? index + 1 : templates.length, 0, next);
      return { ...c, templates };
    });
    setQuery('');
    setFocusNameFor(next.id);
    onSelect(next.id);
    showFeedback(`已复制为「${next.name}」，默认模板不变`, 'info');
  }

  async function deleteTemplate(target: PresetTemplate) {
    if (config.templates.length <= 1) {
      showFeedback('至少保留一个模板', 'error');
      return;
    }
    const isDefault = config.activeId === target.id;
    const ok = await nativePrompt.confirm(
      `删除模板「${target.name || '未命名'}」？${isDefault ? '它是当前的采集默认模板，删除后默认模板会改为列表中的第一个。' : ''}点击底部「保存修改」后才会真正删除。`,
    );
    if (!ok) return;
    const index = config.templates.findIndex((t) => t.id === target.id);
    const remaining = config.templates.filter((t) => t.id !== target.id);
    const neighbor = remaining[Math.min(index, remaining.length - 1)];
    onConfigChange((c) => {
      const templates = c.templates.filter((t) => t.id !== target.id);
      return { ...c, templates, activeId: c.activeId === target.id ? templates[0].id : c.activeId };
    });
    onSelect(neighbor.id);
    if (isDefault) showFeedback(`采集默认模板将改为「${remaining[0].name}」`, 'info');
  }

  function setDefault(target: PresetTemplate) {
    onConfigChange((c) => ({ ...c, activeId: target.id }));
    showFeedback(`保存后，新采集的商品将默认使用「${target.name}」`, 'info');
  }

  const patchTemplate = (id: string, update: (t: PresetTemplate) => PresetTemplate) =>
    onConfigChange((c) => ({ ...c, templates: c.templates.map((t) => (t.id === id ? update(t) : t)) }));

  return (
    <div className="jset-split">
      <aside className="jset-rail" aria-label="采集模板列表">
        <div className="jset-rail-head">
          <strong>采集模板</strong>
          <span>{config.templates.length} 个</span>
        </div>
        {config.templates.length > 5 && (
          <div className="jset-rail-search">
            <input className="jset-input" type="search" value={query} placeholder="搜索模板名称或类目" aria-label="搜索模板" onChange={(e) => setQuery(e.target.value)} />
          </div>
        )}
        <div className="jset-rail-list" ref={listRef}>
          {visible.map((t) => (
            <TemplateRailItem
              key={t.id}
              template={t}
              selected={t.id === template.id}
              isDefault={t.id === config.activeId}
              status={statuses.get(t.id) ?? 'saved'}
              categoryLeaf={categoryLeaf(t.defaults.categoryId)}
              hasError={Object.keys(templateErrors(t)).length > 0}
              onSelect={() => onSelect(t.id)}
            />
          ))}
          {!visible.length && <div className="jset-rail-empty">没有匹配「{query.trim()}」的模板</div>}
        </div>
        <div className="jset-rail-foot">
          <button type="button" className="ghost" onClick={addTemplate}>＋ 新建模板</button>
        </div>
      </aside>

      <TemplateEditor
        key={template.id}
        template={template}
        config={config}
        isDefault={template.id === config.activeId}
        status={statuses.get(template.id) ?? 'saved'}
        autoFocusName={focusNameFor === template.id}
        categories={categories}
        joomColors={joomColors}
        onPatchTemplate={(update) => patchTemplate(template.id, update)}
        onConfigChange={onConfigChange}
        onDuplicate={() => duplicateTemplate(template)}
        onDelete={() => void deleteTemplate(template)}
        onSetDefault={() => setDefault(template)}
      />
    </div>
  );
}

function TemplateRailItem({ template, selected, isDefault, status, categoryLeaf, hasError, onSelect }: {
  template: PresetTemplate;
  selected: boolean;
  isDefault: boolean;
  status: TemplateStatus;
  categoryLeaf: string;
  hasError: boolean;
  onSelect: () => void;
}) {
  const d = template.defaults;
  const meta = [priceSummary(d), d.targetSizes?.length ? `${sizeSummary(d.targetSizes)} · ${d.targetSizes.length} 码` : '保留原尺码', categoryLeaf].filter(Boolean).join(' · ');
  return (
    <button type="button" className={`jset-rail-item${selected ? ' on' : ''}`} aria-current={selected || undefined} data-template-id={template.id} onClick={onSelect}>
      <span className="jset-rail-name">
        <span className="jset-rail-title">{template.name.trim() || '未命名模板'}</span>
        {isDefault && <Pill tone="default">默认</Pill>}
        {hasError ? (
          <i className="jset-dot" data-tone="bad" title="有需要修正的内容" />
        ) : status !== 'saved' ? (
          <i className="jset-dot" title={status === 'new' ? '新建，尚未保存' : '有未保存的修改'} />
        ) : null}
      </span>
      <span className="jset-rail-meta" title={meta}>{meta}</span>
    </button>
  );
}

function TemplateEditor({
  template, config, isDefault, status, autoFocusName, categories, joomColors,
  onPatchTemplate, onConfigChange, onDuplicate, onDelete, onSetDefault,
}: {
  template: PresetTemplate;
  config: PresetsConfig;
  isDefault: boolean;
  status: TemplateStatus;
  autoFocusName: boolean;
  categories: CatOption[];
  joomColors: string[];
  onPatchTemplate: (update: (t: PresetTemplate) => PresetTemplate) => void;
  onConfigChange: ConfigUpdater;
  onDuplicate: () => void;
  onDelete: () => void;
  onSetDefault: () => void;
}) {
  const errors: TemplateErrors = templateErrors(template);
  const [activeSection, setActiveSection] = useState(SECTIONS[0].id);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!autoFocusName) return;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [autoFocusName]);

  // 滚动时高亮当前所在分区
  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let current = SECTIONS[0].id;
        for (const section of SECTIONS) {
          const el = document.getElementById(section.id);
          if (el && el.getBoundingClientRect().top <= 150) current = section.id;
        }
        const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
        setActiveSection(atBottom ? SECTIONS[SECTIONS.length - 1].id : current);
      });
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  const onPatch = (patch: DefaultsPatch) =>
    onPatchTemplate((t) => {
      const next: Partial<CollectDefaults> = typeof patch === 'function' ? patch(t.defaults) : patch;
      return { ...t, defaults: { ...t.defaults, ...next } };
    });

  const sectionProps = { defaults: template.defaults, errors, onPatch };

  return (
    <div className="jset-editor">
      <div className="jset-card jset-editor-head">
        <div className="jset-editor-title">
          <input
            ref={nameRef}
            className={`jset-title-input${errors.name ? ' invalid' : ''}`}
            value={template.name}
            placeholder="模板名称，如「成人纯棉短袖」"
            aria-label="模板名称"
            onChange={(e) => onPatchTemplate((t) => ({ ...t, name: e.target.value }))}
          />
          <div className="jset-editor-meta">
            {isDefault && <Pill tone="default">采集默认</Pill>}
            {status === 'new' && <Pill tone="new">新建 · 未保存</Pill>}
            {status === 'changed' && <Pill tone="warn">有未保存的修改</Pill>}
            <span>{isDefault ? '新采集的商品会自动套用这个模板' : '可在商品编辑页切换到这个模板，或设为采集默认'}</span>
          </div>
          {errors.name && <p className="jset-error-text">{errors.name}</p>}
        </div>
        <div className="jset-editor-actions">
          {!isDefault && <button type="button" className="ghost jset-btn-sm" onClick={onSetDefault}>设为采集默认</button>}
          <button type="button" className="ghost jset-btn-sm" onClick={onDuplicate} title="复制价格、尺码、类目、描述等全部设置">复制</button>
          <button type="button" className="ghost jset-btn-sm jset-danger" onClick={onDelete} disabled={config.templates.length <= 1}>删除</button>
        </div>
      </div>

      <nav className="jset-secnav" aria-label="模板分区">
        {SECTIONS.map((section) => {
          const hasError = section.fields.some((field) => errors[field]);
          return (
            <button
              key={section.id}
              type="button"
              className={activeSection === section.id ? 'on' : ''}
              aria-current={activeSection === section.id || undefined}
              onClick={() => document.getElementById(section.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              {section.label}
              {hasError && <i className="jset-dot" data-tone="bad" aria-label="有需要修正的内容" />}
            </button>
          );
        })}
      </nav>

      <PriceSection {...sectionProps} />
      <CategorySection {...sectionProps} config={config} onConfigChange={onConfigChange} categories={categories} />
      <SizeSection {...sectionProps} config={config} onConfigChange={onConfigChange} />
      <MappingSection {...sectionProps} joomColors={joomColors} />
      <LogisticsSection {...sectionProps} />
      <DescriptionSection {...sectionProps} />
    </div>
  );
}
