/**
 * BigBotArt MCP Server — 把既有 BridgeService 媒体任务暴露给其他 Agent。
 *
 * - 传输：无状态 Streamable HTTP，JSON 响应；每个 HTTP 请求一对 server/transport。
 * - 生成：立即返回 jobId，不占用 MCP 请求等待耗时推理；调用方用 get_job 轮询。
 * - 业务：一律经 dispatchRpc → bridge-* → BridgeService，禁止复制引擎参数规则。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import type {
  AccelPack,
  BridgeActionResult,
  BridgeJob,
  BridgeJobPage,
  BridgeJobRequest,
  BridgeListFilter,
  BridgeSubmitResult,
  BridgeUploadResult,
} from '@bigbotart/shared';
import { H3_IMAGE_MODEL_ID, imageProviderForModel } from '@bigbotart/shared';
import type { DebugLogger } from '../logger';
import { dispatchRpc, type IpcHandler } from './rpc';
import { outputMediaName } from './media';

export const BIGBOTART_MCP_NAME = 'bigbotart-mcp-server';
export const BIGBOTART_MCP_VERSION = '0.1.0';

export interface BigBotArtMcpDeps {
  handlers: Map<string, IpcHandler>;
  logger: Pick<DebugLogger, 'log'>;
}

const titleField = z.string().trim().min(1).max(120).optional().describe('任务显示标题');
const externalRefField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .optional()
  .describe('调用方会话/请求标识，用于日志和任务筛选');
const seedField = z.number().int().min(0).max(2_147_483_647).optional().describe('随机种子');
const assetIdField = z.string().trim().min(1).max(200).describe('BigBotArt 资产 id');

const jobOutputShape = {
  jobId: z.string().describe('任务 id，后续查询/取消时原样传入'),
  kind: z.enum(['video.shot', 'image.generate', 'image.edit', 'audio.tts', 'audio.dub']),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  title: z.string(),
  progress: z.number().min(0).max(1),
  stage: z.string(),
  queuePos: z.number().int().positive().optional(),
  resultPath: z.string().optional().describe('成功产物在 BigBotArt 主机上的绝对路径'),
  mediaPath: z.string().optional().describe('同源媒体下载路径；请求时仍需相同 Bearer 鉴权'),
  executionMode: z.enum(['real', 'mock', 'dry-run']).optional(),
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
};

const jobAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const packOutputShape = {
  id: z.string(),
  name: z.string(),
  kind: z.enum(['accel', 'style', 'style-accel']),
  domain: z.enum(['video', 'image']),
  steps: z.number().int().positive().optional(),
  path: z.string(),
  targets: z.array(z.enum(['FL2VA', 'Ref2VA', 'Image'])).optional(),
  layout: z.enum(['manifest', 'baked']).optional(),
  loraManifest: z.string().optional(),
  exists: z.boolean(),
  default: z.boolean().optional(),
  installedAt: z.string().optional(),
};

function packOutput(pack: AccelPack): Record<string, unknown> {
  return {
    id: pack.id,
    name: pack.name,
    kind: pack.kind ?? 'accel',
    domain: pack.domain ?? 'video',
    ...(pack.steps !== undefined ? { steps: pack.steps } : {}),
    path: pack.path,
    ...(pack.targets ? { targets: pack.targets } : {}),
    ...(pack.layout ? { layout: pack.layout } : {}),
    ...(pack.loraManifest ? { loraManifest: pack.loraManifest } : {}),
    exists: pack.exists === true,
    ...(pack.default ? { default: true } : {}),
    ...(pack.installedAt ? { installedAt: pack.installedAt } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(error: unknown): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `BigBotArt 调用失败：${errorMessage(error)}` }],
  };
}

function success(output: Record<string, unknown>, text?: string): CallToolResult {
  return {
    content: [{ type: 'text', text: text ?? JSON.stringify(output, null, 2) }],
    structuredContent: output,
  };
}

function jobOutput(job: BridgeJob): Record<string, unknown> {
  const resultPath = typeof job.resultPath === 'string' && job.resultPath ? job.resultPath : undefined;
  // 只有真实存在且通过既有产物白名单的文件才发下载路径；保留 images/、dub/ 等子目录。
  const mediaName = resultPath ? outputMediaName(resultPath) : null;
  const mediaPath = mediaName
    ? `/media/output/${mediaName.split('/').map((part) => encodeURIComponent(part)).join('/')}`
    : null;
  return {
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    title: job.title,
    progress: job.progress,
    stage: job.stage,
    ...(job.queuePos ? { queuePos: job.queuePos } : {}),
    ...(resultPath ? { resultPath } : {}),
    ...(mediaPath ? { mediaPath } : {}),
    ...(job.executionMode ? { executionMode: job.executionMode } : {}),
    ...(job.error ? { error: job.error } : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
  };
}

function paramsOf(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

async function rpc<T>(deps: BigBotArtMcpDeps, method: string, params: unknown[]): Promise<T> {
  const outcome = await dispatchRpc(method, params, deps.handlers, deps.logger);
  if (!outcome.body.ok) throw new Error(outcome.body.error);
  return outcome.body.result as T;
}

async function submit(deps: BigBotArtMcpDeps, request: BridgeJobRequest): Promise<CallToolResult> {
  try {
    const result = await rpc<BridgeSubmitResult>(deps, 'bridgeSubmit', [request]);
    const output = jobOutput(result.job);
    return success(
      output,
      [
        `已提交 ${request.kind} 任务，jobId=${result.jobId}。`,
        '这是异步任务：请调用 bigbotart_get_job，并原样传入 jobId 查询进度。',
        'status=succeeded 时读取 resultPath / mediaPath；failed 时读取 error。',
      ].join('\n'),
    );
  } catch (error) {
    return failure(error);
  }
}

/** 每次 HTTP 请求新建，避免无状态 transport 跨请求复用。 */
export function createBigBotArtMcpServer(deps: BigBotArtMcpDeps): McpServer {
  const server = new McpServer({ name: BIGBOTART_MCP_NAME, version: BIGBOTART_MCP_VERSION });

  server.registerTool(
    'bigbotart_list_model_packs',
    {
      title: '列出 BigBotArt 模型/LoRA 包',
      description:
        '列出设置页已登记的 h3 模型包（加速包、风格包、风格加速包）和 H3 Image LoRA 包，返回 id 供生成工具挂载。图片 LoRA 用 domain=image；视频风格/加速用 domain=video。只读，不下载、不构建。',
      inputSchema: z.strictObject({
        domain: z.enum(['video', 'image']).optional().describe('按引擎域筛选；不填返回全部'),
        includeMissing: z.boolean().default(false).describe('是否包含目录缺失/不可用的登记项'),
      }),
      outputSchema: {
        packs: z.array(z.object(packOutputShape)),
        total: z.number().int().min(0),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ domain, includeMissing }): Promise<CallToolResult> => {
      try {
        const all = await rpc<AccelPack[]>(deps, 'accelList', []);
        const packs = all
          .filter((pack) => !domain || (pack.domain ?? 'video') === domain)
          .filter((pack) => includeMissing || pack.exists === true)
          .map(packOutput);
        return success({ packs, total: packs.length });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'bigbotart_generate_image',
    {
      title: 'BigBotArt 生成图片',
      description:
        '异步提交文生图或参考图生成任务，立即返回 jobId。需要参考图时先用 bigbotart_upload_asset 上传，再把资产 id 传给 referenceImageIds。模型缺省使用 BigBotArt 设置页的工具模型；width/height 建议成对给出。可用 loraPackId（先用 bigbotart_list_model_packs 查 domain=image）或 loraModelDir 挂载 H3 Image LoRA；挂 LoRA 时模型固定走 MiniMax/MiniMax-H3-Image。提交后调用 bigbotart_get_job 查询。',
      inputSchema: z.strictObject({
        prompt: z.string().trim().min(1).max(16_000).describe('图片生成提示词'),
        referenceImageIds: z.array(assetIdField).max(10).optional().describe('参考图片资产 id 列表（至多 10 张）；不提供时为纯文生图'),
        model: z.string().trim().min(1).max(300).optional().describe('可选模型 id；缺省读应用设置。挂 LoRA 时必须是 MiniMax/MiniMax-H3-Image'),
        width: z.number().int().min(32).max(8192).optional().describe('图片宽度'),
        height: z.number().int().min(32).max(8192).optional().describe('图片高度'),
        outputResolution: z.number().int().min(128).max(8192).optional().describe('可选输出长边分辨率'),
        seed: seedField,
        steps: z.number().int().min(1).max(200).optional().describe('采样步数；蒸馏模型可能锁定步数'),
        guidance: z.number().min(0).max(50).optional().describe('提示词引导强度'),
        loraEnabled: z.boolean().optional().describe('启用 H3 Image LoRA；给 loraPackId/loraModelDir 时自动启用'),
        loraPackId: z.string().trim().min(1).max(200).optional().describe('已登记的 H3 Image LoRA 包 id（domain=image）'),
        loraModelDir: z.string().trim().min(1).max(1_000).optional().describe('本机已准备好的 H3 Image LoRA 目录（根级含 transformer+vae）；与 loraPackId 二选一'),
        loraName: z.string().trim().min(1).max(200).optional().describe('直选 LoRA 目录时的显示名'),
        title: titleField,
        externalRef: externalRefField,
      }),
      outputSchema: jobOutputShape,
      annotations: jobAnnotations,
    },
    async (args): Promise<CallToolResult> => {
      if (args.loraPackId && args.loraModelDir) {
        return failure('loraPackId 与 loraModelDir 只能二选一');
      }
      if (args.loraEnabled === false && (args.loraPackId || args.loraModelDir)) {
        return failure('loraEnabled=false 与 loraPackId/loraModelDir 冲突；要挂 LoRA 请去掉 false');
      }
      const wantsLora = args.loraEnabled === true || Boolean(args.loraPackId) || Boolean(args.loraModelDir);
      if (wantsLora) {
        const model = args.model?.trim() || H3_IMAGE_MODEL_ID;
        if (imageProviderForModel(model) !== 'h3image') {
          return failure(
            `模型 ${model} 不支持 H3 Image LoRA。请显式指定 model=${H3_IMAGE_MODEL_ID}，或去掉 loraPackId/loraModelDir`,
          );
        }
        return submit(deps, {
          kind: 'image.generate',
          source: 'remote',
          prompt: args.prompt,
          title: args.title,
          externalRef: args.externalRef,
          inputs: { images: args.referenceImageIds },
          params: paramsOf({
            model,
            width: args.width,
            height: args.height,
            outputResolution: args.outputResolution,
            seed: args.seed,
            steps: args.steps,
            guidance: args.guidance,
            lora: paramsOf({
              enabled: true,
              packId: args.loraPackId,
              modelDir: args.loraModelDir,
              name: args.loraName,
            }),
          }),
        });
      }
      return submit(deps, {
        kind: 'image.generate',
        source: 'remote',
        prompt: args.prompt,
        title: args.title,
        externalRef: args.externalRef,
        inputs: { images: args.referenceImageIds },
        params: paramsOf({
          model: args.model,
          width: args.width,
          height: args.height,
          outputResolution: args.outputResolution,
          seed: args.seed,
          steps: args.steps,
          guidance: args.guidance,
        }),
      });
    },
  );

  server.registerTool(
    'bigbotart_edit_image',
    {
      title: 'BigBotArt 编辑图片',
      description:
        '异步提交图片编辑任务，立即返回 jobId。先用 bigbotart_upload_asset 上传素材；inputImageIds 第一张是输入底图，其余是参考图。支持 instruction 指令编辑、img2img 图生图、inpaint 局部重绘、outpaint 扩图；inpaint 必须给 maskImageId，其他模式不要传遮罩。模型缺省使用 BigBotArt 设置页的工具模型，提交后调用 bigbotart_get_job 查询。',
      inputSchema: z.strictObject({
        prompt: z.string().trim().min(1).max(16_000).describe('图片编辑指令'),
        inputImageIds: z
          .array(assetIdField)
          .min(1)
          .max(10)
          .describe('输入图片资产 id：第一张为底图；instruction 可追加参考图，其他模式通常只给 1 张'),
        maskImageId: assetIdField.optional().describe('inpaint 必需的遮罩图片资产 id；其他模式禁止传入'),
        mode: z.enum(['instruction', 'img2img', 'inpaint', 'outpaint']).default('instruction').describe('图片编辑模式'),
        model: z.string().trim().min(1).max(300).optional().describe('可选模型 id；缺省按编辑模式读应用设置'),
        width: z.number().int().min(32).max(8192).optional().describe('输出宽度；须与 height 成对给出且为 32 倍数'),
        height: z.number().int().min(32).max(8192).optional().describe('输出高度；须与 width 成对给出且为 32 倍数'),
        outputResolution: z.number().int().min(128).max(8192).optional().describe('可选输出分辨率；不填 width/height 时按模型跟随参考图比例'),
        imageStrength: z.number().positive().max(1).optional().describe('img2img 图生图强度（0,1]；仅 latent 模型使用'),
        seed: seedField,
        steps: z.number().int().min(1).max(200).optional().describe('采样步数；蒸馏模型可能锁定步数'),
        guidance: z.number().min(0).max(50).optional().describe('提示词引导强度'),
        title: titleField,
        externalRef: externalRefField,
      }),
      outputSchema: jobOutputShape,
      annotations: jobAnnotations,
    },
    async (args): Promise<CallToolResult> => {
      if (args.mode === 'inpaint' && !args.maskImageId) {
        return failure('inpaint 模式必须提供 maskImageId 遮罩图片资产 id；请先用 bigbotart_upload_asset 上传遮罩');
      }
      if (args.mode !== 'inpaint' && args.maskImageId) {
        return failure('maskImageId 仅 inpaint 模式可用；其他编辑模式请移除该参数');
      }
      return submit(deps, {
        kind: 'image.edit',
        source: 'remote',
        prompt: args.prompt,
        title: args.title,
        externalRef: args.externalRef,
        inputs: {
          images: args.inputImageIds,
          ...(args.maskImageId ? { mask: args.maskImageId } : {}),
        },
        params: paramsOf({
          mode: args.mode,
          model: args.model,
          width: args.width,
          height: args.height,
          outputResolution: args.outputResolution,
          imageStrength: args.imageStrength,
          seed: args.seed,
          steps: args.steps,
          guidance: args.guidance,
        }),
      });
    },
  );

  server.registerTool(
    'bigbotart_generate_video',
    {
      title: 'BigBotArt 生成视频',
      description:
        '异步提交 MiniMax-H3 视频任务，立即返回 jobId。可给参考图/参考视频/参考音频资产 id；素材先用 bigbotart_upload_asset 上传。可用 accelPackId 挂载已登记的风格/加速/风格加速包（先用 bigbotart_list_model_packs 查 domain=video），不填包 id 时用默认包。提交后调用 bigbotart_get_job 查询。',
      inputSchema: z.strictObject({
        prompt: z.string().trim().min(1).max(32_000).describe('视频生成提示词'),
        aspect: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4']).optional().describe('画幅比例'),
        seconds: z.number().int().min(1).max(60).optional().describe('目标时长（秒），最终受引擎档位约束'),
        tier: z.enum(['preview', 'draft', 'default', 'reference']).optional().describe('质量档'),
        seed: seedField,
        accelEnabled: z.boolean().optional().describe('启用模型包；给 accelPackId/accelSteps 时自动启用'),
        accelPackId: z.string().trim().min(1).max(200).optional().describe('已登记的 h3 视频模型包 id（加速/风格/风格加速）'),
        accelSteps: z.number().int().min(4).max(50).optional().describe('覆盖包推荐步数；加速类 4/6/8，风格类 4-50'),
        secondPass: z.boolean().optional().describe('是否二次采样'),
        referenceImageIds: z.array(assetIdField).max(10).optional().describe('参考图片资产 id 列表'),
        referenceVideoIds: z.array(assetIdField).max(1).optional().describe('至多一个参考视频资产 id'),
        referenceAudioIds: z.array(assetIdField).max(1).optional().describe('至多一个参考音频资产 id'),
        refVideoSilent: z.boolean().optional().describe('true 时忽略参考视频内嵌音轨'),
        title: titleField,
        externalRef: externalRefField,
      }),
      outputSchema: jobOutputShape,
      annotations: jobAnnotations,
    },
    async (args): Promise<CallToolResult> => {
      if (args.accelEnabled === false && (args.accelPackId || args.accelSteps !== undefined)) {
        return failure('accelEnabled=false 与 accelPackId/accelSteps 冲突；要挂模型包请去掉 false');
      }
      const wantsAccel = args.accelEnabled === true || Boolean(args.accelPackId) || args.accelSteps !== undefined;
      return submit(deps, {
        kind: 'video.shot',
        source: 'remote',
        prompt: args.prompt,
        title: args.title,
        externalRef: args.externalRef,
        inputs: {
          images: args.referenceImageIds,
          videos: args.referenceVideoIds,
          audios: args.referenceAudioIds,
        },
        params: paramsOf({
          aspect: args.aspect,
          seconds: args.seconds,
          tier: args.tier,
          seed: args.seed,
          ...(wantsAccel
            ? {
                accel: paramsOf({
                  enabled: true,
                  packId: args.accelPackId,
                  steps: args.accelSteps,
                }),
              }
            : {}),
          secondPass: args.secondPass,
          refVideoSilent: args.refVideoSilent,
        }),
      });
    },
  );

  server.registerTool(
    'bigbotart_generate_audio',
    {
      title: 'BigBotArt 生成语音',
      description:
        '异步提交文生语音任务（不是音乐生成），立即返回 jobId。design 用文字/内置 profile 设计音色；clone 必须给 referenceAudioId 参考人声。提交后调用 bigbotart_get_job 查询，成功产物为 wav。',
      inputSchema: z.strictObject({
        text: z.string().trim().min(1).max(20_000).describe('要朗读的文本'),
        voiceMode: z.enum(['design', 'clone']).default('design').describe('design=文字设计音色；clone=参考音克隆'),
        voiceProfile: z
          .enum(['narrator-male', 'narrator-female', 'documentary', 'news-anchor', 'warm-female', 'energetic-young'])
          .optional()
          .describe('design 模式内置音色；缺省 narrator-female'),
        referenceAudioId: assetIdField.optional().describe('clone 模式必需的参考人声音频资产 id'),
        language: z
          .enum(['auto', 'chinese', 'english', 'japanese', 'korean', 'german', 'french', 'russian', 'portuguese', 'spanish', 'italian'])
          .default('auto')
          .describe('朗读语言'),
        speed: z.number().min(0.5).max(2).default(1).describe('语速倍率'),
        temperature: z.number().min(0).max(2).optional().describe('design 模式采样温度'),
        seed: seedField,
        refText: z.string().trim().max(2_000).optional().describe('clone 参考音逐字稿'),
        instruct: z.string().trim().max(2_000).optional().describe('可选语气/风格指令'),
        outputName: z.string().trim().min(1).max(120).optional().describe('输出文件名前缀'),
        title: titleField,
        externalRef: externalRefField,
      }),
      outputSchema: jobOutputShape,
      annotations: jobAnnotations,
    },
    async (args): Promise<CallToolResult> =>
      submit(deps, {
        kind: 'audio.tts',
        source: 'remote',
        text: args.text,
        title: args.title,
        externalRef: args.externalRef,
        inputs: { audios: args.referenceAudioId ? [args.referenceAudioId] : [] },
        params: paramsOf({
          voiceMode: args.voiceMode,
          voiceProfile: args.voiceProfile,
          language: args.language,
          speed: args.speed,
          temperature: args.temperature,
          seed: args.seed,
          refText: args.refText,
          instruct: args.instruct,
          outputName: args.outputName,
        }),
      }),
  );

  server.registerTool(
    'bigbotart_get_job',
    {
      title: '查询 BigBotArt 任务',
      description: '按 jobId 读取一次任务快照。queued/running 可稍后再次查询；succeeded 读取 resultPath/mediaPath；failed 读取 error。不要在同一轮忙轮询。',
      inputSchema: z.strictObject({ jobId: z.string().trim().min(1).max(200).describe('生成工具返回的 jobId') }),
      outputSchema: jobOutputShape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ jobId }): Promise<CallToolResult> => {
      try {
        const job = await rpc<BridgeJob | null>(deps, 'bridgeStatus', [jobId]);
        if (!job) return failure(`任务不存在：${jobId}。请确认 jobId 来自生成工具的返回值`);
        return success(jobOutput(job));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'bigbotart_list_jobs',
    {
      title: '列出 BigBotArt 任务',
      description: '分页列出经远程/MCP 入口提交的媒体任务；可按状态和类型筛选。返回 total/hasMore，下一页传 offset=offset+jobs.length。',
      inputSchema: z.strictObject({
        status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']).optional(),
        kind: z.enum(['video.shot', 'image.generate', 'image.edit', 'audio.tts', 'audio.dub']).optional(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      outputSchema: {
        jobs: z.array(z.object(jobOutputShape)),
        total: z.number().int().min(0),
        offset: z.number().int().min(0),
        limit: z.number().int().min(1).max(100),
        hasMore: z.boolean(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ status, kind, offset, limit }): Promise<CallToolResult> => {
      try {
        const filter: BridgeListFilter = { source: 'remote', offset, limit, ...(status ? { status } : {}), ...(kind ? { kind } : {}) };
        const page = await rpc<BridgeJobPage>(deps, 'bridgeList', [filter]);
        return success({
          jobs: page.jobs.map(jobOutput),
          total: page.total,
          offset,
          limit,
          hasMore: page.hasMore,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'bigbotart_cancel_job',
    {
      title: '取消 BigBotArt 任务',
      description: '取消 queued/running 任务并终止对应引擎子进程；已完成任务无需取消。此操作不会删除产物文件。',
      inputSchema: z.strictObject({ jobId: z.string().trim().min(1).max(200).describe('要取消的任务 id') }),
      outputSchema: { ok: z.literal(true), job: z.object(jobOutputShape) },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ jobId }): Promise<CallToolResult> => {
      try {
        const result = await rpc<BridgeActionResult>(deps, 'bridgeCancel', [jobId]);
        if (!result.ok || !result.job) return failure(result.error ?? `任务 ${jobId} 无法取消`);
        return success({ ok: true as const, job: jobOutput(result.job) }, `任务 ${jobId} 已取消`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'bigbotart_upload_asset',
    {
      title: '上传 BigBotArt 参考素材',
      description:
        '把 base64 编码的图片/视频/音频登记进 BigBotArt 资产库，返回 assetId 供生成工具引用。只接受内容字节，不接受本机路径；原始文件最大 16MiB。支持 PNG/JPEG/WebP/GIF、MP4/MOV、WAV/MP3/M4A。',
      inputSchema: z.strictObject({
        name: z.string().trim().min(1).max(200).describe('素材文件名，仅用于显示'),
        dataBase64: z.string().min(1).max(24 * 1024 * 1024).describe('媒体字节的 base64；可带 data URL 前缀'),
      }),
      outputSchema: {
        assetId: z.string().describe('后续 referenceImageIds/inputImageIds/maskImageId/referenceAudioId 等参数使用的资产 id'),
        path: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ name, dataBase64 }): Promise<CallToolResult> => {
      try {
        const result = await rpc<BridgeUploadResult>(deps, 'bridgeUpload', [{ name, dataBase64 }]);
        if (!result.ok || !result.assetId) return failure(result.error ?? '素材上传失败');
        return success(
          { assetId: result.assetId, ...(result.path ? { path: result.path } : {}) },
          `素材已登记，assetId=${result.assetId}。后续生成调用请原样使用此 id。`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  return server;
}

/** 无状态 Streamable HTTP：每请求一对 server/transport，响应结束即释放。 */
export async function handleBigBotArtMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BigBotArtMcpDeps,
  parsedBody: unknown,
): Promise<void> {
  const server = createBigBotArtMcpServer(deps);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    void transport.close().catch(() => undefined);
    void server.close().catch(() => undefined);
  };
  res.once('close', close);
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    deps.logger.log('error', `MCP 请求失败: ${errorMessage(error)}`);
    if (!res.headersSent) {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'BigBotArt MCP 内部错误' },
        id: null,
      });
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
      res.end(body);
    }
    close();
  }
}
