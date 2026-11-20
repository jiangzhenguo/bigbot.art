/** DSH 外部任务：参数冻结、索引持久化、队列投影、取消/重试与上传魔数。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, BridgeJobRequest, RenderJob, RenderRequest, TtsResult } from '@bigbotart/shared';
import { BridgeJobStore } from '../bridge-store';
import { BridgeService, sniffMediaExtension } from '../bridge';
import type { RenderQueue } from '../render-queue';
import type { AssetStore } from '../assets';
import type { SettingsStore } from '../settings';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bba-bridge-test-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function imageAsset(id = 'asset-image'): Asset {
  const localPath = join(tempDir(), 'input.png');
  writeFileSync(localPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { id, kind: 'image', name: 'input.png', localPath, tags: ['测试'], createdAt: '2026-01-01T00:00:00Z' };
}

function setup(assets: Asset[] = [], synthesize?: (req: import('@bigbotart/shared').TtsRequest) => Promise<TtsResult>) {
  const store = new BridgeJobStore(join(tempDir(), 'dsh-jobs.json'));
  const submitted: RenderRequest[] = [];
  const queueJobs = new Map<string, RenderJob>();
  const queue = {
    onChange: null as ((jobs: RenderJob[]) => void) | null,
    getJob: (id: string) => queueJobs.get(id),
    cancel: vi.fn(async (handle: { providerTaskId: string }) => {
      const job = queueJobs.get(handle.providerTaskId);
      if (job) job.status = 'cancelled';
    }),
  };
  const settings = { get: () => ({ renderMode: 'demo', toolModels: { image: { 'image.generate': 'AbstractFramework/z-image-turbo-8bit' } } }) };
  const service = new BridgeService({
    store,
    queue: queue as unknown as RenderQueue,
    assets: {
      get: (id: string) => assets.find((a) => a.id === id),
      importFromPaths: vi.fn(async (paths: string[]) => ({
        assets: [{ ...imageAsset('uploaded-asset'), localPath: paths[0]! }],
        failed: [],
      })),
    } as unknown as AssetStore,
    dataDir: tempDir(),
    settings: settings as unknown as SettingsStore,
    logger: { log: vi.fn() },
    submitRender: (req) => {
      submitted.push(req);
      const id = `queue-${req.nodeId}`;
      queueJobs.set(id, {
        id,
        nodeId: req.nodeId,
        provider: req.provider ?? 'mlxgen',
        status: 'queued',
        slot: req.slot,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return { providerTaskId: id };
    },
    ...(synthesize ? { synthesize: synthesize as typeof import('../tts').synthesizeSpeech } : {}),
  });
  return { store, queue, queueJobs, service, submitted };
}

function imageRequest(patch: Partial<BridgeJobRequest> = {}): BridgeJobRequest {
  return { kind: 'image.generate', source: 'dsh', prompt: '赛博小猫', externalRef: 'dsh-session:test', ...patch };
}

describe('BridgeJobStore', () => {
  it('持久化参数快照，并在重启时把遗留的在途记录标为失败', () => {
    const file = join(tempDir(), 'dsh-jobs.json');
    const store = new BridgeJobStore(file);
    const created = store.create(imageRequest(), { prompt: '赛博小猫', width: 1024 }, '小猫');
    expect(store.get(created.id)?.params).toEqual({ prompt: '赛博小猫', width: 1024 });
    const restored = new BridgeJobStore(file);
    const job = restored.get(created.id)!;
    expect(job.status).toBe('failed');
    expect(job.error).toContain('重启');
    expect(restored.list({ source: 'dsh' }).total).toBe(1);
    expect(restored.list({ source: 'cli' }).total).toBe(0);
    expect(restored.remove(job.id).ok).toBe(true);
    expect(restored.get(job.id)).toBeNull();
  });

  it('在途记录拒绝删除；取消后的迟到成功不得覆盖终态', async () => {
    const { store, service } = setup();
    const { jobId } = await service.submit(imageRequest());
    expect(store.remove(jobId).ok).toBe(false);
    store.patch(jobId, { status: 'cancelled' });
    store.patch(jobId, { status: 'succeeded', resultPath: '/tmp/late.png', stage: '迟到成功', progress: 1 });
    expect(store.get(jobId)).toMatchObject({ status: 'cancelled', stage: '已进入渲染队列', progress: 0 });
    expect(store.get(jobId)?.resultPath).toBeUndefined();
  });

  it('多实例保存合并新记录，tombstone 防止旧副本复活删除项', () => {
    const file = join(tempDir(), 'dsh-jobs.json');
    const a = new BridgeJobStore(file);
    const first = a.create(imageRequest(), { prompt: 'A' }, 'A');
    const b = new BridgeJobStore(file);
    const second = b.create(imageRequest(), { prompt: 'B' }, 'B');
    a.create(imageRequest(), { prompt: 'C' }, 'C');
    expect(a.list().jobs.map((job) => job.id)).toEqual(expect.arrayContaining([first.id, second.id]));
    b.patch(second.id, { status: 'failed' });
    expect(b.remove(second.id).ok).toBe(true);
    a.create(imageRequest(), { prompt: 'D' }, 'D');
    expect(a.get(second.id)).toBeNull();
  });

  it('删除向其他订阅者发送 deleted 事件', () => {
    const store = new BridgeJobStore(join(tempDir(), 'dsh-jobs.json'));
    const job = store.create(imageRequest(), {}, '待删');
    store.patch(job.id, { status: 'failed' });
    const events: Array<import('@bigbotart/shared').BridgeJob> = [];
    store.onChange = (event) => events.push(event);
    expect(store.remove(job.id).ok).toBe(true);
    expect(events.at(-1)).toMatchObject({ id: job.id, deleted: true });
  });
});

describe('BridgeService 参数与队列', () => {
  it('单次参数 > DSH 传入默认 > BigBotArt toolModels，并立即返回 jobId', async () => {
    const { service, submitted, store } = setup();
    const result = await service.submit(imageRequest({ params: { model: 'Qwen/Qwen-Image-2.1', width: 1024, height: 1024, seed: 7 } }));
    expect(result.jobId).toMatch(/^bridge-/);
    expect(result.job.status).toBe('queued');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      nodeId: result.jobId,
      slot: 'image',
      provider: 'mlxgen',
      params: { kind: 'generate', model: 'Qwen/Qwen-Image-2.1', width: 1024, height: 1024, seeds: [7] },
    });
    expect(store.get(result.jobId)?.externalRef).toBe('dsh-session:test');
  });

  it('空 prompt/超长在创建索引前拒绝，视频尺寸复用统一 32 倍数规整', async () => {
    const { service, store, submitted } = setup();
    await expect(service.submit(imageRequest({ prompt: ' ' }))).rejects.toThrow('非空 prompt');
    await expect(service.submit({ kind: 'video.shot', source: 'dsh', prompt: '测试', params: { seconds: 99 } })).rejects.toThrow('视频参数不合法');
    await service.submit({ kind: 'video.shot', source: 'dsh', prompt: '测试', params: { width: 721, height: 480, seconds: 5 } });
    expect(submitted[0]?.params.width).toBe(736);
    expect(store.list().total).toBe(1);
  });

  it('图片编辑必须有输入图，并复用资产引用', async () => {
    const asset = imageAsset();
    const { service, submitted } = setup([asset]);
    await expect(service.submit({ kind: 'image.edit', source: 'dsh', prompt: '加厚斗篷' })).rejects.toThrow('至少需要 1 张');
    await service.submit({ kind: 'image.edit', source: 'dsh', prompt: '加厚斗篷', inputs: { images: ['asset-image'] }, params: { width: 1024, height: 1024 } });
    expect(submitted[0]?.params).toMatchObject({ kind: 'instruction', inputPath: asset.localPath, model: 'Qwen/Qwen-Image-2.1' });
    expect(submitted[0]?.references?.[0]).toMatchObject({ role: 'ref-image', localPath: asset.localPath });
  });

  it('只投影匹配的外部任务，不回读画布/Agent 噪声', async () => {
    const { service, store, queue } = setup();
    const { jobId } = await service.submit(imageRequest());
    const resultPath = join(tempDir(), 'cat.png');
    writeFileSync(resultPath, 'mock image');
    const render: RenderJob = {
      id: `queue-${jobId}`,
      nodeId: jobId,
      provider: 'mlxgen',
      actualProvider: 'mock',
      executionMode: 'mock',
      status: 'succeeded',
      slot: 'image',
      progress: 1,
      stage: '完成',
      resultPath,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:01Z',
    };
    queue.onChange?.([render]);
    expect(store.get(jobId)).toMatchObject({ status: 'succeeded', resultPath, providerJobId: render.id, executionMode: 'mock' });
    const before = store.get(jobId)!;
    queue.onChange?.([{ ...render, id: 'other', nodeId: 'canvas-node', status: 'running' }]);
    expect(store.get(jobId)).toEqual(before);
  });

  it('重试用冻结参数追加新任务，取消走 RenderQueue', async () => {
    const { service, store, queue, submitted } = setup();
    const first = await service.submit(imageRequest({ params: { seed: 99 } }));
    store.patch(first.jobId, { status: 'failed', error: 'boom' });
    const retry = await service.retry(first.jobId);
    expect(retry.jobId).not.toBe(first.jobId);
    expect(submitted[1]?.params.seeds).toEqual([99]);
    expect(retry.job.title).toContain('重试');
    const cancelled = await service.cancel(retry.jobId);
    expect(cancelled.ok).toBe(true);
    expect(queue.cancel).toHaveBeenCalledWith({ providerTaskId: `queue-${retry.jobId}` });
    expect(store.get(retry.jobId)?.status).toBe('cancelled');
  });

  it('dry-run 报告成功但没有文件时转成可读失败，不透传假产物', async () => {
    const { service, store, queue } = setup();
    const { jobId } = await service.submit(imageRequest());
    const render = queue.getJob(`queue-${jobId}`)!;
    queue.onChange?.([{ ...render, status: 'succeeded', stage: 'dry-run (未真实推理)', progress: 1, resultPath: '/tmp/not-created.png' }]);
    expect(store.get(jobId)).toMatchObject({ status: 'failed', executionMode: 'dry-run', progress: 0 });
    expect(store.get(jobId)?.resultPath).toBeUndefined();
    expect(store.get(jobId)?.error).toContain('未执行真实推理');
  });

  it('有占位文件的 h3 dry-run 也保留实际 executionMode', async () => {
    const { service, store, queue } = setup();
    const { jobId } = await service.submit({ kind: 'video.shot', source: 'dsh', prompt: '占位视频' });
    const resultPath = join(tempDir(), 'placeholder.mp4');
    writeFileSync(resultPath, 'placeholder');
    const render = queue.getJob(`queue-${jobId}`)!;
    queue.onChange?.([{ ...render, status: 'succeeded', actualProvider: 'h3c', executionMode: 'dry-run', stage: 'dry-run 占位片', progress: 1, resultPath }]);
    expect(store.get(jobId)).toMatchObject({ status: 'succeeded', executionMode: 'dry-run', resultPath });
  });

  it('MiniMax-H3-Image 路由到 h3image，编辑时首图不重复计数', async () => {
    const first = imageAsset('asset-h3-first');
    const second = imageAsset('asset-h3-second');
    const { service, submitted } = setup([first, second]);
    await service.submit({
      kind: 'image.generate',
      source: 'dsh',
      prompt: 'h3 图像模式',
      params: { model: 'MiniMax/MiniMax-H3-Image' },
    });
    expect(submitted[0]).toMatchObject({
      provider: 'h3image',
      params: { model: 'MiniMax/MiniMax-H3-Image', width: 2048, height: 2048 },
    });
    await service.submit({
      kind: 'image.edit',
      source: 'dsh',
      prompt: 'h3 指令编辑',
      inputs: { images: [first.id, second.id] },
      params: { model: 'MiniMax/MiniMax-H3-Image', mode: 'instruction' },
    });
    const edit = submitted[1];
    expect(edit?.provider).toBe('h3image');
    expect(edit?.params.inputPath).toBe(first.localPath);
    expect(edit?.references?.map((ref) => ref.localPath)).toEqual([second.localPath]);
  });

  it('H3-Image 不支持的编辑模式仍然明确拒绝', async () => {
    const first = imageAsset('asset-h3-mode');
    const { service, submitted } = setup([first]);
    await expect(service.submit({
      kind: 'image.edit',
      source: 'dsh',
      prompt: 'h3 img2img',
      inputs: { images: [first.id] },
      params: { model: 'MiniMax/MiniMax-H3-Image', mode: 'img2img' },
    })).rejects.toThrow('不支持 image.img2img');
    expect(submitted).toHaveLength(0);
  });

  it('完成/取消竞态以真实队列终态为准', async () => {
    const { service, store, queue } = setup();
    const { jobId } = await service.submit(imageRequest());
    const resultPath = join(tempDir(), 'done.png');
    writeFileSync(resultPath, 'done');
    const render = queue.getJob(`queue-${jobId}`)!;
    Object.assign(render, { status: 'succeeded', resultPath, progress: 1 });
    const result = await service.cancel(jobId);
    expect(result.ok).toBe(false);
    expect(store.get(jobId)).toMatchObject({ status: 'succeeded', resultPath });
  });

  it('通用编辑模型拒绝静默丢弃多图；outputResolution 不被默认宽高覆盖', async () => {
    const first = imageAsset('asset-first');
    const second = imageAsset('asset-second');
    const { service, submitted } = setup([first, second]);
    await expect(service.submit({
      kind: 'image.edit', source: 'dsh', prompt: '多图', inputs: { images: [first.id, second.id] },
      params: { model: 'AbstractFramework/flux.2-klein-9b-8bit' },
    })).rejects.toThrow('只消费 1 张');
    await expect(service.submit({
      kind: 'image.edit', source: 'dsh', prompt: '多图', inputs: { images: [first.id, second.id] },
      params: { model: 'Qwen/Qwen-Image-2.1', mode: 'img2img' },
    })).rejects.toThrow('img2img');
    await service.submit({
      kind: 'image.edit', source: 'dsh', prompt: '保持比例', inputs: { images: [first.id] },
      params: { outputResolution: 1536 },
    });
    expect(submitted[0]?.params.outputResolution).toBe(1536);
    expect(submitted[0]?.params.width).toBeUndefined();
    expect(submitted[0]?.params.height).toBeUndefined();
  });

  it('音频 outputName 只能作为文件名，不能目录穿越', async () => {
    let audioReq: import('@bigbotart/shared').TtsRequest | undefined;
    const pending = new Promise<TtsResult>(() => undefined);
    const { service } = setup([], (req) => {
      audioReq = req;
      return pending;
    });
    await service.submit({ kind: 'audio.tts', source: 'dsh', text: '你好', params: { outputName: '../../../../tmp/poc' } });
    expect(audioReq?.outputName).toBe('.._.._.._.._tmp_poc');
    expect(audioReq?.outputName).not.toContain('/');
  });
});

describe('上传类型嗅探', () => {
  it('按文件魔数识别，不信任文件名', () => {
    expect(sniffMediaExtension(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
    expect(sniffMediaExtension(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toBe('jpg');
    expect(sniffMediaExtension(Buffer.from('not an executable'))).toBeNull();
  });

  it('上传只写字节到受控临时目录并登记资产', async () => {
    const { service } = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const result = await service.upload({ name: 'payload.txt', dataBase64: png.toString('base64') });
    expect(result).toMatchObject({ ok: true, assetId: 'uploaded-asset' });
    expect(result.path).toContain('bridge-uploads');
    expect(result.path).toMatch(/\.png$/);
    const rejected = await service.upload({ name: 'x.png', dataBase64: Buffer.from('plain text').toString('base64') });
    expect(rejected).toMatchObject({ ok: false });
  });
});
