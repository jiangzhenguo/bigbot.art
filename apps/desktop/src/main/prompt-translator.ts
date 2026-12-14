/**
 * 图片提示词中英互译。
 *
 * 复用 h3-prompt 的单次文本调用链，因此本地 OpenAI 兼容端点、云端
 * chat/responses 协议与 Cursor CLI 都走同一套鉴权、重试和错误处理。
 */
import {
  dispatchH3PromptCompletion,
  type H3ChatEndpoint,
  type H3PromptMessages,
} from './h3-prompt';
import { promptTranslationLanguageIssue } from '@bigbotart/shared';

export type PromptTranslationDirection = 'en-zh' | 'zh-en';

export interface PromptTranslationInput {
  text: string;
  direction: PromptTranslationDirection;
}

export type PromptTranslationResult =
  | { ok: true; text: string; model: string }
  | { ok: false; error: string };

export function buildPromptTranslationMessages(input: PromptTranslationInput): H3PromptMessages {
  const toChinese = input.direction === 'en-zh';
  return {
    system:
      '你是图像生成提示词翻译器。只输出译文，不要前言、解释、总结、引号或 Markdown 代码围栏。\n' +
      '准确保留原文的全部画面约束、数量、程度与否定语义，不补充、不删减、不改写创作意图，也绝不能照抄原文。\n' +
      '保留原有换行与列表结构；数字、尺寸、模型参数以及 <Picture 1>、<Video 1>、<Audio 1> 等引用标签必须原样保留。\n' +
      (toChinese
        ? '源语言是英文，唯一目标语言是简体中文。把 source 标签内的英文完整翻译成简体中文，不要输出英文原文。'
        : '源语言是中文，唯一目标语言是 English。把 source 标签内的中文完整翻译成可直接用于图像生成模型的 English prompt。除引号内必须原样保留的文字外，不要输出中文，不要复述中文原文。'),
    user: `${toChinese ? '英译中' : '中译英'}。只翻译 <source> 标签内的提示词：\n<source>\n${input.text.trim()}\n</source>`,
  };
}

/** 剥掉思考块与整段代码围栏；短译文（如单词、短标签）同样合法，只拒绝空结果。 */
export function cleanPromptTranslation(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  let text = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();
  const fence = text.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fence?.[1]) text = fence[1].trim();
  if (!text) return { ok: false, error: '翻译模型返回空内容，未修改当前文本。' };
  return { ok: true, text };
}

export async function translatePromptText(
  endpoint: H3ChatEndpoint,
  input: PromptTranslationInput,
  deps?: {
    fetchImpl?: typeof fetch;
    cursorText?: (input: { system: string; user: string; model?: string }) => Promise<string>;
  },
): Promise<PromptTranslationResult> {
  if (!input.text.trim()) return { ok: false, error: '请先填写需要翻译的文本。' };
  if (input.direction !== 'en-zh' && input.direction !== 'zh-en') {
    return { ok: false, error: '不支持的翻译方向。' };
  }

  let messages = buildPromptTranslationMessages(input);
  // 模型偶尔会无视方向、照抄源语言。自动明确纠正一次;仍不对则失败,绝不交给 UI 写错栏。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await dispatchH3PromptCompletion(endpoint, messages, deps);
    if (!result.ok) {
      return {
        ok: false,
        error: result.error
          .replaceAll('写提示词的模型', '翻译模型')
          .replaceAll('写提示词时', '翻译时')
          .replaceAll('请缩短简述后重试 h3.write_prompt。', '请缩短文本后重试。'),
      };
    }
    const cleaned = cleanPromptTranslation(result.text);
    if (!cleaned.ok) return cleaned;
    const issue = promptTranslationLanguageIssue(input.direction, cleaned.text);
    if (!issue) return { ok: true, text: cleaned.text, model: result.model };
    if (attempt === 1) {
      return {
        ok: false,
        error: issue === 'expected-english'
          ? '翻译模型连续返回了中文，已阻止写入英文提示词。请重试或更换翻译模型。'
          : '翻译模型连续返回了英文，已阻止写入中文译文。请重试或更换翻译模型。',
      };
    }
    const target = issue === 'expected-english' ? 'English（不得使用中文）' : '简体中文（不得使用英文）';
    messages = {
      system: `${buildPromptTranslationMessages(input).system}\n你上一次返回了错误的语言，这是不允许的。`,
      user: `上一次译文语言错误。请重新翻译下面 <source> 中的完整提示词，这次必须只输出${target}，不要复述原文：\n<source>\n${input.text.trim()}\n</source>`,
    };
  }
  return { ok: false, error: '翻译未能完成，请重试。' };
}
