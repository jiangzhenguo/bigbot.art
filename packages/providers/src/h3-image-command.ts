/**
 * MiniMax-H3-Image CLI 构造器。
 *
 * 与视频 h3 不是同一套参数。图像模式的真实命令是:
 *   h3 --image -d IMAGE_DIR --text-encoder-dir SHARED_DIR
 *      --image-size WxH --seed N [--image-resident]
 *      [--ref-image PATH ...] -p PROMPT -o out.png
 *
 * 引擎事实(不要在这里「补」视频旗标):
 * - 步数固定 6,不接受 --steps / --guidance / --negative-prompt
 * - 尺寸只走 --image-size,不走 --width / --height / --frames
 * - 默认 SSD streaming;仅 resident=true 时传 --image-resident
 * - 运行时 LoRA 清单可与默认 SSD 流式并存(引擎首次 fold 进 H3_LORA_CACHE);勿因清单强制常驻
 * - 绝不复用视频的 --ssd-streaming(视频清单包仍与 --ssd-streaming 互斥)
 * - 参考图合计最多 16 张(inputPath 在前,其后按 ref-image 顺序)
 * - `h3 --image --info` 会因缺少 -p 失败,探测必须走 --help,不要用 --info
 */
import { h3RuntimeLoraDoubleBakeError } from './h3-runtime-lora.js';

export const H3_IMAGE_MODEL = 'MiniMax/MiniMax-H3-Image';
export const H3_IMAGE_MAX_REFERENCES = 16;
/** 引擎写死的采样步数。只用于能力说明,命令里不传 --steps。 */
export const H3_IMAGE_FIXED_STEPS = 6;
export const H3_IMAGE_DEFAULT_EDGE = 2048;
export const H3_IMAGE_MIN_EDGE = 32;
export const H3_IMAGE_MAX_EDGE = 4096;
export const H3_IMAGE_DEFAULT_SEED = 42;

export const H3_IMAGE_DEFAULT_BINARY = '/Users/jiangzhenguo/ai/h3/h3.c/h3';
export const H3_IMAGE_DEFAULT_MODEL_DIR = '/Users/jiangzhenguo/ai/h3/MiniMax-H3-Image';
export const H3_IMAGE_DEFAULT_TEXT_ENCODER_DIR =
  '/Users/jiangzhenguo/ai/h3/MiniMax-H3/FL2VA/text_encoder';

/** 这些旗标属于视频 h3 或其它图片引擎,图像命令里出现任意一个都是错的。 */
export const H3_IMAGE_FORBIDDEN_FLAGS = [
  '--steps',
  '--guidance',
  '--negative-prompt',
  '--frames',
  '--width',
  '--height',
  '--ssd-streaming',
] as const;

export interface H3ImageCliOptions {
  modelDir: string;
  textEncoderDir: string;
  prompt: string;
  outputPath: string;
  width: number;
  height: number;
  seed: number;
  /** 按最终顺序排列的参考图;空数组表示纯文生图 */
  refImages?: string[];
  /** true 才输出 --image-resident;缺省不传(引擎默认 SSD streaming) */
  resident?: boolean;
}

export interface H3ImageRefInput {
  inputPath?: unknown;
  references?: Array<{ role?: string; localPath?: string | null } | null | undefined>;
}

/** 宽高必须是整数、32 的倍数,并且落在 32..4096。返回全部问题,空数组表示合法。 */
export function validateH3ImageSize(width: number, height: number): string[] {
  const issues: string[] = [];
  for (const [label, value] of [
    ['宽度', width],
    ['高度', height],
  ] as const) {
    if (!Number.isInteger(value)) {
      issues.push(`${label}必须是整数(当前 ${String(value)})`);
      continue;
    }
    if (value % 32 !== 0) issues.push(`${label}必须是 32 的倍数(当前 ${value})`);
    if (value < H3_IMAGE_MIN_EDGE || value > H3_IMAGE_MAX_EDGE) {
      issues.push(`${label}必须在 ${H3_IMAGE_MIN_EDGE} 到 ${H3_IMAGE_MAX_EDGE} 之间(当前 ${value})`);
    }
  }
  return issues;
}

/**
 * 解析本次提交的唯一种子。
 * 多于一个 seed 直接拒绝 —— 不能静默只跑 seeds[0]。
 * 可用 params.seed,或 seeds 里仅有的那一个;都缺省时用 42。
 */
export function resolveH3ImageSeed(params: { seed?: unknown; seeds?: unknown }): number {
  if (params.seeds != null && params.seeds !== '') {
    const raw = rawSeedList(params.seeds);
    if (raw.length > 1) {
      throw new Error(
        `MiniMax-H3-Image 一次只能使用一个 seed,当前给了 ${raw.length} 个(${raw.join(', ')});请只保留一个,不要静默只跑第一个`,
      );
    }
    if (raw.length === 1) return parseSeed(raw[0], 'seeds');
  }
  if (params.seed != null && params.seed !== '') return parseSeed(params.seed, 'seed');
  return H3_IMAGE_DEFAULT_SEED;
}

