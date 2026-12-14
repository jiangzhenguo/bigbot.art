/**
 * H3StyleModelBuilder 运行时 LoRA 单测。
 *
 * 使用临时 h3 根目录、假 --help 二进制与真 /bin/cp，不跑推理、不跑 merge：
 *  - 构建结果是底模 transformer 相对软链 + 每分区 lora.txt；
 *  - mystic → turbo 的清单顺序、FL2VA/Ref2VA 文件分流与 Image 根级清单正确；
 *  - 旧真实 transformer 会被替换，底模烘培标记/重复条目会拒绝；
 *  - 旧 h3 二进制在下载或写盘之前明确失败。
 *
 * ⚠️ STYLE_MODEL_SOURCES 在 import 时按 BIGBOTART_H3_ROOT 求值，env 必须先设置。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tmpRoot = mkdtempSync(join(tmpdir(), 'bbart-style-model-runtime-'));
const H3_ROOT = join(tmpRoot, 'h3');
const BASE = join(H3_ROOT, 'MiniMax-H3');
const H3_BIN = join(H3_ROOT, 'h3.c', 'h3');
const LORA_DIR = join(H3_ROOT, 'mysticxxx-lora');
const OUT = join(H3_ROOT, 'MiniMax-H3-mystic');

process.env.BIGBOTART_H3_ROOT = H3_ROOT;
process.env.BIGBOTART_H3_MODEL = BASE;
process.env.BIGBOTART_H3_BIN = H3_BIN;
delete process.env.BIGBOTART_H3_MERGE_PY;

let H3StyleModelBuilder: typeof import('../h3-style-model.js').H3StyleModelBuilder;
let localLoraPackDirName: typeof import('../h3-style-model.js').localLoraPackDirName;
let localLoraOutDir: typeof import('../h3-style-model.js').localLoraOutDir;
let linkTransformerAndManifest: typeof import('../h3-style-model.js').linkTransformerAndManifest;
let commitRuntimeLoraLinks: typeof import('../h3-runtime-lora-build.js').commitRuntimeLoraLinks;
let rollbackRuntimeLoraLinks: typeof import('../h3-runtime-lora-build.js').rollbackRuntimeLoraLinks;

function writeFakeH3(supportsRuntime = true): void {
  mkdirSync(dirname(H3_BIN), { recursive: true });
  const capability = supportsRuntime ? '  --lora PATH[:STRENGTH]  Fold a LoRA at load' : '  --info  Inspect model';
  writeFileSync(H3_BIN, `#!/bin/sh\nif [ "$1" = "--help" ]; then\n  echo '${capability}'\n  exit 0\nfi\nexit 0\n`);
  chmodSync(H3_BIN, 0o755);
}

/** >1MiB + 合法 safetensors header，过构建器的错误页轻校验。 */
function writeFakeSafetensors(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const header = Buffer.from('{"x":{"dtype":"BF16","shape":[1],"data_offsets":[0,2]}}   ');
  const buf = Buffer.alloc(2 * 1024 * 1024);
  buf.writeBigUInt64LE(BigInt(header.length), 0);
  header.copy(buf, 8);
  writeFileSync(path, buf);
}

function makeBaseModel(): void {
  writeFakeH3();
  for (const sub of ['FL2VA', 'Ref2VA']) {
    mkdirSync(join(BASE, sub, 'transformer'), { recursive: true });
    writeFileSync(join(BASE, sub, 'transformer', 'shard-1.safetensors'), `base-${sub}-1`);
    writeFileSync(join(BASE, sub, 'transformer', 'shard-2.safetensors'), `base-${sub}-2`);
    writeFileSync(join(BASE, sub, 'model_index.json'), '{}');
    mkdirSync(join(BASE, sub, 'tokenizer'), { recursive: true });
    writeFileSync(join(BASE, sub, 'tokenizer', 'tokenizer.json'), '{}');
  }
}

function writeMysticLoras(): void {
  writeFakeSafetensors(join(LORA_DIR, 'MysticXXX_MMH3-V4.safetensors'));
  writeFakeSafetensors(join(LORA_DIR, 'MysticXXX_MMH3-V4-ref2va.safetensors'));
}

