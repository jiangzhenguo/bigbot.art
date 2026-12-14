/**
 * H3ImageProvider — h3.c 的 MiniMax-H3-Image 图像引擎。
 *
 * 与视频 H3cProvider 分开:命令、模型目录、文本编码器、进度都走图像模式。
 * 默认 dryRun(写 1x1 PNG,不 spawn)。dryRun=false 时才真实启动 h3 --image。
 * check() 只做 --help 与权重文件存在性检查,不推理;不要用 `h3 --image --info`(它要求 -p)。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type {
  Provider,
  ProviderCapabilities,
  ProviderId,
  ProviderStatus,
  RenderJobHandle,
  RenderRequest,
  RenderStatus,
} from '@bigbotart/shared';
import {
  H3_IMAGE_DEFAULT_BINARY,
  H3_IMAGE_DEFAULT_EDGE,
  H3_IMAGE_DEFAULT_MODEL_DIR,
  H3_IMAGE_DEFAULT_TEXT_ENCODER_DIR,
  H3_IMAGE_FIXED_STEPS,
  H3_IMAGE_MAX_REFERENCES,
  H3_IMAGE_MODEL,
  buildH3ImageArgs,
  collectH3ImageReferences,
  h3HelpHasImageMode,
  parseH3ImageHelpVersion,
  resolveH3ImageSeed,
  validateH3ImageSize,
} from './h3-image-command.js';
import { h3HelpSupportsRuntimeLora, h3UsesRuntimeLora } from './h3-runtime-lora.js';
import { parseH3LoraLogLine, splitProgressChunks, stallLevel, stallMessage } from './h3c-progress.js';
import { H3ImageProgressTracker } from './h3-image-progress.js';

/** 1x1 透明 PNG。dry-run 占位必须是合法图片,不能写文本冒充产物。 */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export function defaultH3ImageOutputDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const override = env.BIGBOTART_H3_OUTPUTS?.trim();
  if (override) return override;
  const root = env.BIGBOTART_HOME?.trim() || join(home, '.bigbotart');
  return join(root, 'outputs', 'images');
}

export const H3_IMAGE_DEFAULTS = {
  binaryPath: H3_IMAGE_DEFAULT_BINARY,
  modelDir: process.env.BIGBOTART_H3_IMAGE_MODEL?.trim() || H3_IMAGE_DEFAULT_MODEL_DIR,
  textEncoderDir: process.env.BIGBOTART_H3_IMAGE_TEXT_ENCODER?.trim() || H3_IMAGE_DEFAULT_TEXT_ENCODER_DIR,
  outputDir: defaultH3ImageOutputDir(),
};

export interface H3ImageProviderOptions {
  binaryPath?: string;
  modelDir?: string;
  textEncoderDir?: string;
  outputDir?: string;
  /** true 才给 h3 传 --image-resident;缺省 false(引擎默认 SSD streaming) */
  resident?: boolean;
  /** 默认 true:只校验参数并写占位 PNG;false 时真实 spawn */
  dryRun?: boolean;
  onLog?: (line: string) => void;
}

const UNSUPPORTED_KINDS = new Set(['img2img', 'inpaint', 'outpaint', 'upscale']);

interface LiveChild {
  proc: ChildProcess;
  errTail: string;
  errPending: string;
  tracker: H3ImageProgressTracker;
}

export class H3ImageProvider implements Provider {
  /** 主进程会把 ProviderId 扩成含 'h3image';在那之前用断言满足现有接口。 */
  readonly id = 'h3image' as ProviderId;
  readonly name = 'h3.c (MiniMax-H3-Image)';
  private bin: string;
  private modelDir: string;
  private textEncoderDir: string;
  private outDir: string;
  private resident: boolean;
  private dryRun: boolean;
  private onLog?: (line: string) => void;
  private seq = 0;
  private jobs = new Map<string, LiveChild | 'dryrun'>();
  private outPaths = new Map<string, string>();
  private spawnErrors = new Map<string, string>();
  private cancelled = new Set<string>();

  constructor(opts: H3ImageProviderOptions = {}) {
    this.bin = opts.binaryPath || H3_IMAGE_DEFAULTS.binaryPath;
    this.modelDir = opts.modelDir || H3_IMAGE_DEFAULTS.modelDir;
    this.textEncoderDir = opts.textEncoderDir || H3_IMAGE_DEFAULTS.textEncoderDir;
    this.outDir = opts.outputDir || H3_IMAGE_DEFAULTS.outputDir;
    this.resident = opts.resident === true;
    this.dryRun = opts.dryRun ?? true;
    this.onLog = opts.onLog;
  }

