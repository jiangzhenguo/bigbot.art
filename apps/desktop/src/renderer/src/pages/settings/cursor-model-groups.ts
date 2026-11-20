/**
 * 把 cursor-agent 的扁平模型 id 收成「一个模型 + 思考强度 + 快慢」。
 *
 * CLI 把同一模型的 effort / fast 拆成独立 id(grok-4.7-high-fast 这种)。
 * 界面只列模型本身,强度和速度是选中后的组合;写回设置的仍是 CLI 认的完整 id。
 * 「Thinking」是另一条模型(claude-opus-5 与 claude-opus-5-thinking),不并进强度。
 */

export type CursorEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'default'
  | 'high'
  | 'xhigh'
  | 'extra-high'
  | 'max';

export interface CursorModelInput {
  id: string;
  label: string;
}

export interface CursorModelVariant {
  id: string;
  label: string;
  effort: CursorEffort;
  fast: boolean;
}

export interface CursorModelGroup {
  key: string;
  title: string;
  variants: CursorModelVariant[];
  /** 该模型实际有的强度,按从低到高 */
  efforts: CursorEffort[];
  /** 同时存在「标准」和「快速」才需要速度组合 */
  hasSpeedChoice: boolean;
}

const EFFORT_SUFFIXES: { suffix: string; effort: CursorEffort }[] = [
  { suffix: '-extra-high', effort: 'extra-high' },
  { suffix: '-xhigh', effort: 'xhigh' },
  { suffix: '-minimal', effort: 'minimal' },
  { suffix: '-medium', effort: 'medium' },
  { suffix: '-none', effort: 'none' },
  { suffix: '-high', effort: 'high' },
  { suffix: '-low', effort: 'low' },
  { suffix: '-max', effort: 'max' },
];

/** 芯片与说明文案。中文原文即 i18n key。 */
export const CURSOR_EFFORT_LABEL: Record<CursorEffort, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  default: '默认',
  high: '高',
  xhigh: '超高',
  'extra-high': '超高',
  max: '最高',
};

const EFFORT_ORDER: CursorEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'default',
  'high',
  'xhigh',
  'extra-high',
  'max',
];

/** 点模型名时的默认组合:无后缀的原版优先,否则高,再否则按强度顺序;速度取标准。 */
const EFFORT_PREFER: CursorEffort[] = [
  'default',
  'high',
  'medium',
  'low',
  'xhigh',
  'extra-high',
  'max',
  'none',
  'minimal',
];

const LABEL_PHRASES = ['Extra High', 'Fast', 'Minimal', 'Medium', 'None', 'High', 'Low', 'Max'];

export function splitCursorModelId(id: string): { key: string; effort: CursorEffort; fast: boolean } {
  let rest = id;
  let fast = false;
  if (rest.endsWith('-fast')) {
    fast = true;
    rest = rest.slice(0, -'-fast'.length);
  }
  // claude-4.6-sonnet-medium-thinking:思考词在强度后面,先摘下来再归还给模型名
  let thinkingTail = false;
  if (rest.endsWith('-thinking')) {
    thinkingTail = true;
    rest = rest.slice(0, -'-thinking'.length);
  }
  let effort: CursorEffort = 'default';
  for (const item of EFFORT_SUFFIXES) {
    if (rest.endsWith(item.suffix) && rest.length > item.suffix.length) {
      effort = item.effort;
      rest = rest.slice(0, -item.suffix.length);
      break;
    }
  }
  if (thinkingTail) rest += '-thinking';
  return { key: rest, effort, fast };
}

function titleFromLabel(label: string): string {
  let text = label;
  for (const phrase of LABEL_PHRASES) {
    text = text.replace(new RegExp(`\\b${phrase}\\b`, 'g'), ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

function pickTitle(variants: CursorModelVariant[]): string {
  const counts = new Map<string, number>();
  for (const variant of variants) {
    const title = titleFromLabel(variant.label) || variant.label;
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  let best = variants[0]?.label ?? '';
  let bestCount = -1;
  let bestLen = -1;
  for (const [title, count] of counts) {
    if (count > bestCount || (count === bestCount && title.length > bestLen)) {
      best = title;
      bestCount = count;
      bestLen = title.length;
    }
  }
  return best;
}

export function groupCursorModels(models: CursorModelInput[]): CursorModelGroup[] {
  const order: string[] = [];
  const byKey = new Map<string, CursorModelVariant[]>();
  for (const model of models) {
    const split = splitCursorModelId(model.id);
    let list = byKey.get(split.key);
    if (!list) {
      list = [];
      byKey.set(split.key, list);
      order.push(split.key);
    }
    if (list.some((item) => item.id === model.id)) continue;
    list.push({ id: model.id, label: model.label, effort: split.effort, fast: split.fast });
  }
  return order.map((key) => {
    const variants = byKey.get(key) ?? [];
    const effortSet = new Set(variants.map((item) => item.effort));
    return {
      key,
      title: pickTitle(variants),
      variants,
      efforts: EFFORT_ORDER.filter((effort) => effortSet.has(effort)),
      hasSpeedChoice: variants.some((item) => item.fast) && variants.some((item) => !item.fast),
    };
  });
}

export function preferredCursorVariant(group: CursorModelGroup): CursorModelVariant {
  for (const effort of EFFORT_PREFER) {
    const slow = group.variants.find((item) => item.effort === effort && !item.fast);
    if (slow) return slow;
    const fast = group.variants.find((item) => item.effort === effort && item.fast);
    if (fast) return fast;
  }
  return group.variants[0]!;
}

/** 切强度时尽量保住当前快慢;该强度没有这一档就落到存在的那一档。 */
export function variantForEffort(
  group: CursorModelGroup,
  effort: CursorEffort,
  fast: boolean,
): CursorModelVariant | undefined {
  return (
    group.variants.find((item) => item.effort === effort && item.fast === fast) ??
    group.variants.find((item) => item.effort === effort && item.fast === !fast)
  );
}

export function variantForSpeed(
  group: CursorModelGroup,
  effort: CursorEffort,
  fast: boolean,
): CursorModelVariant | undefined {
  return group.variants.find((item) => item.effort === effort && item.fast === fast);
}

/** 对话模型菜单里的一行说明:模型名,有组合时再附上当前强度和速度。 */
export function cursorVariantCaption(group: CursorModelGroup, variant: CursorModelVariant): string {
  const parts = [group.title];
  if (group.efforts.length > 1) parts.push(CURSOR_EFFORT_LABEL[variant.effort]);
  if (group.hasSpeedChoice) parts.push(variant.fast ? '快速' : '标准');
  return parts.join(' · ');
}
