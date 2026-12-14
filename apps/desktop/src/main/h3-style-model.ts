/**
 * h3 风格模型包 —— 下载 + 运行时 LoRA 清单构建(2026-12)。
 *
 * h3.c 已在加载权重时支持 LoRA 融合。构建器不再运行 merge_lora_h3.py，而是：
 *   ① 下载缺失的 LoRA safetensors(curl 断点续传;已存在跳过);
 *   ② 复制基础模型的非 transformer 组件(APFS clonefile);
 *   ③ 为各分区创建底模 transformer 相对软链，并写 lora.txt。
 *
 * 视频清单与 --ssd-streaming 互斥；图片清单可走默认 SSD 流式（H3_LORA_CACHE）。
 * 也不能叠在旧烘培权重上。重跑会替换产物侧 transformer（仅限本构建器的安全
 * 输出目录）并覆盖清单，避免双重融合。
 *
 * 数据源(mystic v4):
 *  - FL2VA LoRA:HF lynaNSFW/mysticxxx_MM_H3(无需登录);
 *  - Ref2VA LoRA:仅 Civitai(匿名下载可能被 403 拦 → 明确报手动下载指引)。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { H3TransformerTarget, StyleLoraSource, StyleModelProgress, StyleModelStatus } from '@bigbotart/shared';
import { findH3RuntimeLoraManifest, h3RuntimeLoraDoubleBakeError, probeH3RuntimeLora } from '@bigbotart/providers';
import {
  assertRuntimeLoraOutputSafe,
  commitRuntimeLoraLinks,
  linkTransformerAndManifest,
  rollbackRuntimeLoraLinks,
  type RuntimeLoraLinkTransaction,
} from './h3-runtime-lora-build.js';

export { linkTransformerAndManifest } from './h3-runtime-lora-build.js';

/** h3 部署根目录(模型/脚本都在这下面;env 可覆盖便于测试) */
function h3Root(): string {
  return process.env.BIGBOTART_H3_ROOT ?? join(homedir(), 'ai', 'h3');
}

/** 本地安装名称只能是一个安全的目录名；支持中文/空格，但拒绝路径穿越与绝对路径。 */
export function localLoraPackDirName(name: string): string | null {
  const value = name.trim().replace(/\.safetensors$/i, '');
  if (!value || value === '.' || value === '..' || /[/\\\0]/.test(value)) return null;
  return value;
}

/** 本地产物固定落在 h3 部署根目录下；调用方不得传任意输出路径。 */
export function localLoraOutDir(name: string): string | null {
  const dirName = localLoraPackDirName(name);
  return dirName ? join(h3Root(), dirName) : null;
}

export function localLoraTargets(target: H3TransformerTarget | 'both'): H3TransformerTarget[] {
  return target === 'both' ? ['FL2VA', 'Ref2VA'] : [target];
}

/** 视频基础模型目录(与 h3c.ts / selfcheck.ts 同口径:BIGBOTART_H3_MODEL 覆盖) */
function baseModelDir(): string {
  return process.env.BIGBOTART_H3_MODEL ?? join(h3Root(), 'MiniMax-H3');
}

/** 图片基础模型缺省目录；应用内以设置页 h3ImageModelDir 回调为准。 */
function defaultImageBaseModelDir(): string {
  return process.env.BIGBOTART_H3_IMAGE_MODEL ?? join(h3Root(), 'MiniMax-H3-Image');
}

/** 某个目标的组件目录：Image 用模型根目录，视频用 FL2VA/Ref2VA 子目录。 */
function localLoraComponentDir(root: string, target: H3TransformerTarget): string {
  return target === 'Image' ? root : join(root, target);
}

function h3Bin(): string {
  return process.env.BIGBOTART_H3_BIN ?? join(h3Root(), 'h3.c', 'h3');
}