beforeAll(async () => {
  const mod = await import('../h3-style-model.js');
  H3StyleModelBuilder = mod.H3StyleModelBuilder;
  localLoraPackDirName = mod.localLoraPackDirName;
  localLoraOutDir = mod.localLoraOutDir;
  linkTransformerAndManifest = mod.linkTransformerAndManifest;
  const tx = await import('../h3-runtime-lora-build.js');
  commitRuntimeLoraLinks = tx.commitRuntimeLoraLinks;
  rollbackRuntimeLoraLinks = tx.rollbackRuntimeLoraLinks;
});

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe('styleModelStatus · 清单与旧包检测', () => {
  it('未登记的 packId → buildable=false 并给手动指引', () => {
    const b = new H3StyleModelBuilder(() => {});
    const st = b.status('no-such-pack');
    expect(st.buildable).toBe(false);
    expect(st.mode).toBe('baked');
    expect(st.missing.join()).toContain('手动');
  });

  it('全缺时列基础模型与两个 LoRA，不再要求 merge 脚本', () => {
    rmSync(H3_ROOT, { recursive: true, force: true });
    const b = new H3StyleModelBuilder(() => {});
    const st = b.status('mystic');
    expect(st.mergedReady).toBe(false);
    expect(st.baseReady).toBe(false);
    expect(st.scriptReady).toBeUndefined();
    expect(st.loras).toHaveLength(2);
    expect(st.missing.join()).toContain('MysticXXX_MMH3-V4.safetensors');
    expect(st.missing.join()).toContain('ref2va');
    expect(st.missing.join()).not.toContain('融合脚本');
  });

  it('HTML 错误页不认作 LoRA', () => {
    mkdirSync(LORA_DIR, { recursive: true });
    writeFileSync(join(LORA_DIR, 'MysticXXX_MMH3-V4.safetensors'), '<html>403 Forbidden</html>');
    const st = new H3StyleModelBuilder(() => {}).status('mystic');
    expect(st.loras.find((l) => l.target === 'FL2VA')?.exists).toBe(false);
    expect(st.missing.join()).toContain('MysticXXX_MMH3-V4.safetensors');
  });

  it('清单叠在已烘培 transformer 上时 mergedReady=false 并给出修复原因', () => {
    rmSync(OUT, { recursive: true, force: true });
    for (const sub of ['FL2VA', 'Ref2VA']) {
      mkdirSync(join(OUT, sub, 'transformer'), { recursive: true });
      writeFileSync(join(OUT, sub, 'lora.txt'), '/tmp/style.safetensors\n');
    }
    writeFileSync(join(OUT, 'FL2VA', 'transformer', '.lora_manifest.json'), '{}');
    const st = new H3StyleModelBuilder(() => {}).status('mystic');
    expect(st.mergedReady).toBe(false);
    expect(st.missing.join()).toContain('融合两次');
    rmSync(OUT, { recursive: true, force: true });
  });
});

describe('styleModelBuild · 前置校验', () => {
  it('基础模型未就绪 → 直接报错', async () => {
    rmSync(BASE, { recursive: true, force: true });
    writeFakeH3();
    const r = await new H3StyleModelBuilder(() => {}).build('mystic');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('基础模型未就绪');
  });

  it('旧 h3 不支持 --lora → 明确失败，不下载也不创建清单包', async () => {
    makeBaseModel();
    writeFakeH3(false);
    const r = await new H3StyleModelBuilder(() => {}).build('mystic');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/运行时 LoRA|重编 h3/);
  });

  it('已知包产物根是底模软链时，在复制组件之前就拒绝', async () => {
    makeBaseModel();
    writeMysticLoras();
    rmSync(OUT, { recursive: true, force: true });
    symlinkSync(BASE, OUT, 'dir');
    const r = await new H3StyleModelBuilder(() => {}).build('mystic');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('产物根不得是软链');
    expect(readFileSync(join(BASE, 'FL2VA', 'transformer', 'shard-1.safetensors'), 'utf8')).toBe('base-FL2VA-1');
    rmSync(OUT, { force: true });
  });

  it('无构建进行中时 cancel → ok:false', () => {
    expect(new H3StyleModelBuilder(() => {}).cancel().ok).toBe(false);
  });

  it('已有构建进行中 → 第二个 build 拒绝', async () => {
    const b = new H3StyleModelBuilder(() => {});
    // 私有字段仅用于确定性地制造重入窗口，避免依赖网络下载速度。
    Object.assign(b, { building: true });
    const second = await b.build('mystic');
    expect(second.ok).toBe(false);
    expect(second.error).toContain('进行中');
  });
});

