/**
 * MiniMax-H3-Image 命令构造 — 纯函数,不 spawn、不读模型、不推理。
 * 期望值按 h3 --image 的 CLI 事实写死,不从实现里反推。
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  H3_IMAGE_DEFAULT_BINARY,
  H3_IMAGE_DEFAULT_EDGE,
  H3_IMAGE_DEFAULT_MODEL_DIR,
  H3_IMAGE_DEFAULT_SEED,
  H3_IMAGE_DEFAULT_TEXT_ENCODER_DIR,
  H3_IMAGE_FIXED_STEPS,
  H3_IMAGE_FORBIDDEN_FLAGS,
  H3_IMAGE_MAX_REFERENCES,
  H3_IMAGE_MODEL,
  buildH3ImageArgs,
  collectH3ImageReferences,
  h3HelpHasImageMode,
  parseH3ImageHelpVersion,
  resolveH3ImageSeed,
  validateH3ImageSize,
} from '../h3-image-command.js';
import { defaultH3ImageOutputDir } from '../h3-image.js';

const base = {
  modelDir: '/models/MiniMax-H3-Image',
  textEncoderDir: '/models/MiniMax-H3/FL2VA/text_encoder',
  prompt: '一只橘猫坐在窗台',
  outputPath: '/tmp/out.png',
  width: 2048,
  height: 2048,
  seed: 42,
};

describe('H3-Image 常量', () => {
  it('canonical 模型 id、参考上限、固定步数与默认种子', () => {
    expect(H3_IMAGE_MODEL).toBe('MiniMax/MiniMax-H3-Image');
    expect(H3_IMAGE_MAX_REFERENCES).toBe(16);
    expect(H3_IMAGE_FIXED_STEPS).toBe(6);
    expect(H3_IMAGE_DEFAULT_SEED).toBe(42);
    expect(H3_IMAGE_DEFAULT_EDGE).toBe(2048);
  });

  it('默认路径与环境覆盖的回退值', () => {
    expect(H3_IMAGE_DEFAULT_BINARY).toBe('/Users/jiangzhenguo/ai/h3/h3.c/h3');
    expect(H3_IMAGE_DEFAULT_MODEL_DIR).toBe('/Users/jiangzhenguo/ai/h3/MiniMax-H3-Image');
    expect(H3_IMAGE_DEFAULT_TEXT_ENCODER_DIR).toBe('/Users/jiangzhenguo/ai/h3/MiniMax-H3/FL2VA/text_encoder');
    expect(defaultH3ImageOutputDir({ BIGBOTART_H3_OUTPUTS: '/custom/out' }, '/home/u')).toBe('/custom/out');
    expect(defaultH3ImageOutputDir({ BIGBOTART_HOME: '/data/bba' }, '/home/u')).toBe(
      join('/data/bba', 'outputs', 'images'),
    );
    expect(defaultH3ImageOutputDir({}, '/home/u')).toBe(join('/home/u', '.bigbotart', 'outputs', 'images'));
    expect(defaultH3ImageOutputDir({ BIGBOTART_H3_OUTPUTS: '   ' }, '/home/u')).toBe(
      join('/home/u', '.bigbotart', 'outputs', 'images'),
    );
  });
});

describe('buildH3ImageArgs', () => {
  it('按图像 CLI 顺序拼出 --image / -d / text-encoder / image-size / seed / prompt / output', () => {
    expect(buildH3ImageArgs(base)).toEqual([
      '--image',
      '-d',
      '/models/MiniMax-H3-Image',
      '--text-encoder-dir',
      '/models/MiniMax-H3/FL2VA/text_encoder',
      '--image-size',
      '2048x2048',
      '--seed',
      '42',
      '-p',
      '一只橘猫坐在窗台',
      '-o',
      '/tmp/out.png',
    ]);
  });

  it('prompt 含空格时仍是单个参数', () => {
    const args = buildH3ImageArgs({ ...base, prompt: 'a cat on the roof' });
    expect(args[args.indexOf('-p') + 1]).toBe('a cat on the roof');
  });

  it('resident=true 才在 --image 后插入 --image-resident;缺省不传,也绝不传 --ssd-streaming', () => {
    expect(buildH3ImageArgs(base)).not.toContain('--image-resident');
    expect(buildH3ImageArgs({ ...base, resident: false })).not.toContain('--image-resident');
    const resident = buildH3ImageArgs({ ...base, resident: true });
    expect(resident.slice(0, 2)).toEqual(['--image', '--image-resident']);
    expect(resident).not.toContain('--ssd-streaming');
  });

  it('不输出视频/其它引擎的无效参数', () => {
    const forbidden = [
      '--steps',
      '--guidance',
      '--negative-prompt',
      '--frames',
      '--width',
      '--height',
      '--ssd-streaming',
    ];
    expect([...H3_IMAGE_FORBIDDEN_FLAGS]).toEqual(forbidden);
    const args = buildH3ImageArgs({
      ...base,
      refImages: ['/refs/a.png'],
      resident: true,
    });
    for (const flag of forbidden) expect(args).not.toContain(flag);
  });

  it('参考图按给定顺序重复 --ref-image,16 张合法', () => {
    const refs = Array.from({ length: 16 }, (_, i) => `/refs/${i}.png`);
    const args = buildH3ImageArgs({ ...base, refImages: refs });
    const got = args.filter((_, i) => args[i - 1] === '--ref-image');
    expect(got).toEqual(refs);
  });

  it('第 17 张、空路径、空 prompt、非法 seed 都拒绝,不产出半截命令', () => {
    const refs = Array.from({ length: 17 }, (_, i) => `/refs/${i}.png`);
    expect(() => buildH3ImageArgs({ ...base, refImages: refs })).toThrow(/16/);
    expect(() => buildH3ImageArgs({ ...base, refImages: [''] })).toThrow(/路径缺失/);
    expect(() => buildH3ImageArgs({ ...base, prompt: '   ' })).toThrow(/prompt 不能为空/);
    expect(() => buildH3ImageArgs({ ...base, seed: 1.5 })).toThrow(/seed/);
  });

  it('根目录运行时清单保持默认 SSD，仅 resident=true 才补 --image-resident；双融合仍拒绝', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'bbart-h3-image-command-lora-'));
    try {
      const modelDir = join(tmp, 'image-pack');
      mkdirSync(modelDir, { recursive: true });
      expect(buildH3ImageArgs({ ...base, modelDir })).not.toContain('--image-resident');
      writeFileSync(join(modelDir, 'lora.txt'), '/tmp/image.safetensors:1.0\n');
      const args = buildH3ImageArgs({ ...base, modelDir });
      expect(args[0]).toBe('--image');
      expect(args).not.toContain('--image-resident');
      expect(args).not.toContain('--ssd-streaming');
      expect(buildH3ImageArgs({ ...base, modelDir, resident: true }).slice(0, 2)).toEqual([
        '--image',
        '--image-resident',
      ]);
      mkdirSync(join(modelDir, 'transformer'), { recursive: true });
      writeFileSync(join(modelDir, 'transformer', '.lora_manifest.json'), '{}');
      expect(() => buildH3ImageArgs({ ...base, modelDir })).toThrow(/融合两次|烘培/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('validateH3ImageSize', () => {
  it('默认 2048、边界 32 与 4096 合法', () => {
    expect(validateH3ImageSize(2048, 2048)).toEqual([]);
    expect(validateH3ImageSize(32, 4096)).toEqual([]);
    expect(validateH3ImageSize(4096, 32)).toEqual([]);
  });

  it('非 32 倍数、小于 32、大于 4096、非整数都报错', () => {
    expect(validateH3ImageSize(2049, 2048).join(';')).toMatch(/32 的倍数/);
    expect(validateH3ImageSize(16, 2048).join(';')).toMatch(/32/);
    expect(validateH3ImageSize(4128, 2048).join(';')).toMatch(/4096/);
    expect(validateH3ImageSize(2048.5, 2048).join(';')).toMatch(/整数/);
    expect(validateH3ImageSize(Number.NaN, 2048).join(';')).toMatch(/整数/);
  });
});

describe('collectH3ImageReferences', () => {
  it('inputPath 在前,再按 ref-image 原顺序追加,其它 role 忽略', () => {
    expect(
      collectH3ImageReferences({
        inputPath: '/in.png',
        references: [
          { role: 'ref-audio', localPath: '/skip-audio.wav' },
          { role: 'ref-image', localPath: '/b.png' },
          { role: 'first-frame', localPath: '/skip-frame.png' },
          { role: 'ref-image', localPath: '/c.png' },
        ],
      }),
    ).toEqual(['/in.png', '/b.png', '/c.png']);
  });

  it('16 张通过,17 张拒绝;重复路径也计入张数', () => {
    const fifteen = Array.from({ length: 15 }, (_, i) => ({ role: 'ref-image', localPath: `/r/${i}.png` }));
    expect(collectH3ImageReferences({ inputPath: '/in.png', references: fifteen })).toHaveLength(16);
    expect(() =>
      collectH3ImageReferences({
        inputPath: '/in.png',
        references: [...fifteen, { role: 'ref-image', localPath: '/in.png' }],
      }),
    ).toThrow(/最多 16 张,当前 17 张/);
  });

  it('ref-image 缺路径或 inputPath 为空白时明确报错', () => {
    expect(() => collectH3ImageReferences({ inputPath: '   ' })).toThrow(/inputPath 为空/);
    expect(() =>
      collectH3ImageReferences({
        references: [{ role: 'ref-image', localPath: '' }, { role: 'ref-image', localPath: '/ok.png' }],
      }),
    ).toThrow(/第 1 条 ref-image/);
    expect(() => collectH3ImageReferences({ references: [{ role: 'ref-image' }] })).toThrow(/没有 localPath/);
  });
});

describe('resolveH3ImageSeed', () => {
  it('缺省 42;seed 与仅一个 seeds 都可用,seeds 优先', () => {
    expect(resolveH3ImageSeed({})).toBe(42);
    expect(resolveH3ImageSeed({ seed: 9 })).toBe(9);
    expect(resolveH3ImageSeed({ seed: '9' })).toBe(9);
    expect(resolveH3ImageSeed({ seeds: [7], seed: 9 })).toBe(7);
    expect(resolveH3ImageSeed({ seeds: '7' })).toBe(7);
    expect(resolveH3ImageSeed({ seeds: [] , seed: 3 })).toBe(3);
  });

  it('多于一个 seed 拒绝,不静默只取第一个', () => {
    expect(() => resolveH3ImageSeed({ seeds: [1, 2] })).toThrow(/一次只能使用一个 seed/);
    expect(() => resolveH3ImageSeed({ seeds: '1,2', seed: 9 })).toThrow(/2 个/);
    expect(() => resolveH3ImageSeed({ seeds: '1 2' })).toThrow(/不要静默只跑第一个/);
    expect(() => resolveH3ImageSeed({ seed: 1.5 })).toThrow(/整数/);
  });
});

describe('h3 --help 图像模式识别', () => {
  it('认独立的 --image,不把 --image-size / --image-resident 当成模式旗标', () => {
    expect(h3HelpHasImageMode('usage:\n  h3 --image -d DIR --image-size WxH\n')).toBe(true);
    expect(h3HelpHasImageMode('--image-size 2048x2048 --image-resident')).toBe(false);
    expect(h3HelpHasImageMode('video only --width --height')).toBe(false);
  });

  it('从 help 读 h3-metal 版本,读不到不猜', () => {
    expect(parseH3ImageHelpVersion('h3-metal 0.1.0-dev\n  --image\n')).toBe('h3-metal 0.1.0-dev');
    expect(parseH3ImageHelpVersion('--image\n')).toBeUndefined();
  });
});
