/**
 * AccelStore — h3 模型包(加速 / 风格 / 风格加速)管理
 *
 * 背景(h3c-usage skill / docs/MiniMax-H3-运行时LoRA接入说明.md):
 * h3.c ≥ 2026-12 支持 `--lora` 与分区清单；新包默认「底模软链 + lora.txt」运行时融合，
 * 旧离线烘培目录继续可用，二者都通过换 `-d` 选择：
 *  - **加速包**(kind='accel',缺省)= 蒸馏/加速 LoRA 包 + 4/6/8 步,省 60-80% 时间;
 *  - **风格包**(kind='style')= 风格 LoRA 包 + 正常步数(20/30),**不省时间**;
 *  - **风格加速包**(kind='style-accel')= 风格 + turbo 按清单顺序叠加 + 4/6/8 步。
 * 三者互斥:都是换 -d 模型目录,一个镜头同一时刻只能选一个包。
 *
 * 持久化:`~/.bigbotart/settings.json` 的 `accelPacks` 数组(仅登记,不拷贝/删除磁盘)。
 * 预置:首启 seed 全量 PRESEED;老库按波次迁移(`accelPreseedV2`/`accelPreseedV3` 标记,
 * 每波只迁一次,用户之后删除不复活 —— 与技能 tombstone 同目的)。
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import type { AccelPack, AccelPackKind, H3TransformerTarget } from '@bigbotart/shared';
import { h3RuntimeLoraDoubleBakeError, h3RuntimeLoraDoubleBakeTargets, h3RuntimeLoraManifestPaths, probeH3RuntimeLora } from '@bigbotart/providers';
import type { SettingsStore } from './settings';

/** v1 既有预置 id(老库里它们要么存在、要么被用户删过 —— 迁移时一律不再补) */
const PRESEED_V1_IDS = new Set(['turbo-t8test', 'turbo']);
/** v2 已发预置 id(v3 起同样不补 —— 用户可能删过) */
const PRESEED_V2_IDS = new Set(['mystic']);

/** 默认预置:turbo 两条(加速)+ mystic(风格,v2)+ mystic-turbo(风格加速,v3) */
const PRESEED: AccelPack[] = [
  {
    id: 'turbo-t8test',
    name: 'MiniMax-H3-turbo-T8test',
    path: '/Users/jiangzhenguo/ai/h3/MiniMax-H3-turbo-T8test',
    steps: 6,
    kind: 'accel',
    default: true,
    installedAt: 'preseed',
  },
  {
    id: 'turbo',
    name: 'MiniMax-H3-turbo',
    path: '/Users/jiangzhenguo/ai/h3/MiniMax-H3-turbo',
    steps: 6,
    kind: 'accel',
    installedAt: 'preseed',
  },
  {
    id: 'mystic',
    name: 'MiniMax-H3-mystic',
    path: '/Users/jiangzhenguo/ai/h3/MiniMax-H3-mystic',
    steps: 20,
    kind: 'style',
    installedAt: 'preseed',
  },
  {
    /* 风格+加速清单包：底模软链 + FL2VA/Ref2VA 各一份 mystic → turbo 运行时清单。 */
    id: 'mystic-turbo',
    name: 'MiniMax-H3-mystic-turbo',
    path: '/Users/jiangzhenguo/ai/h3/MiniMax-H3-mystic-turbo',
    steps: 6,
    kind: 'style-accel',
    installedAt: 'preseed',
  },
];

/** kind 缺省 = accel(兼容存量数据) */
export function packKind(p: Pick<AccelPack, 'kind'>): AccelPackKind {
  return p.kind === 'style' ? 'style' : p.kind === 'style-accel' ? 'style-accel' : 'accel';
}

/** 步数合法性:加速类包(accel / style-accel)4|6|8;纯风格包 4..50 整数(融合权重需正常步数,推荐 20/30) */
export function validSteps(kind: AccelPackKind, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isInteger(v)) return false;
  return kind === 'style' ? v >= 4 && v <= 50 : v === 4 || v === 6 || v === 8;
}

/** 目录实际包含的 transformer 变体；H3 Image 是根目录 transformer+vae，不在 Image/ 子目录。 */
export function packTargets(path: string): H3TransformerTarget[] {
  const video = (['FL2VA', 'Ref2VA'] as const).filter((target) => existsSync(join(path, target, 'transformer')));
  const image = existsSync(join(path, 'transformer')) && existsSync(join(path, 'vae'));
  return image ? [...video, 'Image'] : video;
}

