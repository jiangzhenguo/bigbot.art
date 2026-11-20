/**
 * 分镜 → 铺节点的场景一致性硬闸。
 *
 * 只拦「同一处空间跨 2 镜及以上复用」：这类镜头若只靠文字重写环境，墙面/家具/灯位每镜重发明。
 * 单镜换场、每镜独立视觉隐喻、技能写明「每镜静帧不要卡」时不要求场景卡。
 *
 * 与 storyboard-character-gate 对称：角色锁脸，场景锁场。
 */
import {
  cardMatchesToken,
  collectMaterializeCards,
  parseRoleTokens,
  type MaterializeNodeLike,
} from './storyboard-materialize.js';
import { rowCell } from './prompt.js';

export interface StoryboardSceneIssue {
  /** missing-card = 场景列已点名但画布缺卡;unnamed-recurring = 描述里重复空间但场景列未指派 */
  kind: 'missing-card' | 'unnamed-recurring';
  name: string;
  rows: number[];
}

/** 这些技能明确用「每镜静帧」而非参考卡锁构图;显式点名的缺卡仍照常拦截。 */
const STILL_FRAME_SKILL_IDS = new Set(['paper-collage-explainer']);

/**
 * 保守的空间名词表:命中跨镜复现才要求场景卡。
 * 不把「室内/室外」这种过宽词单独当身份(会误伤几乎所有片)。
 */
const LOCATION_SUBJECTS: Array<[name: string, re: RegExp]> = [
  ['KTV包厢', /KTV|卡拉\s*OK|karaoke|包厢/i],
  ['夜店', /夜店|夜场|俱乐部|club/i],
  ['酒吧', /酒吧|bar\b/i],
  ['咖啡馆', /咖啡[馆厅店]|cafe|café/i],
  ['餐厅', /餐厅|饭店|食堂/],
  ['厨房', /厨房/],
  ['客厅', /客厅|起居室/],
  ['卧室', /卧室|睡房/],
  ['浴室', /浴室|卫生间|洗手间/],
  ['办公室', /办公室|写字楼/],
  ['教室', /教室|课堂/],
  ['会议室', /会议室/],
  ['走廊', /走廊|过道/],
  ['大厅', /大厅|大堂/],
  ['大殿', /大殿/],
  ['宫殿', /宫殿|皇宫/],
  ['城堡', /城堡/],
  ['街道', /街道|马路|巷子/],
  ['公园', /公园/],
  ['森林', /森林|树林/],
  ['海边', /海边|海滩|沙滩/],
  ['山谷', /山谷|河谷/],
  ['病房', /病房|医院走廊/],
  ['实验室', /实验室/],
  ['仓库', /仓库/],
  ['车库', /车库/],
  ['驾驶舱', /驾驶舱|座舱/],
  ['甲板', /甲板/],
  ['机翼', /机翼/],
  ['T台', /T\s*台|秀场|伸展台/i],
];

function sceneCell(row: string[] | undefined, head: string[]): string {
  return rowCell(row, head, '场景').trim();
}

export function checkStoryboardSceneGate(opts: {
  head: string[];
  rows: string[][];
  canvasNodes: MaterializeNodeLike[];
  activeSkillId?: string;
}): StoryboardSceneIssue[] {
  const { head, rows, canvasNodes } = opts;
  const cards = collectMaterializeCards(canvasNodes).filter((c) => c.kind === 'scene');
  const issues: StoryboardSceneIssue[] = [];

  // ① 场景列重复点名:不论技能,重复空间必须有真实场景卡可连。
  const named = new Map<string, { name: string; rows: number[] }>();
  rows.forEach((row, i) => {
    for (const token of parseRoleTokens(sceneCell(row, head))) {
      const key = token.trim().toLowerCase();
      if (!key) continue;
      const entry = named.get(key) ?? { name: token, rows: [] };
      entry.rows.push(i + 1);
      named.set(key, entry);
    }
  });
  for (const entry of named.values()) {
    if (entry.rows.length < 2) continue;
    if (!cards.some((card) => cardMatchesToken(card.name, entry.name))) {
      issues.push({ kind: 'missing-card', name: entry.name, rows: entry.rows });
    }
  }

  // ② 场景列全空的行:保守识别重复空间名词,防止模型只建角色卡、环境每镜重编。
  if (!opts.activeSkillId || !STILL_FRAME_SKILL_IDS.has(opts.activeSkillId)) {
    const unnamed = new Map<string, { name: string; rows: number[] }>();
    rows.forEach((row, i) => {
      if (sceneCell(row, head)) return;
      const desc = rowCell(row, head, '画面描述');
      for (const [name, re] of LOCATION_SUBJECTS) {
        if (!re.test(desc)) continue;
        const entry = unnamed.get(name) ?? { name, rows: [] };
        entry.rows.push(i + 1);
        unnamed.set(name, entry);
      }
    });
    for (const entry of unnamed.values()) {
      if (entry.rows.length >= 2) issues.push({ kind: 'unnamed-recurring', ...entry });
    }
  }
  return issues;
}

/** 给 Agent / UI 的同一份可执行错误文案。 */
export function storyboardSceneGateMessage(issues: StoryboardSceneIssue[]): string {
  if (!issues.length) return '';
  const details = issues
    .slice(0, 4)
    .map((issue) =>
      issue.kind === 'missing-card'
        ? `场景「${issue.name}」在第 ${issue.rows.join('、')} 镜重复出现，但画布没有对应场景卡`
        : `第 ${issue.rows.join('、')} 镜重复出现「${issue.name}」，但「场景」列没有指定场景卡`,
    )
    .join('；');
  return (
    `分镜场景一致性门未通过：${details}。` +
    `请先为每个复用空间创建「场景卡·名字」（广角定场、空场或极弱人影，锁墙面/家具/灯位/门窗相对位置；禁止灰底棚拍），` +
    `提交出图后，在分镜表「场景」列逐镜填写卡名，再重新铺节点。` +
    `禁止只靠文字重写环境，否则跨镜布景无法锁定。`
  );
}
