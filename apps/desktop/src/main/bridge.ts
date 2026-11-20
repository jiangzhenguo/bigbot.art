/**
 * DSH / CLI 外部媒体任务：冻结参数 → BridgeJob 索引 → 复用现有 RenderQueue / TTS。
 * 不创建项目、画布或隐藏节点；nodeId 仅是引擎内部关联键，值等于 BridgeJob.id。
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SHOT_SIZES,
  VIDEO_TIER_PRESETS,
  capabilityOf,
  imageProviderForModel,
  resolveImageModel,
  snapShotDimensions,
  supportsCapability,
  validateShotSubmitParams,
  type Asset,
  type BridgeActionResult,
  type BridgeInputs,
  type BridgeJob,
  type BridgeJobRequest,
  type BridgeListFilter,
  type BridgeSubmitResult,
  type BridgeUploadRequest,
  type BridgeUploadResult,
  type QualityTier,
  type RenderJob,
  type RenderRequest,
  type TtsRequest,
  type TtsResult,
} from '@bigbotart/shared';
import type { AssetStore } from './assets';
import type { DebugLogger } from './logger';
import type { RenderQueue } from './render-queue';
import type { SettingsStore } from './settings';
import { BridgeJobStore, isBridgeTerminal } from './bridge-store';
import { DATA_DIR } from './workspace-paths';
import { cancelTts, synthesizeSpeech } from './tts';

interface BridgeServiceDeps {
  store: BridgeJobStore;
  queue: RenderQueue;
  assets: AssetStore;
  settings: SettingsStore;
  logger: Pick<DebugLogger, 'log'>;
  /** 与 submit-render IPC 共用同一个校验/加速包解析入口，禁止复制第二份规则。 */
  submitRender: (req: RenderRequest) => { providerTaskId: string };
  synthesize?: typeof synthesizeSpeech;
  cancelAudio?: typeof cancelTts;
  /** 测试注入；生产固定为 DATA_DIR/bridge-uploads。 */
  dataDir?: string;
}

const KIND_LABEL: Record<BridgeJob['kind'], string> = {
  'video.shot': '视频生成',
  'image.generate': '图片生成',
  'image.edit': '图片编辑',
  'audio.tts': '文生语音',
  'audio.dub': '视频配音',
};

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).map((s) => s.trim()).filter(Boolean) : [];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function textOf(req: BridgeJobRequest): string {
  return String(req.text ?? req.prompt ?? req.params?.text ?? '').trim();
}

function promptOf(req: BridgeJobRequest): string {
  return String(req.prompt ?? req.params?.prompt ?? '').trim();
}

function titleOf(req: BridgeJobRequest): string {
  const explicit = String(req.title ?? '').trim();
  if (explicit) return explicit.slice(0, 120);
  const text = req.kind.startsWith('audio') ? textOf(req) : promptOf(req);
  return text ? `${text.slice(0, 48)}${text.length > 48 ? '…' : ''}` : KIND_LABEL[req.kind];
}

function safeOutputName(value: unknown, fallback: string): string {
  const cleaned = String(value ?? '').trim().replace(/[^\w.-]+/g, '_').replace(/^\.+$/, '_').slice(0, 100);
  return cleaned || fallback;
}

function normalizeInputs(inputs: BridgeInputs | undefined): BridgeInputs {
  const normalized: BridgeInputs = {
    images: stringArray(inputs?.images),
    videos: stringArray(inputs?.videos),
    audios: stringArray(inputs?.audios),
  };
  if (typeof inputs?.mask === 'string' && inputs.mask.trim()) normalized.mask = inputs.mask.trim();
  return normalized;
}

export class BridgeService {
  private readonly synthesize: typeof synthesizeSpeech;
  private readonly cancelAudio: typeof cancelTts;

  constructor(private readonly deps: BridgeServiceDeps) {
    this.synthesize = deps.synthesize ?? synthesizeSpeech;
    this.cancelAudio = deps.cancelAudio ?? cancelTts;
    const previous = deps.queue.onChange;
    deps.queue.onChange = (jobs) => {
      previous?.(jobs);
      this.projectQueue(jobs);
    };
  }

