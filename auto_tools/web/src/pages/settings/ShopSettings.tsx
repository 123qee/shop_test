import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ShopProfilePublic, ShopsConfigPublic } from '@shared/types';
import { useNativePrompt } from '../../components/NativePromptProvider';
import { showFeedback } from '../../feedback';
import { formatDate, newLocalId, nextAvailableName, nextCopyName, shopStatus } from './settings-model';
import { Card, Field, Pill } from './settings-ui';

type Updater<T> = (updater: (current: T) => T) => void;

export function ShopSettings({
  shops, saved, selectedId, onSelect, secrets, inherit, pageDirty,
  onShopsChange, onSecretChange, onInheritChange, onActivate,
}: {
  shops: ShopsConfigPublic;
  saved: ShopsConfigPublic;
  selectedId: string;
  onSelect: (id: string) => void;
  secrets: Record<string, string>;
  inherit: Record<string, string>;
  /** 整个设置页是否有未保存的修改（去授权会离开页面） */
  pageDirty: boolean;
  onShopsChange: Updater<ShopsConfigPublic>;
  onSecretChange: (id: string, value: string) => void;
  onInheritChange: Updater<Record<string, string>>;
  onActivate: (id: string) => Promise<boolean>;
}) {
  const nativePrompt = useNativePrompt();
  const id = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [focusNameFor, setFocusNameFor] = useState<string | null>(null);
  const [authorizing, setAuthorizing] = useState(false);
  const shop = shops.profiles.find((p) => p.id === selectedId) ?? shops.profiles[0];
  const savedById = useMemo(() => new Map(saved.profiles.map((p) => [p.id, p])), [saved]);

  useEffect(() => {
    if (!shop || focusNameFor !== shop.id) return;
    nameRef.current?.focus();
    nameRef.current?.select();
    setFocusNameFor(null);
  }, [focusNameFor, shop]);

  if (!shop) return null;

  const pendingSecret = (p: ShopProfilePublic) => Boolean(secrets[p.id]?.trim()) || Boolean(inherit[p.id]);
  const profileDirty = (p: ShopProfilePublic) => {
    const before = savedById.get(p.id);
    if (!before) return true;
    return before.name !== p.name || before.clientId !== p.clientId || (before.storeId ?? '') !== (p.storeId ?? '') || pendingSecret(p);
  };

  const persisted = savedById.get(shop.id);
  const isActive = shops.activeId === shop.id;
  const status = shopStatus(shop, pendingSecret(shop));
  const dirty = profileDirty(shop);
  const credentialsChanged = Boolean(persisted && (persisted.clientId.trim() !== shop.clientId.trim() || secrets[shop.id]?.trim()));
  const inheritFrom = inherit[shop.id] ? shops.profiles.find((p) => p.id === inherit[shop.id]) ?? savedById.get(inherit[shop.id]) : undefined;
  const hasCredentials = Boolean(persisted && (persisted.connected || (persisted.clientId.trim() && persisted.hasSecret) || persisted.id === 'default'));
  const authorizeBlocker = !persisted
    ? '新店铺需要先保存'
    : dirty
      ? '这家店有未保存的修改，先保存'
      : !hasCredentials
        ? '先填写 Client ID 和 Secret 并保存'
        : pageDirty
          ? '页面还有其他未保存的修改，先保存或放弃'
          : '';

  const patch = (changes: Partial<ShopProfilePublic>) =>
    onShopsChange((c) => ({ ...c, profiles: c.profiles.map((p) => (p.id === shop.id ? { ...p, ...changes } : p)) }));

  function addShop() {
    const next: ShopProfilePublic = {
      id: newLocalId('shop'),
      name: nextAvailableName('新店铺', shops.profiles.map((p) => p.name)),
      clientId: '',
      hasSecret: false,
      connected: false,
    };
    onShopsChange((c) => ({ ...c, profiles: [...c.profiles, next] }));
    setFocusNameFor(next.id);
    onSelect(next.id);
  }

  function duplicateShop(source: ShopProfilePublic) {
    const next: ShopProfilePublic = {
      ...source,
      id: newLocalId('shop'),
      name: nextCopyName(source.name, shops.profiles.map((p) => p.name)),
      connected: false,
      expiresAt: undefined,
    };
    onShopsChange((c) => ({ ...c, profiles: [...c.profiles, next] }));
    if (secrets[source.id]?.trim()) onSecretChange(next.id, secrets[source.id]);
    else if (source.hasSecret || inherit[source.id]) onInheritChange((cur) => ({ ...cur, [next.id]: inherit[source.id] ?? source.id }));
    setFocusNameFor(next.id);
    onSelect(next.id);
    showFeedback(`已复制为「${next.name}」，沿用同一套凭证；记得改成新店铺的 storeId`, 'info');
  }

  async function deleteShop(target: ShopProfilePublic) {
    if (shops.profiles.length <= 1) {
      showFeedback('至少保留一个店铺', 'error');
      return;
    }
    const remaining = shops.profiles.filter((p) => p.id !== target.id);
    const activeNote = shops.activeId === target.id ? `它是当前店铺，删除后当前店铺会切换为「${remaining[0].name}」。` : '';
    const savedNote = savedById.has(target.id) ? '点击底部「保存修改」后才会真正删除，这家店的授权也会一并清除。' : '';
    if (!(await nativePrompt.confirm(`删除店铺「${target.name || '未命名店铺'}」？${activeNote}${savedNote}`))) return;
    const index = shops.profiles.findIndex((p) => p.id === target.id);
    const neighbor = remaining[Math.min(index, remaining.length - 1)];
    onShopsChange((c) => {
      const profiles = c.profiles.filter((p) => p.id !== target.id);
      return { ...c, profiles, activeId: c.activeId === target.id ? profiles[0].id : c.activeId };
    });
    onSecretChange(target.id, '');
    onInheritChange((cur) => {
      const next = { ...cur };
      delete next[target.id];
      return next;
    });
    onSelect(neighbor.id);
  }

  async function authorize() {
    if (authorizeBlocker) {
      showFeedback(authorizeBlocker, 'error');
      return;
    }
    setAuthorizing(true);
    if (!isActive && !(await onActivate(shop.id))) {
      setAuthorizing(false);
      return;
    }
    window.location.href = '/api/joom/auth';
  }

  const secretPlaceholder = persisted?.hasSecret
    ? `已保存${persisted.clientSecretHint ? `（${persisted.clientSecretHint}）` : ''}，留空则不修改`
    : inheritFrom
      ? `沿用「${inheritFrom.name}」的 Secret`
      : 'Joom 应用 Client Secret';

  return (
    <div className="jset-split">
      <aside className="jset-rail" aria-label="店铺列表">
        <div className="jset-rail-head">
          <strong>店铺</strong>
          <span>{shops.profiles.length} 家</span>
        </div>
        <div className="jset-rail-list">
          {shops.profiles.map((p) => {
            const st = shopStatus(p, pendingSecret(p));
            const until = p.connected ? formatDate(p.expiresAt) : '';
            return (
              <button key={p.id} type="button" className={`jset-rail-item${p.id === shop.id ? ' on' : ''}`} aria-current={p.id === shop.id || undefined} onClick={() => onSelect(p.id)}>
                <span className="jset-rail-name">
                  <span className="jset-rail-title">{p.name.trim() || '未命名店铺'}</span>
                  {p.id === shops.activeId && <Pill tone="default">当前</Pill>}
                  {profileDirty(p) && <i className="jset-dot" title={savedById.has(p.id) ? '有未保存的修改' : '新建，尚未保存'} />}
                </span>
                <span className="jset-rail-meta">
                  <i className="jset-status-dot" data-tone={st.tone} aria-hidden="true" />
                  {st.label}
                  {until && ` · 至 ${until}`}
                </span>
              </button>
            );
          })}
        </div>
        <div className="jset-rail-foot">
          <button type="button" className="ghost" onClick={addShop}>＋ 新建店铺</button>
        </div>
      </aside>

      <div className="jset-editor" key={shop.id}>
        <div className="jset-card jset-editor-head">
          <div className="jset-editor-title">
            <input
              ref={nameRef}
              className={`jset-title-input${shop.name.trim() ? '' : ' invalid'}`}
              value={shop.name}
              placeholder="店铺名称，如 Nineteen Wear"
              aria-label="店铺名称"
              onChange={(e) => patch({ name: e.target.value })}
            />
            <div className="jset-editor-meta">
              {isActive && <Pill tone="default">当前店铺</Pill>}
              <Pill tone={status.tone}>{status.label}</Pill>
              {!persisted && <Pill tone="new">新建 · 未保存</Pill>}
              <span>{status.detail}</span>
            </div>
            {!shop.name.trim() && <p className="jset-error-text">店铺名称不能为空</p>}
          </div>
          <div className="jset-editor-actions">
            {!isActive && (
              <button type="button" className="ghost jset-btn-sm" onClick={() => void onActivate(shop.id)} title="发布、同步、授权都会使用当前店铺">
                设为当前店铺
              </button>
            )}
            <button
              type="button"
              className={`jset-btn-sm${shop.connected ? ' ghost' : ''}`}
              onClick={() => void authorize()}
              disabled={authorizing || Boolean(authorizeBlocker)}
              title={authorizeBlocker || (isActive ? '跳转到 Joom 完成授权' : '会先切换为当前店铺，再跳转到 Joom 授权')}
            >
              {authorizing ? '正在跳转…' : shop.connected ? '重新授权' : '去授权'}
            </button>
            <button type="button" className="ghost jset-btn-sm" onClick={() => duplicateShop(shop)} title="复制凭证和 storeId，方便开第二家店">复制</button>
            <button type="button" className="ghost jset-btn-sm jset-danger" onClick={() => void deleteShop(shop)} disabled={shops.profiles.length <= 1}>删除</button>
          </div>
        </div>

        <Card title="应用凭证" description="在 Joom 商户后台创建应用后获得。每家店的授权分开保存，切换店铺不用重新登录。">
          <div className="jset-grid">
            <Field label="Client ID" htmlFor={`${id}-client`}>
              <input
                id={`${id}-client`}
                className="jset-input jset-mono"
                autoComplete="off"
                value={shop.clientId}
                placeholder="Joom 应用 Client ID"
                onChange={(e) => patch({ clientId: e.target.value })}
              />
            </Field>
            <Field label="Client Secret" htmlFor={`${id}-secret`} help="出于安全考虑不显示完整 Secret">
              <input
                id={`${id}-secret`}
                className="jset-input jset-mono"
                type="password"
                autoComplete="new-password"
                value={secrets[shop.id] ?? ''}
                placeholder={secretPlaceholder}
                onChange={(e) => onSecretChange(shop.id, e.target.value)}
              />
            </Field>
            <Field label="店铺 ID" hint="storeId" wide htmlFor={`${id}-store`} help="商户身份授权必填；店铺级授权可以留空">
              <input
                id={`${id}-store`}
                className="jset-input jset-mono"
                autoComplete="off"
                value={shop.storeId ?? ''}
                placeholder="例如 6a9d4221018d89bb9e5c22ef"
                onChange={(e) => patch({ storeId: e.target.value || undefined })}
              />
            </Field>
          </div>
          {credentialsChanged && persisted?.connected && (
            <div className="jset-notice" data-tone="warn">修改了 Client ID 或 Secret，保存后这家店需要重新授权。</div>
          )}
          {inheritFrom && !secrets[shop.id]?.trim() && (
            <div className="jset-notice">Secret 将沿用「{inheritFrom.name}」，保存后生效；也可以在上面填写新的 Secret。</div>
          )}
        </Card>

        <div className="jset-notice">
          <span>
            发布、同步和授权都使用<b>当前店铺</b>，也可以在页面右上角随时切换。授权按钮会把这家店设为当前店铺，再跳转到 Joom 登录授权。原先写在 server/.env 的凭证会自动作为「默认店铺」。
          </span>
        </div>
      </div>
    </div>
  );
}