/** 旧版单变体根目录,无法仅凭目录结构判断变体,保留兼容。 */
function hasLegacyPackLayout(path: string): boolean {
  return existsSync(join(path, 'model_index.json'));
}

/** 包目录合法性;传 target 时同时校验当前提交所需变体,旧版根目录布局无法判定则按兼容放行。 */
function packValid(path: string, target?: H3TransformerTarget): boolean {
  if (!existsSync(path)) return false;
  if (h3RuntimeLoraDoubleBakeTargets(path, ['FL2VA', 'Ref2VA', 'Image']).length > 0) return false;
  // 图片目录不能走旧版视频 model_index.json 的兼容放行：缺 vae 会在编码阶段才失败。
  if (target === 'Image') return packTargets(path).includes('Image');
  if (hasLegacyPackLayout(path)) return true;
  const targets = packTargets(path);
  return target ? targets.includes(target) : targets.length > 0;
}

function packRuntimeMetadata(path: string, targets: H3TransformerTarget[]): Pick<AccelPack, 'layout' | 'loraManifest'> {
  const manifests = h3RuntimeLoraManifestPaths(path, targets);
  return {
    layout: manifests.length > 0 ? 'manifest' : 'baked',
    ...(manifests[0] ? { loraManifest: relative(path, manifests[0]) } : {}),
  };
}

function runtimeLoraInstallError(path: string, targets: H3TransformerTarget[]): string | null {
  if (h3RuntimeLoraManifestPaths(path, targets).length === 0) return null;
  const bin = process.env.BIGBOTART_H3_BIN ?? join(homedir(), 'ai', 'h3', 'h3.c', 'h3');
  const probe = probeH3RuntimeLora(bin);
  return probe.supported ? null : `${probe.error ?? 'h3 不支持运行时 LoRA'}。清单包登记已取消，请重编 h3.c 后再试`;
}

/** 当前提交实际需要哪个 transformer:参考图/视频/音频参考走 Ref2VA,其余(含首尾帧)走 FL2VA。 */
export function requiredH3Transformer(params: Record<string, unknown>, references: Array<{ role?: string }> = []): H3TransformerTarget {
  const mode = String(params.mode ?? '');
  const hasFullReference = references.some((r) => r.role === 'ref-image' || r.role === 'ref-video' || r.role === 'ref-audio');
  const hasRefImages = Array.isArray(params.refImages) && params.refImages.length > 0;
  if (hasFullReference || hasRefImages || params.refVideo || params.refAudio || mode === 'ref-image' || mode === 'ref-video' || mode === 'ref-audio') {
    return 'Ref2VA';
  }
  return 'FL2VA';
}

export class AccelStore {
  constructor(private settings: SettingsStore) {}

  /** 首次读取(settings.json 尚无 accelPacks 字段)时写入预置,之后尊重用户删改 */
  private ensureSeeded(): void {
    const s = this.settings.get();
    if (s.accelPacks === undefined) {
      this.settings.patch({ accelPacks: [...PRESEED], accelPreseedV2: true, accelPreseedV3: true, accelPreseedV4: true });
      return;
    }
    /* 波次迁移(每波一次性):把该波新增预置补上;此前波次的条目不补 —— 老用户若删过,复活是意外副作用。 */
    let packs = s.accelPacks;
    if (!s.accelPreseedV2) {
      const existing = new Set(packs.map((p) => p.id));
      const additions = PRESEED.filter((p) => !PRESEED_V1_IDS.has(p.id) && !existing.has(p.id));
      packs = additions.length > 0 ? [...packs, ...additions] : packs;
      this.settings.patch({ accelPacks: packs, accelPreseedV2: true });
    }
    if (!this.settings.get().accelPreseedV3) {
      const existing = new Set(packs.map((p) => p.id));
      const additions = PRESEED.filter((p) => !PRESEED_V1_IDS.has(p.id) && !PRESEED_V2_IDS.has(p.id) && !existing.has(p.id));
      this.settings.patch({
        accelPacks: additions.length > 0 ? [...packs, ...additions] : packs,
        accelPreseedV3: true,
      });
    }
    /* v4 步数迁移(2026-10-28):加速类默认由 8 调整为 6。
     * 只迁移登记包的推荐值;画布节点上已经单独选过的 data.accel.steps 不改写。 */
    const current = this.settings.get();
    if (!current.accelPreseedV4) {
      const migrated = (current.accelPacks ?? []).map((p) =>
        packKind(p) !== 'style' && p.steps === 8 ? { ...p, steps: 6 } : p,
      );
      this.settings.patch({ accelPacks: migrated, accelPreseedV4: true });
    }
  }