  /** 设置页改路径/流式开关后立刻作用于下一次 check/submit,不用重启进程。 */
  configure(
    opts: Partial<
      Pick<
        H3ImageProviderOptions,
        'binaryPath' | 'modelDir' | 'textEncoderDir' | 'outputDir' | 'resident' | 'dryRun' | 'onLog'
      >
    >,
  ): void {
    if (opts.binaryPath !== undefined) this.bin = opts.binaryPath;
    if (opts.modelDir !== undefined) this.modelDir = opts.modelDir;
    if (opts.textEncoderDir !== undefined) this.textEncoderDir = opts.textEncoderDir;
    if (opts.outputDir !== undefined) this.outDir = opts.outputDir;
    if (opts.resident !== undefined) this.resident = opts.resident === true;
    if (opts.dryRun !== undefined) this.dryRun = opts.dryRun;
    if (opts.onLog) this.onLog = opts.onLog;
  }

  async check(): Promise<ProviderStatus> {
    const installed = existsSync(this.bin);
    const errors: string[] = [];
    const runtimeManifest = h3UsesRuntimeLora(this.modelDir, ['Image']);
    let helpText = '';
    if (!installed) {
      errors.push(`未找到 h3 二进制: ${this.bin}。请在 h3.c 仓库编译,或在设置页填写二进制路径`);
    } else {
      try {
        helpText = await runHelp(this.bin);
        if (!h3HelpHasImageMode(helpText)) {
          errors.push(
            `h3 --help 没有图像模式 --image(二进制 ${this.bin})。请重新编译带 MiniMax-H3-Image 的 h3.c;不要用 h3 --image --info 探测,该命令要求 -p,会误报失败`,
          );
        }
        if (runtimeManifest && !h3HelpSupportsRuntimeLora(helpText)) {
          errors.push(`当前图片模型含运行时 LoRA 清单，但 h3 二进制不支持 --lora:${this.bin}。请重编 h3.c`);
        }
      } catch (e) {
        errors.push(`无法执行 h3 --help(${this.bin}): ${(e as Error).message}`);
      }
    }
    const modelError = inspectImageModelDir(this.modelDir);
    const encoderError = inspectTextEncoderDir(this.textEncoderDir);
    if (modelError) errors.push(modelError);
    if (encoderError) errors.push(encoderError);

    const ready = errors.length === 0;
    const st: ProviderStatus = {
      provider: this.id,
      installed,
      ready,
      installedPath: installed ? this.bin : undefined,
      version: helpText ? parseH3ImageHelpVersion(helpText) : undefined,
      capabilities: await this.capabilities(),
    };
    if (!ready) {
      st.error = errors.join('；');
      st.installHint = '确认 h3 二进制、MiniMax-H3-Image 目录(transformer+vae)和 FL2VA text_encoder 都已就绪';
    } else {
      st.detail = `图像模型 ${this.modelDir} · 文本编码器 ${this.textEncoderDir} · ${runtimeManifest ? '运行时 LoRA 清单 · ' : ''}${this.resident ? '常驻权重' : '默认 SSD 流式'} · 固定 ${H3_IMAGE_FIXED_STEPS} 步`;
    }
    return st;
  }

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      provider: this.id,
      domains: ['image-gen', 'image-edit'],
      editModes: ['instruction'],
      models: [H3_IMAGE_MODEL],
      notes: [
        `固定 ${H3_IMAGE_FIXED_STEPS} 步,不传 --steps / --guidance / --negative-prompt`,
        `最多 ${H3_IMAGE_MAX_REFERENCES} 张参考图(--ref-image)`,
        '默认 SSD 流式；运行时 LoRA 清单包继续走默认流式（引擎首次 fold 进 H3_LORA_CACHE），仅用户显式开启才传 --image-resident',
        '支持运行时清单与旧离线融合目录:节点级 params.modelDir 覆盖 -d,固定 6 步不变',
      ],
    };
  }

  async submit(req: RenderRequest): Promise<RenderJobHandle> {
    if (req.slot !== 'image') {
      throw new Error(`h3image 仅支持图片任务(当前 slot=${req.slot})`);
    }
    const p = req.params ?? {};
    const kind = String(p.kind ?? p.mode ?? 'generate');
    if (UNSUPPORTED_KINDS.has(kind) || (kind !== 'generate' && kind !== 'instruction')) {
      throw new Error(
        `MiniMax-H3-Image 不支持 ${kind}(仅支持 generate 文生图与 instruction 指令编辑)`,
      );
    }
    const prompt = typeof p.prompt === 'string' ? p.prompt : '';
    if (!prompt.trim()) throw new Error('prompt 不能为空');

    const width = p.width == null || p.width === '' ? H3_IMAGE_DEFAULT_EDGE : Number(p.width);
    const height = p.height == null || p.height === '' ? H3_IMAGE_DEFAULT_EDGE : Number(p.height);
    const sizeIssues = validateH3ImageSize(width, height);
    if (sizeIssues.length > 0) throw new Error(sizeIssues.join('; '));

    const seed = resolveH3ImageSeed(p);
    const refImages = collectH3ImageReferences({
      inputPath: p.inputPath,
      references: req.references,
    });
    if (kind === 'instruction' && refImages.length === 0) {
      throw new Error('指令编辑(instruction)至少需要一张参考图:请设置 inputPath,或连接 role=ref-image');
    }

    const modelDir = String(p.modelDir ?? '').trim() || this.modelDir;
    const runtimeManifest = h3UsesRuntimeLora(modelDir, ['Image']);
    if (runtimeManifest && !this.dryRun) {
      const help = await runHelp(this.bin);
      if (!h3HelpSupportsRuntimeLora(help)) {
        throw new Error(`当前 h3 二进制不支持图片运行时 LoRA 清单:${this.bin}。请重编 h3.c，或改用已烘培模型目录`);
      }
    }
    if (runtimeManifest) {
      this.onLog?.(
        this.resident
          ? '[h3-image] 检测到运行时 LoRA 清单：用户已开启 --image-resident，加载时直接 fold'
          : '[h3-image] 检测到运行时 LoRA 清单：保持默认 SSD 流式（首次 fold 进 H3_LORA_CACHE）',
      );
    }

    const taskId = `h3image-${Date.now()}-${++this.seq}`;
    const outPath = join(this.outDir, `${safeFilePart(req.nodeId)}_${taskId}.png`);
    const args = buildH3ImageArgs({
      // 节点启用 LoRA 时只覆盖本次 -d；清单由 h3 在模型根目录自动发现。
      modelDir,
      textEncoderDir: this.textEncoderDir,
      prompt,
      outputPath: outPath,
      width,
      height,
      seed,
      refImages,
      resident: this.resident,
    });
    this.outPaths.set(taskId, outPath);

    if (this.dryRun) {
      mkdirSync(this.outDir, { recursive: true });
      writeFileSync(outPath, PNG_1X1);
      this.jobs.set(taskId, 'dryrun');
      this.onLog?.(`[h3-image] dry-run ${args.join(' ')}`);
      return { providerTaskId: taskId };
    }

    const child = spawn(this.bin, args, {
      cwd: dirname(this.bin),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const live: LiveChild = { proc: child, errTail: '', errPending: '', tracker: new H3ImageProgressTracker() };
    child.on('error', (err: NodeJS.ErrnoException) => {
      const msg =
        err.code === 'ENOENT'
          ? `无法启动 h3(${this.bin}):找不到可执行文件。请在 h3.c 仓库编译,或在设置页修改二进制路径`
          : `无法启动 h3(${this.bin}):${err.message}`;
      this.spawnErrors.set(taskId, msg);
      live.errTail = msg;
    });
    child.stdout?.on('data', (d: Buffer) => {
      this.appendErr(live, d.toString());
    });
    child.stderr?.on('data', (d: Buffer) => {
      this.consumeStderr(live, d.toString());
    });
    child.on('close', () => {
      if (live.errPending) this.consumeStderr(live, '\n');
    });
    this.jobs.set(taskId, live);
    return { providerTaskId: taskId };
  }

  async status(handle: RenderJobHandle): Promise<RenderStatus> {
    const id = handle.providerTaskId;
    const spawnErr = this.spawnErrors.get(id);
    if (spawnErr) return { status: 'FAILED', error: spawnErr };
    if (this.cancelled.has(id)) return { status: 'FAILED', error: '已取消' };

    const job = this.jobs.get(id);
    const outPath = this.outPaths.get(id);
    if (!job) return { status: 'FAILED', error: `任务不存在: ${id}` };
    if (job === 'dryrun') return this.finishIfOutput(outPath, 'dry-run (未真实推理 · 占位 PNG)');

    if (job.proc.exitCode === null) {
      const tracker = job.tracker;
      if (tracker.stageText) {
        const stalled = tracker.stalledFor();
        const note = stallMessage(stallLevel(stalled, true), tracker.stageText, stalled);
        return {
          status: 'RUNNING',
          progress: Number(Math.min(0.99, tracker.progress).toFixed(3)),
          stage: note ?? `h3 · ${tracker.stageText}`,
        };
      }
      return { status: 'RUNNING', stage: 'h3 image 推理中' };
    }

    if (job.proc.exitCode !== 0) {
      const tail = job.errTail.split('\n').filter(Boolean).slice(-4).join(' | ').slice(0, 300);
      return { status: 'FAILED', error: `h3 exit ${job.proc.exitCode}: ${tail || '见日志'}` };
    }
    return this.finishIfOutput(outPath, 'done');
  }

  async cancel(handle: RenderJobHandle): Promise<void> {
    const id = handle.providerTaskId;
    const job = this.jobs.get(id);
    if (job && job !== 'dryrun') {
      job.proc.kill('SIGTERM');
    }
    if (job) {
      this.cancelled.add(id);
      this.jobs.delete(id);
    }
  }

  private finishIfOutput(outPath: string | undefined, stage: string): RenderStatus {
    const size = fileSize(outPath);
    if (!outPath || size == null || size <= 0) {
      return {
        status: 'FAILED',
        error: `h3 已退出但产物不存在或为空${outPath ? `: ${outPath}` : ''}。图像生成没有写出 PNG,不能当成成功`,
      };
    }
    return { status: 'SUCCEEDED', progress: 1, stage, resultPath: outPath };
  }

  private consumeStderr(live: LiveChild, chunk: string): void {
    const [parts, tail] = splitProgressChunks(live.errPending + chunk);
    live.errPending = tail;
    let lastLog = 0;
    for (const raw of parts) {
      const ev = live.tracker.pushLine(raw);
      if (ev) {
        const now = Date.now();
        if (this.onLog && now - lastLog > 1000) {
          lastLog = now;
          this.onLog(`${ev.phase} ${ev.done}/${ev.total}`);
        }
      } else if (raw.trim()) {
        if (parseH3LoraLogLine(raw)) this.onLog?.(`[h3-image] ${raw.trim()}`);
        this.appendErr(live, `${raw}\n`);
      }
    }
  }

  private appendErr(live: LiveChild, text: string): void {
    live.errTail = (live.errTail + text).slice(-2000);
  }
}

function runHelp(bin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['--help'], {
      cwd: dirname(bin),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(() => reject(new Error('超时')));
    }, 8_000);
    child.stdout?.on('data', (d: Buffer) => {
      text += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      text += d.toString();
    });
    child.on('error', (err) => finish(() => reject(err)));
    child.on('close', () => finish(() => resolve(text)));
  });
}

