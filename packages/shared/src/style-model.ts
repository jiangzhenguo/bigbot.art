/**
 * 风格模型包的下载 / 运行时 LoRA 构建契约(2026-12 起)。
 *
 * h3.c 现在支持 `--lora` / `H3_LORA` / 分区 `lora.txt`，在加载权重时融合。
 * BigBotArt 默认生成「底模 transformer 相对软链 + 分区清单」，不再复制并烘培
 * 两份约 62 GiB 的 transformer。推理仍只需把 `-d` 指向包目录。
 *
 * 构建管线(styleModelBuild,主进程 h3-style-model.ts):
 *   ① 下载 LoRA safetensors(HF / Civitai,缺失才下,已存在跳过);
 *   ② 复制基础模型的非 transformer 组件(APFS clonefile,几乎不占新空间);
 *   ③ 链接底模 transformer，并为 FL2VA / Ref2VA / Image 分别写 lora.txt。
 *
 * ⚠️ 清单不能叠在含 `.lora_manifest.json` 的旧烘培权重上；视频清单也不能与
 * `--ssd-streaming` 同用。图片清单可走默认 SSD 流式（H3_LORA_CACHE）。
 * 主进程与 Provider 均有防呆。旧 merge-* 进度值仅保留给历史事件兼容。
 */

/** 本地 LoRA 融合安装的统一进度 id（与设置页底部安装区共用）。 */
export const LOCAL_LORA_BUILD_ID = 'local-lora-install';

/** FL2VA / Ref2VA = 视频变体；Image = MiniMax-H3-Image 根目录的 transformer + vae。 */
export type H3TransformerTarget = 'FL2VA' | 'Ref2VA' | 'Image';

/** 单个本地 LoRA 的安装参数；产物目录由主进程按名称安全分配，渲染层不能指定。 */
export interface LocalLoraInstallInput {
  name: string;
  loraPath: string;
  kind: 'accel' | 'style';
  steps: number;
  /** Image = 清单写到 H3 Image 根目录；both = 同一文件分别写入两个视频分区清单（仅作者明确兼容时使用）。 */
  target: H3TransformerTarget | 'both';
}

/** 一个 LoRA 下载源(某个 transformer 变体对应一个文件;同一 target 多条 = 按清单顺序叠加,如先风格后 turbo) */
export interface StyleLoraSource {
  /** 目标文件名(落盘名,如 MysticXXX_MMH3-V4.safetensors) */
  fileName: string;
  /** 作用的模型子组件:FL2VA(文生视频/首尾帧)或 Ref2VA(参考图) */
  target: 'FL2VA' | 'Ref2VA';
  /** 下载地址(HF resolve / Civitai download endpoint) */
  url: string;
  /** 人类可读来源说明(失败指引用) */
  origin: string;
  /** 落盘目录(缺省 = 构建方案的 loraDir;双融合包的 turbo LoRA 在别的目录时用) */
  dir?: string;
}

/** 风格包构建状态(styleModelStatus 返回) */
export interface StyleModelStatus {
  packId: string;
  /** 该包是否有已知的下载/构建方案(未登记的风格包只能手动构建) */
  buildable: boolean;
  /** 产物模型目录(-d 目标) */
  outDir: string;
  /** manifest=软链 + 运行时清单（推荐）；baked=旧离线融合目录。 */
  mode: 'manifest' | 'baked';
  /** 清单模式下实际存在的分区清单绝对路径，供设置页展示与诊断。 */
  manifestPaths?: string[];
  /** 产物就绪：清单模式要求 transformer + 每分区清单；烘培模式保持旧判定。 */
  mergedReady: boolean;
  /** 基础模型目录就绪(融合的材料) */
  baseReady: boolean;
  /** 基础模型目录路径 */
  baseDir: string;
  /** @deprecated 旧离线融合脚本状态；运行时清单构建不再依赖它。 */
  scriptReady?: boolean;
  /** @deprecated 旧离线融合脚本路径。 */
  scriptPath?: string;
  /** LoRA 文件逐个就绪情况 */
  loras: Array<{ fileName: string; target: 'FL2VA' | 'Ref2VA'; exists: boolean; sizeBytes: number; path: string }>;
  /** 还差什么(人读,设置页直接显示;空串 = 全部就绪可直接构建/已构建) */
  missing: string[];
}

/** 构建进度事件(onStyleModelProgress) */
export interface StyleModelProgress {
  packId: string;
  /** download=下载 / copy=复制组件 / link=软链+清单；merge-* 仅为旧任务与日志兼容。 */
  stage: 'download' | 'copy' | 'link' | 'merge-FL2VA' | 'merge-Ref2VA' | 'merge-Image' | 'done' | 'error' | 'cancelled';
  /** 0-100；下载/复制阶段可选，link 是秒级阶段通常不报百分比。 */
  pct?: number;
  /** 人读进度描述(设置页进度条下方一行) */
  message: string;
  /** stage=error 时的原因 */
  error?: string;
}