  /** 列出全部登记(回填 exists 与实际 targets;设置页据此展示单变体/双变体,不再笼统标“全模式就绪”) */
  list(): AccelPack[] {
    this.ensureSeeded();
    return (this.settings.get().accelPacks ?? []).map((p) => {
      const targets = packTargets(p.path);
      return {
        ...p,
        targets: targets.length > 0 ? targets : hasLegacyPackLayout(p.path) ? p.targets : targets,
        ...packRuntimeMetadata(p.path, targets),
        exists: packValid(p.path),
      };
    });
  }

  /** 安装:校验目录、双重融合与运行时能力后登记;kind 缺省 accel,步数按 kind 校验 */
  install(input: { name: string; path: string; steps?: number; kind?: AccelPackKind }): { ok: boolean; packs?: AccelPack[]; error?: string } {
    this.ensureSeeded();
    const name = input.name?.trim();
    const path = input.path?.trim();
    const kind: AccelPackKind = input.kind === 'style' ? 'style' : input.kind === 'style-accel' ? 'style-accel' : 'accel';
    if (!name) return { ok: false, error: '请填模型包名称' };
    if (!path) return { ok: false, error: '请填模型目录路径' };
    if (!existsSync(path)) return { ok: false, error: `目录不存在: ${path}` };
    const targets = packTargets(path);
    const doubleBakeError = h3RuntimeLoraDoubleBakeError(path, targets);
    if (doubleBakeError) return { ok: false, error: doubleBakeError };
    if (!packValid(path)) return { ok: false, error: '不是合法模型目录(缺 FL2VA/Ref2VA transformer、H3 Image 根目录 transformer+vae,或旧版 model_index.json)' };
    const runtimeError = runtimeLoraInstallError(path, targets);
    if (runtimeError) return { ok: false, error: runtimeError };
    if (input.steps !== undefined && !validSteps(kind, input.steps)) {
      return { ok: false, error: kind === 'style' ? '风格包步数须为 4-50 的整数(推荐 20/30)' : '加速类包步数只支持 4、6 或 8' };
    }
    const packs = this.settings.get().accelPacks ?? [];
    if (packs.some((p) => p.path === path)) return { ok: false, error: '该目录已登记过' };
    const imageOnly = targets.includes('Image') && !targets.some((t) => t !== 'Image');
    const pack: AccelPack = {
      id: `accel-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      path,
      // 图片引擎采样表固定 6 步：登记图片目录时不保留无意义的视频类型/步数。
      steps: imageOnly ? 6 : input.steps ?? (kind === 'style' ? 20 : 6),
      kind: imageOnly ? 'style' : kind,
      domain: imageOnly ? 'image' : 'video',
      targets,
      ...packRuntimeMetadata(path, targets),
      installedAt: new Date().toISOString(),
    };
    this.settings.patch({ accelPacks: [...packs, pack] });
    return { ok: true, packs: this.list() };
  }

  /** 删除登记(只注销,不删磁盘文件);默认包需先换默认 */
  remove(id: string): { ok: boolean; packs?: AccelPack[]; error?: string } {
    this.ensureSeeded();
    const packs = this.settings.get().accelPacks ?? [];
    const target = packs.find((p) => p.id === id);
    if (!target) return { ok: false, error: '模型包不存在' };
    if (target.default) return { ok: false, error: '默认包不能删除,请先设其他包为默认' };
    this.settings.patch({ accelPacks: packs.filter((p) => p.id !== id) });
    return { ok: true, packs: this.list() };
  }

  /** 设默认包(id=null 清除默认 → 无默认) */
  setDefault(id: string | null): { ok: boolean; packs?: AccelPack[]; error?: string } {
    this.ensureSeeded();
    const packs = this.settings.get().accelPacks ?? [];
    if (id !== null && !packs.some((p) => p.id === id)) return { ok: false, error: '模型包不存在' };
    if (id === null && !packs.some((p) => p.default)) return { ok: true, packs: this.list() };
    this.settings.patch({ accelPacks: packs.map((p) => ({ ...p, default: p.id === id })) });
    return { ok: true, packs: this.list() };
  }

  /**
   * 设置「新建 shot 默认开启加速」总开关。
   * 只写 settings,不改任何已存在的节点 —— 已铺的 shot 保持各自 data.accel 不变
   * (否则用户一按开关,画布上所有历史镜头的加速状态都会被改写,那是意外副作用)。
   */
  setDefaultEnabled(enabled: boolean): { ok: boolean; enabled: boolean } {
    this.settings.patch({ accelDefaultEnabled: !!enabled });
    return { ok: true, enabled: !!enabled };
  }

  /** 读总开关(设置页回填用) */
  isDefaultEnabled(): boolean {
    return !!this.settings.get().accelDefaultEnabled;
  }

  /**
   * 新建 shot 时应写入的**默认加速配置**(2026-10-09 新增)。
   *
   * 为什么需要它:`settings.accelDefaultEnabled` 只是「用户希望默认开加速」的意图,
   * 真正落到节点上的是 `shot.data.accel = {enabled, packId, steps}`。两个建 shot 的
   * 入口(渲染层「+」弹层 / Agent storyboard.materialize)必须拿到**同一份**默认值,
   * 否则又会出现「从这里建的开加速、从那里建的不开」的口径分叉——
   * 本次「测试1」事故正是如此:8 个 shot 里只有 Agent 事后手动补的那个开了加速。
   *
   * ⚠️ 排除纯风格包(kind='style'):它不省时间、改变画风,「默认开启加速」语义是给提速用的;
   * 风格加速包(style-accel)含 turbo 提速,**参与**默认加速(用户把它设为默认包即视为认可画风)。
   *
   * 返回 null 的三种情况(调用方一律「不写 accel」,保持存量行为):
   *   ① 用户没开这个总开关;② 没有任何已登记加速类包;③ 选中的包目录不可用(缺失/结构不对)。
   * ⚠️ ③ 必须返回 null 而不是写一个 enable 的坏包 —— 否则提交期
   * `resolveAccel` 会抛「模型包开启但目录不可用」,用户看到的是一开机就报错的画布。
   */
  defaultShotAccel(): { enabled: true; packId: string; steps: number } | null {
    if (!this.settings.get().accelDefaultEnabled) return null;
    this.ensureSeeded();
    const packs = (this.settings.get().accelPacks ?? []).filter((p) => p.domain !== 'image' && packKind(p) !== 'style');
    const pack = packs.find((p) => p.default) ?? packs[0];
    if (!pack || !packValid(pack.path)) return null;
    const kind = packKind(pack);
    return { enabled: true, packId: pack.id, steps: validSteps(kind, pack.steps) ? pack.steps : 6 };
  }

  /** 解析镜头模型包请求 → 实际落地 { modelDir, steps, kind }(提交前替换 h3.c -d / --steps)。
   *  未开启 / 无可用包 / 包目录缺失 → 返回 null(调用方抛错提示)。
   *  kind 透传给 provider 做 ETA 换算(风格包不打加速折扣)。 */
  resolveAccel(
    accel: { enabled?: boolean; packId?: string; steps?: number } | undefined,
    target?: H3TransformerTarget,
  ): { modelDir: string; steps: number; kind: AccelPackKind } | null {
    if (!accel?.enabled) return null;
    const all = this.settings.get().accelPacks ?? PRESEED;
    // 图片包与视频包互不混用；显式选了图片包时直接判不可用，不能退回默认视频包。
    if (accel.packId && all.find((p) => p.id === accel.packId)?.domain === 'image') return null;
    const packs = all.filter((p) => p.domain !== 'image');
    const pack = packs.find((p) => p.id === accel.packId)
      ?? packs.find((p) => p.default)
      ?? packs[0];
    if (!pack || !packValid(pack.path, target)) return null;
    const kind = packKind(pack);
    const steps = validSteps(kind, accel.steps) ? (accel.steps as number) : validSteps(kind, pack.steps) ? (pack.steps as number) : kind === 'style' ? 20 : 6;
    return { modelDir: pack.path, steps, kind };
  }

  /**
   * H3 Image 支持运行时清单与旧烘培目录：只替换图片 Provider 的 -d，固定 6 步不变。
   * 显式 packId 必须指向图片包；缺省才使用默认图片包或第一个图片包。
   */
  resolveImageLora(
    lora: { enabled?: boolean; packId?: string; modelDir?: string; name?: string } | undefined,
  ): { modelDir: string; pack: AccelPack } | null {
    if (!lora?.enabled) return null;
    // 节点可直接选择清单包或已融合目录，不强制登记到全局模型包库。
    const directDir = lora.modelDir?.trim();
    if (directDir) {
      if (!packValid(directDir, 'Image')) return null;
      const pack: AccelPack = {
        id: 'inline-image-lora',
        name: lora.name?.trim() || basename(directDir),
        path: directDir,
        kind: 'style',
        steps: 6,
        domain: 'image',
        targets: ['Image'],
        ...packRuntimeMetadata(directDir, ['Image']),
        exists: true,
      };
      return { modelDir: directDir, pack };
    }
    const packs = this.list().filter((p) => p.domain === 'image' || p.targets?.includes('Image'));
    const pack = lora.packId
      ? packs.find((p) => p.id === lora.packId)
      : packs.find((p) => p.default) ?? packs[0];
    if (!pack || !packValid(pack.path, 'Image')) return null;
    return { modelDir: pack.path, pack };
  }

  /** 图片 LoRA 不可用时给出可操作原因，尤其指出「选成了视频包」这种域错配。 */
  imageLoraUnavailableReason(lora: { enabled?: boolean; packId?: string; modelDir?: string; name?: string } | undefined): string {
    if (lora?.modelDir?.trim()) {
      const direct = lora.modelDir.trim();
      const doubleBakeError = h3RuntimeLoraDoubleBakeError(direct, ['Image']);
      if (doubleBakeError) return doubleBakeError;
      return `图片 LoRA 目录不可用:${direct}。请选择运行时清单包或已融合完成的 H3 Image 目录,根目录必须同时含 transformer 与 vae`;
    }
    const generic = '图片 LoRA 已启用但不可用 · 请选择含 lora.txt 的运行时清单包或旧烘培目录,或到设置页安装图片模型包';
    if (!lora?.packId) return generic;
    const pack = (this.settings.get().accelPacks ?? []).find((p) => p.id === lora.packId);
    if (!pack) return `${generic}(找不到所选包 ${lora.packId})`;
    if (pack.domain !== 'image' && !packTargets(pack.path).includes('Image')) {
      return `图片 LoRA 选择无效:「${pack.name}」是视频模型包。请改选 H3 Image 图片包,或到设置页以 H3 Image 为作用目标重新构建`;
    }
    const doubleBakeError = h3RuntimeLoraDoubleBakeError(pack.path, ['Image']);
    if (doubleBakeError) return doubleBakeError;
    return `图片 LoRA「${pack.name}」目录不可用:${pack.path}。H3 Image 包根目录必须同时含 transformer 与 vae`;
  }

  /** resolveAccel 返回 null 时的具体原因;模式错配必须指名所需/实际变体,不能笼统说成“目录缺失”。 */
  unavailableReason(
    accel: { enabled?: boolean; packId?: string } | undefined,
    target?: H3TransformerTarget,
  ): string {
    const generic = '模型包已启用但不可用(未安装或目录缺失) · 请到设置页「h3 模型包」检查,或关闭该节点的模型包';
    if (!accel?.enabled) return generic;
    const packs = this.settings.get().accelPacks ?? PRESEED;
    const pack = packs.find((p) => p.id === accel.packId) ?? packs.find((p) => p.default) ?? packs[0];
    if (!pack || !existsSync(pack.path)) return generic;
    const doubleBakeError = h3RuntimeLoraDoubleBakeError(pack.path, ['FL2VA', 'Ref2VA', 'Image']);
    if (doubleBakeError) return doubleBakeError;
    if (!packValid(pack.path)) return generic;
    if (target && !packValid(pack.path, target)) {
      const actual = packTargets(pack.path);
      const actualText = actual.length > 0 ? actual.join(' + ') : '无法判定变体的旧版目录';
      return `模型包「${pack.name}」与当前生成模式不兼容:本次需要 ${target},该包可用 ${actualText}。请改选兼容包,或关闭模型包`;
    }
    return generic;
  }
}
