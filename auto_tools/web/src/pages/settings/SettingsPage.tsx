import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker, useLocation, useOutletContext, useSearchParams } from 'react-router-dom';
import type {
  AiConfigPublic,
  AiTitleMaterial,
  JoomStatus,
  PicuiConfigPublic,
  PresetsConfig,
  ShopsConfigPublic,
} from '@shared/types';
import { normalizeJoomColorList } from '@shared/listing-language';
import { api } from '../../api';
import { normCategories, type CatOption } from '../../categories';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { showFeedback } from '../../feedback';
import { PlannerIcon, type IconName } from '../planner/PlannerIcon';
import {
  aiDraftDirty,
  aiDraftFrom,
  aiIssues,
  editableShops,
  legacyHashTarget,
  mergeShopStatus,
  parseTab,
  presetChangeSummary,
  presetIssues,
  shopIssues,
  stableStringify,
  type AiDraft,
  type SettingsTab,
} from './settings-model';
import { LoadState, errorText } from './settings-ui';
import { TemplateSettings } from './TemplateSettings';
import { ShopSettings } from './ShopSettings';
import { IntegrationSettings } from './IntegrationSettings';
import './settings.css';

const TABS: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
  { id: 'templates', label: '采集模板', icon: 'collection' },
  { id: 'shops', label: '店铺账号', icon: 'shop' },
  { id: 'ai', label: 'AI 与图床', icon: 'star' },
];

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const SAVE_SHORTCUT = IS_MAC ? '⌘S' : 'Ctrl+S';

type LoadKey = 'presets' | 'shops' | 'ai' | 'picui';

