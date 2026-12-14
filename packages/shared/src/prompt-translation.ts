/** 提示词中英互译共用的轻量语言识别；不依赖模型或外部服务。 */

const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_RE = /[A-Za-z]/;

/** 引号内文字可能是海报/招牌上必须原样保留的中文，不参与目标语言判定。 */
function withoutQuotedText(text: string): string {
  return text
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/'[^'\n]*'/g, ' ')
    .replace(/“[^”\n]*”/g, ' ')
    .replace(/‘[^’\n]*’/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

export function hasUnquotedHan(text: string): boolean {
  return HAN_RE.test(withoutQuotedText(text));
}

/**
 * 判断节点 prompt 是否应按中文源文本处理。
 * 英文提示词里少量中文专名不会误换栏；整段中文或中英混合但以中文为主时会识别为中文。
 */
export function isPredominantlyChinesePrompt(text: string): boolean {
  const plain = withoutQuotedText(text);
  const han = (plain.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length;
  if (!han) return false;
  const latin = (plain.match(/[A-Za-z]/g) ?? []).length;
  if (!latin) return true;
  return han * 4 >= latin;
}

export type PromptTranslationLanguageIssue = 'expected-english' | 'expected-chinese' | null;

/** 校验模型译文的实际目标语言，防止把原文误写进另一侧。 */
export function promptTranslationLanguageIssue(
  direction: 'en-zh' | 'zh-en',
  text: string,
): PromptTranslationLanguageIssue {
  if (direction === 'zh-en' && hasUnquotedHan(text)) return 'expected-english';
  if (direction === 'en-zh' && !hasUnquotedHan(text) && LATIN_RE.test(withoutQuotedText(text))) {
    return 'expected-chinese';
  }
  return null;
}
