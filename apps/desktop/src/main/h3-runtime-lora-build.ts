/**
 * 运行时 LoRA 清单包的事务化文件系统操作。
 *
 * 安全不变量：
 *  - 产物根只能是 h3 部署根的直接子目录，分区只能是 FL2VA/Ref2VA 或图片根；
 *  - 已存在的产物根/分区不得是软链，避免 rename/rm 沿祖先软链碰到底模；
 *  - 旧 transformer/清单先 rename 为备份，所有分区 verify 后才清理；失败统一回滚。
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export interface RuntimeLoraLinkOptions {
  /** h3 部署根（BIGBOTART_H3_ROOT 的同一值）。 */
  deploymentRoot: string;
  /** 专用产物根，必须是 deploymentRoot 的直接子目录。 */
  outputRoot: string;
  /** <outputRoot>/FL2VA、Ref2VA，或图片模式的 outputRoot。 */
  outComponent: string;
  baseComponent: string;
  loraPaths: string[];
  strengths?: number[];
}

export interface RuntimeLoraLinkTransaction {
  manifestPath: string;
  verify: () => void;
  /** 删除旧产物备份；返回清理警告，不影响新包有效性。 */
  commit: () => string[];
  /** 恢复旧 transformer/清单；返回无法恢复的错误。 */
  rollback: () => string[];
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

function overlap(a: string, b: string): boolean {
  return inside(a, b) || inside(b, a);
}

function lexicalExisting(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function removeNewFileOrLink(path: string): void {
  const st = lexicalExisting(path);
  if (!st) return;
  // 这里只删除本事务刚创建的文件/软链；遇到真实目录宁可报错也不递归。
  unlinkSync(path);
}

function removeBackup(path: string): void {
  const st = lexicalExisting(path);
  if (!st) return;
  rmSync(path, { recursive: st.isDirectory() && !st.isSymbolicLink(), force: true });
}

function validateLayout(opts: RuntimeLoraLinkOptions): {
  outputRootReal: string;
  outComponentReal: string;
  baseTransformerReal: string;
  baseTransformer: string;
  outComponent: string;
  outputRoot: string;
} {
  const deploymentRoot = resolve(opts.deploymentRoot);
  const outputRoot = resolve(opts.outputRoot);
  const outComponent = resolve(opts.outComponent);
  if (dirname(outputRoot) !== deploymentRoot || basename(outputRoot) === '.' || basename(outputRoot) === '..') {
    throw new Error(`产物根必须是 h3 部署根的直接子目录:${outputRoot}`);
  }
  const isImageRoot = outComponent === outputRoot;
  const isVideoComponent = dirname(outComponent) === outputRoot && ['FL2VA', 'Ref2VA'].includes(basename(outComponent));
  if (!isImageRoot && !isVideoComponent) throw new Error(`非法 LoRA 分区输出目录:${outComponent}`);

  const deploymentReal = realpathSync(deploymentRoot);
  const outputRootStat = lexicalExisting(outputRoot);
  if (outputRootStat?.isSymbolicLink()) {
    throw new Error(`产物根不得是软链(可能沿祖先链接碰到底模):${outputRoot}`);
  }
  const outputRootReal = outputRootStat ? realpathSync(outputRoot) : join(deploymentReal, basename(outputRoot));
  if (dirname(outputRootReal) !== deploymentReal) {
    throw new Error(`产物真实路径越出 h3 部署根:${outputRootReal}`);
  }

  const componentStat = lexicalExisting(outComponent);
  if (componentStat?.isSymbolicLink()) {
    throw new Error(`LoRA 分区目录不得是软链(可能指向底模):${outComponent}`);
  }
  const outComponentReal = componentStat
    ? realpathSync(outComponent)
    : join(outputRootReal, relative(outputRoot, outComponent));
  if (!(outComponentReal === outputRootReal || dirname(outComponentReal) === outputRootReal)) {
    throw new Error(`分区真实路径越出专用产物根:${outComponentReal}`);
  }

  const baseTransformer = resolve(opts.baseComponent, 'transformer');
  if (!existsSync(baseTransformer)) throw new Error(`底模 transformer 不存在:${baseTransformer}`);
  const baseTransformerReal = realpathSync(baseTransformer);
  if (existsSync(join(baseTransformerReal, '.lora_manifest.json'))) {
    throw new Error(`底模 transformer 已含离线烘培标记，不能再叠加运行时清单:${baseTransformerReal}`);
  }
  if (overlap(outputRootReal, baseTransformerReal)) {
    throw new Error(`产物根与底模路径不得相同或互相包含:${outputRootReal} ↔ ${baseTransformerReal}`);
  }
  const linkReal = join(outComponentReal, 'transformer');
  if (overlap(linkReal, baseTransformerReal)) {
    throw new Error(`输出 transformer 不能与底模相同或互相包含:${linkReal} ↔ ${baseTransformerReal}`);
  }
  return { outputRootReal, outComponentReal, baseTransformerReal, baseTransformer, outComponent, outputRoot };
}

/** 在复制/下载等任何写盘之前验证输出布局；linkTransformerAndManifest 会在变更前再验一次。 */
export function assertRuntimeLoraOutputSafe(opts: Omit<RuntimeLoraLinkOptions, 'loraPaths' | 'strengths'>): void {
  validateLayout({ ...opts, loraPaths: [] });
}

/**
 * 为一个分区准备新软链与清单。旧产物只 rename、不立即删除；
 * 调用方须在所有分区成功后 commitRuntimeLoraLinks，失败时 rollbackRuntimeLoraLinks。
 */
export function linkTransformerAndManifest(opts: RuntimeLoraLinkOptions): RuntimeLoraLinkTransaction {
  if (opts.loraPaths.length === 0) throw new Error(`运行时 LoRA 清单为空:${opts.outComponent}`);
  const layout = validateLayout(opts);
  const absoluteLoras = opts.loraPaths.map((p) => resolve(p));
  if (absoluteLoras.some((p) => /[\r\n]/.test(p))) throw new Error('LoRA 路径不能包含换行符(会破坏 lora.txt 清单)');
  if (new Set(absoluteLoras).size !== absoluteLoras.length) {
    throw new Error(`同一分区重复登记了 LoRA 文件:${opts.outComponent}(h3 会拒绝双重 delta)`);
  }
  for (const [i, strength] of (opts.strengths ?? []).entries()) {
    if (!Number.isFinite(strength)) throw new Error(`LoRA 强度非法:第 ${i + 1} 项`);
  }
  for (const path of absoluteLoras) {
    if (!existsSync(path)) throw new Error(`LoRA 文件不存在:${path}`);
  }

  const outComponent = layout.outComponent;
  mkdirSync(outComponent, { recursive: true });
  // mkdir 后再核验一次真实路径，覆盖“此前不存在”的情况。
  const outComponentReal = realpathSync(outComponent);
  if (!(outComponentReal === layout.outputRootReal || dirname(outComponentReal) === layout.outputRootReal)) {
    throw new Error(`分区真实路径在创建后越出产物根:${outComponentReal}`);
  }
  const link = join(outComponent, 'transformer');
  if (overlap(realpathSync(outComponent), layout.baseTransformerReal) || overlap(join(outComponentReal, 'transformer'), layout.baseTransformerReal)) {
    throw new Error(`输出 transformer 与底模路径冲突:${link}`);
  }

  const manifestPath = join(outComponent, 'lora.txt');
  const oldManifest = lexicalExisting(manifestPath);
  if (oldManifest?.isDirectory() && !oldManifest.isSymbolicLink()) {
    throw new Error(`lora.txt 不应是目录，未改动旧包:${manifestPath}`);
  }
  const token = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const transformerBackup = join(outComponent, `.transformer.runtime-lora-backup-${token}`);
  const manifestBackup = join(outComponent, `.lora.txt.runtime-lora-backup-${token}`);
  const manifestTemp = join(outComponent, `.lora.txt.runtime-lora-tmp-${token}`);
  const lines = [
    '# BigBotArt 生成：h3.c 运行时 LoRA 清单（加载时融合，不另存权重）',
    '# 语法：PATH[:STRENGTH]；此处使用绝对路径，强度缺省 1.0',
    ...absoluteLoras.map((p, i) => `${p}:${(opts.strengths?.[i] ?? 1).toFixed(3)}`),
  ];
  const manifestText = `${lines.join('\n')}\n`;
  let transformerBackedUp = false;
  let manifestBackedUp = false;
  let linkCreated = false;
  let manifestCreated = false;
  let state: 'active' | 'committed' | 'rolledback' = 'active';

  const restore = (): string[] => {
    const errors: string[] = [];
    if (manifestCreated) {
      try { removeNewFileOrLink(manifestPath); } catch (e) { errors.push(`移除新清单失败:${(e as Error).message}`); }
    }
    if (linkCreated) {
      try { removeNewFileOrLink(link); } catch (e) { errors.push(`移除新软链失败:${(e as Error).message}`); }
    }
    if (manifestBackedUp) {
      try { renameSync(manifestBackup, manifestPath); } catch (e) { errors.push(`恢复旧清单失败:${(e as Error).message}`); }
    }
    if (transformerBackedUp) {
      try { renameSync(transformerBackup, link); } catch (e) { errors.push(`恢复旧 transformer 失败:${(e as Error).message}`); }
    }
    try { rmSync(manifestTemp, { force: true }); } catch (e) { errors.push(`清理临时清单失败:${(e as Error).message}`); }
    return errors;
  };

  try {
    writeFileSync(manifestTemp, manifestText, { encoding: 'utf8', flag: 'wx' });
    if (lexicalExisting(link)) {
      renameSync(link, transformerBackup);
      transformerBackedUp = true;
    }
    symlinkSync(relative(outComponent, layout.baseTransformer), link, 'dir');
    linkCreated = true;
    if (oldManifest) {
      renameSync(manifestPath, manifestBackup);
      manifestBackedUp = true;
    }
    renameSync(manifestTemp, manifestPath);
    manifestCreated = true;
  } catch (e) {
    const rollbackErrors = restore();
    throw new Error(`${(e as Error).message}${rollbackErrors.length ? `；回滚失败:${rollbackErrors.join('；')}` : ''}`);
  }

  const verify = (): void => {
    if (!lstatSync(link).isSymbolicLink()) throw new Error(`新 transformer 不是软链:${link}`);
    if (realpathSync(link) !== layout.baseTransformerReal) {
      throw new Error(`新 transformer 软链目标不符:${realpathSync(link)} ≠ ${layout.baseTransformerReal}`);
    }
    if (readFileSync(manifestPath, 'utf8') !== manifestText) throw new Error(`新清单写入后校验失败:${manifestPath}`);
  };

  try {
    verify();
  } catch (e) {
    const rollbackErrors = restore();
    state = 'rolledback';
    throw new Error(`${(e as Error).message}${rollbackErrors.length ? `；回滚失败:${rollbackErrors.join('；')}` : ''}`);
  }

  return {
    manifestPath,
    verify,
    commit: () => {
      if (state !== 'active') return [];
      state = 'committed';
      const warnings: string[] = [];
      for (const backup of [transformerBackup, manifestBackup]) {
        try { removeBackup(backup); } catch (e) { warnings.push(`${backup}: ${(e as Error).message}`); }
      }
      return warnings;
    },
    rollback: () => {
      if (state !== 'active') return [];
      state = 'rolledback';
      return restore();
    },
  };
}

/** 先验证全部分区，再清理旧产物备份；任一验证失败则一个备份都不删。 */
export function commitRuntimeLoraLinks(transactions: RuntimeLoraLinkTransaction[]): string[] {
  for (const tx of transactions) tx.verify();
  return transactions.flatMap((tx) => tx.commit());
}

/** 逆序回滚，避免同一输出内后建的分区影响先建分区的恢复。 */
export function rollbackRuntimeLoraLinks(transactions: RuntimeLoraLinkTransaction[]): string[] {
  return [...transactions].reverse().flatMap((tx) => tx.rollback());
}
