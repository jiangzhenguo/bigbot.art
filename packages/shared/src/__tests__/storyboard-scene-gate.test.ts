import { describe, expect, it } from 'vitest';
import { checkStoryboardSceneGate, storyboardSceneGateMessage } from '../storyboard-scene-gate';

const HEAD = [
  '镜号',
  '画面描述',
  '对白/旁白',
  '景别',
  '运镜',
  '时长(s)',
  '需配图',
  '提示词(可选)',
  '衔接',
  '角色',
  '场景',
];

function row(n: number, desc: string, scene = '', role = ''): string[] {
  return [
    String(n),
    desc,
    '',
    '中景',
    '固定',
    '5',
    '否',
    '',
    n === 1 ? '硬切' : '硬切',
    role,
    scene,
  ];
}

describe('checkStoryboardSceneGate — 重复空间必须先有场景卡', () => {
  it('真实「ji · KTV」形态:包厢跨镜复现但场景列全空 → 指名行号并拦截', () => {
    const rows = [
      row(1, '男主第一视角推开KTV包厢门,红色霓虹走廊'),
      row(2, '红姨侧身让开,小桃走进KTV包厢'),
      row(3, '小桃走到男主面前,包厢卡座在后景'),
      row(4, '晚晴从卡座起身,仍在同一包厢'),
    ];
    const issues = checkStoryboardSceneGate({ head: HEAD, rows, canvasNodes: [] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'unnamed-recurring', name: 'KTV包厢' });
    expect(issues[0]!.rows).toEqual([1, 2, 3, 4]);
  });

  it('场景列重复点名但画布无卡 → missing-card', () => {
    const issues = checkStoryboardSceneGate({
      head: HEAD,
      rows: [row(1, '进门', 'KTV包厢'), row(2, '介绍', 'KTV包厢')],
      canvasNodes: [],
    });
    expect(issues).toEqual([{ kind: 'missing-card', name: 'KTV包厢', rows: [1, 2] }]);
  });

  it('已有对应场景卡且场景列点名 → 放行', () => {
    const issues = checkStoryboardSceneGate({
      head: HEAD,
      rows: [row(1, '进门', 'KTV包厢'), row(2, '介绍', 'KTV包厢')],
      canvasNodes: [{ id: 'sc1', kind: 'image-gen', label: '场景卡·KTV包厢' }],
    });
    expect(issues).toEqual([]);
  });

  it('只出现一次的空间不要求建卡', () => {
    expect(
      checkStoryboardSceneGate({
        head: HEAD,
        rows: [row(1, '推开KTV包厢门'), row(2, '切到夜景街道空镜')],
        canvasNodes: [],
      }),
    ).toEqual([]);
  });

  it('纸拼贴技能可用静帧锁构图:放行无名复现空间,但显式重复卡名缺失仍拦截', () => {
    const base = { head: HEAD, canvasNodes: [], activeSkillId: 'paper-collage-explainer' };
    expect(
      checkStoryboardSceneGate({
        ...base,
        rows: [row(1, '厨房里翻纸'), row(2, '仍在厨房继续翻纸')],
      }),
    ).toEqual([]);
    expect(
      checkStoryboardSceneGate({
        ...base,
        rows: [row(1, '翻纸', '厨房'), row(2, '继续', '厨房')],
      }),
    ).toHaveLength(1);
  });

  it('错误文案可执行:点名建场景卡与填场景列', () => {
    const msg = storyboardSceneGateMessage([
      { kind: 'unnamed-recurring', name: 'KTV包厢', rows: [1, 2, 9] },
    ]);
    expect(msg).toContain('场景一致性门');
    expect(msg).toContain('场景卡·名字');
    expect(msg).toContain('场景」列');
    expect(msg).toContain('广角定场');
  });
});
