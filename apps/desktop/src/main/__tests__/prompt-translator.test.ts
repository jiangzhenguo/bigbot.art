import { describe, expect, it } from 'vitest';
import {
  buildPromptTranslationMessages,
  cleanPromptTranslation,
  translatePromptText,
} from '../prompt-translator.js';

const ENDPOINT = {
  baseUrl: 'cursor-cli://local',
  model: 'translation-test-model',
  backend: 'cursor-cli' as const,
};

describe('buildPromptTranslationMessages', () => {
  it('英译中要求保留结构、参数和引用标签', () => {
    const messages = buildPromptTranslationMessages({
      direction: 'en-zh',
      text: 'A quiet lake, 16:9, <Picture 1>',
    });
    expect(messages.system).toContain('简体中文');
    expect(messages.system).toContain('<Picture 1>');
    expect(messages.system).toContain('不补充、不删减');
    expect(messages.user).toContain('A quiet lake, 16:9, <Picture 1>');
  });

  it('中译英输出可直接用于生图的英文', () => {
    const messages = buildPromptTranslationMessages({ direction: 'zh-en', text: '晨雾中的湖面' });
    expect(messages.system).toContain('唯一目标语言是 English');
    expect(messages.system).toContain('English prompt');
    expect(messages.user).toContain('中译英');
    expect(messages.user).toContain('晨雾中的湖面');
  });
});

describe('cleanPromptTranslation', () => {
  it('剥掉思考块和代码围栏，并允许短译文', () => {
    const result = cleanPromptTranslation('<think>分析</think>\n```text\nA cat\n```');
    expect(result).toEqual({ ok: true, text: 'A cat' });
  });

  it('空译文明确失败', () => {
    expect(cleanPromptTranslation('<think>没有答案</think>').ok).toBe(false);
  });
});

describe('translatePromptText', () => {
  it('复用 Cursor CLI 文本通道并返回清洗后的中文', async () => {
    const calls: Array<{ system: string; user: string; model?: string }> = [];
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'en-zh', text: 'Soft morning light' },
      {
        cursorText: async (input) => {
          calls.push(input);
          return '柔和的晨光';
        },
      },
    );
    expect(result).toEqual({ ok: true, text: '柔和的晨光', model: 'translation-test-model' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.user).toContain('Soft morning light');
  });

  it('中文回译英文后返回模型名', async () => {
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'zh-en', text: '柔和的晨光' },
      { cursorText: async () => 'Soft morning light' },
    );
    expect(result).toEqual({ ok: true, text: 'Soft morning light', model: 'translation-test-model' });
  });

  it('中译英时模型误返中文必须拒绝，不能写进英文提示词', async () => {
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'zh-en', text: '黎明时分，宁静的湖面' },
      { cursorText: async () => '黎明时分，宁静的湖面' },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('英文');
  });

  it('首次误返中文会自动纠正重试，第二次英文才允许成功', async () => {
    let calls = 0;
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'zh-en', text: '黎明时分，宁静的湖面' },
      {
        cursorText: async () => {
          calls += 1;
          return calls === 1 ? '黎明时分，宁静的湖面' : 'A quiet lake at dawn';
        },
      },
    );
    expect(result).toEqual({ ok: true, text: 'A quiet lake at dawn', model: 'translation-test-model' });
    expect(calls).toBe(2);
  });

  it('空输入不发起模型调用', async () => {
    let called = false;
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'en-zh', text: '   ' },
      { cursorText: async () => { called = true; return '不应调用'; } },
    );
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });

  it('模型空响应不覆盖现有草稿', async () => {
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'en-zh', text: 'A forest' },
      { cursorText: async () => '<think>无正文</think>' },
    );
    expect(result).toEqual({ ok: false, error: '翻译模型返回空内容，未修改当前文本。' });
  });

  it('请求错误使用翻译语境，不写成提示词写作错误', async () => {
    const result = await translatePromptText(
      ENDPOINT,
      { direction: 'en-zh', text: 'A forest' },
      { cursorText: async () => { throw new Error('offline'); } },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('翻译模型请求失败');
      expect(result.error).toContain('offline');
    }
  });
});
