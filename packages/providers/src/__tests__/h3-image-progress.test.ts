/** H3 Image 专用阶段进度：真实 h3_image.c 阶段名、可选参考图编码、单调性。 */
import { describe, expect, it } from 'vitest';
import { H3ImageProgressTracker, imagePhaseWeightedProgress } from '../h3-image-progress.js';

function feed(tracker: H3ImageProgressTracker, lines: string[], now = 0): number[] {
  const progress: number[] = [];
  for (const line of lines) {
    tracker.pushLine(line, now);
    progress.push(tracker.progress);
  }
  return progress;
}

describe('H3 Image 进度模型', () => {
  it('文生图真实阶段：denoise 结束约九成,VAE 解码推进到 99% 以上', () => {
    const tracker = new H3ImageProgressTracker(0);
    const progress = feed(tracker, [
      'image tokenizer 0/1',
      'image text encoder 1/50',
      'image text encoder 50/50',
      'refine image prompt 0/1',
      'precompute image AdaLN 50/50',
      'load image transformer core 50/50',
      'image DiT ready 1/1',
      'image denoise 0/6',
      'image denoise 6/6',
      'image VAE decode 1/1848',
      'image VAE decode 1847/1848',
    ]);
    for (let i = 1; i < progress.length; i += 1) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]!);
    expect(progress[1]).toBeGreaterThan(0);
    expect(progress[1]).toBeLessThan(0.2);
    expect(progress[8]).toBeGreaterThan(0.85);
    expect(progress[8]).toBeLessThan(0.95);
    expect(progress[10]).toBeGreaterThan(0.99);
    expect(progress[10]).toBeLessThanOrEqual(1);
    expect(tracker.stageText).toBe('image VAE decode 1847/1848');
  });

  it('参考编辑的 vision / VAE encode 也参与进度,不会停成未知阶段', () => {
    const tracker = new H3ImageProgressTracker(0);
    feed(tracker, [
      'image tokenizer 1/1',
      'image vision encoder 0/2',
      'image vision encoder 2/2',
      'image text encoder 50/50',
      'image VAE encode 0/2',
      'image VAE encode 2/2',
      'precompute image AdaLN 50/50',
      'load image transformer core 50/50',
      'image DiT ready 1/1',
      'image denoise 6/6',
      'image VAE decode 1848/1848',
    ]);
    expect(tracker.progress).toBeGreaterThan(0.99);
    expect(tracker.progress).toBeLessThanOrEqual(1);
  });

  it('未知阶段只更新文案,不把已有进度拉低;视频阶段名不算图像进度', () => {
    const tracker = new H3ImageProgressTracker(0);
    feed(tracker, ['image denoise 3/6']);
    const before = tracker.progress;
    expect(before).toBeGreaterThan(0);
    expect(imagePhaseWeightedProgress({ phase: 'denoise', done: 6, total: 6 })).toBe(0);
    tracker.pushLine('some future image phase 1/10', 0);
    expect(tracker.progress).toBe(before);
    expect(tracker.stageText).toBe('some future image phase 1/10');
    expect(tracker.stalledFor(5000)).toBe(5000);
    expect(tracker.elapsed(5000)).toBe(5000);
  });
});