describe('styleModelBuild · 运行时清单 e2e', () => {
  it('复制组件 + 两个相对软链 + 分区清单，替换旧真实 transformer', async () => {
    makeBaseModel();
    writeMysticLoras();
    mkdirSync(join(OUT, 'FL2VA', 'transformer'), { recursive: true });
    writeFileSync(join(OUT, 'FL2VA', 'transformer', 'STALE.safetensors'), 'stale-double-lora');

    const events: string[] = [];
    const b = new H3StyleModelBuilder((ev) => events.push(ev.stage));
    const r = await b.build('mystic');
    expect(r).toEqual({ ok: true });

    expect(existsSync(join(OUT, 'FL2VA', 'model_index.json'))).toBe(true);
    expect(existsSync(join(OUT, 'Ref2VA', 'tokenizer', 'tokenizer.json'))).toBe(true);
    for (const sub of ['FL2VA', 'Ref2VA'] as const) {
      expect(lstatSync(join(OUT, sub, 'transformer')).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(OUT, sub, 'transformer', 'shard-1.safetensors'), 'utf8')).toBe(`base-${sub}-1`);
      expect(existsSync(join(OUT, sub, 'transformer', 'STALE.safetensors'))).toBe(false);
    }
    const fl = readFileSync(join(OUT, 'FL2VA', 'lora.txt'), 'utf8');
    const ref = readFileSync(join(OUT, 'Ref2VA', 'lora.txt'), 'utf8');
    expect(fl).toContain(`${join(LORA_DIR, 'MysticXXX_MMH3-V4.safetensors')}:1.000`);
    expect(ref).toContain(`${join(LORA_DIR, 'MysticXXX_MMH3-V4-ref2va.safetensors')}:1.000`);
    expect(events).toContain('copy');
    expect(events).toContain('link');
    expect(events).not.toContain('merge-FL2VA');
    expect(events.at(-1)).toBe('done');

    const st = b.status('mystic');
    expect(st).toMatchObject({ mode: 'manifest', mergedReady: true, missing: [] });
    expect(st.manifestPaths).toEqual([join(OUT, 'FL2VA', 'lora.txt'), join(OUT, 'Ref2VA', 'lora.txt')]);
  });

  it('mystic-turbo：每分区按风格 → turbo 顺序写清单，turbo 可跨分区复用', async () => {
    makeBaseModel();
    writeMysticLoras();
    const turboDir = join(H3_ROOT, 'turbo-lora');
    const turbo = join(turboDir, 'minimax_h3_turbo_v4_step600_ema.safetensors');
    writeFakeSafetensors(turbo);
    const out = join(H3_ROOT, 'MiniMax-H3-mystic-turbo');
    mkdirSync(join(out, 'FL2VA', 'transformer'), { recursive: true });
    writeFileSync(join(out, 'FL2VA', 'transformer', 'STALE.safetensors'), 'stale');

    const b = new H3StyleModelBuilder(() => {});
    expect((await b.build('mystic-turbo')).ok).toBe(true);
    for (const sub of ['FL2VA', 'Ref2VA'] as const) {
      const text = readFileSync(join(out, sub, 'lora.txt'), 'utf8');
      const style = join(LORA_DIR, sub === 'FL2VA' ? 'MysticXXX_MMH3-V4.safetensors' : 'MysticXXX_MMH3-V4-ref2va.safetensors');
      expect(text.indexOf(style)).toBeGreaterThanOrEqual(0);
      expect(text.indexOf(turbo)).toBeGreaterThan(text.indexOf(style));
      expect(lstatSync(join(out, sub, 'transformer')).isSymbolicLink()).toBe(true);
    }
    expect(existsSync(join(out, 'FL2VA', 'transformer', 'STALE.safetensors'))).toBe(false);
    const st = b.status('mystic-turbo');
    expect(st).toMatchObject({ mode: 'manifest', mergedReady: true });
    expect(st.loras).toHaveLength(4);
    expect(st.loras.filter((l) => l.fileName.startsWith('minimax_h3_turbo')).every((l) => l.exists)).toBe(true);
  });
});