  list(filter?: BridgeListFilter) {
    return this.deps.store.list(filter);
  }

  status(jobId: string): BridgeJob | null {
    return this.deps.store.get(String(jobId ?? ''));
  }

  private asset(id: string, expected: Asset['kind'], role: string): Asset {
    const asset = this.deps.assets.get(id);
    if (!asset) throw new Error(`${role}引用的资产不存在:${id}。请先上传或从资产中心选择`);
    if (asset.deletedAt) throw new Error(`${role}引用的资产已在回收站:${id}`);
    if (asset.kind !== expected) throw new Error(`${role}需要${expected}资产，实际 ${asset.kind}:${id}`);
    if (!asset.localPath) throw new Error(`${role}资产缺少可用文件:${id}`);
    if (!existsSync(asset.localPath) || !statSync(asset.localPath).isFile()) {
      throw new Error(`${role}资产文件不存在或不是常规文件:${id}(${asset.localPath})`);
    }
    return asset;
  }

  private resolveInputs(raw: BridgeInputs | undefined): {
    inputs: BridgeInputs;
    images: Asset[];
    videos: Asset[];
    audios: Asset[];
    mask?: Asset;
  } {
    const inputs = normalizeInputs(raw);
    const images = (inputs.images ?? []).map((id) => this.asset(id, 'image', '图片'));
    const videos = (inputs.videos ?? []).map((id) => this.asset(id, 'video', '视频'));
    const audios = (inputs.audios ?? []).map((id) => this.asset(id, 'audio', '音频'));
    const mask = inputs.mask ? this.asset(inputs.mask, 'image', '遮罩') : undefined;
    return { inputs, images, videos, audios, mask };
  }

