/**
 * 深度灰度(video-depth)纯函数 + 可选真跑。
 *
 * 默认只测命令构造、事件解析、产物路径和输入校验,不加载 Depth Anything。
 * BIGBOTART_DEPTH_E2E=1 才生成短彩色片并真跑 videoDepth。
 *
 * video-post.ts 的产物目录在 import 时按 env 求值 → 先设临时 BIGBOTART_HOME 再动态 import。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const tmpHome = mkdtempSync(join(tmpdir(), 'bbart-depth-test-'));
process.env.BIGBOTART_HOME = tmpHome;
process.env.BIGBOTART_H3_OUTPUTS = join(tmpHome, 'outputs');

const e2e = process.env.BIGBOTART_DEPTH_E2E === '1';
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

let VP: typeof import('../video-post.js');

beforeAll(async () => {
  VP = await import('../video-post.js');
});

afterAll(() => {
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('videoDepth 纯函数', () => {
  it('目标路径落在 outputs/depth,文件名带 -depth-', () => {
    const p = VP.videoDepthTarget('/tmp/outputs/clip.mp4', 1700000000000);
    expect(p).toContain(join('outputs', 'depth'));
    expect(p.endsWith('clip-depth-1700000000000.mp4')).toBe(true);
  });

  it('推理命令固定 Depth Anything,默认 mps,并离线;prepare 才允许联网', () => {
    const run = VP.buildDepthSpawn({
      inputPath: '/in.mp4',
      outputPath: '/out.mp4',
      python: '/py',
      script: '/depth_video.py',
      model: 'depth-anything/Depth-Anything-V2-Small-hf',
    });
    expect(run.cmd).toBe('/py');
    expect(run.args).toContain('/depth_video.py');
    expect(run.args).toContain('--model');
    expect(run.args).toContain('depth-anything/Depth-Anything-V2-Small-hf');
    expect(run.args).toContain('--device');
    expect(run.args).toContain('mps');
    expect(run.args).not.toContain('hue=s=0');
    expect(run.env.HF_HUB_OFFLINE).toBe('1');
    expect(run.env.TRANSFORMERS_OFFLINE).toBe('1');
    const prep = VP.buildDepthSpawn({
      inputPath: '/in.mp4',
      outputPath: '/out.mp4',
      prepare: true,
      device: 'cpu',
    });
    expect(prep.args).toContain('--prepare');
    expect(prep.args).toContain('cpu');
    expect(prep.env.HF_HUB_OFFLINE).toBeUndefined();
  });

  it('解析 JSONL 进度,忽略非 JSON', () => {
    expect(VP.parseDepthEvent('{"event":"frames","done":2,"total":4}')).toEqual({
      event: 'frames',
      done: 2,
      total: 4,
      error: undefined,
      path: undefined,
    });
    expect(VP.parseDepthEvent('{"event":"failed","error":"MPS 不可用"}')?.error).toContain('MPS');
    expect(VP.parseDepthEvent('not json')).toBeNull();
    expect(VP.parseDepthEvent('{"ok":true}')).toBeNull();
  });

  it('缺模型提示包含 prepare 与 transformers 安装命令', () => {
    const hint = VP.depthPrepareHint('depth-anything/Depth-Anything-V2-Small-hf');
    expect(hint).toContain('--prepare');
    expect(hint).toContain('transformers>=4.45');
    expect(hint).toContain('不会自动下载');
  });

  it('空路径 / 不存在 / 白名单外在碰模型之前失败', async () => {
    const empty = await VP.videoDepth({ inputPath: '' });
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('为空');

    const missing = await VP.videoDepth({ inputPath: join(tmpHome, 'outputs', 'no-such.mp4') });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('不存在');

    const outsideDir = mkdtempSync(join(tmpdir(), 'bbart-depth-out-'));
    const outside = join(outsideDir, 'evil.mp4');
    writeFileSync(outside, 'x');
    const denied = await VP.videoDepth({ inputPath: outside });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('允许目录');
    rmSync(outsideDir, { recursive: true, force: true });
  });
});

function maxChannelDelta(path: string): number {
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const buf = r.stdout;
  if (!Buffer.isBuffer(buf) || buf.length < 3) return Number.POSITIVE_INFINITY;
  let max = 0;
  for (let i = 0; i + 2 < buf.length; i += 3) {
    const d = Math.max(
      Math.abs(buf[i]! - buf[i + 1]!),
      Math.abs(buf[i]! - buf[i + 2]!),
      Math.abs(buf[i + 1]! - buf[i + 2]!),
    );
    if (d > max) max = d;
  }
  return max;
}

function graySpread(path: string): { unique: number; min: number; max: number } {
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const buf = r.stdout;
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { unique: 0, min: 0, max: 0 };
  const seen = new Set<number>();
  let min = 255;
  let max = 0;
  for (const v of buf) {
    seen.add(v);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { unique: seen.size, min, max };
}

describe.runIf(e2e && hasFfmpeg)('videoDepth 真跑', () => {
  it('彩色短片变成非平板深度灰度,并保留音轨与尺寸', async () => {
    const srcDir = join(tmpHome, 'outputs');
    mkdirSync(srcDir, { recursive: true });
    const src = join(srcDir, 'color-audio.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc=s=160x120:d=0.3:r=12',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.3',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest',
        src,
      ],
      { stdio: 'ignore' },
    );
    expect(gen.status).toBe(0);
    const res = await VP.videoDepth({ inputPath: src, nodeId: 'depth-e2e', device: 'mps' });
    expect(res.ok, res.error).toBe(true);
    expect(existsSync(res.path!)).toBe(true);
    expect(statSync(res.path!).size).toBeGreaterThan(500);
    expect(res.width).toBe(160);
    expect(res.height).toBe(120);
    expect(res.durationSec).toBeGreaterThan(0);
    expect(maxChannelDelta(res.path!)).toBeLessThanOrEqual(12);
    const spread = graySpread(res.path!);
    expect(spread.unique).toBeGreaterThan(8);
    expect(spread.max - spread.min).toBeGreaterThan(20);
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', res.path!],
      { encoding: 'utf-8' },
    );
    expect(probe.stdout).toContain('audio');
  }, 120000);
});
