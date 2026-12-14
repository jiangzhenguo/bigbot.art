/**
 * MiniMax-H3 运行时 LoRA 的共享判定。
 *
 * h3.c ≥ 2026-12 在加载权重时读取 `--lora` / `H3_LORA` / 分区 `lora.txt`。
 * BigBotArt 使用分区清单：视频 FL2VA 与 Ref2VA 可挂不同 LoRA，图片清单在模型根目录。
 * 本模块只读目录与 help 文本，不触发推理；命令构造、队列和主进程共用同一套判定。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { H3TransformerTarget } from '@bigbotart/shared';

const MANIFEST_NAMES = ['lora.txt', 'loras.txt'] as const;
const RUNTIME_LORA_HELP_RE = /--lora\s+PATH\[:STRENGTH\]/;

/** `--help` 是否声明运行时 LoRA。stdout/stderr 可合并后传入。 */
export function h3HelpSupportsRuntimeLora(help: string): boolean {
  return RUNTIME_LORA_HELP_RE.test(help);
}

/** 轻量能力探测：只执行 `h3 --help`，不加载模型。 */
export function probeH3RuntimeLora(bin: string): { supported: boolean; error?: string } {
  if (!existsSync(bin)) return { supported: false, error: `找不到 h3 二进制:${bin}` };
  const r = spawnSync(bin, ['--help'], { encoding: 'utf8', timeout: 10_000 });
  if (r.error) return { supported: false, error: `执行 h3 --help 失败:${r.error.message}` };
  // 本机 h3 把 help 写到 stderr，不能只查 stdout。
  const help = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  if (!h3HelpSupportsRuntimeLora(help)) {
    return { supported: false, error: '当前 h3 二进制的 --help 未声明 --lora PATH[:STRENGTH]，请重编 h3.c' };
  }
  return { supported: true };
}

export function h3RuntimeLoraComponentDir(modelDir: string, target: H3TransformerTarget): string {
  return target === 'Image' ? modelDir : join(modelDir, target);
}

/** 当前组件实际存在的清单路径；优先使用文档推荐的 lora.txt。 */
export function findH3RuntimeLoraManifest(modelDir: string, target: H3TransformerTarget): string | undefined {
  const component = h3RuntimeLoraComponentDir(modelDir, target);
  const name = MANIFEST_NAMES.find((candidate) => existsSync(join(component, candidate)));
  return name ? join(component, name) : undefined;
}

export function h3RuntimeLoraManifestPaths(modelDir: string, targets: readonly H3TransformerTarget[]): string[] {
  if (!modelDir.trim()) return [];
  return targets.map((target) => findH3RuntimeLoraManifest(modelDir, target)).filter((p): p is string => !!p);
}

export function h3UsesRuntimeLora(modelDir: string, targets: readonly H3TransformerTarget[]): boolean {
  return h3RuntimeLoraManifestPaths(modelDir, targets).length > 0;
}

/**
 * 清单与离线烘培权重同目录会把 delta 再融一次。
 * `.lora_manifest.json` 是 merge_lora_h3.py 留在 transformer 内的烘培标记。
 */
export function h3RuntimeLoraDoubleBakeTargets(modelDir: string, targets: readonly H3TransformerTarget[]): H3TransformerTarget[] {
  return targets.filter((target) => {
    if (!findH3RuntimeLoraManifest(modelDir, target)) return false;
    const component = h3RuntimeLoraComponentDir(modelDir, target);
    return existsSync(join(component, 'transformer', '.lora_manifest.json'));
  });
}

export function h3RuntimeLoraDoubleBakeError(modelDir: string, targets: readonly H3TransformerTarget[]): string | null {
  const conflicts = h3RuntimeLoraDoubleBakeTargets(modelDir, targets);
  if (conflicts.length === 0) return null;
  return `运行时 LoRA 清单不能叠在已烘培的 transformer 上(${conflicts.join(' + ')} 含 .lora_manifest.json)，否则 LoRA 会融合两次。请改回底模 transformer 软链，或移除分区清单；模型目录:${modelDir}`;
}