  private renderRequest(jobId: string, req: BridgeJobRequest): RenderRequest {
    const resolved = this.resolveInputs(req.inputs);
    const { inputs, images, videos, audios, mask } = resolved;
    const inputParams = clone(req.params ?? {});
    if (req.kind === 'video.shot') {
      const prompt = promptOf(req);
      if (!prompt) throw new Error('视频生成需要非空 prompt');
      const tier = (['preview', 'draft', 'default', 'reference'].includes(String(inputParams.tier))
        ? String(inputParams.tier)
        : this.deps.settings.get().defaultTier ?? 'default') as QualityTier;
      const aspect = (['16:9', '9:16', '1:1', '4:3', '3:4'].includes(String(inputParams.aspect))
        ? String(inputParams.aspect)
        : '16:9') as keyof typeof SHOT_SIZES;
      const size = SHOT_SIZES[aspect][tier];
      const preset = VIDEO_TIER_PRESETS[tier];
      let params: Record<string, unknown> = {
        ...inputParams,
        engine: 'h3c',
        mode: images.length || videos.length || audios.length ? 'ref-image' : 'text2video',
        prompt,
        aspect,
        width: inputParams.width ?? size.width,
        height: inputParams.height ?? size.height,
        seconds: inputParams.seconds ?? 5,
        frames: inputParams.frames ?? preset.frames,
        steps: inputParams.steps ?? preset.steps,
        layers: inputParams.layers ?? preset.layers,
        reuse: inputParams.reuse ?? preset.reuse,
        tier,
        seed: inputParams.seed ?? 42,
      };
      if (inputParams.accelEnabled !== undefined && inputParams.accel === undefined) {
        params.accel = { enabled: inputParams.accelEnabled === true };
      }
      if (typeof inputParams.secondPass === 'boolean') params.secondPass = { enabled: inputParams.secondPass };
      params = snapShotDimensions(params).data;
      const issues = validateShotSubmitParams(params);
      if (issues.length) throw new Error(`视频参数不合法:${issues.join('；')}`);
      const references = [
        ...images.map((asset) => ({ asset, role: 'ref-image', localPath: asset.localPath })),
        ...videos.map((asset) => ({ asset, role: 'ref-video', localPath: asset.localPath })),
        ...audios.map((asset) => ({ asset, role: 'ref-audio', localPath: asset.localPath })),
      ];
      params.refs = references.map((r) => ({ assetId: r.asset.id, role: r.role }));
      return { nodeId: jobId, slot: 'video', provider: 'h3c', params, references };
    }

    if (req.kind === 'image.generate' || req.kind === 'image.edit') {
      const prompt = promptOf(req);
      if (!prompt) throw new Error(`${KIND_LABEL[req.kind]}需要非空 prompt`);
      const editing = req.kind === 'image.edit';
      if (editing && images.length === 0) throw new Error('图片编辑至少需要 1 张输入图片(inputs.images)');
      if (!editing && (videos.length || audios.length)) throw new Error('图片生成只接受图片参考，不接受视频/音频输入');
      const mode = editing ? String(inputParams.mode ?? 'instruction') : 'generate';
      if (editing && !['instruction', 'img2img', 'inpaint', 'outpaint'].includes(mode)) {
        throw new Error(`未知图片编辑模式:${mode}；可选 instruction / img2img / inpaint / outpaint`);
      }
      if (mode === 'inpaint' && !mask) throw new Error('Inpaint 模式需要 inputs.mask 遮罩图片');
      const cap = capabilityOf(editing ? 'image-edit' : 'image-gen', mode, images.length > 0);
      const model = String(inputParams.model ?? '').trim() || resolveImageModel(this.deps.settings.get().toolModels, cap);
      if (!model) throw new Error('没有可用的图片模型，请在设置页「工具模型」配置');
      // 图片模型决定 Provider：MiniMax-H3-Image 走 h3.c 图像模式，其余走 mlxgen。
      const provider = imageProviderForModel(model);
      if (cap && !supportsCapability(model, cap)) {
        throw new Error(`模型 ${model} 不支持 ${cap}；请在 BigBotArt 设置页「工具模型」选择匹配模型，或在本次调用显式改 model`);
      }
      const multiImageOk = mode === 'instruction' && (provider === 'h3image' || /qwen.*2\.1/i.test(model));
      if (editing && images.length > 1 && !multiImageOk) {
        throw new Error(`模型 ${model} 的 ${mode} 编辑路径只消费 1 张输入图；当前 ${images.length} 张。请减少到 1 张，或改用支持多参考的 instruction 编辑`);
      }
      const hasWidth = inputParams.width !== undefined;
      const hasHeight = inputParams.height !== undefined;
      if (editing && hasWidth !== hasHeight) throw new Error('图片编辑 width/height 必须成对给出；也可都不填，用 outputResolution 跟随参考图比例');
      const defaultEdge = provider === 'h3image' ? 2048 : 1024;
      const width = Number(inputParams.width ?? defaultEdge);
      const height = Number(inputParams.height ?? defaultEdge);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error(`图片尺寸无效:${String(inputParams.width)}×${String(inputParams.height)}`);
      }
      if (editing && hasWidth && (width % 32 !== 0 || height % 32 !== 0 || width < 32 || height < 32)) {
        throw new Error(`图片编辑宽高须 ≥32 且为 32 倍数，当前 ${width}×${height}`);
      }
      const seed = Number(inputParams.seed ?? 42);
      const params: Record<string, unknown> = {
        ...inputParams,
        engine: 'mlxgen',
        kind: editing ? mode : 'generate',
        model,
        prompt,
        ...(!editing || hasWidth ? { width, height } : {}),
        seeds: Array.isArray(inputParams.seeds) ? inputParams.seeds : [Number.isFinite(seed) ? seed : 42],
        ...(editing ? { inputPath: images[0]!.localPath } : {}),
        ...(mask ? { maskPath: mask.localPath } : {}),
      };
      // H3 图像把 inputPath 当 Picture 1；references 只追加其余图，避免同一张被算两次。
      const refImages = provider === 'h3image' && editing ? images.slice(1) : images;
      const references = refImages.map((asset) => ({ asset, role: 'ref-image', localPath: asset.localPath }));
      return { nodeId: jobId, slot: 'image', provider, params, references };
    }
    throw new Error(`类型 ${req.kind} 不走 RenderQueue`);
  }

  private audioRequest(jobId: string, req: BridgeJobRequest): TtsRequest {
    const text = textOf(req);
    if (!text) throw new Error('语音合成需要非空 text');
    const { videos, audios } = this.resolveInputs(req.inputs);
    const p = clone(req.params ?? {});
    if (req.kind === 'audio.dub' && videos.length === 0) throw new Error('视频配音需要 inputs.videos 至少一个视频资产');
    if (req.kind === 'audio.tts' && videos.length) throw new Error('文生语音不接受 inputs.videos；视频配音请使用 audio.dub');
    const voiceMode = String(p.voiceMode ?? 'design');
    if (voiceMode !== 'design' && voiceMode !== 'clone') throw new Error('voiceMode 仅支持 design / clone');
    if (voiceMode === 'clone' && audios.length === 0) throw new Error('clone 音色需要 inputs.audios 参考人声；或改用 design');
    return {
      ...p,
      nodeId: jobId,
      kind: req.kind === 'audio.dub' ? 'video-dub' : 'tts-gen',
      text,
      voiceMode,
      voiceProfile: String(p.voiceProfile ?? 'narrator-female'),
      speed: Number(p.speed ?? 1),
      language: String(p.language ?? 'auto'),
      outputName: safeOutputName(p.outputName, jobId),
      ...(audios[0] ? { refVoicePath: audios[0].localPath } : {}),
      ...(req.kind === 'audio.dub' ? { inputVideoPath: videos[0]!.localPath } : {}),
    } as TtsRequest;
  }

  async submit(req: BridgeJobRequest): Promise<BridgeSubmitResult> {
    if (!req || !['video.shot', 'image.generate', 'image.edit', 'audio.tts', 'audio.dub'].includes(req.kind)) {
      throw new Error(`未知桥接任务类型:${String(req?.kind ?? '')}`);
    }
    if (!['dsh', 'remote', 'cli'].includes(req.source)) throw new Error(`未知任务来源:${String(req.source)}`);
    /* 所有字段/资产/基础尺寸校验先于索引落盘；submitRender 的引擎级校验失败时会落成明确 failed，
       不会留下永远 queued 的孤儿。 */
    const provisionalId = `bridge-preview-${Date.now()}`;
    const params = req.kind.startsWith('audio')
      ? this.audioRequest(provisionalId, req) as unknown as Record<string, unknown>
      : this.renderRequest(provisionalId, req).params;
    const job = this.deps.store.create(req, params, titleOf(req));
    try {
      if (req.kind.startsWith('audio')) {
        const audio = this.audioRequest(job.id, req);
        this.deps.store.patch(job.id, { params: audio as unknown as Record<string, unknown>, stage: '语音串行队列' });
        this.runAudio(job.id, audio);
      } else {
        const render = this.renderRequest(job.id, req);
        const handle = this.deps.submitRender(render);
        this.deps.store.patch(job.id, { providerJobId: handle.providerTaskId, stage: '已进入渲染队列' });
      }
      this.deps.logger.log('info', `[bridge] ${job.id} ${req.kind} source=${req.source} 已入队${req.externalRef ? ` · ${req.externalRef}` : ''}`);
      return { jobId: job.id, job: this.deps.store.get(job.id)! };
    } catch (e) {
      const error = (e as Error).message || String(e);
      this.deps.logger.log('error', `[bridge] ${job.id} 提交失败:${error}`);
      this.deps.store.patch(job.id, { status: 'failed', stage: '提交前校验失败', error });
      throw e;
    }
  }

  private runAudio(jobId: string, req: TtsRequest): void {
    this.deps.store.patch(jobId, { status: 'running', stage: '等待语音执行槽位' });
    void this.synthesize(req, {
      onProgress: (p) => {
        const current = this.deps.store.get(jobId);
        if (!current || current.status === 'cancelled') return;
        this.deps.store.patch(jobId, {
          status: 'running',
          progress: p.overall ?? current.progress,
          stage: p.detail ? `${p.stageLabel} · ${p.detail}` : p.stageLabel,
        });
      },
    }).then((result: TtsResult) => {
      const current = this.deps.store.get(jobId);
      if (!current || current.status === 'cancelled') return;
      if (result.ok && result.path) {
        this.deps.store.patch(jobId, { status: 'succeeded', progress: 1, stage: '完成', resultPath: result.path, executionMode: 'real' });
      } else {
        this.deps.store.patch(jobId, {
          status: 'failed',
          stage: result.dryRun ? 'dry-run 未执行真实合成' : '语音合成失败',
          error: result.error ?? '语音合成失败',
          executionMode: result.dryRun ? 'dry-run' : undefined,
        });
      }
    }).catch((e: unknown) => {
      const current = this.deps.store.get(jobId);
      if (current?.status === 'cancelled') return;
      const error = (e as Error).message || String(e);
      this.deps.logger.log('error', `[bridge] ${jobId} 语音任务异常:${error}`);
      this.deps.store.patch(jobId, { status: 'failed', stage: '语音任务异常', error });
    });
  }

  /** 将 RenderQueue 精简视图投影到同名 BridgeJob；画布/Agent 任务没有匹配 id，天然隔离。 */
  projectQueue(jobs: RenderJob[]): void {
    const byNode = new Map(jobs.map((job) => [job.nodeId, job]));
    const queued = jobs.filter((job) => job.status === 'queued');
    // 只扫全部在途记录：终态不再反复写盘，超过 500 条历史也不会让在途任务失去投影。
    for (const bridge of this.deps.store.active()) {
      if (bridge.kind.startsWith('audio')) continue;
      const render = byNode.get(bridge.id);
      if (!render) continue;
      const patch: Partial<BridgeJob> = {
        providerJobId: render.id,
        status: render.status,
        progress: render.progress ?? bridge.progress,
        stage: render.stage ?? bridge.stage,
        ...(render.resultPath ? { resultPath: render.resultPath } : {}),
        ...(render.error ? { error: render.error } : {}),
        ...(render.status === 'queued' ? { queuePos: queued.findIndex((j) => j.id === render.id) + 1 } : {}),
      };
      if (render.status === 'succeeded') {
        const path = render.resultPath;
        const usable = !!path && existsSync(path) && statSync(path).isFile() && statSync(path).size > 0;
        if (!usable) {
          const dryRun = /dry-run/i.test(render.stage ?? '');
          patch.status = 'failed';
          patch.stage = dryRun ? 'dry-run 未真实生成' : '产物校验失败';
          patch.error = dryRun
            ? 'dry-run 只构造命令，未执行真实推理且没有产物文件。需要真实结果时请由用户在 BigBotArt 开启两层真实推理开关。'
            : `引擎报告成功但产物不存在/为空:${path ?? '(未返回路径)'}`;
          patch.executionMode = render.executionMode ?? (dryRun ? 'dry-run' : undefined);
          delete patch.resultPath;
          patch.progress = 0;
        } else {
          patch.executionMode = render.executionMode ?? (render.actualProvider === 'mock' ? 'mock' : undefined);
        }
      }
      const changed = Object.entries(patch).some(([key, value]) => !Object.is(bridge[key as keyof BridgeJob], value));
      if (changed) this.deps.store.patch(bridge.id, patch);
    }
  }

  async cancel(jobId: string): Promise<BridgeActionResult> {
    const job = this.deps.store.get(jobId);
    if (!job) return { ok: false, error: 'DSH 任务不存在' };
    if (isBridgeTerminal(job.status)) return { ok: false, job, error: '任务已结束，无需取消' };
    try {
      if (job.kind.startsWith('audio')) {
        const result = this.cancelAudio(job.id);
        if (!result.ok) return { ok: false, job, error: result.error ?? '语音任务已结束，无需取消' };
      } else if (job.providerJobId) {
        const before = this.deps.queue.getJob(job.providerJobId);
        if (!before) return { ok: false, job, error: '渲染队列中不存在该任务，可能已结束；请刷新状态' };
        if (isBridgeTerminal(before.status)) {
          this.projectQueue([before]);
          return { ok: false, job: this.deps.store.get(job.id)!, error: '任务已在取消前结束' };
        }
        await this.deps.queue.cancel({ providerTaskId: job.providerJobId });
        const after = this.deps.queue.getJob(job.providerJobId);
        if (after && after.status !== 'cancelled') {
          this.projectQueue([after]);
          return { ok: false, job: this.deps.store.get(job.id)!, error: '任务已在取消前结束' };
        }
      } else {
        return { ok: false, job, error: '任务尚未取得渲染队列句柄，请稍后重试' };
      }
      const patched = this.deps.store.patch(job.id, {
        status: 'cancelled',
        stage: '用户取消',
        error: 'cancelled by user',
      });
      return { ok: true, job: patched };
    } catch (e) {
      const error = `取消失败:${(e as Error).message}`;
      this.deps.logger.log('error', `[bridge] ${job.id} ${error}`);
      return { ok: false, job, error };
    }
  }

  async retry(jobId: string): Promise<BridgeSubmitResult> {
    const job = this.deps.store.get(jobId);
    if (!job) throw new Error('DSH 任务不存在');
    if (!isBridgeTerminal(job.status)) throw new Error('在途任务不能重试，请先取消或等待完成');
    const params = clone(job.params);
    const req: BridgeJobRequest = {
      kind: job.kind,
      source: job.source,
      externalRef: job.externalRef,
      title: `${job.title.replace(/ · 重试$/, '')} · 重试`,
      prompt: typeof params.prompt === 'string' ? params.prompt : undefined,
      text: typeof params.text === 'string' ? params.text : undefined,
      inputs: job.inputs,
      params,
    };
    return this.submit(req);
  }

  delete(jobId: string): BridgeActionResult {
    return this.deps.store.remove(jobId);
  }

  async upload(input: BridgeUploadRequest): Promise<BridgeUploadResult> {
    try {
      const raw = String(input?.dataBase64 ?? '').replace(/^data:[^;]+;base64,/, '');
      // 远程 /rpc 请求体上限 32MiB；base64 约膨胀 1/3，原始媒体限制 16MiB 留足 JSON 余量。
      if (!raw || raw.length > 24 * 1024 * 1024 || !/^[A-Za-z0-9+/\s=]+$/.test(raw)) {
        return { ok: false, error: '上传内容不是合法 base64，或超过 16MiB 限制' };
      }
      const bytes = Buffer.from(raw, 'base64');
      if (bytes.length === 0 || bytes.length > 16 * 1024 * 1024) return { ok: false, error: '上传内容为空或超过 16MiB 限制' };
      const ext = sniffMediaExtension(bytes);
      if (!ext) return { ok: false, error: '不支持的媒体格式；仅接受 PNG/JPEG/WebP/GIF、MP4/MOV、WAV/MP3/M4A' };
      const dir = join(this.deps.dataDir ?? DATA_DIR, 'bridge-uploads');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `bridge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
      writeFileSync(path, bytes, { flag: 'wx' });
      const imported = await this.deps.assets.importFromPaths([path]);
      const asset = imported.assets[0];
      if (!asset) return { ok: false, error: imported.failed[0]?.error ?? '媒体登记资产库失败' };
      return { ok: true, assetId: asset.id, path: asset.localPath };
    } catch (e) {
      const error = `上传失败:${(e as Error).message}`;
      this.deps.logger.log('error', `[bridge] ${error}`);
      return { ok: false, error };
    }
  }
}

/** 只信文件魔数，不信调用方给的扩展名。 */
export function sniffMediaExtension(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') {
    const brand = bytes.toString('ascii', 8, 12);
    return brand === 'M4A ' ? 'm4a' : 'mp4';
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (bytes.length >= 3 && (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))) return 'mp3';
  return null;
}
