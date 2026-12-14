import { describe, expect, it } from 'vitest';
import {
  hasUnquotedHan,
  isPredominantlyChinesePrompt,
  promptTranslationLanguageIssue,
} from '../prompt-translation.js';

describe('提示词语言识别', () => {
  it('整段中文与中英混合的中文提示词都识别为中文源文本', () => {
    expect(isPredominantlyChinesePrompt('黎明时分，宁静的湖面')).toBe(true);
    expect(isPredominantlyChinesePrompt('清晨的湖面，cinematic lighting，薄雾')).toBe(true);
  });

  it('英文主体中的少量中文专名不会误换到中文栏', () => {
    expect(isPredominantlyChinesePrompt('A cinematic poster for the city of 重庆, wide shot, soft light')).toBe(false);
  });

  it('引号内需要原样呈现的中文不算错误目标语言', () => {
    const text = 'A clean poster with the headline "你好" in large type';
    expect(hasUnquotedHan(text)).toBe(false);
    expect(promptTranslationLanguageIssue('zh-en', text)).toBeNull();
  });

  it('中译英结果含未加引号的中文时拒绝', () => {
    expect(promptTranslationLanguageIssue('zh-en', '黎明时分，宁静的湖面')).toBe('expected-english');
    expect(promptTranslationLanguageIssue('zh-en', 'A quiet lake at dawn')).toBeNull();
  });

  it('英译中结果仍是英文时拒绝', () => {
    expect(promptTranslationLanguageIssue('en-zh', 'A quiet lake at dawn')).toBe('expected-chinese');
    expect(promptTranslationLanguageIssue('en-zh', '黎明时分，宁静的湖面')).toBeNull();
  });
});
