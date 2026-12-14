import { afterAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findH3RuntimeLoraManifest,
  h3HelpSupportsRuntimeLora,
  h3RuntimeLoraDoubleBakeError,
  h3RuntimeLoraDoubleBakeTargets,
  h3RuntimeLoraManifestPaths,
  h3UsesRuntimeLora,
  probeH3RuntimeLora,
} from '../h3-runtime-lora.js';

const tmp = mkdtempSync(join(tmpdir(), 'bbart-h3-runtime-lora-'));
const pack = join(tmp, 'MiniMax-H3-style');

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('h3 运行时 LoRA 能力探测', () => {
  it('只认完整的 --lora PATH[:STRENGTH] help 契约', () => {
    expect(h3HelpSupportsRuntimeLora('  --lora PATH[:STRENGTH]  Fold at load')).toBe(true);
    expect(h3HelpSupportsRuntimeLora('  --lora   PATH[:STRENGTH]  Fold at load')).toBe(true);
    expect(h3HelpSupportsRuntimeLora('--lora-file PATH --other')).toBe(false);
    expect(h3HelpSupportsRuntimeLora('')).toBe(false);
  });

  it('真实执行假二进制的 --help，并同时读取 stderr', () => {
    const bin = join(tmp, 'h3');
    writeFileSync(bin, '#!/bin/sh\necho "  --lora PATH[:STRENGTH]  Fold at load" >&2\n');
    chmodSync(bin, 0o755);
    expect(probeH3RuntimeLora(bin).supported).toBe(true);
    writeFileSync(bin, '#!/bin/sh\necho "  --info  Inspect model" >&2\n');
    chmodSync(bin, 0o755);
    expect(probeH3RuntimeLora(bin)).toMatchObject({ supported: false });
    expect(probeH3RuntimeLora(join(tmp, 'missing')).error).toContain('找不到');
  });
});

describe('h3 运行时 LoRA 包目录识别', () => {
  it('视频读分区清单，图片只读根级清单；lora.txt 优先于 loras.txt', () => {
    mkdirSync(join(pack, 'FL2VA', 'transformer'), { recursive: true });
    mkdirSync(join(pack, 'Ref2VA', 'transformer'), { recursive: true });
    writeFileSync(join(pack, 'FL2VA', 'loras.txt'), '/tmp/a.safetensors\n');
    writeFileSync(join(pack, 'FL2VA', 'lora.txt'), '/tmp/a.safetensors:1.0\n');
    writeFileSync(join(pack, 'Ref2VA', 'loras.txt'), '/tmp/b.safetensors\n');
    writeFileSync(join(pack, 'lora.txt'), '/tmp/image.safetensors\n');

    expect(findH3RuntimeLoraManifest(pack, 'FL2VA')).toBe(join(pack, 'FL2VA', 'lora.txt'));
    expect(h3RuntimeLoraManifestPaths(pack, ['FL2VA', 'Ref2VA'])).toEqual([
      join(pack, 'FL2VA', 'lora.txt'),
      join(pack, 'Ref2VA', 'loras.txt'),
    ]);
    expect(h3RuntimeLoraManifestPaths(pack, ['Image'])).toEqual([join(pack, 'lora.txt')]);
    expect(h3UsesRuntimeLora(pack, ['FL2VA', 'Ref2VA'])).toBe(true);
    expect(h3UsesRuntimeLora(join(tmp, 'missing'), ['FL2VA'])).toBe(false);
  });

  it('清单与 .lora_manifest.json 同区时指名冲突，未命中的分区不误伤', () => {
    expect(h3RuntimeLoraDoubleBakeTargets(pack, ['FL2VA', 'Ref2VA'])).toEqual([]);
    writeFileSync(join(pack, 'FL2VA', 'transformer', '.lora_manifest.json'), '{}');
    expect(h3RuntimeLoraDoubleBakeTargets(pack, ['FL2VA', 'Ref2VA'])).toEqual(['FL2VA']);
    expect(h3RuntimeLoraDoubleBakeTargets(pack, ['Ref2VA'])).toEqual([]);
    expect(h3RuntimeLoraDoubleBakeError(pack, ['FL2VA'])).toContain('融合两次');
    rmSync(join(pack, 'FL2VA', 'transformer', '.lora_manifest.json'));
  });
});