describe('buildLocal · 本地 LoRA 运行时安装', () => {
  it('名称只允许安全目录名，产物固定在 h3 根目录下', () => {
    expect(localLoraPackDirName('MiniMax-H3-custom.safetensors')).toBe('MiniMax-H3-custom');
    expect(localLoraPackDirName('我的 加速包')).toBe('我的 加速包');
    expect(localLoraPackDirName('../escape')).toBeNull();
    expect(localLoraPackDirName('/tmp/absolute')).toBeNull();
    expect(localLoraPackDirName('..')).toBeNull();
    expect(localLoraPackDirName('.safetensors')).toBeNull();
    expect(localLoraOutDir('MiniMax-H3-custom')).toBe(join(H3_ROOT, 'MiniMax-H3-custom'));
  });

  it('FL2VA 单目标只创建该分区软链与清单，不伪造 Ref2VA', async () => {
    makeBaseModel();
    const lora = join(H3_ROOT, 'custom-fl2va.safetensors');
    writeFakeSafetensors(lora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-custom-fl2va');
    rmSync(outDir, { recursive: true, force: true });
    const r = await new H3StyleModelBuilder(() => {}).buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-custom-fl2va', loraPath: lora, target: 'FL2VA' });
    expect(r).toEqual({ ok: true, outDir });
    expect(lstatSync(join(outDir, 'FL2VA', 'transformer')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outDir, 'FL2VA', 'lora.txt'), 'utf8')).toContain(`${lora}:1.000`);
    expect(existsSync(join(outDir, 'Ref2VA'))).toBe(false);
  });

  it('both：同一 LoRA 分别写入两个分区清单（不是同一清单重复条目）', async () => {
    makeBaseModel();
    const lora = join(H3_ROOT, 'custom-both.safetensors');
    writeFakeSafetensors(lora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-custom-both');
    rmSync(outDir, { recursive: true, force: true });
    const r = await new H3StyleModelBuilder(() => {}).buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-custom-both', loraPath: lora, target: 'both' });
    expect(r.ok).toBe(true);
    for (const sub of ['FL2VA', 'Ref2VA']) {
      expect(readFileSync(join(outDir, sub, 'lora.txt'), 'utf8')).toContain(`${lora}:1.000`);
    }
  });

  it('已有目录拒绝覆盖；非法 LoRA 不创建产物', async () => {
    makeBaseModel();
    const lora = join(H3_ROOT, 'custom-valid.safetensors');
    writeFakeSafetensors(lora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-existing');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'keep.txt'), 'do-not-delete');
    const b = new H3StyleModelBuilder(() => {});
    const refused = await b.buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-existing', loraPath: lora, target: 'FL2VA' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('未覆盖');
    expect(readFileSync(join(outDir, 'keep.txt'), 'utf8')).toBe('do-not-delete');

    const badOut = join(H3_ROOT, 'MiniMax-H3-invalid-lora');
    rmSync(badOut, { recursive: true, force: true });
    const badLora = join(H3_ROOT, 'bad.safetensors');
    writeFileSync(badLora, '<html>403</html>');
    const invalid = await b.buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-invalid-lora', loraPath: badLora, target: 'FL2VA' });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain('不是合法 safetensors');
    expect(existsSync(badOut)).toBe(false);
  });

  it('输出路径只由名称派生,拒绝目录穿越名称', async () => {
    makeBaseModel();
    const lora = join(H3_ROOT, 'custom-safe.safetensors');
    writeFakeSafetensors(lora);
    const r = await new H3StyleModelBuilder(() => {}).buildLocal({ packId: 'local-lora-install', name: '../escape', loraPath: lora, target: 'FL2VA' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('名称不能包含路径分隔符');
    expect(existsSync(join(tmpRoot, 'escape'))).toBe(false);
  });

  it('清单路径含换行会失败并清理半成品，随后可用同名重试', async () => {
    makeBaseModel();
    const badLora = join(H3_ROOT, 'custom-\nretry.safetensors');
    writeFakeSafetensors(badLora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-retry');
    rmSync(outDir, { recursive: true, force: true });
    const b = new H3StyleModelBuilder(() => {});
    const failed = await b.buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-retry', loraPath: badLora, target: 'FL2VA' });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('lora.txt');
    expect(failed.error).toContain('同名重试');
    expect(existsSync(outDir)).toBe(false);

    const goodLora = join(H3_ROOT, 'custom-retry.safetensors');
    writeFakeSafetensors(goodLora);
    const retried = await b.buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-retry', loraPath: goodLora, target: 'FL2VA' });
    expect(retried).toEqual({ ok: true, outDir });
    expect(existsSync(join(outDir, 'FL2VA', 'lora.txt'))).toBe(true);
  });

  it('同一分区重复 LoRA 在删除旧产物之前拒绝', () => {
    makeBaseModel();
    const lora = join(H3_ROOT, 'custom-duplicate.safetensors');
    writeFakeSafetensors(lora);
    const outComponent = join(H3_ROOT, 'duplicate-output', 'FL2VA');
    mkdirSync(join(outComponent, 'transformer'), { recursive: true });
    writeFileSync(join(outComponent, 'transformer', 'keep'), 'keep');
    expect(() => linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot: join(H3_ROOT, 'duplicate-output'),
      outComponent,
      baseComponent: join(BASE, 'FL2VA'),
      loraPaths: [lora, lora],
    })).toThrow(/重复登记/);
    expect(readFileSync(join(outComponent, 'transformer', 'keep'), 'utf8')).toBe('keep');
  });

  it('输出与底模 transformer 同路径时同步拒绝，绝不递归删除底模', () => {
    makeBaseModel();
    const baseComponent = join(BASE, 'FL2VA');
    const lora = join(H3_ROOT, 'custom-same-path.safetensors');
    writeFakeSafetensors(lora);
    expect(() => linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot: BASE,
      outComponent: baseComponent,
      baseComponent,
      loraPaths: [lora],
    })).toThrow(/底模路径不得相同或互相包含|输出 transformer 与底模/);
    expect(readFileSync(join(baseComponent, 'transformer', 'shard-1.safetensors'), 'utf8')).toBe('base-FL2VA-1');
  });

  it('产物根软链到底模时在写盘前拒绝，底模权重不动', () => {
    makeBaseModel();
    const outputRoot = join(H3_ROOT, 'aliased-output-root');
    rmSync(outputRoot, { recursive: true, force: true });
    symlinkSync(BASE, outputRoot, 'dir');
    const lora = join(H3_ROOT, 'custom-alias-root.safetensors');
    writeFakeSafetensors(lora);
    expect(() => linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot,
      outComponent: join(outputRoot, 'FL2VA'),
      baseComponent: join(BASE, 'FL2VA'),
      loraPaths: [lora],
    })).toThrow(/产物根不得是软链/);
    expect(readFileSync(join(BASE, 'FL2VA', 'transformer', 'shard-1.safetensors'), 'utf8')).toBe('base-FL2VA-1');
  });

  it('分区目录软链到底模时同样拒绝，不靠 resolve 字面路径判断', () => {
    makeBaseModel();
    const outputRoot = join(H3_ROOT, 'aliased-component-root');
    rmSync(outputRoot, { recursive: true, force: true });
    mkdirSync(outputRoot, { recursive: true });
    symlinkSync(join(BASE, 'FL2VA'), join(outputRoot, 'FL2VA'), 'dir');
    const lora = join(H3_ROOT, 'custom-alias-component.safetensors');
    writeFakeSafetensors(lora);
    expect(() => linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot,
      outComponent: join(outputRoot, 'FL2VA'),
      baseComponent: join(BASE, 'FL2VA'),
      loraPaths: [lora],
    })).toThrow(/分区目录不得是软链/);
    expect(readFileSync(join(BASE, 'FL2VA', 'transformer', 'shard-1.safetensors'), 'utf8')).toBe('base-FL2VA-1');
  });

  it('第二分区失败时回滚第一分区，旧 transformer 与旧清单都恢复', () => {
    makeBaseModel();
    const outputRoot = join(H3_ROOT, 'rollback-output');
    rmSync(outputRoot, { recursive: true, force: true });
    mkdirSync(join(outputRoot, 'FL2VA', 'transformer'), { recursive: true });
    writeFileSync(join(outputRoot, 'FL2VA', 'transformer', 'old-weights'), 'old-baked');
    writeFileSync(join(outputRoot, 'FL2VA', 'lora.txt'), 'old-manifest\n');
    const lora = join(H3_ROOT, 'custom-transaction.safetensors');
    writeFakeSafetensors(lora);
    const first = linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot,
      outComponent: join(outputRoot, 'FL2VA'),
      baseComponent: join(BASE, 'FL2VA'),
      loraPaths: [lora],
    });
    expect(lstatSync(join(outputRoot, 'FL2VA', 'transformer')).isSymbolicLink()).toBe(true);
    expect(() => linkTransformerAndManifest({
      deploymentRoot: H3_ROOT,
      outputRoot,
      outComponent: join(outputRoot, 'Ref2VA'),
      baseComponent: join(BASE, 'Ref2VA'),
      loraPaths: [join(H3_ROOT, 'missing-second.safetensors')],
    })).toThrow(/LoRA 文件不存在/);
    expect(rollbackRuntimeLoraLinks([first])).toEqual([]);
    expect(lstatSync(join(outputRoot, 'FL2VA', 'transformer')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(outputRoot, 'FL2VA', 'transformer', 'old-weights'), 'utf8')).toBe('old-baked');
    expect(readFileSync(join(outputRoot, 'FL2VA', 'lora.txt'), 'utf8')).toBe('old-manifest\n');
  });

  it('所有分区 verify 后 commit 才删除旧备份', () => {
    makeBaseModel();
    const outputRoot = join(H3_ROOT, 'commit-output');
    rmSync(outputRoot, { recursive: true, force: true });
    const lora = join(H3_ROOT, 'custom-commit.safetensors');
    writeFakeSafetensors(lora);
    const transactions = (['FL2VA', 'Ref2VA'] as const).map((sub) => {
      mkdirSync(join(outputRoot, sub, 'transformer'), { recursive: true });
      writeFileSync(join(outputRoot, sub, 'transformer', 'old'), `old-${sub}`);
      return linkTransformerAndManifest({
        deploymentRoot: H3_ROOT,
        outputRoot,
        outComponent: join(outputRoot, sub),
        baseComponent: join(BASE, sub),
        loraPaths: [lora],
      });
    });
    expect(commitRuntimeLoraLinks(transactions)).toEqual([]);
    for (const sub of ['FL2VA', 'Ref2VA']) {
      expect(lstatSync(join(outputRoot, sub, 'transformer')).isSymbolicLink()).toBe(true);
      expect(existsSync(join(outputRoot, sub, 'transformer', 'old'))).toBe(false);
      expect(readFileSync(join(outputRoot, sub, 'lora.txt'), 'utf8')).toContain(`${lora}:1.000`);
    }
  });

  it('底模 transformer 含烘培标记时拒绝叠加清单，且不删除底模', async () => {
    makeBaseModel();
    const marker = join(BASE, 'FL2VA', 'transformer', '.lora_manifest.json');
    writeFileSync(marker, '{}');
    const lora = join(H3_ROOT, 'custom-double.safetensors');
    writeFakeSafetensors(lora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-double');
    rmSync(outDir, { recursive: true, force: true });
    const r = await new H3StyleModelBuilder(() => {}).buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-double', loraPath: lora, target: 'FL2VA' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('烘培');
    expect(readFileSync(marker, 'utf8')).toBe('{}');
    rmSync(marker, { force: true });
  });

  it('Image：复制根级 vae，软链根级 transformer 并写根级 lora.txt', async () => {
    writeFakeH3();
    const imageBase = join(H3_ROOT, 'Configured-H3-Image-Base');
    mkdirSync(join(imageBase, 'transformer'), { recursive: true });
    mkdirSync(join(imageBase, 'vae'), { recursive: true });
    writeFileSync(join(imageBase, 'transformer', 'image-shard.safetensors'), 'base-image');
    writeFileSync(join(imageBase, 'vae', 'config.json'), '{"model":"image-vae"}');
    const lora = join(H3_ROOT, 'custom-image.safetensors');
    writeFakeSafetensors(lora);
    const outDir = join(H3_ROOT, 'MiniMax-H3-Image-custom');
    rmSync(outDir, { recursive: true, force: true });
    const events: string[] = [];
    const b = new H3StyleModelBuilder((ev) => events.push(ev.stage), () => imageBase);
    const r = await b.buildLocal({ packId: 'local-lora-install', name: 'MiniMax-H3-Image-custom', loraPath: lora, target: 'Image' });
    expect(r).toEqual({ ok: true, outDir });
    expect(readFileSync(join(outDir, 'vae', 'config.json'), 'utf8')).toBe('{"model":"image-vae"}');
    expect(lstatSync(join(outDir, 'transformer')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outDir, 'lora.txt'), 'utf8')).toContain(`${lora}:1.000`);
    expect(readFileSync(join(outDir, 'transformer', 'image-shard.safetensors'), 'utf8')).toBe('base-image');
    expect(existsSync(join(outDir, 'FL2VA'))).toBe(false);
    expect(existsSync(join(outDir, 'Image'))).toBe(false);
    expect(events).toContain('link');
    expect(events).not.toContain('merge-Image');
  });
});
