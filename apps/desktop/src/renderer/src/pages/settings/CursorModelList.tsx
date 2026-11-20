/**
 * 设置页 Cursor CLI 模型清单。
 * 思考强度和快慢不是独立模型:先点模型,再在下面组合。写回的仍是 CLI 的完整 id。
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import {
  CURSOR_EFFORT_LABEL,
  groupCursorModels,
  preferredCursorVariant,
  variantForEffort,
  variantForSpeed,
  type CursorEffort,
  type CursorModelGroup,
} from './cursor-model-groups';

export interface CursorModelRow {
  id: string;
  label: string;
}

export function CursorModelList({
  models,
  state,
  error,
  selectedId,
  onSelect,
  onRetry,
  manualValue,
  onManualChange,
  onManualCommit,
}: {
  models: CursorModelRow[];
  state: 'idle' | 'loading' | 'ok' | 'err';
  error: string | null;
  /** 空字符串表示 Cursor 默认(auto) */
  selectedId: string;
  onSelect: (id: string) => void;
  onRetry: () => void;
  manualValue: string;
  onManualChange: (value: string) => void;
  onManualCommit: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const q = query.trim().toLowerCase();
  const current = selectedId || 'auto';
  const known = models.some((m) => m.id === current);
  const extra = selectedId && selectedId !== 'auto' && !known
    ? [{ id: selectedId, label: selectedId }]
    : [];
  const groups = groupCursorModels([...extra, ...models]);
  const shown = q
    ? groups.filter((g) =>
      g.title.toLowerCase().includes(q)
      || g.key.toLowerCase().includes(q)
      || g.variants.some((v) => v.label.toLowerCase().includes(q) || v.id.toLowerCase().includes(q)))
    : groups;

  useEffect(() => {
    if (state !== 'ok' || scrolled.current) return;
    const root = listRef.current;
    const el = root?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!root || !el) return;
    scrolled.current = true;
    const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
    root.scrollTop = Math.max(0, top - 8);
  }, [state, models, current]);

  return (
    <div className="cursor-model-box" data-od-id="cursor-cli-model">
      {(state === 'loading' || state === 'idle') && (
        <div className="sub" style={{ marginTop: 8 }}>{t('正在读取本机模型…')}</div>
      )}
      {state === 'ok' && (
        <>
          <div className="row" style={{ marginTop: 9 }}>
            <span className="input-w">
              <input
                aria-label={t('搜索模型名或 id')}
                placeholder={t('搜索模型名或 id')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </span>
          </div>
          <div className="sub" style={{ marginTop: 6 }}>
            {q
              ? (shown.length === 0 ? t('没有匹配的模型') : t('已匹配 {n} 个', { n: shown.length }))
              : t('{n} 个模型', { n: groups.length })}
          </div>
        </>
      )}
      {state === 'err' && (
        <>
          <div className="sub" style={{ color: 'var(--warn)', marginTop: 8 }}>
            {error || t('读取模型列表失败')}
            <button className="btn btn-s btn-sm" style={{ marginLeft: 8 }} onClick={onRetry}>
              {t('重新读取')}
            </button>
          </div>
          <div className="row g8" style={{ marginTop: 9 }}>
            <span className="input-w mono">
              <input
                aria-label={t('Cursor CLI 模型 id')}
                placeholder={t('列表读不到时，可直接填写模型 id')}
                value={manualValue}
                onChange={(e) => onManualChange(e.target.value)}
                onBlur={onManualCommit}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  onManualCommit();
                }}
              />
            </span>
          </div>
        </>
      )}
      {state === 'ok' && (
        <div
          ref={listRef}
          className="cursor-model-list"
          role="listbox"
          aria-label={t('选择 Cursor CLI 模型')}
        >
          {shown.map((g) => (
            <CursorModelGroupRow
              key={g.key}
              group={g}
              current={current}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CursorModelGroupRow({
  group,
  current,
  onSelect,
}: {
  group: CursorModelGroup;
  current: string;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const active = group.variants.find((v) => v.id === current);
  const selected = Boolean(active);
  const showEffort = group.efforts.length > 1;
  const showSpeed = group.hasSpeedChoice;
  const hintParts: string[] = [];
  if (showEffort) hintParts.push(group.efforts.map((effort) => t(CURSOR_EFFORT_LABEL[effort])).join(' / '));
  if (showSpeed) hintParts.push(`${t('标准')} / ${t('快速')}`);
  const idText = active?.id ?? (group.variants.length === 1 ? group.variants[0]?.id : '');

  return (
    <div className={`cursor-model-item${selected ? ' on' : ''}`}>
      <button
        type="button"
        className={`pv-mrow${selected ? ' on' : ''}`}
        role="option"
        aria-selected={selected}
        onClick={() => {
          if (selected) return;
          onSelect(preferredCursorVariant(group).id);
        }}
      >
        <div className="grow">
          <b>{group.title}</b>
          {idText ? <div className="sub mono">{idText}</div> : null}
          {!selected && hintParts.length > 0 ? <div className="sub">{hintParts.join(' · ')}</div> : null}
        </div>
        {selected && <span className="pv-sel">✓</span>}
      </button>
      {selected && (showEffort || showSpeed) && active && (
        <div className="cursor-model-combo" data-od-id="cursor-cli-model-combo">
          {showEffort && (
            <div className="cursor-combo-row">
              <span className="k">{t('思考强度')}</span>
              {group.efforts.map((effort) => (
                <ComboChip
                  key={effort}
                  on={active.effort === effort}
                  label={t(CURSOR_EFFORT_LABEL[effort])}
                  onPick={() => {
                    const next = variantForEffort(group, effort, active.fast);
                    if (next) onSelect(next.id);
                  }}
                />
              ))}
            </div>
          )}
          {showSpeed && (
            <div className="cursor-combo-row">
              <span className="k">{t('速度')}</span>
              <ComboChip
                on={!active.fast}
                label={t('标准')}
                disabled={!variantForSpeed(group, active.effort, false)}
                onPick={() => pickSpeed(group, active.effort, false, onSelect)}
              />
              <ComboChip
                on={active.fast}
                label={t('快速')}
                disabled={!variantForSpeed(group, active.effort, true)}
                onPick={() => pickSpeed(group, active.effort, true, onSelect)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function pickSpeed(
  group: CursorModelGroup,
  effort: CursorEffort,
  fast: boolean,
  onSelect: (id: string) => void,
): void {
  const next = variantForSpeed(group, effort, fast);
  if (next) onSelect(next.id);
}

function ComboChip({
  on,
  label,
  disabled,
  onPick,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={`chip${on ? ' on' : ''}`}
      aria-pressed={on}
      disabled={disabled}
      onClick={onPick}
    >
      {label}
    </button>
  );
}