export function SettingsPage() {
  const nativePrompt = useNativePrompt();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const outlet = useOutletContext<{ joom: JoomStatus | null } | undefined>();
  const [legacy] = useState(() => legacyHashTarget(location.hash));
  const tab: SettingsTab = parseTab(params.get('tab')) ?? legacy?.tab ?? 'templates';

  const [categories, setCategories] = useState<CatOption[]>([]);
  const [joomColors, setJoomColors] = useState<string[]>([]);
  const [presets, setPresets] = useState<PresetsConfig | null>(null);
  const [savedPresets, setSavedPresets] = useState<PresetsConfig | null>(null);
  const [shops, setShops] = useState<ShopsConfigPublic | null>(null);
  const [savedShops, setSavedShops] = useState<ShopsConfigPublic | null>(null);
  const [shopSecrets, setShopSecrets] = useState<Record<string, string>>({});
  const [shopInherit, setShopInherit] = useState<Record<string, string>>({});
  const [ai, setAi] = useState<AiConfigPublic | null>(null);
  const [aiDraft, setAiDraft] = useState<AiDraft | null>(null);
  const [picui, setPicui] = useState<PicuiConfigPublic | null>(null);
  const [picuiToken, setPicuiToken] = useState('');
  const [loadErrors, setLoadErrors] = useState<Partial<Record<LoadKey, string>>>({});
  const [templateId, setTemplateId] = useState('');
  const [shopId, setShopId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const savedShopsRef = useRef(savedShops);
  savedShopsRef.current = savedShops;

  const setLoadError = (key: LoadKey, message?: string) => setLoadErrors((prev) => ({ ...prev, [key]: message }));

  function loadPresets() {
    setLoadError('presets');
    api.getSettings()
      .then((config) => {
        setSavedPresets(config);
        setPresets(config);
      })
      .catch((e) => setLoadError('presets', errorText(e)));
  }
  function loadShops() {
    setLoadError('shops');
    api.getShops()
      .then((config) => {
        setSavedShops(config);
        setShops(config);
      })
      .catch((e) => setLoadError('shops', errorText(e)));
  }
  function loadAi() {
    setLoadError('ai');
    api.getAiConfig()
      .then((config) => {
        setAi(config);
        setAiDraft(aiDraftFrom(config));
      })
      .catch((e) => setLoadError('ai', errorText(e)));
  }
  function loadPicui() {
    setLoadError('picui');
    api.getPicuiConfig().then(setPicui).catch((e) => setLoadError('picui', errorText(e)));
  }

  useEffect(() => {
    loadPresets();
    loadShops();
    loadAi();
    loadPicui();
    api.joomCategories().then((d) => setCategories(normCategories(d))).catch(() => {});
    api.joomColors().then((d) => setJoomColors(normalizeJoomColorList(d))).catch(() => {});
  }, []);

  // 选中的模板 / 店铺被删除或放弃新建后，回到默认项
  useEffect(() => {
    if (!presets || presets.templates.some((t) => t.id === templateId)) return;
    setTemplateId(presets.templates.some((t) => t.id === presets.activeId) ? presets.activeId : presets.templates[0]?.id ?? '');
  }, [presets, templateId]);
  useEffect(() => {
    if (!shops || shops.profiles.some((p) => p.id === shopId)) return;
    setShopId(shops.profiles.some((p) => p.id === shops.activeId) ? shops.activeId : shops.profiles[0]?.id ?? '');
  }, [shops, shopId]);

  // 右上角切店、断开或完成授权后，同步店铺列表里的「当前」和授权状态（不覆盖正在编辑的字段）
  const joom = outlet?.joom;
  const joomSignature = joom ? `${joom.shopId ?? ''}|${joom.connected}|${joom.expiresAt ?? ''}` : '';
  const lastJoomSignature = useRef('');
  useEffect(() => {
    const previous = lastJoomSignature.current;
    lastJoomSignature.current = joomSignature;
    if (!previous || !joomSignature || previous === joomSignature) return;
    api.getShops()
      .then((fresh) => {
        const before = savedShopsRef.current;
        if (!before) return;
        setSavedShops((cur) => cur && { ...mergeShopStatus(cur, fresh), activeId: fresh.activeId });
        setShops((cur) => {
          if (!cur) return cur;
          const merged = mergeShopStatus(cur, fresh);
          return cur.activeId === before.activeId ? { ...merged, activeId: fresh.activeId } : merged;
        });
      })
      .catch(() => {});
  }, [joomSignature]);

  // ---- 草稿更新（编辑后清掉上一次的保存错误） ----

  const updatePresets = useCallback((updater: (config: PresetsConfig) => PresetsConfig) => {
    setPresets((cur) => (cur ? updater(cur) : cur));
    setSaveError('');
  }, []);
  const updateShops = useCallback((updater: (config: ShopsConfigPublic) => ShopsConfigPublic) => {
    setShops((cur) => (cur ? updater(cur) : cur));
    setSaveError('');
  }, []);
  const updateSecret = useCallback((id: string, value: string) => {
    setShopSecrets((cur) => ({ ...cur, [id]: value }));
    setSaveError('');
  }, []);
  const updateInherit = useCallback((updater: (cur: Record<string, string>) => Record<string, string>) => {
    setShopInherit(updater);
    setSaveError('');
  }, []);
  const updateAiDraft = useCallback((updater: (draft: AiDraft) => AiDraft) => {
    setAiDraft((cur) => (cur ? updater(cur) : cur));
    setSaveError('');
  }, []);
  const updatePicuiToken = useCallback((token: string) => {
    setPicuiToken(token);
    setSaveError('');
  }, []);

  // ---- 改动检测 ----

  const presetsDirty = useMemo(
    () => Boolean(presets && savedPresets && stableStringify(presets) !== stableStringify(savedPresets)),
    [presets, savedPresets],
  );
  const presetParts = useMemo(
    () => (presetsDirty && presets && savedPresets ? presetChangeSummary(savedPresets, presets) : []),
    [presetsDirty, presets, savedPresets],
  );
  const shopsDirty = useMemo(() => Boolean(
    shops && savedShops && (
      stableStringify(editableShops(shops)) !== stableStringify(editableShops(savedShops))
      || Object.values(shopSecrets).some((secret) => secret.trim())
      || Object.keys(shopInherit).length > 0
    ),
  ), [shops, savedShops, shopSecrets, shopInherit]);
  const aiDirty = Boolean(ai && aiDraft && aiDraftDirty(ai, aiDraft));
  const picuiDirty = Boolean(picuiToken.trim());
  const dirty = presetsDirty || shopsDirty || aiDirty || picuiDirty;
  const tabDirty: Record<SettingsTab, boolean> = { templates: presetsDirty, shops: shopsDirty, ai: aiDirty || picuiDirty };

  const changeParts = [
    presetsDirty && `采集模板${presetParts.length ? `（${presetParts.join('、')}）` : ''}`,
    shopsDirty && '店铺账号',
    aiDirty && 'AI 配置',
    picuiDirty && '图床 Token',
  ].filter(Boolean) as string[];

  // ---- 离开保护 ----

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const blockerPromptOpen = useRef(false);
  useEffect(() => {
    if (blocker.state !== 'blocked' || blockerPromptOpen.current) return;
    blockerPromptOpen.current = true;
    void nativePrompt
      .confirm('设置页有未保存的修改，离开后会丢失。确定离开吗？')
      .then((leave) => {
        if (leave) blocker.proceed();
        else blocker.reset();
      })
      .finally(() => {
        blockerPromptOpen.current = false;
      });
  }, [blocker, nativePrompt]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // ---- 保存 / 放弃 ----

  function openTab(next: SettingsTab) {
    setParams(next === 'templates' ? {} : { tab: next });
  }

  async function saveAll() {
    if (saving || !dirty) return;
    const issues = [
      ...(presetsDirty && presets ? presetIssues(presets) : []),
      ...(shopsDirty && shops ? shopIssues(shops) : []),
      ...(aiDirty && ai && aiDraft ? aiIssues(ai, aiDraft) : []),
    ];
    if (issues.length) {
      const first = issues[0];
      const message = issues.length > 1 ? `${first.message}（另有 ${issues.length - 1} 处需要修改）` : first.message;
      setSaveError(message);
      if (first.tab !== tab) openTab(first.tab);
      if (first.tab === 'templates' && first.targetId) setTemplateId(first.targetId);
      if (first.tab === 'shops' && first.targetId) setShopId(first.targetId);
      showFeedback(message, 'error');
      return;
    }

    setSaving(true);
    setSaveError('');
    const done: string[] = [];
    const failures: string[] = [];
    const notes: string[] = [];

    if (presetsDirty && presets && savedPresets) {
      const sent = presets;
      try {
        const saved = await api.saveSettings(sent, savedPresets);
        setSavedPresets(saved);
        setPresets((cur) => (cur === sent ? saved : cur));
        done.push('采集模板');
      } catch (e) {
        failures.push(`采集模板：${errorText(e)}`);
      }
    }

    if (shopsDirty && shops && savedShops) {
      const sent = shops;
      const sentSecrets = shopSecrets;
      const before = savedShops;
      try {
        const saved = await api.saveShops({
          activeId: sent.activeId,
          profiles: sent.profiles.map((p) => ({
            id: p.id,
            name: p.name.trim(),
            clientId: p.clientId.trim(),
            clientSecret: sentSecrets[p.id]?.trim() || undefined,
            storeId: p.storeId?.trim() || undefined,
            inheritSecretFrom: sentSecrets[p.id]?.trim() ? undefined : shopInherit[p.id],
          })),
        });
        setSavedShops(saved);
        setShops((cur) => (cur === sent ? saved : cur && mergeShopStatus(cur, saved)));
        setShopSecrets((cur) => Object.fromEntries(Object.entries(cur).filter(([id, value]) => value !== sentSecrets[id] && value.trim())));
        setShopInherit({});
        window.dispatchEvent(new Event('joom-refresh'));
        const needAuth = saved.profiles
          .filter((p) => !p.connected && before.profiles.some((b) => b.id === p.id && b.connected))
          .map((p) => `「${p.name}」`);
        if (needAuth.length) notes.push(`${needAuth.join('、')}的凭证已更新，需要重新授权`);
        done.push('店铺账号');
      } catch (e) {
        failures.push(`店铺账号：${errorText(e)}`);
      }
    }

    if (aiDirty && ai && aiDraft) {
      const sent = aiDraft;
      try {
        const prompts: Partial<Record<AiTitleMaterial, string>> = {};
        for (const material of ai.materials) prompts[material.id] = sent.prompts[material.id] ?? material.prompt;
        const saved = await api.saveAiConfig({
          apiKey: sent.apiKey.trim() || undefined,
          model: sent.model.trim() || 'deepseek-chat',
          preview: sent.preview,
          prompts,
        });
        setAi(saved);
        setAiDraft((cur) => (cur === sent ? aiDraftFrom(saved) : cur));
        if (!saved.configured) notes.push('还缺 DeepSeek API Key，暂时无法生成标题');
        done.push('AI 配置');
      } catch (e) {
        failures.push(`AI 配置：${errorText(e)}`);
      }
    }

    if (picuiDirty) {
      const sent = picuiToken;
      try {
        const saved = await api.savePicuiConfig(sent.trim());
        setPicui(saved);
        setPicuiToken((cur) => (cur === sent ? '' : cur));
        done.push('图床 Token');
      } catch (e) {
        failures.push(`图床 Token：${errorText(e)}`);
      }
    }

    setSaving(false);
    if (failures.length) {
      setSaveError(failures.join('；'));
      showFeedback(done.length ? `已保存${done.join('、')}；${failures[0]}` : failures[0], 'error');
    } else {
      showFeedback(`已保存${done.join('、')}${notes.length ? `。${notes.join('；')}` : ''}`, notes.length ? 'info' : 'success');
    }
  }

  const saveRef = useRef(saveAll);
  saveRef.current = saveAll;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void saveRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function discardAll() {
    if (!dirty || saving) return;
    if (!(await nativePrompt.confirm(`放弃以下未保存的修改？\n${changeParts.join('\n')}`))) return;
    if (savedPresets) setPresets(savedPresets);
    if (savedShops) setShops(savedShops);
    setShopSecrets({});
    setShopInherit({});
    if (ai) setAiDraft(aiDraftFrom(ai));
    setPicuiToken('');
    setSaveError('');
    showFeedback('已放弃未保存的修改', 'info');
  }

  async function activateShop(id: string): Promise<boolean> {
    if (!shops) return false;
    const profile = shops.profiles.find((p) => p.id === id);
    if (!savedShops?.profiles.some((p) => p.id === id)) {
      updateShops((cur) => ({ ...cur, activeId: id }));
      showFeedback(`保存后「${profile?.name || '新店铺'}」会成为当前店铺`, 'info');
      return false;
    }
    try {
      const fresh = await api.setActiveShop(id);
      setSavedShops((cur) => cur && { ...mergeShopStatus(cur, fresh), activeId: fresh.activeId });
      setShops((cur) => cur && { ...mergeShopStatus(cur, fresh), activeId: fresh.activeId });
      window.dispatchEvent(new Event('joom-refresh'));
      showFeedback(`已切换到「${profile?.name ?? '该店铺'}」，发布、同步和授权都会使用这家店`);
      return true;
    } catch (e) {
      showFeedback(`切换店铺失败：${errorText(e)}`, 'error');
      return false;
    }
  }

  const tabCount: Partial<Record<SettingsTab, number>> = {
    templates: presets?.templates.length,
    shops: shops?.profiles.length,
  };

  return (
    <div className={`jset-page${tab === 'ai' ? '' : ' jset-has-rail'}`}>
      <div className="jset-topbar">
        <div className="jset-tabs" role="tablist" aria-label="设置分类">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`jset-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`jset-panel-${item.id}`}
              className={`jset-tab${tab === item.id ? ' on' : ''}`}
              onClick={() => openTab(item.id)}
            >
              <PlannerIcon name={item.icon} size={15} />
              <span>{item.label}</span>
              {tabCount[item.id] !== undefined && <small>{tabCount[item.id]}</small>}
              {tabDirty[item.id] && <i className="jset-dot" title="有未保存的修改" />}
            </button>
          ))}
        </div>
        <span className={`jset-topbar-note${dirty ? ' dirty' : ''}`}>
          {saving ? '正在保存…' : dirty ? `有未保存的修改 · ${SAVE_SHORTCUT} 保存` : '所有修改已保存'}
        </span>
      </div>

      <div className="jset-panel" role="tabpanel" id={`jset-panel-${tab}`} aria-labelledby={`jset-tab-${tab}`}>
        {tab === 'templates' && (presets && savedPresets ? (
          <TemplateSettings
            config={presets}
            saved={savedPresets}
            selectedId={templateId}
            onSelect={setTemplateId}
            onConfigChange={updatePresets}
            categories={categories}
            joomColors={joomColors}
            initialSection={legacy?.tab === 'templates' ? legacy.section : undefined}
          />
        ) : (
          <LoadState label="采集模板" error={loadErrors.presets} onRetry={loadPresets} />
        ))}

        {tab === 'shops' && (shops && savedShops ? (
          <ShopSettings
            shops={shops}
            saved={savedShops}
            selectedId={shopId}
            onSelect={setShopId}
            secrets={shopSecrets}
            inherit={shopInherit}
            pageDirty={dirty}
            onShopsChange={updateShops}
            onSecretChange={updateSecret}
            onInheritChange={updateInherit}
            onActivate={activateShop}
          />
        ) : (
          <LoadState label="店铺" error={loadErrors.shops} onRetry={loadShops} />
        ))}

        {tab === 'ai' && (
          <IntegrationSettings
            ai={ai}
            aiDraft={aiDraft}
            aiError={loadErrors.ai}
            onRetryAi={loadAi}
            onAiDraftChange={updateAiDraft}
            picui={picui}
            picuiToken={picuiToken}
            picuiError={loadErrors.picui}
            onRetryPicui={loadPicui}
            onPicuiTokenChange={updatePicuiToken}
          />
        )}
      </div>

      {dirty && (
        <div className="jset-savebar" data-error={saveError ? 'true' : undefined} role="region" aria-label="未保存的修改">
          <div className="jset-savebar-text">
            <i className="jset-dot" data-tone={saveError ? 'bad' : undefined} aria-hidden="true" />
            <div>
              <strong>{saveError ? '还有修改没保存成功' : '有未保存的修改'}</strong>
              <small role={saveError ? 'alert' : undefined} title={saveError || changeParts.join(' · ')}>
                {saveError || changeParts.join(' · ')}
              </small>
            </div>
          </div>
          <div className="jset-savebar-actions">
            <button type="button" className="jset-savebar-discard" onClick={() => void discardAll()} disabled={saving}>放弃修改</button>
            <button type="button" className="jset-savebar-save" onClick={() => void saveAll()} disabled={saving}>
              {saving ? '保存中…' : '保存修改'}
              {!saving && <kbd>{SAVE_SHORTCUT}</kbd>}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