function inspectImageModelDir(dir: string): string | null {
  if (!dir.trim() || !existsSync(dir)) {
    return `图像模型目录不存在: ${dir}。请把 MiniMax-H3-Image 放到该路径,或设置 BIGBOTART_H3_IMAGE_MODEL / 在设置页指定 modelDir`;
  }
  const transformer = join(dir, 'transformer');
  const vaeConfig = join(dir, 'vae', 'config.json');
  const transformerConfig = join(transformer, 'config.json');
  if (!fileNonEmpty(transformerConfig)) {
    return `图像模型缺少 transformer/config.json: ${dir}。目录需要完整的 MiniMax-H3-Image 权重,不能只有空文件夹`;
  }
  if (!fileNonEmpty(vaeConfig)) {
    return `图像模型缺少 vae/config.json: ${dir}。请确认 VAE 已随图像模型一起放好`;
  }
  if (!dirHasSafetensors(transformer)) {
    return `图像模型 transformer 下没有 safetensors 权重: ${transformer}。请把 transformer 分片放到该目录后再探测`;
  }
  return null;
}

function inspectTextEncoderDir(dir: string): string | null {
  if (!dir.trim() || !existsSync(dir)) {
    return `文本编码器目录不存在: ${dir}。请指向 MiniMax-H3 的 FL2VA/text_encoder,或设置 BIGBOTART_H3_IMAGE_TEXT_ENCODER / 在设置页指定 textEncoderDir`;
  }
  if (!fileNonEmpty(join(dir, 'config.json'))) {
    return `文本编码器缺少 config.json: ${dir}。请使用 FL2VA/text_encoder 目录,而不是视频模型根目录`;
  }
  if (!dirHasSafetensors(dir)) {
    return `文本编码器目录下没有 safetensors 权重: ${dir}。请确认 text_encoder 的权重文件已下载完整`;
  }
  return null;
}

function dirHasSafetensors(dir: string): boolean {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => name.endsWith('.safetensors') && fileNonEmpty(join(dir, name)));
}

function fileNonEmpty(path: string): boolean {
  return (fileSize(path) ?? 0) > 0;
}

function fileSize(path: string | undefined): number | null {
  if (!path) return null;
  try {
    const st = statSync(path);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

function safeFilePart(nodeId: string): string {
  const cleaned = nodeId.replace(/[\\/]/g, '_').trim();
  return cleaned || 'image';
}
