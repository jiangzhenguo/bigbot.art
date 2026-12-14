/** BigBotArt MCP：真实 HTTP + 官方 Client；业务 handler 打桩，绝不触发真实推理。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  AccelPack,
  AppSettings,
  BridgeJob,
  BridgeJobRequest,
  BridgeListFilter,
  BridgeUploadRequest,
} from '@bigbotart/shared';

const tmpHome = mkdtempSync(join(tmpdir(), 'bba-mcp-'));
process.env.BIGBOTART_HOME = tmpHome;
process.env.BIGBOTART_H3_OUTPUTS = join(tmpHome, 'outputs');
process.env.BIGBOTART_REMOTE_LOOPBACK = '1';

const { createRemoteServer } = await import('../remote/server.js');
const { EventHub } = await import('../event-hub.js');
const { rotatePassphrase, readLocalToken } = await import('../remote/auth.js');

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Control = { close: () => Promise<void> };

const handlers = new Map<string, Handler>();
const requests: BridgeJobRequest[] = [];
const uploads: BridgeUploadRequest[] = [];
const jobs = new Map<string, BridgeJob>();
const packs: AccelPack[] = [
  {
    id: 'pack-turbo',
    name: 'MiniMax-H3-turbo',
    path: '/models/MiniMax-H3-turbo',
    steps: 6,
    kind: 'accel',
    domain: 'video',
    targets: ['FL2VA', 'Ref2VA'],
    layout: 'manifest',
    loraManifest: 'FL2VA/lora.txt',
    exists: true,
    default: true,
  },
  {
    id: 'pack-style-missing',
    name: 'MiniMax-H3-mystic',
    path: '/models/MiniMax-H3-mystic',
    steps: 20,
    kind: 'style',
    domain: 'video',
    targets: ['FL2VA', 'Ref2VA'],
    exists: false,
  },
  {
    id: 'pack-image-lora',
    name: 'H3 Image 角色 LoRA',
    path: '/models/MiniMax-H3-Image-character',
    steps: 6,
    kind: 'style',
    domain: 'image',
    targets: ['Image'],
    layout: 'baked',
    exists: true,
  },
];
let control: Control;
let client: Client;
let port = 0;
const passphrase = rotatePassphrase(tmpHome);

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const value = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(value));
    });
  });
}

function addJob(request: BridgeJobRequest, patch: Partial<BridgeJob> = {}): BridgeJob {
  const id = `bridge-mcp-${jobs.size + 1}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const job: BridgeJob = {
    id,
    kind: request.kind,
    source: request.source,
    status: 'queued',
    title: request.title ?? request.prompt ?? request.text ?? id,
    progress: 0,
    stage: '已进入渲染队列',
    params: request.params ?? {},
    inputs: request.inputs,
    externalRef: request.externalRef,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
  jobs.set(id, job);
  return job;
}

async function callTool(clientToUse: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await clientToUse.callTool({ name, arguments: args })) as CallToolResult;
}

beforeAll(async () => {
  handlers.set('bridge-submit', (_event, value) => {
    const request = value as BridgeJobRequest;
    requests.push(request);
    const job = addJob(request);
    return { jobId: job.id, job };
  });
  handlers.set('bridge-status', (_event, jobId) => jobs.get(String(jobId)) ?? null);
  handlers.set('bridge-list', (_event, value) => {
    const filter = (value ?? {}) as BridgeListFilter;
    const filtered = [...jobs.values()].filter((job) =>
      (!filter.source || job.source === filter.source) &&
      (!filter.status || job.status === filter.status) &&
      (!filter.kind || job.kind === filter.kind),
    );
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 20;
    return { jobs: filtered.slice(offset, offset + limit), total: filtered.length, hasMore: offset + limit < filtered.length };
  });
  handlers.set('bridge-cancel', (_event, value) => {
    const job = jobs.get(String(value));
    if (!job) return { ok: false, error: '任务不存在' };
    job.status = 'cancelled';
    job.stage = '用户取消';
    job.updatedAt = new Date().toISOString();
    return { ok: true, job };
  });
  handlers.set('bridge-upload', (_event, value) => {
    const input = value as BridgeUploadRequest;
    uploads.push(input);
    return { ok: true, assetId: 'asset-mcp-upload', path: '/tmp/mcp-reference.png' };
  });
  handlers.set('accel-list', () => packs);

  port = await freePort();
  const remote = createRemoteServer({
    hub: new EventHub(),
    handlers,
    logger: { log: () => undefined },
    staticDir: join(tmpHome, 'no-renderer'),
    dataDir: tmpHome,
  });
  control = remote;
  await remote.apply({ renderMode: 'demo', remoteAccess: { enabled: true, port } } as AppSettings);
  expect(remote.status().listening).toBe(true);

  client = new Client({ name: 'bigbotart-mcp-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${passphrase}` } },
  }));
});

beforeEach(() => {
  requests.splice(0);
  uploads.splice(0);
  jobs.clear();
});

afterAll(async () => {
  await client?.close();
  await control?.close();
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('MCP 传输与鉴权', () => {
  it('无凭据 401、错误 Origin 403、非 POST 405，且不回显口令', async () => {
    const url = `http://127.0.0.1:${port}/mcp`;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const anonymous = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain('Bearer');
    expect(await anonymous.text()).not.toContain(passphrase);

    const wrongOrigin = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${passphrase}`, origin: 'http://evil.example' },
      body,
    });
    expect(wrongOrigin.status).toBe(403);

    const get = await fetch(url, { headers: { authorization: `Bearer ${passphrase}` } });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
  });

  it('回环可使用本机令牌，外部 Agent 可发现全部 9 个工具', async () => {
    const token = readLocalToken(tmpHome);
    expect(token).toBeTruthy();
    const localClient = new Client({ name: 'local-token-test', version: '1.0.0' });
    try {
      await localClient.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }));
      const listed = await localClient.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        'bigbotart_list_model_packs',
        'bigbotart_generate_image',
        'bigbotart_edit_image',
        'bigbotart_generate_video',
        'bigbotart_generate_audio',
        'bigbotart_get_job',
        'bigbotart_list_jobs',
        'bigbotart_cancel_job',
        'bigbotart_upload_asset',
      ]);
      const image = listed.tools.find((tool) => tool.name === 'bigbotart_generate_image')!;
      expect(image.inputSchema).toMatchObject({ type: 'object', required: ['prompt'] });
      expect(image.inputSchema.properties).toMatchObject({
        loraPackId: { type: 'string' },
        referenceImageIds: { type: 'array' },
      });
      expect(image.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false });
      const edit = listed.tools.find((tool) => tool.name === 'bigbotart_edit_image')!;
      expect(edit.inputSchema).toMatchObject({ type: 'object', required: ['prompt', 'inputImageIds'] });
      expect(edit.inputSchema.properties).toMatchObject({
        inputImageIds: { type: 'array' },
        maskImageId: { type: 'string' },
        mode: { type: 'string', enum: ['instruction', 'img2img', 'inpaint', 'outpaint'] },
      });
      expect(listed.tools.find((tool) => tool.name === 'bigbotart_get_job')?.annotations).toMatchObject({ readOnlyHint: true });
    } finally {
      await localClient.close();
    }
  });
});

describe('MCP 四类生成与任务工作流', () => {
  it('参考图生成映射到 image.generate，立即返回可轮询 jobId', async () => {
    const result = await callTool(client, 'bigbotart_generate_image', {
      prompt: '一只戴宇航员头盔的小猫',
      model: 'Qwen/Qwen-Image-2.1',
      width: 1024,
      height: 1024,
      seed: 7,
      referenceImageIds: ['asset-cat', 'asset-helmet'],
      externalRef: 'agent-session:image',
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ kind: 'image.generate', status: 'queued' });
    expect(requests[0]).toMatchObject({
      kind: 'image.generate',
      source: 'remote',
      prompt: '一只戴宇航员头盔的小猫',
      externalRef: 'agent-session:image',
      inputs: { images: ['asset-cat', 'asset-helmet'] },
      params: { model: 'Qwen/Qwen-Image-2.1', width: 1024, height: 1024, seed: 7 },
    });
    expect(String(result.structuredContent?.jobId)).toMatch(/^bridge-mcp-/);
  });

  it('图片编辑支持多参考图与 Inpaint 遮罩，参数原样进入 image.edit', async () => {
    const edited = await callTool(client, 'bigbotart_edit_image', {
      prompt: '保留第一张里的角色，换成第二张的头盔',
      inputImageIds: ['asset-character', 'asset-helmet'],
      mode: 'instruction',
      model: 'Qwen/Qwen-Image-2.1',
      outputResolution: 2048,
      seed: 11,
    });
    expect(edited.isError).not.toBe(true);
    expect(edited.structuredContent).toMatchObject({ kind: 'image.edit', status: 'queued' });
    expect(requests[0]).toMatchObject({
      kind: 'image.edit',
      source: 'remote',
      inputs: { images: ['asset-character', 'asset-helmet'] },
      params: {
        mode: 'instruction',
        model: 'Qwen/Qwen-Image-2.1',
        outputResolution: 2048,
        seed: 11,
      },
    });

    await callTool(client, 'bigbotart_edit_image', {
      prompt: '移除遮罩里的文字',
      inputImageIds: ['asset-photo'],
      maskImageId: 'asset-mask',
      mode: 'inpaint',
      width: 1024,
      height: 1024,
    });
    expect(requests[1]).toMatchObject({
      kind: 'image.edit',
      inputs: { images: ['asset-photo'], mask: 'asset-mask' },
      params: { mode: 'inpaint', width: 1024, height: 1024 },
    });
  });

  it('视频参考素材与模型包参数原样进入 video.shot', async () => {
    const result = await callTool(client, 'bigbotart_generate_video', {
      prompt: '小猫抬头，镜头缓慢推近',
      aspect: '9:16',
      seconds: 5,
      tier: 'draft',
      accelPackId: 'pack-turbo',
      accelSteps: 8,
      referenceImageIds: ['asset-first-frame'],
      referenceAudioIds: ['asset-voice'],
      refVideoSilent: true,
    });
    expect(result.isError).not.toBe(true);
    expect(requests[0]).toMatchObject({
      kind: 'video.shot',
      source: 'remote',
      inputs: { images: ['asset-first-frame'], audios: ['asset-voice'] },
      params: {
        aspect: '9:16',
        seconds: 5,
        tier: 'draft',
        accel: { enabled: true, packId: 'pack-turbo', steps: 8 },
        refVideoSilent: true,
      },
    });
  });

  it('list_model_packs 可按域筛选并默认隐藏缺失项', async () => {
    const imagePacks = await callTool(client, 'bigbotart_list_model_packs', { domain: 'image' });
    expect(imagePacks.structuredContent).toMatchObject({
      total: 1,
      packs: [expect.objectContaining({ id: 'pack-image-lora', domain: 'image', exists: true })],
    });

    const videoAvailable = await callTool(client, 'bigbotart_list_model_packs', { domain: 'video' });
    expect(videoAvailable.structuredContent).toMatchObject({ total: 1 });
    const videoAll = await callTool(client, 'bigbotart_list_model_packs', { domain: 'video', includeMissing: true });
    expect(videoAll.structuredContent).toMatchObject({ total: 2 });
  });

  it('图片 LoRA 支持包 id 与直选目录；未指定模型时自动走 H3 Image', async () => {
    const byPack = await callTool(client, 'bigbotart_generate_image', {
      prompt: '角色一致性海报',
      referenceImageIds: ['asset-character'],
      loraPackId: 'pack-image-lora',
    });
    expect(byPack.isError).not.toBe(true);
    expect(requests[0]).toMatchObject({
      kind: 'image.generate',
      inputs: { images: ['asset-character'] },
      params: {
        model: 'MiniMax/MiniMax-H3-Image',
        lora: { enabled: true, packId: 'pack-image-lora' },
      },
    });

    await callTool(client, 'bigbotart_generate_image', {
      prompt: '直选已融合目录',
      model: 'MiniMax/MiniMax-H3-Image',
      loraModelDir: '/models/MiniMax-H3-Image-character',
      loraName: '角色 LoRA',
    });
    expect(requests[1]).toMatchObject({
      params: {
        model: 'MiniMax/MiniMax-H3-Image',
        lora: { enabled: true, modelDir: '/models/MiniMax-H3-Image-character', name: '角色 LoRA' },
      },
    });
  });

  it('图片 LoRA 与不支持的模型组合会明确失败，不会静默忽略', async () => {
    const wrongModel = await callTool(client, 'bigbotart_generate_image', {
      prompt: '错误模型',
      model: 'Qwen/Qwen-Image-2.1',
      loraPackId: 'pack-image-lora',
    });
    expect(wrongModel.isError).toBe(true);
    expect(wrongModel.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('不支持 H3 Image LoRA') });

    const conflict = await callTool(client, 'bigbotart_generate_video', {
      prompt: '冲突参数',
      accelEnabled: false,
      accelPackId: 'pack-turbo',
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('冲突') });
    expect(requests).toHaveLength(0);
  });

  it('文生语音支持 design 与 clone 输入，默认语言/语速由 schema 注入', async () => {
    const designed = await callTool(client, 'bigbotart_generate_audio', {
      text: '欢迎来到 BigBotArt。',
      voiceProfile: 'narrator-female',
    });
    expect(designed.isError).not.toBe(true);
    expect(requests[0]).toMatchObject({
      kind: 'audio.tts',
      source: 'remote',
      text: '欢迎来到 BigBotArt。',
      params: { voiceMode: 'design', voiceProfile: 'narrator-female', language: 'auto', speed: 1 },
    });

    await callTool(client, 'bigbotart_generate_audio', {
      text: '使用参考声音。',
      voiceMode: 'clone',
      referenceAudioId: 'asset-reference-voice',
      language: 'chinese',
      speed: 1.2,
    });
    expect(requests[1]).toMatchObject({
      kind: 'audio.tts',
      inputs: { audios: ['asset-reference-voice'] },
      params: { voiceMode: 'clone', language: 'chinese', speed: 1.2 },
    });
  });

  it('get_job 返回真实产物与可下载 mediaPath；未知 id 是可纠正的工具错误', async () => {
    const outputDir = join(tmpHome, 'outputs');
    mkdirSync(outputDir, { recursive: true });
    const resultPath = join(outputDir, '生成 图.png');
    writeFileSync(resultPath, 'mcp-image-bytes');
    const job = addJob(
      { kind: 'image.generate', source: 'remote', prompt: '完成图' },
      { status: 'succeeded', progress: 1, stage: '完成', resultPath, executionMode: 'real' },
    );
    const found = await callTool(client, 'bigbotart_get_job', { jobId: job.id });
    const mediaPath = `/media/output/${encodeURIComponent('生成 图.png')}`;
    expect(found.structuredContent).toMatchObject({
      jobId: job.id,
      status: 'succeeded',
      resultPath,
      mediaPath,
      executionMode: 'real',
    });
    const media = await fetch(`http://127.0.0.1:${port}${mediaPath}`, {
      headers: { authorization: `Bearer ${passphrase}` },
    });
    expect(media.status).toBe(200);
    expect(await media.text()).toBe('mcp-image-bytes');

    const missing = await callTool(client, 'bigbotart_get_job', { jobId: 'bridge-not-found' });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('任务不存在') });
  });

  it('嵌套 images/ 产物保留子目录，同名根目录文件不会串到错误产物', async () => {
    const outputDir = join(tmpHome, 'outputs');
    mkdirSync(join(outputDir, 'images'), { recursive: true });
    mkdirSync(join(outputDir, 'dub'), { recursive: true });
    // 根目录同名诱饵：按 basename 查找会命中它，必须断言下载的是子目录那份。
    writeFileSync(join(outputDir, 'same.png'), 'root-decoy');
    const nested = join(outputDir, 'images', 'same.png');
    writeFileSync(nested, 'images-real');
    const audio = join(outputDir, 'dub', 'voice.wav');
    writeFileSync(audio, 'dub-real');
    const imageJob = addJob(
      { kind: 'image.generate', source: 'remote', prompt: '嵌套图' },
      { status: 'succeeded', progress: 1, stage: '完成', resultPath: nested, executionMode: 'real' },
    );
    const audioJob = addJob(
      { kind: 'audio.tts', source: 'remote', text: '嵌套语音' },
      { status: 'succeeded', progress: 1, stage: '完成', resultPath: audio, executionMode: 'real' },
    );

    const imageFound = await callTool(client, 'bigbotart_get_job', { jobId: imageJob.id });
    expect(imageFound.structuredContent).toMatchObject({ mediaPath: '/media/output/images/same.png' });
    const audioFound = await callTool(client, 'bigbotart_get_job', { jobId: audioJob.id });
    expect(audioFound.structuredContent).toMatchObject({ mediaPath: '/media/output/dub/voice.wav' });

    const media = await fetch(`http://127.0.0.1:${port}/media/output/images/same.png`, {
      headers: { authorization: `Bearer ${passphrase}` },
    });
    expect(media.status).toBe(200);
    expect(await media.text()).toBe('images-real');
    expect(media.headers.get('cache-control')).toBe('private, max-age=604800');
  });

  it('list_jobs 强制只看 remote 来源并遵守筛选/分页', async () => {
    addJob({ kind: 'image.generate', source: 'remote', prompt: '图 1' });
    addJob({ kind: 'video.shot', source: 'remote', prompt: '视频 1' });
    addJob({ kind: 'image.generate', source: 'dsh', prompt: '不应泄露到远程筛选' });
    const result = await callTool(client, 'bigbotart_list_jobs', { kind: 'image.generate', offset: 0, limit: 1 });
    expect(result.structuredContent).toMatchObject({ total: 1, offset: 0, limit: 1, hasMore: false });
    const listed = result.structuredContent as { jobs: Array<Record<string, unknown>> };
    expect(listed.jobs).toHaveLength(1);
    expect(listed.jobs[0]).toMatchObject({ kind: 'image.generate' });
  });

  it('cancel_job 只返回真实动作结果；upload_asset 传递 base64 内容', async () => {
    const job = addJob({ kind: 'video.shot', source: 'remote', prompt: '待取消' });
    const cancelled = await callTool(client, 'bigbotart_cancel_job', { jobId: job.id });
    expect(cancelled.structuredContent).toMatchObject({ ok: true, job: { jobId: job.id, status: 'cancelled' } });

    const uploaded = await callTool(client, 'bigbotart_upload_asset', {
      name: '参考图.png',
      dataBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
    });
    expect(uploaded.structuredContent).toMatchObject({ assetId: 'asset-mcp-upload' });
    expect(uploads[0]?.name).toBe('参考图.png');
    expect(Buffer.from(uploads[0]?.dataBase64 ?? '', 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('图片编辑拒绝缺失或误用遮罩，不会提交被静默忽略的参数', async () => {
    const missingMask = await callTool(client, 'bigbotart_edit_image', {
      prompt: '局部重绘',
      inputImageIds: ['asset-photo'],
      mode: 'inpaint',
    });
    expect(missingMask.isError).toBe(true);
    expect(missingMask.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('maskImageId') });

    const unusedMask = await callTool(client, 'bigbotart_edit_image', {
      prompt: '指令编辑',
      inputImageIds: ['asset-photo'],
      maskImageId: 'asset-mask',
      mode: 'instruction',
    });
    expect(unusedMask.isError).toBe(true);
    expect(unusedMask.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('仅 inpaint') });
    expect(requests).toHaveLength(0);
  });

  it('Zod 在到达业务 handler 前拒绝缺 prompt/非法枚举', async () => {
    const result = await callTool(client, 'bigbotart_generate_image', { prompt: '' });
    expect(result.isError).toBe(true);
    expect(requests).toHaveLength(0);
    const invalidAspect = await callTool(client, 'bigbotart_generate_video', { prompt: '测试', aspect: '2:1' });
    expect(invalidAspect.isError).toBe(true);
    expect(invalidAspect.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('aspect') });
    expect(requests).toHaveLength(0);
  });

  it('未知参数被 strict 拒绝：referenceImageId 拼错不会静默变成无参考生成', async () => {
    const typo = await callTool(client, 'bigbotart_generate_video', {
      prompt: '不该无参考生成',
      referenceImageId: ['asset-typo'],
    });
    expect(typo.isError).toBe(true);
    expect(typo.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('referenceImageId') });
    expect(requests).toHaveLength(0);
  });
});

describe('DNS rebinding 防护', () => {
  it('Origin 与 Host 相同但 Host 不是本机服务名时拒绝', async () => {
    const status = await new Promise<number>((resolveStatus, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            host: 'evil.example',
            origin: 'http://evil.example',
            authorization: `Bearer ${passphrase}`,
            'content-type': 'application/json',
          },
        },
        (res) => {
          res.resume();
          resolveStatus(res.statusCode ?? 0);
        },
      );
      req.once('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    });
    expect(status).toBe(403);
  });
});
