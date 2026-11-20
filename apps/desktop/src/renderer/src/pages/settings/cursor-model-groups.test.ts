import { describe, expect, it } from 'vitest';
import {
  cursorVariantCaption,
  groupCursorModels,
  preferredCursorVariant,
  splitCursorModelId,
  variantForEffort,
  variantForSpeed,
} from './cursor-model-groups';

const GROK = [
  ['grok-4.7-low', 'Grok 4.7 Low'],
  ['grok-4.7-low-fast', 'Grok 4.7 Low Fast'],
  ['grok-4.7-medium', 'Grok 4.7 Medium'],
  ['grok-4.7-medium-fast', 'Grok 4.7 Medium Fast'],
  ['grok-4.7-high', 'Grok 4.7 High'],
  ['grok-4.7-high-fast', 'Grok 4.7 High Fast'],
  ['grok-4.7-xhigh', 'Grok 4.7 Extra High'],
  ['grok-4.7-xhigh-fast', 'Grok 4.7 Extra High Fast'],
].map(([id, label]) => ({ id: id!, label: label! }));

describe('Cursor 模型组合', () => {
  it('思考强度和快慢收成同一个模型', () => {
    const [grok] = groupCursorModels(GROK);
    expect(grok?.key).toBe('grok-4.7');
    expect(grok?.title).toBe('Grok 4.7');
    expect(grok?.efforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(grok?.hasSpeedChoice).toBe(true);
    expect(grok?.variants).toHaveLength(8);
  });

  it('没有强度后缀的 id 是默认档,不和别的版本号并在一起', () => {
    const groups = groupCursorModels([
      { id: 'gpt-5.3-codex', label: 'Codex 5.3' },
      { id: 'gpt-5.3-codex-low', label: 'Codex 5.3 Low' },
      { id: 'gpt-5.3-codex-high', label: 'Codex 5.3 High' },
      { id: 'gpt-5.3-codex-fast', label: 'Codex 5.3 Fast' },
      { id: 'gpt-5.3-codex-xhigh', label: 'Codex 5.3 Extra High' },
      { id: 'composer-2.5', label: 'Composer 2.5' },
      { id: 'composer-2.5-fast', label: 'Composer 2.5 Fast' },
      { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 1M Low' },
      { id: 'claude-opus-5-low', label: 'Claude Opus 5 1M Low' },
    ]);
    const codex = groups.find((g) => g.key === 'gpt-5.3-codex');
    expect(codex?.title).toBe('Codex 5.3');
    expect(codex?.efforts).toEqual(['low', 'default', 'high', 'xhigh']);
    expect(preferredCursorVariant(codex!).id).toBe('gpt-5.3-codex');
    const composer = groups.find((g) => g.key === 'composer-2.5');
    expect(composer?.efforts).toEqual(['default']);
    expect(composer?.hasSpeedChoice).toBe(true);
    expect(composer?.title).toBe('Composer 2.5');
    expect(groups.map((g) => g.key)).toContain('claude-opus-5-5');
    expect(groups.map((g) => g.key)).toContain('claude-opus-5');
  });

  it('Thinking 是另一条模型,强度词在思考词后面时也不并进去', () => {
    const groups = groupCursorModels([
      { id: 'claude-opus-5-high', label: 'Claude Opus 5 1M' },
      { id: 'claude-opus-5-high-fast', label: 'Claude Opus 5 1M Fast' },
      { id: 'claude-opus-5-thinking-high', label: 'Claude Opus 5 1M Thinking' },
      { id: 'claude-opus-5-thinking-low', label: 'Claude Opus 5 1M Low Thinking' },
      { id: 'claude-4.6-sonnet-medium', label: 'Claude Sonnet 4.6 1M' },
      { id: 'claude-4.6-sonnet-medium-thinking', label: 'Claude Sonnet 4.6 1M Thinking' },
      { id: 'claude-4.5-sonnet', label: 'Claude Sonnet 4.5' },
      { id: 'claude-4.5-sonnet-thinking', label: 'Claude Sonnet 4.5 Thinking' },
    ]);
    expect(groups.map((g) => g.key)).toEqual([
      'claude-opus-5',
      'claude-opus-5-thinking',
      'claude-4.6-sonnet',
      'claude-4.6-sonnet-thinking',
      'claude-4.5-sonnet',
      'claude-4.5-sonnet-thinking',
    ]);
    expect(groups[0]?.title).toBe('Claude Opus 5 1M');
    expect(groups[1]?.title).toBe('Claude Opus 5 1M Thinking');
    expect(groups[1]?.efforts).toEqual(['low', 'high']);
  });

  it('extra-high 和 high 同属一个模型,点模型名时没有原版就落在高、标准', () => {
    const [gpt] = groupCursorModels([
      { id: 'gpt-5.5-high', label: 'GPT-5.5 1M High' },
      { id: 'gpt-5.5-extra-high', label: 'GPT-5.5 1M Extra High' },
      { id: 'gpt-5.5-extra-high-fast', label: 'GPT-5.5 Extra High Fast' },
      { id: 'kimi-k2.7-code', label: 'Kimi K2.7 Code' },
    ]);
    expect(splitCursorModelId('gpt-5.5-extra-high-fast')).toEqual({
      key: 'gpt-5.5',
      effort: 'extra-high',
      fast: true,
    });
    expect(gpt?.efforts).toEqual(['high', 'extra-high']);
    expect(preferredCursorVariant(gpt!).id).toBe('gpt-5.5-high');
    expect(groupCursorModels([
      { id: 'kimi-k2.7-code', label: 'Kimi K2.7 Code' },
    ])[0]?.key).toBe('kimi-k2.7-code');
  });

  it('切换强度时保住快慢,没有该档则落到存在的速度', () => {
    const [grok] = groupCursorModels(GROK);
    expect(variantForEffort(grok!, 'low', true)?.id).toBe('grok-4.7-low-fast');
    expect(variantForSpeed(grok!, 'high', false)?.id).toBe('grok-4.7-high');
    const [gemini] = groupCursorModels([
      { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon Low' },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon High' },
    ]);
    expect(gemini?.hasSpeedChoice).toBe(false);
    expect(variantForEffort(gemini!, 'low', true)?.id).toBe('gemini-4-carbon-low');
    expect(preferredCursorVariant(grok!).id).toBe('grok-4.7-high');
  });

  it('说明文案只在真有组合时附上强度和速度', () => {
    const [grok] = groupCursorModels(GROK);
    const highFast = grok!.variants.find((v) => v.id === 'grok-4.7-high-fast')!;
    expect(cursorVariantCaption(grok!, highFast)).toBe('Grok 4.7 · 高 · 快速');
    const [solo] = groupCursorModels([{ id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro' }]);
    expect(cursorVariantCaption(solo!, solo!.variants[0]!)).toBe('Gemini 3.1 Pro');
  });
});
