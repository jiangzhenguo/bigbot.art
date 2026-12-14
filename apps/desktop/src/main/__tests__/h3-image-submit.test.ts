/**
 * MiniMax H3 Image · Agent engine.submit 路由与参考图收口。
 * 不 spawn、不读模型;只验证 queue.submit 收到的真实请求。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmpHome = mkdtempSync(join(tmpdir(), 'bbart-h3-image-submit-'));
process.env.BIGBOTART_HOME = tmpHome;

const PROJECT = 'p-h3-image';
const CANVAS = 'c-h3-image';
const ctx = { projectId: PROJECT, canvasId: CANVAS };
const H3 = 'MiniMax/MiniMax-H3-Image';

type NodeSpec = { id: string; kind: string; data?: Record<string, unknown> };
const node = (s: NodeSpec) =>
  ({ position: { x: 0, y: 0 }, width: 236, label: s.id, ...s }) as unknown as import('@bigbotart/shared').CanvasNode;

let ToolHandlers: typeof import('../tool-handlers.js').ToolHandlers;
let handlers: InstanceType<typeof ToolHandlers>;
let nodes: import('@bigbotart/shared').CanvasNode[] = [];
let edges: import('@bigbotart/shared').CanvasEdge[] = [];
const submitted: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  ToolHandlers = (await import('../tool-handlers.js')).ToolHandlers;
  const store = {
    loadProjectCanvases: () => ({
      projectId: PROJECT,
      canvases: [{ id: CANVAS, name: '主画布', version: 1, nodes, edges, groups: [], updatedAt: '' }],
    }),
    saveCanvasSnapshot: () => ({ ok: true }),
  } as unknown as import('../store.js').ProjectStore;
  const assets = {
    get: (id: string) =>
      id === 'asset-input'
        ? { id, kind: 'image', name: id, localPath: '/lib/input.png', tags: [], createdAt: '' }
        : undefined,
    list: () => [],
  } as never;
  const queue = {
    submit: (req: Record<string, unknown>) => {
      submitted.push(req);
      return { providerTaskId: `job-h3-${submitted.length}` };
    },
    list: () => [],
    cancel: () => {},
  } as unknown as import('../render-queue.js').RenderQueue;
  const accel = {
    resolveImageLora: (lora: { packId?: string; modelDir?: string }) => lora.modelDir
      ? { modelDir: lora.modelDir, pack: { id: 'inline-image-lora', name: '直选目录', path: lora.modelDir } }
      : lora.packId === 'image-lora'
        ? { modelDir: '/models/h3-image-lora', pack: { id: 'image-lora', name: '图片 LoRA', path: '/models/h3-image-lora' } }
        : null,
    imageLoraUnavailableReason: () => '图片 LoRA 选择无效:请改选 H3 Image 图片包',
  };
  handlers = new ToolHandlers(store, assets, {} as never, {} as never, queue, {} as never, { accel: accel as never });
});

beforeEach(() => {
  nodes = [];
  edges = [];
  submitted.length = 0;
});

afterAll(() => rmSync(tmpHome, { recursive: true, force: true }));

describe('engine.submit · H3 Image', () => {
  it('节点旧 engine=mlxgen 也不误路由:model 决定 h3image + image slot', async () => {
    nodes = [node({ id: 'gen', kind: 'image-gen', data: { engine: 'mlxgen', model: H3, prompt: '一只猫', seed: 7 } })];
    const res = await handlers.call('engine.submit', { nodeId: 'gen' }, ctx);
    expect(res.ok).toBe(true);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ provider: 'h3image', slot: 'image', nodeId: 'gen' });
    expect((submitted[0]!.params as Record<string, unknown>).model).toBe(H3);
  });

  it('编辑 inputPath 与 ref-image 全量保留,Provider 负责按 input 在前合并', async () => {
    nodes = [
      node({ id: 'ref', kind: 'image-gen', data: { resultPath: '/out/ref.png' } }),
      node({ id: 'edit', kind: 'image-edit', data: { model: 'minimax-h3-image', mode: 'instruction', inputAssetId: 'asset-input', prompt: '保留主体并换背景' } }),
    ];
    edges = [{ id: 'e1', source: 'ref', target: 'edit', label: 'ref-image' } as import('@bigbotart/shared').CanvasEdge];
    const res = await handlers.call('engine.submit', { nodeId: 'edit' }, ctx);
    expect(res.ok).toBe(true);
    const req = submitted[0]!;
    expect(req.provider).toBe('h3image');
    expect((req.params as Record<string, unknown>).inputPath).toBe('/lib/input.png');
    expect((req.references as Array<{ localPath: string; role: string }>).map((r) => [r.role, r.localPath])).toEqual([
      ['ref-image', '/out/ref.png'],
    ]);
  });

  it('节点 data.lora 解析为本次 modelDir,固定 6 步语义不由视频 steps 污染', async () => {
    nodes = [node({
      id: 'gen-lora',
      kind: 'image-gen',
      data: { model: H3, prompt: '角色 portrait', lora: { enabled: true, packId: 'image-lora' }, steps: 30 },
    })];
    const res = await handlers.call('engine.submit', { nodeId: 'gen-lora' }, ctx);
    expect(res.ok).toBe(true);
    const params = submitted[0]!.params as Record<string, unknown>;
    expect(params.modelDir).toBe('/models/h3-image-lora');
    expect(params.lora).toEqual({ enabled: true, packId: 'image-lora' });
    // H3ImageProvider 会忽略 steps;这里不断言 Provider 命令,只锁 Agent 不改写节点采样参数。
    expect(params.steps).toBe(30);
  });

  it('Agent 直传已融合 modelDir 时按当前目录提交,不要求 packId', async () => {
    nodes = [node({
      id: 'gen-inline-lora',
      kind: 'image-gen',
      data: { model: H3, prompt: 'portrait', lora: { enabled: true, modelDir: '/models/already-fused', name: '已融合目录' } },
    })];
    const res = await handlers.call('engine.submit', { nodeId: 'gen-inline-lora' }, ctx);
    expect(res.ok).toBe(true);
    const params = submitted[0]!.params as Record<string, unknown>;
    expect(params.modelDir).toBe('/models/already-fused');
    expect(params.lora).toMatchObject({ modelDir: '/models/already-fused' });
  });

  it('LoRA 包不可用或选成视频包时拒绝入队,不静默退回基础模型', async () => {
    nodes = [node({
      id: 'gen-bad-lora',
      kind: 'image-gen',
      data: { model: H3, prompt: 'portrait', lora: { enabled: true, packId: 'video-pack' } },
    })];
    const res = await handlers.call('engine.submit', { nodeId: 'gen-bad-lora' }, ctx);
    expect(res.ok).toBe(false);
    expect(res.result).toContain('图片 LoRA 选择无效');
    expect(submitted).toHaveLength(0);
  });

  it('input + 16 条 ref-image = 17 张时拒绝且不建队列任务', async () => {
    nodes = [
      ...Array.from({ length: 16 }, (_, i) => node({ id: `r${i}`, kind: 'image-gen', data: { resultPath: `/out/${i}.png` } })),
      node({ id: 'edit', kind: 'image-edit', data: { model: H3, mode: 'instruction', inputAssetId: 'asset-input', prompt: 'edit' } }),
    ];
    edges = Array.from({ length: 16 }, (_, i) => ({ id: `e${i}`, source: `r${i}`, target: 'edit', label: 'ref-image' })) as import('@bigbotart/shared').CanvasEdge[];
    const res = await handlers.call('engine.submit', { nodeId: 'edit' }, ctx);
    expect(res.ok).toBe(false);
    expect(res.result).toContain('17 张');
    expect(res.result).toContain('16 张上限');
    expect(submitted).toHaveLength(0);
  });
});