function runtimeLoraPrerequisiteError(): string | null {
  const probe = probeH3RuntimeLora(h3Bin());
  return probe.supported ? null : `${probe.error ?? '当前 h3 不支持运行时 LoRA'}。请在 h3.c 仓库重编后再构建清单包`;
}

function runtimeLoraOutputError(baseDir: string, outDir: string, targets: H3TransformerTarget[]): string | null {
  try {
    for (const sub of targets) {
      assertRuntimeLoraOutputSafe({
        deploymentRoot: h3Root(),
        outputRoot: outDir,
        outComponent: localLoraComponentDir(outDir, sub),
        baseComponent: localLoraComponentDir(baseDir, sub),
      });
    }
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** 已知风格包的下载/构建方案登记(未登记的 style 包只能手动构建) */
interface StyleModelSource {
  packId: string;
  /** LoRA 文件落盘目录 */
  loraDir: string;
  /** 清单包目录(-d 目标) */
  outDir: string;
  loras: StyleLoraSource[];
}

const STYLE_MODEL_SOURCES: StyleModelSource[] = [
  {
    packId: 'mystic',
    loraDir: join(h3Root(), 'mysticxxx-lora'),
    outDir: join(h3Root(), 'MiniMax-H3-mystic'),
    loras: [
      {
        fileName: 'MysticXXX_MMH3-V4.safetensors',
        target: 'FL2VA',
        url: 'https://huggingface.co/lynaNSFW/mysticxxx_MM_H3/resolve/main/MysticXXX_MMH3-V4.safetensors',
        origin: 'HuggingFace lynaNSFW/mysticxxx_MM_H3',
      },
      {
        fileName: 'MysticXXX_MMH3-V4-ref2va.safetensors',
        target: 'Ref2VA',
        url: 'https://civitai.com/api/download/models/3266628?fileId=3156453',
        origin: 'Civitai [MMH3] Mystic XXX v4.0(可能需登录)',
      },
    ],
  },
  {
    /* 风格+加速清单包：每个分区按 mystic → turbo 顺序登记，h3 加载时叠加。
     * turbo LoRA:minimax_h3_turbo_v4_step600_ema.safetensors(larryvrh/MiniMax-H3-Turbo-Lora)。 */
    packId: 'mystic-turbo',
    loraDir: join(h3Root(), 'mysticxxx-lora'),
    outDir: join(h3Root(), 'MiniMax-H3-mystic-turbo'),
    loras: [
      {
        fileName: 'MysticXXX_MMH3-V4.safetensors',
        target: 'FL2VA',
        url: 'https://huggingface.co/lynaNSFW/mysticxxx_MM_H3/resolve/main/MysticXXX_MMH3-V4.safetensors',
        origin: 'HuggingFace lynaNSFW/mysticxxx_MM_H3',
      },
      {
        fileName: 'minimax_h3_turbo_v4_step600_ema.safetensors',
        target: 'FL2VA',
        dir: join(h3Root(), 'turbo-lora'),
        url: 'https://huggingface.co/larryvrh/MiniMax-H3-Turbo-Lora/resolve/main/minimax_h3_turbo_v4_step600_ema.safetensors',
        origin: 'HuggingFace larryvrh/MiniMax-H3-Turbo-Lora(v4 step600)',
      },
      {
        fileName: 'MysticXXX_MMH3-V4-ref2va.safetensors',
        target: 'Ref2VA',
        url: 'https://civitai.com/api/download/models/3266628?fileId=3156453',
        origin: 'Civitai [MMH3] Mystic XXX v4.0(可能需登录)',
      },
      {
        fileName: 'minimax_h3_turbo_v4_step600_ema.safetensors',
        target: 'Ref2VA',
        dir: join(h3Root(), 'turbo-lora'),
        url: 'https://huggingface.co/larryvrh/MiniMax-H3-Turbo-Lora/resolve/main/minimax_h3_turbo_v4_step600_ema.safetensors',
        origin: 'HuggingFace larryvrh/MiniMax-H3-Turbo-Lora(v4 step600)',
      },
    ],
  },
];

/** safetensors 轻校验:前 8 字节 little-endian header 长度 + 第 9 字节是 '{'(防 403 HTML 当真模型) */
function looksLikeSafetensors(path: string): boolean {
  try {
    if (statSync(path).size < 1024 * 1024) return false; // 真 LoRA 至少几十 MB;<1MB 基本是错误页
    const fd = openSync(path, 'r');
    const buf = Buffer.alloc(9);
    readSync(fd, buf, 0, 9, 0);
    closeSync(fd);
    const hlen = Number(buf.readBigUInt64LE(0));
    return hlen > 2 && hlen < 100 * 1024 * 1024 && buf[8] === 0x7b; // '{'
  } catch {
    return false;
  }
}

export class H3StyleModelBuilder {
  private running: ChildProcess | null = null;
  /** 整个构建任务占位(阶段间隙 running 会短暂为 null,防重入必须看它) */
  private building = false;
  private cancelled = false;

  constructor(
    private emit: (ev: StyleModelProgress) => void,
    private imageBaseModelDir: () => string | undefined = defaultImageBaseModelDir,
  ) {}

  /** 状态检测(设置页进入时调用;全是 existsSync/statSync,轻量) */
  status(packId: string): StyleModelStatus {
    const src = STYLE_MODEL_SOURCES.find((s) => s.packId === packId);
    const baseDir = baseModelDir();
    if (!src) {
      return {
        packId,
        buildable: false,
        outDir: '',
        mode: 'baked',
        mergedReady: false,
        baseReady: existsSync(join(baseDir, 'FL2VA')),
        baseDir,
        loras: [],
        missing: ['该风格包没有登记的下载/构建方案,请手动制作清单包后把目录登记为模型包'],
      };
    }
    const loras = src.loras.map((l) => {
      const p = join(l.dir ?? src.loraDir, l.fileName);
      const exists = existsSync(p) && looksLikeSafetensors(p);
      return { fileName: l.fileName, target: l.target, exists, sizeBytes: exists ? statSync(p).size : 0, path: p };
    });
    const baseReady = existsSync(join(baseDir, 'FL2VA', 'transformer')) && existsSync(join(baseDir, 'Ref2VA', 'transformer'));
    const targets = ['FL2VA', 'Ref2VA'] as const;
    const manifestPaths = targets.map((target) => findH3RuntimeLoraManifest(src.outDir, target)).filter((p): p is string => !!p);
    const mode = manifestPaths.length > 0 ? 'manifest' as const : 'baked' as const;
    const doubleBakeError = h3RuntimeLoraDoubleBakeError(src.outDir, targets);
    const mergedReady = !doubleBakeError && targets.every((target) =>
      existsSync(join(src.outDir, target, 'transformer')) && (mode === 'baked' || !!findH3RuntimeLoraManifest(src.outDir, target)),
    );
    const missing: string[] = [];
    if (doubleBakeError) missing.push(doubleBakeError);
    if (!baseReady) missing.push(`基础模型未就绪(${baseDir} 缺 FL2VA/Ref2VA transformer)`);
    if (mode === 'manifest') {
      for (const target of targets) {
        if (!findH3RuntimeLoraManifest(src.outDir, target)) missing.push(`运行时清单缺失:${target}/lora.txt`);
      }
    }
    for (const l of loras) if (!l.exists) missing.push(`LoRA 缺失:${l.fileName}`);
    return { packId, buildable: true, outDir: src.outDir, mode, manifestPaths, mergedReady, baseReady, baseDir, loras, missing };
  }

  /**
   * 本地单 LoRA → 新模型目录。输出路径只能由安全名称在 h3Root 内派生,
   * 调用方不能指定任意目录;失败/取消只清理本次新建的半成品,允许同名重试。
   */
  async buildLocal(input: {
    packId: string;
    name: string;
    loraPath: string;
    target: H3TransformerTarget | 'both';
  }): Promise<{ ok: boolean; error?: string; outDir?: string }> {
    if (this.building) return { ok: false, error: '已有构建任务进行中' };
    if (!['FL2VA', 'Ref2VA', 'both', 'Image'].includes(input.target)) return { ok: false, error: '未知 LoRA 作用目标' };
    const loraPath = input.loraPath.trim();
    const outDir = localLoraOutDir(input.name);
    if (!outDir) return { ok: false, error: '名称不能包含路径分隔符,且不能是 . 或 ..' };
    if (!loraPath || !looksLikeSafetensors(loraPath)) {
      return { ok: false, error: `不是合法 safetensors LoRA(文件不存在、过小或格式错误):${loraPath || '(未选择文件)'}` };
    }
    if (existsSync(outDir)) return { ok: false, error: `产物目录已存在,未覆盖:${outDir}。请更换名称,或手动处理该目录后重试` };
    const imageTarget = input.target === 'Image';
    const baseDir = imageTarget ? (this.imageBaseModelDir() || defaultImageBaseModelDir()) : baseModelDir();
    const targets = localLoraTargets(input.target);
    const missingBase = targets.filter((sub) => !existsSync(join(localLoraComponentDir(baseDir, sub), 'transformer')));
    if (missingBase.length) return { ok: false, error: `基础模型未就绪:${baseDir}(缺 ${missingBase.join('/')} transformer)` };
    const runtimeError = runtimeLoraPrerequisiteError();
    if (runtimeError) return { ok: false, error: runtimeError };
    const outputError = runtimeLoraOutputError(baseDir, outDir, targets);
    if (outputError) return { ok: false, error: outputError };

    this.building = true;
    this.cancelled = false;
    let createdOutput = false;
    const transactions: RuntimeLoraLinkTransaction[] = [];
    try {
      for (const sub of targets) {
        const baseComponent = localLoraComponentDir(baseDir, sub);
        const outComponent = localLoraComponentDir(outDir, sub);
        this.progress(input.packId, 'copy', undefined, `复制基础组件 ${sub}/(clonefile,不含 transformer)`);
        createdOutput = true;
        mkdirSync(outComponent, { recursive: true });
        for (const item of readdirSync(baseComponent)) {
          if (item === 'transformer') continue;
          const dstItem = join(outComponent, item);
          if (existsSync(dstItem)) continue;
          await this.runStage(input.packId, 'copy', `复制 ${sub}/${item}`, [
            '/bin/cp',
            ['-Rc', join(baseComponent, item), dstItem],
          ]);
        }
        this.progress(input.packId, 'link', undefined, `链接底模 ${sub}/transformer + 写清单 ← ${basename(loraPath)}`);
        transactions.push(linkTransformerAndManifest({
          deploymentRoot: h3Root(),
          outputRoot: outDir,
          outComponent,
          baseComponent,
          loraPaths: [loraPath],
        }));
      }
      const cleanupWarnings = commitRuntimeLoraLinks(transactions);
      if (cleanupWarnings.length) {
        this.progress(input.packId, 'link', undefined, `新清单包已验证；旧备份清理有警告:${cleanupWarnings.join('；')}`);
      }
      this.progress(input.packId, 'done', 100, `运行时 LoRA 清单包已就绪:${outDir}`);
      return { ok: true, outDir };
    } catch (e) {
      const rollbackErrors = rollbackRuntimeLoraLinks(transactions);
      const rollbackNote = rollbackErrors.length ? `；回滚失败:${rollbackErrors.join('；')}` : '';
      // outDir 已由 h3Root+安全名称限定,且开始构建前确认不存在;这里只清理本次新建目录。
      let cleanupNote = '未创建产物目录';
      if (createdOutput) {
        try {
          rmSync(outDir, { recursive: true, force: true });
          cleanupNote = '本次半成品已清理,可直接用同名重试';
        } catch (cleanupError) {
          cleanupNote = `半成品清理失败,请手动处理:${outDir}(${(cleanupError as Error).message})`;
        }
      }
      if (this.cancelled) {
        this.progress(input.packId, 'cancelled', undefined, `已取消(未登记;${cleanupNote})`);
        return { ok: false, error: `已取消,未安装模型包 · ${cleanupNote}${rollbackNote}` };
      }
      const msg = `${(e as Error).message}${rollbackNote}(未登记模型包;${cleanupNote})`;
      this.progress(input.packId, 'error', undefined, msg, msg);
      return { ok: false, error: msg };
    } finally {
      this.running = null;
      this.building = false;
    }
  }

  /** 取消下载/复制子进程；重跑会重建软链并覆盖清单，保持幂等。 */
  cancel(): { ok: boolean } {
    if (!this.running) return { ok: false };
    this.cancelled = true;
    this.running.kill('SIGTERM');
    return { ok: true };
  }

  /** 是否正在构建(设置页按钮置灰用;看整个任务而非某个子进程) */
  isRunning(): boolean {
    return this.building;
  }

  /**
   * 执行下载 + 清单构建。防重入:同时只允许一个构建。
   * 失败/取消均明确上报并回滚分区变更；下载与基础组件复制可在重跑时续用。
   */
  async build(packId: string): Promise<{ ok: boolean; error?: string }> {
    const src = STYLE_MODEL_SOURCES.find((s) => s.packId === packId);
    if (!src) return { ok: false, error: '该风格包没有登记的下载/构建方案' };
    if (this.building) return { ok: false, error: '已有构建任务进行中' };
    // 前置校验在占位**之前**:失败 return 不该留下 building=true(防重入锁泄漏)
    const st = this.status(packId);
    if (!st.baseReady) return { ok: false, error: `基础模型未就绪:${st.baseDir}(需先备好 MiniMax-H3 完整模型,144GB)` };
    const runtimeError = runtimeLoraPrerequisiteError();
    if (runtimeError) return { ok: false, error: runtimeError };
    const outputError = runtimeLoraOutputError(st.baseDir, src.outDir, ['FL2VA', 'Ref2VA']);
    if (outputError) return { ok: false, error: outputError };
    this.building = true;
    this.cancelled = false;
    const transactions: RuntimeLoraLinkTransaction[] = [];

    try {
      /* ① 下载缺失 LoRA(断点续传;下完做 safetensors 轻校验;同名文件不同 target 只下一次) */
      const seen = new Set<string>();
      for (const l of src.loras) {
        const dir = l.dir ?? src.loraDir;
        const dest = join(dir, l.fileName);
        if (seen.has(dest)) continue;
        seen.add(dest);
        mkdirSync(dir, { recursive: true });
        if (existsSync(dest) && looksLikeSafetensors(dest)) continue;
        await this.runStage(packId, 'download', `下载 ${l.fileName}(${l.origin})`, [
          'curl',
          ['-fL', '-C', '-', '--retry', '3', '-o', dest, l.url],
        ]);
        if (!looksLikeSafetensors(dest)) {
          throw new Error(
            `${l.fileName} 下载结果不是合法 safetensors(可能被登录页/错误页拦截)· 请手动从 ${l.origin} 下载放到 ${dir}`,
          );
        }
      }

      /* ② 复制非 transformer 组件(APFS clonefile;transformer 只做底模软链)。
       * 下载可能很长，复制前再验一次，避免期间产物根被换成底模软链。 */
      const baseDir = baseModelDir();
      const outputErrorBeforeCopy = runtimeLoraOutputError(baseDir, src.outDir, ['FL2VA', 'Ref2VA']);
      if (outputErrorBeforeCopy) throw new Error(outputErrorBeforeCopy);
      for (const sub of ['FL2VA', 'Ref2VA'] as const) {
        this.progress(packId, 'copy', undefined, `复制基础组件 ${sub}/(clonefile,不含 transformer)`);
        mkdirSync(join(src.outDir, sub), { recursive: true });
        for (const item of readdirSync(join(baseDir, sub))) {
          if (item === 'transformer') continue;
          const dstItem = join(src.outDir, sub, item);
          if (existsSync(dstItem)) continue;
          await this.runStage(packId, 'copy', `复制 ${sub}/${item}`, [
            '/bin/cp',
            ['-Rc', join(baseDir, sub, item), dstItem],
          ]);
        }
      }

      /* ③ 每个视频分区独立写清单；同一分区内按登记顺序叠加（mystic → turbo）。
       * 重跑会替换产物侧旧真实 transformer/软链，避免清单叠在已烘权重上。 */
      for (const sub of ['FL2VA', 'Ref2VA'] as const) {
        const subLoras = src.loras.filter((l) => l.target === sub);
        if (subLoras.length === 0) throw new Error(`构建方案缺 ${sub} 的 LoRA 源`);
        this.progress(packId, 'link', undefined, `链接底模 ${sub}/transformer + 写 ${sub}/lora.txt`);
        transactions.push(linkTransformerAndManifest({
          deploymentRoot: h3Root(),
          outputRoot: src.outDir,
          outComponent: join(src.outDir, sub),
          baseComponent: join(baseDir, sub),
          loraPaths: subLoras.map((lora) => join(lora.dir ?? src.loraDir, lora.fileName)),
        }));
      }
      const cleanupWarnings = commitRuntimeLoraLinks(transactions);
      if (cleanupWarnings.length) {
        this.progress(packId, 'link', undefined, `新清单包已验证；旧备份清理有警告:${cleanupWarnings.join('；')}`);
      }

      this.progress(packId, 'done', 100, `运行时 LoRA 清单包构建完成:${src.outDir}`);
      return { ok: true };
    } catch (e) {
      const rollbackErrors = rollbackRuntimeLoraLinks(transactions);
      const rollbackNote = rollbackErrors.length ? `；回滚失败:${rollbackErrors.join('；')}` : '';
      if (this.cancelled) {
        this.progress(packId, 'cancelled', undefined, `已取消(旧包已恢复;重跑会重新迁移)${rollbackNote}`);
        return { ok: false, error: `已取消${rollbackNote}` };
      }
      const msg = `${(e as Error).message}${rollbackNote}`;
      this.progress(packId, 'error', undefined, msg, msg);
      return { ok: false, error: msg };
    } finally {
      this.running = null;
      this.building = false;
    }
  }

  private progress(packId: string, stage: StyleModelProgress['stage'], pct: number | undefined, message: string, error?: string): void {
    this.emit({ packId, stage, pct, message, error });
  }

  /** 跑一个子进程阶段;stdout/stderr 行尾缓存进错误信息;cancel 时 kill */
  private runStage(packId: string, stage: StyleModelProgress['stage'], label: string, [cmd, args]: [string, string[]]): Promise<void> {
    this.progress(packId, stage, undefined, label);
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.running = child;
      let tail = '';
      const onData = (b: Buffer) => {
        tail = (tail + b.toString()).slice(-4000);
        // 下载/复制子进程的末行转发为消息(不解析百分比,粗粒度足够)
        const lastLine = tail.trim().split('\n').pop()?.trim();
        if (lastLine) this.progress(packId, stage, undefined, `${label} · ${lastLine.slice(-120)}`);
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.on('error', (e) => reject(new Error(`${label} 启动失败:${e.message}`)));
      child.on('close', (code, signal) => {
        this.running = null;
        if (this.cancelled || signal === 'SIGTERM') return reject(new Error('已取消'));
        if (code !== 0) return reject(new Error(`${label} 失败(exit ${code}):${tail.trim().split('\n').pop() ?? ''}`));
        resolve();
      });
    });
  }
}
