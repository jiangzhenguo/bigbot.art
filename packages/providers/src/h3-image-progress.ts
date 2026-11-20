/**
 * MiniMax-H3-Image 专用进度模型。
 *
 * 不能复用视频的 H3_PHASE_WEIGHTS / H3_PHASE_ORDER：图像阶段名、可选参考图编码和
 * 最终 VAE decode 都不同，且图像没有 FFmpeg 收尾。真实 h3 阶段顺序见 h3_image.c /
 * h3_image_dit.c。未知阶段只更新阶段文本，不虚报总进度，也不让进度回退。
 */
import { parseProgressLine, type H3ProgressEvent } from './h3c-progress.js';

/** 相对耗时权重；可选参考图阶段缺省时自动从总权重分母移除。 */
export const H3_IMAGE_PHASE_WEIGHTS: Record<string, number> = {
  'image tokenizer': 1,
  'image vision encoder': 8,
  'image text encoder': 6,
  'image VAE encode': 8,
  'refine image prompt': 1,
  'precompute image AdaLN': 6,
  'load image transformer core': 10,
  'image DiT ready': 1,
  'image denoise': 50,
  'image VAE decode': 9,
};

export const H3_IMAGE_PHASE_ORDER = Object.keys(H3_IMAGE_PHASE_WEIGHTS);

/** 当前事件之前的权重 + 阶段内完成比例；未知阶段返回 0，由 tracker 保持历史峰值。 */
export function imagePhaseWeightedProgress(current: H3ProgressEvent): number {
  const totalWeight = Object.values(H3_IMAGE_PHASE_WEIGHTS).reduce((sum, w) => sum + w, 0);
  const phase = current.phase.trim();
  const index = H3_IMAGE_PHASE_ORDER.indexOf(phase);
  if (index < 0 || totalWeight <= 0 || current.total <= 0) return 0;
  const before = H3_IMAGE_PHASE_ORDER.slice(0, index).reduce(
    (sum, name) => sum + H3_IMAGE_PHASE_WEIGHTS[name]!,
    0,
  );
  const fraction = Math.min(1, Math.max(0, current.done / current.total));
  return Math.min(1, Math.max(0, (before + fraction * H3_IMAGE_PHASE_WEIGHTS[phase]!) / totalWeight));
}

export class H3ImageProgressTracker {
  private maxPct = 0;
  private lastEvent: H3ProgressEvent | null = null;
  private lastAdvanceAt: number;
  private startedAt: number;

  constructor(now: number = Date.now()) {
    this.lastAdvanceAt = now;
    this.startedAt = now;
  }

  pushLine(raw: string, now: number = Date.now()): H3ProgressEvent | null {
    const event = parseProgressLine(raw);
    if (!event) return null;
    const changed =
      !this.lastEvent ||
      event.phase.trim() !== this.lastEvent.phase.trim() ||
      event.done > this.lastEvent.done;
    if (changed) this.lastAdvanceAt = now;
    this.lastEvent = event;
    const pct = imagePhaseWeightedProgress(event);
    if (pct > this.maxPct) this.maxPct = pct;
    return event;
  }

  get progress(): number {
    return this.maxPct;
  }

  get stageText(): string | undefined {
    const event = this.lastEvent;
    return event ? `${event.phase} ${event.done}/${event.total}` : undefined;
  }

  stalledFor(now: number = Date.now()): number {
    return now - this.lastAdvanceAt;
  }

  elapsed(now: number = Date.now()): number {
    return now - this.startedAt;
  }
}
