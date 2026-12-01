import { useEffect, useRef, useState, type ReactNode } from 'react';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function Card({ id, title, description, actions, children, className }: {
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const titleId = id ? `${id}-title` : undefined;
  return (
    <section id={id} className={`jset-card${className ? ` ${className}` : ''}`} aria-labelledby={title ? titleId : undefined}>
      {(title || actions) && (
        <header className="jset-card-head">
          <div>
            {title && <h3 id={titleId}>{title}</h3>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="jset-card-actions">{actions}</div>}
        </header>
      )}
      <div className="jset-card-body">{children}</div>
    </section>
  );
}

export function Field({ label, hint, help, error, htmlFor, wide, children }: {
  label: ReactNode;
  hint?: ReactNode;
  help?: ReactNode;
  error?: string;
  htmlFor?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`jset-field${wide ? ' wide' : ''}`}>
      <label className="jset-label" htmlFor={htmlFor}>
        {label}
        {hint && <small>{hint}</small>}
      </label>
      {children}
      {error ? <p className="jset-error-text">{error}</p> : help ? <p className="jset-help">{help}</p> : null}
    </div>
  );
}

/** 状态色用 data-tone 区分，避免与全局的 .ok / .error / .muted 横幅样式撞名。 */
export function Pill({ tone, children, title }: { tone: 'default' | 'ok' | 'warn' | 'bad' | 'muted' | 'new'; children: ReactNode; title?: string }) {
  return <span className="jset-pill" data-tone={tone} title={title}>{children}</span>;
}

const formatNumber = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? '' : String(value));

/**
 * 数字输入：编辑过程中保留原始文本（可以先清空再输入、可以输入「1.」），
 * 只把合法数字交给上层；必填字段清空后失焦会恢复原值。用 text + inputMode，避免滚轮误改数值。
 */
export function NumberInput({ id, value, onChange, optional, integer, placeholder, prefix, suffix, invalid, ariaLabel }: {
  id?: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  optional?: boolean;
  integer?: boolean;
  placeholder?: string;
  prefix?: string;
  suffix?: string;
  invalid?: boolean;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(formatNumber(value));
  const committed = useRef(value);

  useEffect(() => {
    if (value === committed.current) return;
    committed.current = value;
    setText(formatNumber(value));
  }, [value]);

  function change(next: string) {
    setText(next);
    const trimmed = next.trim();
    if (!trimmed) {
      if (optional && committed.current !== undefined) {
        committed.current = undefined;
        onChange(undefined);
      }
      return;
    }
    const valid = integer ? /^-?\d+$/.test(trimmed) : /^-?(\d+\.?\d*|\.\d+)$/.test(trimmed);
    if (!valid) return;
    const number = Number(trimmed);
    if (!Number.isFinite(number)) return;
    committed.current = number;
    onChange(number);
  }

  const input = (
    <input
      id={id}
      className={`jset-input${invalid ? ' invalid' : ''}`}
      inputMode={integer ? 'numeric' : 'decimal'}
      autoComplete="off"
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      onChange={(event) => change(event.target.value)}
      onBlur={() => setText(formatNumber(committed.current))}
    />
  );
  if (!prefix && !suffix) return input;
  return (
    <div className={`jset-affix${prefix ? ' has-prefix' : ''}${suffix ? ' has-suffix' : ''}`}>
      {prefix && <span className="jset-affix-prefix" aria-hidden="true">{prefix}</span>}
      {input}
      {suffix && <span className="jset-affix-suffix" aria-hidden="true">{suffix}</span>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="jset-seg" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={value === option.value ? 'on' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, description }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
}) {
  return (
    <label className="jset-switch">
      <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="jset-switch-track" aria-hidden="true" />
      <span className="jset-switch-text">
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </span>
    </label>
  );
}

/** 「采集值 → 平台值」映射表：点已有行可回填到输入框修改，同名再添加即覆盖。 */
export function MapEditor({ entries, onChange, fromLabel, toLabel, fromPlaceholder, toPlaceholder, emptyText, toListId, warn }: {
  entries: Record<string, string> | undefined;
  onChange: (next: Record<string, string> | undefined) => void;
  fromLabel: string;
  toLabel: string;
  fromPlaceholder: string;
  toPlaceholder: string;
  emptyText: string;
  toListId?: string;
  warn?: (to: string) => string | undefined;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const fromRef = useRef<HTMLInputElement>(null);
  const rows = Object.entries(entries ?? {});
  const editing = from.trim() && Object.prototype.hasOwnProperty.call(entries ?? {}, from.trim());

  function add() {
    const key = from.trim();
    const value = to.trim();
    if (!key || !value) return;
    onChange({ ...(entries ?? {}), [key]: value });
    setFrom('');
    setTo('');
    fromRef.current?.focus();
  }

  function remove(key: string) {
    const next = { ...(entries ?? {}) };
    delete next[key];
    onChange(Object.keys(next).length ? next : undefined);
  }

  return (
    <div className="jset-map">
      <div className="jset-map-head" aria-hidden="true">
        <span>{fromLabel}</span>
        <span />
        <span>{toLabel}</span>
        <span />
      </div>
      {rows.length === 0 && <div className="jset-map-empty">{emptyText}</div>}
      {rows.map(([key, value]) => {
        const warning = warn?.(value);
        return (
          <div className="jset-map-row" key={key}>
            <button type="button" className="jset-map-cell" title="点击修改" onClick={() => { setFrom(key); setTo(value); }}>
              <span>{key}</span>
              <span className="jset-map-arrow" aria-hidden="true">→</span>
              <span className={warning ? 'jset-map-warn' : undefined} title={warning}>
                {value}
                {warning && <em>{warning}</em>}
              </span>
            </button>
            <button type="button" className="jset-icon-btn" aria-label={`删除「${key}」的映射`} title="删除" onClick={() => remove(key)}>×</button>
          </div>
        );
      })}
      <form className="jset-map-add" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <input ref={fromRef} className="jset-input" value={from} placeholder={fromPlaceholder} aria-label={fromLabel} onChange={(event) => setFrom(event.target.value)} />
        <span className="jset-map-arrow" aria-hidden="true">→</span>
        <input className="jset-input" value={to} list={toListId} placeholder={toPlaceholder} aria-label={toLabel} onChange={(event) => setTo(event.target.value)} />
        <button type="submit" className="ghost jset-btn-sm" disabled={!from.trim() || !to.trim()}>{editing ? '更新' : '添加'}</button>
      </form>
    </div>
  );
}

export function LoadState({ error, onRetry, label }: { error?: string; onRetry: () => void; label: string }) {
  if (!error) return <div className="jset-card jset-loading" role="status">正在加载{label}…</div>;
  return (
    <div className="jset-card jset-load-error" role="alert">
      <div>
        <strong>{label}加载失败</strong>
        <p>{error}</p>
      </div>
      <button type="button" className="ghost jset-btn-sm" onClick={onRetry}>重试</button>
    </div>
  );
}