/**
 * inputPath 是第一张参考图,其后按 references 里 role=ref-image 的原顺序追加。
 * 其它 role 忽略。空路径与超过 16 张都明确报错,不静默丢掉。
 */
export function collectH3ImageReferences(input: H3ImageRefInput): string[] {
  const paths: string[] = [];
  if (input.inputPath != null) {
    const p = String(input.inputPath).trim();
    if (!p) throw new Error('参考图路径缺失:inputPath 为空');
    paths.push(p);
  }
  (input.references ?? []).forEach((ref, index) => {
    if (ref?.role !== 'ref-image') return;
    const p = String(ref.localPath ?? '').trim();
    if (!p) throw new Error(`参考图路径缺失:第 ${index + 1} 条 ref-image 没有 localPath`);
    paths.push(p);
  });
  if (paths.length > H3_IMAGE_MAX_REFERENCES) {
    throw new Error(
      `参考图最多 ${H3_IMAGE_MAX_REFERENCES} 张,当前 ${paths.length} 张;请减少 inputPath 与 ref-image 引用`,
    );
  }
  return paths;
}

/** `--help` 文本里是否有独立的 `--image` 模式旗标。`--image-size` 不算。 */
export function h3HelpHasImageMode(text: string): boolean {
  return /(?:^|[^A-Za-z0-9_-])--image(?![A-Za-z0-9_-])/.test(text);
}

/** 从 `h3 --help` 读版本。读不到返回 undefined,不猜。 */
export function parseH3ImageHelpVersion(text: string): string | undefined {
  const m = /^h3-metal[ \t]+(\S+)/m.exec(text);
  return m?.[1] ? `h3-metal ${m[1]}` : undefined;
}

/** 业务参数 → h3 图像模式 argv(不含二进制路径本身)。非法尺寸/空 prompt/超限参考图会抛错。 */
export function buildH3ImageArgs(opts: H3ImageCliOptions): string[] {
  const issues = validateH3ImageSize(opts.width, opts.height);
  if (!Number.isInteger(opts.seed)) issues.push(`seed 必须是整数(当前 ${String(opts.seed)})`);
  const prompt = typeof opts.prompt === 'string' ? opts.prompt : '';
  if (!prompt.trim()) issues.push('prompt 不能为空');
  const refs = opts.refImages ?? [];
  if (refs.length > H3_IMAGE_MAX_REFERENCES) {
    issues.push(`参考图最多 ${H3_IMAGE_MAX_REFERENCES} 张,当前 ${refs.length} 张`);
  }
  refs.forEach((ref, index) => {
    if (!String(ref ?? '').trim()) issues.push(`参考图路径缺失:第 ${index + 1} 张为空`);
  });
  if (!opts.modelDir?.trim()) issues.push('图像模型目录不能为空');
  if (!opts.textEncoderDir?.trim()) issues.push('文本编码器目录不能为空');
  if (!opts.outputPath?.trim()) issues.push('输出路径不能为空');
  if (issues.length > 0) throw new Error(issues.join('; '));

  const doubleBakeError = h3RuntimeLoraDoubleBakeError(opts.modelDir, ['Image']);
  if (doubleBakeError) throw new Error(doubleBakeError);
  // 图像模式默认 SSD streaming；运行时 LoRA 走 H3_LORA_CACHE，不必因清单强制 --image-resident。
  const args = ['--image'];
  if (opts.resident === true) args.push('--image-resident');
  args.push(
    '-d',
    opts.modelDir,
    '--text-encoder-dir',
    opts.textEncoderDir,
    '--image-size',
    `${opts.width}x${opts.height}`,
    '--seed',
    String(opts.seed),
  );
  for (const ref of refs) args.push('--ref-image', ref);
  args.push('-p', prompt, '-o', opts.outputPath);
  return args;
}

function rawSeedList(seeds: unknown): unknown[] {
  if (Array.isArray(seeds)) return seeds;
  if (typeof seeds === 'number') return [seeds];
  if (typeof seeds === 'string') return seeds.split(/[\s,]+/).filter((part) => part.length > 0);
  throw new Error('seeds 必须是整数、整数数组,或用逗号/空格分隔的字符串');
}

function parseSeed(value: unknown, label: string): number {
  if (typeof value === 'string' && value.trim() === '') {
    throw new Error(`${label} 必须是整数(当前为空)`);
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n)) throw new Error(`${label} 必须是整数(当前 ${String(value)})`);
  return n;
}
