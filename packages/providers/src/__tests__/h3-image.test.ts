/**
 * H3ImageProvider — 命令接线、轻量探测、dry-run 与失败收口。
 * child_process 全部打桩:本文件不执行真实 h3,也不加载图像权重。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RenderRequest } from '@bigbotart/shared';

const h = vi.hoisted(() => {
  type Child = {
    pid: number;
    exitCode: number | null;
    signalCode: string | null;
    killed: boolean;
    kill: (sig?: string) => boolean;
    on: (ev: string, cb: (...args: unknown[]) => void) => Child;
    emit: (ev: string, ...args: unknown[]) => void;
    stdout: { on: (ev: string, cb: (buf: Buffer) => void) => Child };
    stderr: { on: (ev: string, cb: (buf: Buffer) => void) => Child };
    pushStdout: (text: string) => void;
    pushStderr: (text: string) => void;
  };
  const spawns: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
  const state = {
    spawns,
    last: null as Child | null,
    helpStdout: '',
    helpStderr: '',
    helpCode: 0,
  };
  function makeChild(): Child {
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    const stdoutListeners: Array<(buf: Buffer) => void> = [];
    const stderrListeners: Array<(buf: Buffer) => void> = [];
    const child = {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as string | null,
      killed: false,
      kill(sig?: string) {
        child.killed = true;
        child.signalCode = sig ?? 'SIGTERM';
        return true;
      },
      on(ev: string, cb: (...args: unknown[]) => void) {
        (listeners[ev] ??= []).push(cb);
        return child;
      },
      emit(ev: string, ...args: unknown[]) {
        for (const cb of listeners[ev] ?? []) cb(...args);
      },
      stdout: {
        on(ev: string, cb: (buf: Buffer) => void) {
          if (ev === 'data') stdoutListeners.push(cb);
          return child;
        },
      },
      stderr: {
        on(ev: string, cb: (buf: Buffer) => void) {
          if (ev === 'data') stderrListeners.push(cb);
          return child;
        },
      },
      pushStdout(text: string) {
        for (const cb of stdoutListeners) cb(Buffer.from(text));
      },
      pushStderr(text: string) {
        for (const cb of stderrListeners) cb(Buffer.from(text));
      },
    };
    return child;
  }
  return { ...state, makeChild };
});

vi.mock('node:child_process', () => {
  const spawn = (cmd: string, args: string[] = [], opts: { cwd?: string } = {}) => {
    h.spawns.push({ cmd, args: [...args], cwd: opts.cwd });
    const child = h.makeChild();
    h.last = child;
    if (args.includes('--help')) {
      queueMicrotask(() => {
        if (h.helpStdout) child.pushStdout(h.helpStdout);
        if (h.helpStderr) child.pushStderr(h.helpStderr);
        child.exitCode = h.helpCode;
        child.emit('close', h.helpCode);
      });
    }
    return child;
  };
  return { spawn };
});

const { H3ImageProvider, H3_IMAGE_DEFAULTS } = await import('../h3-image.js');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function assetRef(role: string, localPath: string) {
  return {
    asset: { id: localPath, kind: 'image' as const, name: localPath, localPath, tags: [], createdAt: '' },
    role,
    localPath,
  };
}

function req(params: Record<string, unknown> = {}, extra: Partial<RenderRequest> = {}): RenderRequest {
  return {
    nodeId: 'img-1',
    slot: 'image',
    params: { prompt: '窗边的猫', ...params },
    ...extra,
  } as RenderRequest;
}

let root = '';

beforeEach(() => {
  h.spawns.length = 0;
  h.last = null;
  h.helpStdout = 'h3-metal 0.1.0-dev\nusage: h3 --image -d DIR --image-size WxH\n';
  h.helpStderr = '';
  h.helpCode = 0;
  root = mkdtempSync(join(tmpdir(), 'h3-image-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeReadyModel(dir: string) {
  mkdirSync(join(dir, 'transformer'), { recursive: true });
  mkdirSync(join(dir, 'vae'), { recursive: true });
  writeFileSync(join(dir, 'transformer', 'config.json'), '{"model":"h3-image"}');
  writeFileSync(join(dir, 'vae', 'config.json'), '{"model":"vae"}');
  writeFileSync(join(dir, 'transformer', 'diffusion.safetensors'), 'weights');
}

function writeReadyEncoder(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{"model":"text"}');
  writeFileSync(join(dir, 'encoder.safetensors'), 'weights');
}

function provider(opts: ConstructorParameters<typeof H3ImageProvider>[0] = {}) {
  return new H3ImageProvider({
    binaryPath: join(root, 'h3'),
    modelDir: join(root, 'image-model'),
    textEncoderDir: join(root, 'text-encoder'),
    outputDir: join(root, 'out'),
    dryRun: false,
    ...opts,
  });
}

function imageSpawn() {
  return h.spawns.find((call) => call.args[0] === '--image');
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

describe('身份与能力', () => {
  it('id / name / 能力声明对齐图像模式', async () => {
    const p = provider({ dryRun: true });
    expect(p.id).toBe('h3image');
    expect(p.name).toBe('h3.c (MiniMax-H3-Image)');
    const caps = await p.capabilities();
    expect(caps.provider).toBe('h3image');
    expect(caps.domains).toEqual(['image-gen', 'image-edit']);
    expect(caps.editModes).toEqual(['instruction']);
    expect(caps.models).toContain('MiniMax/MiniMax-H3-Image');
    expect(caps.notes?.join('\n')).toMatch(/固定 6 步/);
    expect(caps.notes?.join('\n')).toMatch(/16 张/);
    expect(caps.notes?.join('\n')).toMatch(/SSD/);
    expect(caps.notes?.join('\n')).toMatch(/H3_LORA_CACHE/);
    expect(caps.notes?.join('\n')).toMatch(/image-resident/);
  });

  it('默认目录常量可被环境变量覆盖的字段存在', () => {
    expect(H3_IMAGE_DEFAULTS.binaryPath).toBe('/Users/jiangzhenguo/ai/h3/h3.c/h3');
    expect(H3_IMAGE_DEFAULTS.modelDir).toBe(
      process.env.BIGBOTART_H3_IMAGE_MODEL?.trim() || '/Users/jiangzhenguo/ai/h3/MiniMax-H3-Image',
    );
    expect(H3_IMAGE_DEFAULTS.textEncoderDir).toBe(
      process.env.BIGBOTART_H3_IMAGE_TEXT_ENCODER?.trim() ||
        '/Users/jiangzhenguo/ai/h3/MiniMax-H3/FL2VA/text_encoder',
    );
    const outputOverride = process.env.BIGBOTART_H3_OUTPUTS?.trim();
    const outputFallback = join(
      process.env.BIGBOTART_HOME?.trim() || join(homedir(), '.bigbotart'),
      'outputs',
      'images',
    );
    expect(H3_IMAGE_DEFAULTS.outputDir).toBe(outputOverride || outputFallback);
  });
});

describe('check 轻量探测', () => {
  it('二进制 --help 含 --image,且模型与文本编码器文件齐全时 ready', async () => {
    const bin = join(root, 'h3');
    writeFileSync(bin, '');
    const model = join(root, 'image-model');
    const encoder = join(root, 'text-encoder');
    writeReadyModel(model);
    writeReadyEncoder(encoder);
    const st = await provider({ binaryPath: bin, modelDir: model, textEncoderDir: encoder }).check();
    expect(st.installed).toBe(true);
    expect(st.ready).toBe(true);
    expect(st.version).toBe('h3-metal 0.1.0-dev');
    expect(st.error).toBeUndefined();
    const help = h.spawns.filter((call) => call.args.includes('--help'));
    expect(help).toHaveLength(1);
    expect(help[0]?.args).toEqual(['--help']);
    expect(help[0]?.cwd).toBe(dirname(bin));
    expect(h.spawns.some((call) => call.args.includes('--info'))).toBe(false);
    expect(h.spawns.some((call) => call.args.includes('--image') && call.args.includes('-p'))).toBe(false);
  });

  it('help 只写在 stderr 时也能认出 --image', async () => {
    const bin = join(root, 'h3');
    writeFileSync(bin, '');
    writeReadyModel(join(root, 'image-model'));
    writeReadyEncoder(join(root, 'text-encoder'));
    h.helpStdout = '';
    h.helpStderr = 'h3-metal 0.1.0-dev\n  --image   generate a still\n';
    const st = await provider().check();
    expect(st.ready).toBe(true);
    expect(st.version).toBe('h3-metal 0.1.0-dev');
  });

  it('只有 --image-size、没有独立 --image 时不判就绪', async () => {
    const bin = join(root, 'h3');
    writeFileSync(bin, '');
    writeReadyModel(join(root, 'image-model'));
    writeReadyEncoder(join(root, 'text-encoder'));
    h.helpStdout = 'usage: h3 --image-size WxH --image-resident\n';
    const st = await provider().check();
    expect(st.ready).toBe(false);
    expect(st.error).toMatch(/--image/);
    expect(st.error).toMatch(/不要用 h3 --image --info/);
  });

  it('二进制缺失、VAE 缺失、文本编码器缺权重时给出中文可操作错误', async () => {
    const model = join(root, 'image-model');
    writeReadyModel(model);
    rmSync(join(model, 'vae', 'config.json'));
    const encoder = join(root, 'text-encoder');
    writeReadyEncoder(encoder);
    rmSync(join(encoder, 'encoder.safetensors'));
    writeFileSync(join(encoder, 'encoder.safetensors.index.json'), '{"weight_map":{}}');
    const st = await provider({
      binaryPath: join(root, 'no-such-h3'),
      modelDir: model,
      textEncoderDir: encoder,
    }).check();
    expect(st.installed).toBe(false);
    expect(st.ready).toBe(false);
    expect(st.error).toMatch(/未找到 h3 二进制/);
    expect(st.error).toMatch(/vae\/config\.json/);
    expect(st.error).toMatch(/safetensors/);
    expect(h.spawns).toHaveLength(0);
  });

  it('transformer 只有空 safetensors 或缺少 config 时不就绪', async () => {
    const bin = join(root, 'h3');
    writeFileSync(bin, '');
    const model = join(root, 'image-model');
    writeReadyModel(model);
    writeFileSync(join(model, 'transformer', 'diffusion.safetensors'), '');
    writeReadyEncoder(join(root, 'text-encoder'));
    const empty = await provider({ binaryPath: bin, modelDir: model }).check();
    expect(empty.ready).toBe(false);
    expect(empty.error).toMatch(/safetensors/);

    rmSync(join(model, 'transformer', 'config.json'));
    writeFileSync(join(model, 'transformer', 'diffusion.safetensors'), 'weights');
    const missingCfg = await provider({ binaryPath: bin, modelDir: model }).check();
    expect(missingCfg.error).toMatch(/transformer\/config\.json/);
  });
});

describe('submit 命令接线', () => {
  it('文生图默认 2048、seed 42,不带无效旗标,cwd 为二进制目录', async () => {
    const bin = join(root, 'bin', 'h3');
    mkdirSync(dirname(bin), { recursive: true });
    const p = provider({ binaryPath: bin });
    await p.submit(req({ steps: 30, guidance: 5, negativePrompt: 'blur', frames: 8 }));
    const call = imageSpawn();
    expect(call).toBeTruthy();
    expect(call?.cmd).toBe(bin);
    expect(call?.cwd).toBe(dirname(bin));
    const args = call!.args;
    expect(flag(args, '--image-size')).toBe('2048x2048');
    expect(flag(args, '--seed')).toBe('42');
    expect(flag(args, '-p')).toBe('窗边的猫');
    expect(flag(args, '-o')).toMatch(/\.png$/);
    expect(args).not.toContain('--image-resident');
    for (const name of ['--steps', '--guidance', '--negative-prompt', '--frames', '--width', '--height', '--ssd-streaming']) {
      expect(args).not.toContain(name);
    }
  });

  it('inputPath 在前,ref-image 按顺序追加;16 张通过', async () => {
    const refs = Array.from({ length: 15 }, (_, i) => assetRef('ref-image', `/ref/${i}.png`));
    await provider().submit(
      req(
        { kind: 'instruction', inputPath: '/in.png', width: 1024, height: 1536, seed: 7 },
        { references: [assetRef('ref-audio', '/skip.wav'), ...refs] },
      ),
    );
    const args = imageSpawn()!.args;
    const got = args.filter((_, i) => args[i - 1] === '--ref-image');
    expect(got).toEqual(['/in.png', ...refs.map((r) => r.localPath)]);
    expect(got).toHaveLength(16);
    expect(flag(args, '--image-size')).toBe('1024x1536');
    expect(flag(args, '--seed')).toBe('7');
  });

  it('seeds 只有一个时用它;configure 后的模型目录、编码器和 resident 立即生效', async () => {
    const p = provider();
    p.configure({
      modelDir: '/live/image',
      textEncoderDir: '/live/text',
      resident: true,
      outputDir: join(root, 'live-out'),
    });
    await p.submit(req({ seeds: [11], seed: 3 }));
    const args = imageSpawn()!.args;
    expect(args.slice(0, 2)).toEqual(['--image', '--image-resident']);
    expect(flag(args, '-d')).toBe('/live/image');
    expect(flag(args, '--text-encoder-dir')).toBe('/live/text');
    expect(flag(args, '--seed')).toBe('11');
    expect(flag(args, '-o')).toContain(join(root, 'live-out'));
  });

  it('节点 LoRA 的 modelDir 只覆盖本次 -d,不带 --lora 且仍不传 steps', async () => {
    const p = provider();
    await p.submit(req({ modelDir: '/models/MiniMax-H3-Image-character-lora', steps: 30 }));
    const args = imageSpawn()!.args;
    expect(flag(args, '-d')).toBe('/models/MiniMax-H3-Image-character-lora');
    expect(flag(args, '--text-encoder-dir')).toBe(join(root, 'text-encoder'));
    expect(args).not.toContain('--lora');
    expect(args).not.toContain('--steps');

    h.spawns.length = 0;
    await p.submit(req());
    expect(flag(imageSpawn()!.args, '-d')).toBe(join(root, 'image-model'));
  });

  it('非图片槽、不支持的 mode、17 张、缺路径、多 seed、空 prompt、非法尺寸都拒绝且不 spawn', async () => {
    const p = provider();
    await expect(p.submit(req({}, { slot: 'video' }))).rejects.toThrow(/仅支持图片任务/);
    for (const kind of ['img2img', 'inpaint', 'outpaint', 'upscale']) {
      await expect(p.submit(req({ kind }))).rejects.toThrow(new RegExp(kind));
    }
    await expect(p.submit(req({ mode: 'inpaint' }))).rejects.toThrow(/inpaint/);
    const seventeen = Array.from({ length: 17 }, (_, i) => assetRef('ref-image', `/ref/${i}.png`));
    await expect(p.submit(req({}, { references: seventeen }))).rejects.toThrow(/17/);
    await expect(
      p.submit(req({}, { references: [{ ...assetRef('ref-image', '/x.png'), localPath: '' }] })),
    ).rejects.toThrow(/路径缺失/);
    await expect(p.submit(req({ seeds: [1, 2] }))).rejects.toThrow(/一个 seed/);
    await expect(p.submit(req({ prompt: '  ' }))).rejects.toThrow(/prompt 不能为空/);
    await expect(p.submit(req({ width: 2049, height: 2048 }))).rejects.toThrow(/32 的倍数/);
    await expect(p.submit(req({ width: 4128, height: 2048 }))).rejects.toThrow(/4096/);
    await expect(p.submit(req({ kind: 'instruction' }))).rejects.toThrow(/至少需要一张参考图/);
    expect(imageSpawn()).toBeUndefined();
  });
});

describe('dry-run 与进程收口', () => {
  it('dry-run 不 spawn,写出合法 PNG,status 标明 dry-run', async () => {
    const p = provider({ dryRun: true });
    const handle = await p.submit(req());
    expect(h.spawns).toHaveLength(0);
    const st = await p.status(handle);
    expect(st.status).toBe('SUCCEEDED');
    expect(st.stage).toMatch(/dry-run/);
    expect(st.resultPath).toBeTruthy();
    const buf = readFileSync(st.resultPath!);
    expect(buf.subarray(0, 8)).toEqual(PNG_SIG);
    expect(buf.length).toBeGreaterThan(8);
  });

  it('exit 0 但产物缺失或为空时 FAILED,有非空文件才成功', async () => {
    const p = provider();
    const missing = await p.submit(req({ seed: 1 }));
    const missingOut = flag(imageSpawn()!.args, '-o')!;
    h.last!.exitCode = 0;
    h.last!.emit('close', 0);
    const missingSt = await p.status(missing);
    expect(missingSt.status).toBe('FAILED');
    expect(missingSt.error).toMatch(/不存在或为空/);
    expect(missingSt.resultPath).toBeUndefined();

    h.spawns.length = 0;
    const empty = await p.submit(req({ seed: 2 }));
    const emptyOut = flag(imageSpawn()!.args, '-o')!;
    mkdirSync(dirname(emptyOut), { recursive: true });
    writeFileSync(emptyOut, Buffer.alloc(0));
    h.last!.exitCode = 0;
    const emptySt = await p.status(empty);
    expect(emptySt.status).toBe('FAILED');

    h.spawns.length = 0;
    const ok = await p.submit(req({ seed: 3 }));
    const okOut = flag(imageSpawn()!.args, '-o')!;
    mkdirSync(dirname(okOut), { recursive: true });
    writeFileSync(okOut, Buffer.concat([PNG_SIG, Buffer.from('png')]));
    h.last!.exitCode = 0;
    const okSt = await p.status(ok);
    expect(okSt.status).toBe('SUCCEEDED');
    expect(okSt.resultPath).toBe(okOut);
    expect(okSt.stage).toBe('done');
    expect(missingOut).not.toBe(emptyOut);
  });

  it('非 0 退出保留 stderr 尾部;运行中能读到 h3 进度行', async () => {
    const p = provider();
    const failed = await p.submit(req());
    h.last!.pushStderr('Error: weight shard missing\n');
    h.last!.exitCode = 2;
    h.last!.emit('close', 2);
    const failedSt = await p.status(failed);
    expect(failedSt.status).toBe('FAILED');
    expect(failedSt.error).toMatch(/exit 2/);
    expect(failedSt.error).toMatch(/weight shard missing/);

    const running = await p.submit(req({ seed: 4 }));
    h.last!.pushStderr('image denoise                    3/6\n');
    const runningSt = await p.status(running);
    expect(runningSt.status).toBe('RUNNING');
    expect(runningSt.stage).toMatch(/denoise 3\/6/);
    expect(runningSt.progress).toBeGreaterThan(0);
  });

  it('spawn error 与 cancel 都进入 FAILED,cancel 发送 SIGTERM', async () => {
    const p = provider();
    const spawned = await p.submit(req());
    const err = Object.assign(new Error('spawn /fake/h3 ENOENT'), { code: 'ENOENT' });
    h.last!.emit('error', err);
    const spawnSt = await p.status(spawned);
    expect(spawnSt.status).toBe('FAILED');
    expect(spawnSt.error).toMatch(/找不到可执行文件/);

    const live = await p.submit(req({ seed: 5 }));
    const child = h.last!;
    await p.cancel(live);
    expect(child.killed).toBe(true);
    expect(child.signalCode).toBe('SIGTERM');
    const cancelled = await p.status(live);
    expect(cancelled.status).toBe('FAILED');
    expect(cancelled.error).toMatch(/已取消/);
  });

  it('真实 image 阶段:VAE decode 接近完成时进度必须 >90%,不能沿用视频权重停在低位', async () => {
    const p = provider();
    const handle = await p.submit(req({ width: 1376, height: 2048 }));
    h.last!.pushStderr(
      'image tokenizer 1/1\n' +
      'image text encoder 50/50\n' +
      'precompute image AdaLN 50/50\n' +
      'load image transformer core 50/50\n' +
      'image DiT ready 1/1\n' +
      'image denoise 6/6\n' +
      'image VAE decode 1847/1848\n',
    );
    const st = await p.status(handle);
    expect(st.status).toBe('RUNNING');
    expect(st.stage).toContain('image VAE decode 1847/1848');
    expect(st.progress).toBeGreaterThan(0.9);
    expect(st.progress).toBeLessThanOrEqual(0.99);
  });
});
