import { describe, expect, it } from 'vitest';
import { cursorModelListResult, parseCursorModelList } from '../cursor-models.js';

const SAMPLE = `
Available models

auto - Auto (current, default)
composer-2.5 - Composer 2.5
grok-4.7-low - Grok 4.7  Low
composer-2.5 - Composer 2.5
`;

describe('Cursor CLI 模型列表', () => {
  it('跳过标题和空行,去掉多余空白,同 id 只留第一条', () => {
    expect(parseCursorModelList(SAMPLE)).toEqual([
      { id: 'auto', label: 'Auto (current, default)' },
      { id: 'composer-2.5', label: 'Composer 2.5' },
      { id: 'grok-4.7-low', label: 'Grok 4.7 Low' },
    ]);
  });

  it('剥掉展示名里的零宽字符', () => {
    expect(parseCursorModelList('grok-4.7-high-fast - Grok 4.7 High Fast\u200B\u200B')).toEqual([
      { id: 'grok-4.7-high-fast', label: 'Grok 4.7 High Fast' },
    ]);
  });

  it('报错行和没有分隔符的行不进清单', () => {
    expect(parseCursorModelList('Failed to load models: SSL error\nnot a model line\n')).toEqual([]);
    expect(parseCursorModelList("Tip: use --model <id> to switch. e.g. --model 'claude-opus-4-8[context=1m]'.")).toEqual([]);
  });

  it('有模型时忽略非零退出码之外的空 stderr', () => {
    const r = cursorModelListResult('auto - Auto\n', '', 0);
    expect(r.ok).toBe(true);
    expect(r.models).toEqual([{ id: 'auto', label: 'Auto' }]);
  });

  it('没有模型时把 stderr 原样交给界面', () => {
    const r = cursorModelListResult('', 'Failed to load models: not logged in', 1);
    expect(r).toEqual({ ok: false, models: [], error: 'Failed to load models: not logged in' });
  });

  it('没有模型也没有 stderr 时用退出码说明', () => {
    expect(cursorModelListResult('', '', 1).error).toBe('Cursor CLI 退出码 1');
    expect(cursorModelListResult('', '  ', 0).error).toBe('没有读到可用模型');
  });
});
