/** DSH / CLI 等外部调用方的直调媒体任务契约。与画布节点、Take 和渲染队列分离。 */

export type BridgeSource = 'dsh' | 'remote' | 'cli';

export type BridgeKind = 'video.shot' | 'image.generate' | 'image.edit' | 'audio.tts' | 'audio.dub';

export type BridgeStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface BridgeInputs {
  /** 资产中心已登记的 assetId；远程二进制先经 bridgeUpload 换取。 */
  images?: string[];
  videos?: string[];
  audios?: string[];
  mask?: string;
}

export interface BridgeJobRequest {
  kind: BridgeKind;
  source: BridgeSource;
  /** 调用方会话痕迹，仅用于日志、筛选与详情展示。 */
  externalRef?: string;
  title?: string;
  /** 图/视频提示词；音频也可用它作为 text 的兼容入口。 */
  prompt?: string;
  text?: string;
  inputs?: BridgeInputs;
  /** 单次调用的参数覆盖；提交后冻结到 BridgeJob.params。 */
  params?: Record<string, unknown>;
}

export interface BridgeJob {
  id: string;
  kind: BridgeKind;
  source: BridgeSource;
  status: BridgeStatus;
  title: string;
  /** 0..1；排队任务为 0，成功任务为 1。 */
  progress: number;
  stage: string;
  params: Record<string, unknown>;
  inputs?: BridgeInputs;
  resultPath?: string;
  error?: string;
  externalRef?: string;
  /** RenderQueue 的内部 id；音频任务没有此字段。 */
  providerJobId?: string;
  queuePos?: number;
  /** 可机器读的实际执行口径；mock 有真实占位文件，dry-run 不会伪装成成功产物。 */
  executionMode?: 'real' | 'mock' | 'dry-run';
  /** 仅 onBridgeChanged 删除通知使用；索引中的正常记录没有此字段。 */
  deleted?: true;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface BridgeListFilter {
  source?: BridgeSource;
  status?: BridgeStatus;
  kind?: BridgeKind;
  offset?: number;
  limit?: number;
}

export interface BridgeJobPage {
  jobs: BridgeJob[];
  total: number;
  hasMore: boolean;
}

export interface BridgeSubmitResult {
  jobId: string;
  job: BridgeJob;
}

export interface BridgeActionResult {
  ok: boolean;
  job?: BridgeJob;
  error?: string;
}

/** 仅接受内容字节，不接受调用方路径，避免远程读取任意本机文件。 */
export interface BridgeUploadRequest {
  name: string;
  dataBase64: string;
}

export interface BridgeUploadResult {
  ok: boolean;
  assetId?: string;
  path?: string;
  error?: string;
}
