/**
 * BigBotArt 桥接插件（Host 半边）。
 *
 * 职责：把 DSH Agent 的自然语言调用翻译成 BigBotArt 远程访问 RPC（`/session` 登录 → `/rpc` 调用），
 * 并把「提交即返回」的语义、参数优先级、本地安全闸和可执行的中文错误提示固化在这里。
 *
 * 边界（刻意不做的事）：
 * - 不控制 dry-run / 真实跑。渲染模式由 BigBotArt 设置页决定，本插件只传 `allowRealIntent` 意愿位。
 * - 不阻塞等待视频出片。提交后立刻返回 jobId，查询交给 `bba_job_status` / `bba_job_wait`。
 * - 不吞错误。BigBotArt 的原文一定出现在错误文案里，前面再补一句可执行的中文提示。
 */

import z from '@deepseek-ai/schemastery'

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  DEFAULT_BASE_URL,
  GROUP_OF_KIND,
  SafetyGate,
  buildSubmitRequest,
  describeBridgeFailure,
  externalRefOf,
  mergeParams,
  rawMessage,
  readConfig,
  sanitizeOutputName,
} from './lib/core.js'
import {
  DEFAULT_MEDIA_ROOTS,
  MAX_EMBED_BYTES,
  expandHome,
  looksLikeImagePath,
  readEmbeddableImage,
} from './lib/media.js'
import { BridgeClient } from './lib/rpc.js'

/** bba_job_wait 默认硬超时（毫秒）。 */
const JOB_WAIT_DEFAULT_MS = 180_000
/** bba_job_wait 最大硬超时（毫秒）。 */
const JOB_WAIT_MAX_MS = 600_000
/** bba_job_wait 轮询间隔（毫秒）。 */
const JOB_WAIT_POLL_MS = 2_000
/** 在途任务超过这个时长后不再占用并发名额（毫秒）。 */
const ACTIVE_JOB_TTL_MS = 2 * 60 * 60 * 1000
/** 环境变量兜底口令（设置页不可用时用）。 */
const TOKEN_ENV_VAR = 'BIGBOTART_REMOTE_TOKEN'

/** 终态任务：不再占用并发名额。 */
const TERMINAL_STATUS = new Set(['succeeded', 'failed', 'cancelled'])

/**
 * 插件配置。
 *
 * 全部字段标 `volatile`：DSH 的设置表单只暴露 volatile 字段，改动会热更新到运行中的插件，
 * 不需要重启 DSH。`defaults.*` 留空表示「不覆盖」，由 BigBotArt 用它自己的内部默认。
 */
export const Config = z.object({
  /** BigBotArt 远程访问地址。 */
  baseUrl: z.string().default(DEFAULT_BASE_URL).volatile(),
  /** 远程访问口令（BigBotArt 设置页生成）。volatile：不随仓库分发。 */
  accessToken: z.string().default('').volatile(),
  /**
   * 本机令牌文件路径（BigBotArt 远程访问启动时生成，权限 0600）。
   * 留空自动用 `<BIGBOTART_HOME 或 ~/.bigbotart>/remote-local-token.json`；
   * 只接受本机回环连接，免去手工粘贴口令。
   */
  localTokenPath: z.string().default('').volatile(),
  /** 面板默认参数：单次工具入参 > 这里 > BigBotArt 内部默认。 */
  defaults: z.object({
    video: z.object({
      tier: z.union(['preview', 'draft', 'default', 'reference']).default('default'),
      aspect: z.union(['16:9', '9:16', '1:1', '4:3', '3:4']).default('16:9'),
      seconds: z.number().default(5),
      accelEnabled: z.boolean().default(false),
      secondPass: z.boolean().default(false),
    }),
    imageGenerate: z.object({
      /** 留空 = 跟随 BigBotArt 设置页「工具模型」。 */
      model: z.string().default(''),
      /** 非空时优先于 model；用于手填 App 列表之外的模型 id。 */
      customModel: z.string().default(''),
      width: z.number().default(1024),
      height: z.number().default(1024),
      /** 留空 = 跟随模型（如 H3 固定 6 步）。 */
      steps: z.number(),
      guidance: z.number(),
      seed: z.number(),
    }),
    imageEdit: z.object({
      mode: z.union(['instruction', 'img2img', 'inpaint', 'outpaint']).default('instruction'),
      model: z.string().default(''),
      customModel: z.string().default(''),
      outputResolution: z.number(),
      /** 留空 = 跟随参考图尺寸。 */
      width: z.number(),
      height: z.number(),
    }),
    audio: z.object({
      voiceMode: z.union(['design', 'clone']).default('design'),
      voiceProfile: z.string().default(''),
      speed: z.number().default(1),
      language: z.string().default('auto'),
    }),
  }).volatile(),
  /** 真实跑意愿位。只作为标志传给 BigBotArt，绝不改动 dry-run。 */
  allowRealIntent: z.boolean().default(false).volatile(),
  /** 本地并发闸（0 = 不限）。 */
  maxConcurrency: z.number().default(2).volatile(),
  /** 本地每日提交闸（0 = 不限）。 */
  dailyLimit: z.number().default(20).volatile(),
  /** 任务成功后把图片直接回显到 DSH 聊天（PNG/JPEG/WebP/GIF）。 */
  attachImages: z.boolean().default(true).volatile(),
  /** 允许回显的产物根目录；默认 BigBotArt 的 outputs。 */
  mediaRoots: z.array(z.string()).default([...DEFAULT_MEDIA_ROOTS]).volatile(),
})

/** 依赖的工具注册服务。 */
export const inject = ['tools']

/**
 * 工具输出声明：模型看到的是 JSON 文本。
 * @param schema - 输出 JSON Schema
 * @returns 工具输出声明
 */
function outputOf(schema) {
  return {
    schema,
    render: (_args, value) => contentOf(value),
  }
}

/**
 * 把工具返回值转成模型看到的内容块。
 *
 * `image` 是 Host 写进 DSH 附件后的引用：它要作为独立的 image 块交给界面回显，
 * 不能塞进 JSON 文本（附件 id 对模型没有意义，还会放大日志）。
 * @param value - 工具返回值
 * @returns 内容块数组
 */
function contentOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
  }
  const { image, ...rest } = value
  const text = JSON.stringify(rest, null, 2)
  return image ? [{ type: 'text', text }, { type: 'image', attachment: image }] : [{ type: 'text', text }]
}

/** 提交类工具的输出形状。 */
const submitOutput = outputOf({
  type: 'object',
  properties: {
    jobId: { type: 'string' },
    status: { type: 'string' },
    kind: { type: 'string' },
    externalRef: { type: 'string' },
    queuePos: { type: 'number' },
    next: { type: 'string' },
  },
})

/** 查询类工具的输出形状。 */
const jobOutput = outputOf({
  type: 'object',
  properties: {
    jobId: { type: 'string' },
    status: { type: 'string' },
    kind: { type: 'string' },
    progress: { type: 'number' },
    stage: { type: 'string' },
    resultPath: { type: 'string' },
    executionMode: { type: 'string' },
    error: { type: 'string' },
    externalRef: { type: 'string' },
    timedOut: { type: 'boolean' },
    /** 成功图片的 DSH 附件引用（由 render 转成 image 内容块）。 */
    image: { type: 'object' },
    /** 图片回显失败的原因；任务本身仍可能是成功的。 */
    imageError: { type: 'string' },
    next: { type: 'string' },
  },
})

/** 探测工具的输出形状。 */
const probeOutput = outputOf({
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    baseUrl: { type: 'string' },
    renderMode: { type: 'string' },
    defaultTier: { type: 'string' },
    toolModels: { type: 'object' },
    remoteAccess: { type: 'object' },
    authMode: { type: 'string' },
    localTokenPath: { type: 'string' },
    next: { type: 'string' },
  },
})

/**
 * 去掉结果里的 undefined：工具的规范返回值必须是无损 JSON。
 * @param value - 原始值
 * @returns 去掉 undefined 后的值
 */
function compact(value) {
  if (Array.isArray(value)) return value.map(compact)
  if (value !== null && typeof value === 'object') {
    const result = {}
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue
      result[key] = compact(child)
    }
    return result
  }
  return value
}

/**
 * 等一段时间；调用方取消时立即结束。
 * @param ms - 毫秒
 * @param signal - 取消信号
 * @returns 等待结束
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 插件主体。
 * @param ctx - Cordis 上下文
 * @param config - 插件配置（volatile 字段是引用，用 .get() 读实时值）
 */
export function apply(ctx, config) {
  /** 本地安全闸。 */
  const gate = new SafetyGate({
    limits: () => ({
      maxConcurrency: readConfig(config.maxConcurrency),
      dailyLimit: readConfig(config.dailyLimit),
    }),
  })

  /** 在途任务：jobId → 提交时间。 */
  const activeJobs = new Map()

  /** @returns 当前 BigBotArt 地址 */
  const baseUrlOf = () => String(readConfig(config.baseUrl) ?? DEFAULT_BASE_URL) || DEFAULT_BASE_URL

  /** @returns 远程访问口令（设置页优先，其次环境变量） */
  const tokenOf = () => {
    const fromConfig = String(readConfig(config.accessToken) ?? '').trim()
    if (fromConfig.length > 0) return fromConfig
    const fromEnv = String(process.env[TOKEN_ENV_VAR] ?? '').trim()
    return fromEnv
  }

  /** @returns 面板默认参数 */
  /**
   * 面板默认参数。`customModel` 是设置页的「手填模型 id」：非空时覆盖 select 的 model，
   * 并在合并前摘掉，避免把 UI 专用字段当参数发给 BigBotArt。
   * @returns 可直接合并的默认参数
   */
  const defaultsOf = () => {
    const raw = readConfig(config.defaults) ?? {}
    const normalizeImage = (group) => {
      if (!group || typeof group !== 'object') return group
      const next = { ...group }
      const custom = String(next.customModel ?? '').trim()
      if (custom) next.model = custom
      delete next.customModel
      return next
    }
    return {
      ...raw,
      imageGenerate: normalizeImage(raw.imageGenerate),
      imageEdit: normalizeImage(raw.imageEdit),
    }
  }

  /** @returns 本机令牌文件路径；未显式配置时按 BIGBOTART_HOME / ~/.bigbotart 推断 */
  const localTokenPathOf = () => {
    const configured = String(readConfig(config.localTokenPath) ?? '').trim()
    if (configured) return expandHome(configured)
    const envHome = String(process.env.BIGBOTART_HOME ?? '').trim()
    const base = envHome ? expandHome(envHome) : join(homedir(), '.bigbotart')
    return join(base, 'remote-local-token.json')
  }

  /** @returns 本机令牌；文件缺失/损坏/被轮换后返回空串 */
  const localTokenOf = () => {
    try {
      const file = localTokenPathOf()
      if (!existsSync(file)) return ''
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      return parsed && typeof parsed.token === 'string' ? parsed.token : ''
    } catch {
      return ''
    }
  }

  /** @returns 当前凭据种类（口令优先） */
  const authModeOf = () => (tokenOf() ? 'passphrase' : localTokenOf() ? 'local-token' : 'none')

  /** @returns 是否带真实跑意愿位 */
  const allowRealIntentOf = () => readConfig(config.allowRealIntent) === true

  /** @returns 一个新客户端（每次调用重新读地址与凭据，改设置/轮换令牌立即生效） */
  const clientOf = () => {
    const passphrase = tokenOf()
    return new BridgeClient({
      baseUrl: baseUrlOf(),
      accessToken: passphrase,
      // 口令优先；没填口令才读本机令牌。
      localToken: passphrase ? '' : localTokenOf(),
    })
  }

  /**
   * 释放已经结束（或过期）的在途任务名额。
   */
  function sweepActiveJobs() {
    const now = Date.now()
    for (const [jobId, submittedAt] of [...activeJobs.entries()]) {
      if (now - submittedAt > ACTIVE_JOB_TTL_MS) {
        activeJobs.delete(jobId)
        gate.release()
      }
    }
  }

  /**
   * 记录一个在途任务；观察到终态时释放名额。
   * @param jobId - 任务 id
   * @param job - 任务对象
   */
  function trackJob(jobId, job) {
    if (!jobId) return
    if (job && TERMINAL_STATUS.has(job.status)) {
      if (activeJobs.delete(jobId)) gate.release()
      return
    }
    if (!activeJobs.has(jobId)) activeJobs.set(jobId, Date.now())
  }

  /**
   * 统一的 RPC 调用：把 BigBotArt 原文 + 中文提示一起抛出去。
   * @param method - RPC 方法名
   * @param params - 方法参数
   * @param signal - 取消信号
   * @returns 方法返回值
   */
  async function call(method, params, signal) {
    try {
      return await clientOf().call(method, params, signal)
    } catch (error) {
      throw new Error(describeBridgeFailure(error, { baseUrl: baseUrlOf() }))
    }
  }

  /**
   * 提交一个任务并立刻返回（不等待出片）。
   * @param kind - 任务种类
   * @param request - bridgeSubmit 请求体
   * @param exec - 工具执行上下文
   * @returns 提交结果
   */
  async function submit(kind, request, exec) {
    const reservation = gate.reserve()
    if (!reservation.ok) throw new Error(reservation.reason)
    try {
      const result = await call('bridgeSubmit', [request], exec?.signal)
      const job = result?.job ?? {}
      const jobId = String(result?.jobId ?? job.id ?? '')
      trackJob(jobId, job)
      return {
        jobId,
        status: typeof job.status === 'string' ? job.status : 'queued',
        kind,
        ...(request.externalRef === undefined ? {} : { externalRef: request.externalRef }),
        ...(typeof job.queuePos === 'number' ? { queuePos: job.queuePos } : {}),
        next: '任务已提交。用 bba_job_status 查进度；短任务（图片/音频）可用 bba_job_wait 等结果，视频请勿等待。',
      }
    } catch (error) {
      gate.rollback()
      throw error
    }
  }

  /**
   * 读取一个任务。
   * @param jobId - 任务 id
   * @param signal - 取消信号
   * @returns 任务对象
   */
  async function statusOf(jobId, signal) {
    const job = await call('bridgeStatus', [jobId], signal)
    if (!job) throw new Error(`BigBotArt 里没有这个任务：${jobId}。请确认 jobId 是否正确（可用 bba_job_status 逐个核对）。`)
    trackJob(String(jobId), job)
    return job
  }

  /** 已写入 DSH 附件的图片引用（按产物路径缓存，重复查询不重复入库）。 */
  const imageCache = new Map()

  /** @returns 是否开启图片回显 */
  const attachImagesOf = () => readConfig(config.attachImages) !== false

  /** @returns 允许读取的产物根目录 */
  const mediaRootsOf = () => {
    const roots = readConfig(config.mediaRoots)
    return Array.isArray(roots) && roots.length > 0 ? roots : DEFAULT_MEDIA_ROOTS
  }

  /**
   * 任务成功时把图片写进 DSH 附件，让界面在聊天里直接回显。
   *
   * 图片回显是增强，不是任务本身：读文件或写附件失败只记 `imageError`，
   * 绝不让一次成功的查询变成失败（否则用户既看不到图，也看不到任务结果）。
   * @param payload - 工具准备返回的任务载荷
   * @returns 带上 image / imageError 的载荷
   */
  async function echoImage(payload) {
    if (!attachImagesOf()) return payload
    if (!payload || payload.status !== 'succeeded' || typeof payload.resultPath !== 'string') return payload
    const key = payload.resultPath
    const cached = imageCache.get(key)
    if (cached) return { ...payload, image: cached }
    /* 任务记录里的 resultPath 由 BigBotArt 写入，属于可信来源；把它所在目录一并允许，
       兼容用户在 BigBotArt .env 里把 outputs 改到仓库目录（否则白名单会误拦自己的产物）。 */
    const roots = mediaRootsOf()
    const resultDir = dirname(payload.resultPath)
    const allowed = roots.includes(resultDir) ? roots : [...roots, resultDir]
    const opened = readEmbeddableImage(payload.resultPath, allowed, MAX_EMBED_BYTES)
    if (!opened.ok) {
      // 视频/音频产物本来就不内嵌；只有「看起来是图片却读不了」才把原因写回去。
      return looksLikeImagePath(payload.resultPath) ? { ...payload, imageError: opened.reason } : payload
    }
    const attachments = ctx.get('attachments')
    if (!attachments || typeof attachments.saveImage !== 'function') {
      return { ...payload, imageError: '当前 DSH 未挂载附件服务（attachments），图片无法直接回显；产物路径仍可用。' }
    }
    try {
      const ref = await attachments.saveImage({
        data: opened.bytes,
        mediaType: opened.mediaType,
        name: opened.name,
      })
      imageCache.set(key, ref)
      return { ...payload, image: ref }
    } catch (error) {
      return { ...payload, imageError: `图片已生成，但写入 DSH 附件失败：${rawMessage(error)}` }
    }
  }

  /**
   * 提交类工具的公共实现：合并参数 → 组装请求 → 提交。
   * @param kind - 任务种类
   * @param args - 工具入参
   * @param exec - 工具执行上下文
   * @param extra - 额外请求片段（inputs 等）
   * @returns 提交结果
   */
  async function submitWith(kind, args, exec, extra = {}) {
    const group = GROUP_OF_KIND[kind]
    const groupDefaults = defaultsOf()[group] ?? {}
    const params = mergeParams(kind, groupDefaults, args)
    if (kind === 'image.edit' && ('width' in params) !== ('height' in params)) {
      throw new Error('图片编辑的宽高必须成对给出（width 与 height 同时给或同时不给）。请修正后重试。')
    }
    if (kind.startsWith('audio') && args?.outputName !== undefined) {
      params.outputName = sanitizeOutputName(args.outputName, 'bba-output')
    }
    if (allowRealIntentOf() || args?.allowRealIntent === true) {
      // 意愿位：只声明「用户想要真实跑」，BigBotArt 的渲染模式（dry-run / real）不受本插件影响。
      params.allowRealIntent = true
    }
    const request = buildSubmitRequest({
      kind,
      ...extra,
      params,
      externalRef: externalRefOf(exec?.agent?.id),
    })
    return submit(kind, request, exec)
  }

  /**
   * 探测连接与能力。
   * @param signal - 取消信号
   * @returns 探测结果
   */
  async function probe(signal) {
    const settings = await call('getSettings', [], signal)
    let remoteAccess
    try {
      const status = await call('remoteAccessStatus', [], signal)
      if (status && typeof status === 'object') {
        remoteAccess = {
          enabled: status.enabled === true,
          listening: status.listening === true,
          port: typeof status.port === 'number' ? status.port : undefined,
          hasPassphrase: status.hasPassphrase === true,
          ...(typeof status.error === 'string' && status.error.length > 0 ? { error: status.error } : {}),
        }
      }
    } catch (error) {
      // call() 已经把 BigBotArt 原文 + 中文提示拼好了，这里不再二次包装。
      remoteAccess = { error: error instanceof Error ? error.message : String(error) }
    }
    return {
      ok: true,
      baseUrl: baseUrlOf(),
      ...(settings && typeof settings === 'object' ? { renderMode: settings.renderMode } : {}),
      ...(settings && typeof settings === 'object' ? { defaultTier: settings.defaultTier } : {}),
      ...(settings && typeof settings === 'object' && settings.toolModels ? { toolModels: settings.toolModels } : {}),
      ...(remoteAccess === undefined ? {} : { remoteAccess }),
      authMode: authModeOf(),
      localTokenPath: localTokenPathOf(),
      next: '连接可用。提交任务用 bba_video_generate / bba_image_generate / bba_image_edit / bba_audio_tts / bba_audio_dub。',
    }
  }

  /** 工具注册：所有注册都挂在 ctx.effect 上，插件卸载时自动清理。 */
  const register = (definition) => ctx.effect(
    () => ctx.tools.register({
      ...definition,
      // 规范返回值必须是无损 JSON：统一去掉 undefined。
      execute: async (args, exec) => compact(await definition.execute(args, exec)),
    }),
    `bigbotart: register tool ${definition.name}`,
  )

  register({
    name: 'bba_probe',
    description: '探测本机 BigBotArt 远程访问是否可用：返回连接状态、渲染模式（dry-run/real）与工具模型绑定。不生成任何媒体。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: probeOutput,
    execute: async (_args, exec) => probe(exec?.signal),
    isConcurrencySafe: () => true,
  })

  register({
    name: 'bba_image_generate',
    description: '用 BigBotArt 生成一张图片（文生图）。提交后立刻返回 jobId；图片完成后调用 bba_job_wait 等结果，图片会直接显示在聊天中。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '图片提示词（必填）' },
        title: { type: 'string', description: '任务标题（可选）' },
        model: { type: 'string', description: '图片模型（可选；留空用 BigBotArt 工具模型绑定）' },
        width: { type: 'number', description: '宽度（可选）' },
        height: { type: 'number', description: '高度（可选）' },
        steps: { type: 'number', description: '采样步数（可选）' },
        guidance: { type: 'number', description: '引导强度（可选）' },
        seed: { type: 'number', description: '随机种子（可选）' },
        allowRealIntent: { type: 'boolean', description: '声明用户想要真实跑（只作意愿位，dry-run 由 BigBotArt 决定）' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: submitOutput,
    execute: async (args, exec) => submitWith('image.generate', args, exec, { prompt: args?.prompt }),
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_image_edit',
    description: '用 BigBotArt 编辑图片（指令编辑 / 图生图 / 局部重绘 / 扩图）。需要 BigBotArt 资产 id；提交后立刻返回 jobId；完成后用 bba_job_wait 取回结果，图片会直接显示在聊天中。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '编辑指令（必填）' },
        images: { type: 'array', items: { type: 'string' }, description: '输入图片的 BigBotArt 资产 id（必填）' },
        mask: { type: 'string', description: '遮罩图片资产 id（inpaint 模式需要）' },
        mode: { type: 'string', enum: ['instruction', 'img2img', 'inpaint', 'outpaint'], description: '编辑模式（可选）' },
        model: { type: 'string', description: '图片模型（可选）' },
        width: { type: 'number', description: '输出宽度（与 height 成对给出）' },
        height: { type: 'number', description: '输出高度（与 width 成对给出）' },
        outputResolution: { type: 'number', description: '输出长边分辨率（可选）' },
        title: { type: 'string', description: '任务标题（可选）' },
        allowRealIntent: { type: 'boolean', description: '声明用户想要真实跑（只作意愿位）' },
      },
      required: ['prompt', 'images'],
      additionalProperties: false,
    },
    output: submitOutput,
    execute: async (args, exec) => submitWith('image.edit', args, exec, {
      prompt: args?.prompt,
      title: args?.title,
      inputs: {
        images: Array.isArray(args?.images) ? args.images : [],
        ...(args?.mask ? { mask: args.mask } : {}),
      },
    }),
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_video_generate',
    description: '用 BigBotArt 生成一段视频（一镜）。视频可能需要几分钟到几十分钟：提交后立刻返回 jobId，不要等待，用 bba_job_status 轮询。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '视频提示词（必填）' },
        title: { type: 'string', description: '任务标题（可选）' },
        tier: { type: 'string', enum: ['preview', 'draft', 'default', 'reference'], description: '质量档（可选）' },
        aspect: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3', '3:4'], description: '画面比例（可选）' },
        seconds: { type: 'number', description: '时长秒数（可选）' },
        accelEnabled: { type: 'boolean', description: '是否启用加速 LoRA（可选）' },
        secondPass: { type: 'boolean', description: '是否二次采样（可选）' },
        allowRealIntent: { type: 'boolean', description: '声明用户想要真实跑（只作意愿位）' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: submitOutput,
    execute: async (args, exec) => submitWith('video.shot', args, exec, { prompt: args?.prompt, title: args?.title }),
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_audio_tts',
    description: '用 BigBotArt 做文生语音（可选音色克隆）。提交后立刻返回 jobId；用 bba_job_wait 等短任务结果。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要朗读的文本（必填）' },
        voiceMode: { type: 'string', enum: ['design', 'clone'], description: '音色模式（可选）' },
        voiceProfile: { type: 'string', description: '音色档位名（可选）' },
        speed: { type: 'number', description: '语速（可选）' },
        language: { type: 'string', description: '语言（可选，如 zh / en / auto）' },
        outputName: { type: 'string', description: '输出文件名（可选，会做路径清洗）' },
        title: { type: 'string', description: '任务标题（可选）' },
        allowRealIntent: { type: 'boolean', description: '声明用户想要真实跑（只作意愿位）' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: submitOutput,
    execute: async (args, exec) => submitWith('audio.tts', args, exec, { text: args?.text, title: args?.title }),
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_audio_dub',
    description: '用 BigBotArt 给视频配音（需要视频资产 id）。提交后立刻返回 jobId；用 bba_job_wait 等短任务结果。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '配音文本（必填）' },
        videos: { type: 'array', items: { type: 'string' }, description: '视频的 BigBotArt 资产 id（必填）' },
        voiceMode: { type: 'string', enum: ['design', 'clone'], description: '音色模式（可选）' },
        voiceProfile: { type: 'string', description: '音色档位名（可选）' },
        speed: { type: 'number', description: '语速（可选）' },
        language: { type: 'string', description: '语言（可选）' },
        outputName: { type: 'string', description: '输出文件名（可选，会做路径清洗）' },
        title: { type: 'string', description: '任务标题（可选）' },
        allowRealIntent: { type: 'boolean', description: '声明用户想要真实跑（只作意愿位）' },
      },
      required: ['text', 'videos'],
      additionalProperties: false,
    },
    output: submitOutput,
    execute: async (args, exec) => submitWith('audio.dub', args, exec, {
      text: args?.text,
      title: args?.title,
      inputs: { videos: Array.isArray(args?.videos) ? args.videos : [] },
    }),
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_job_status',
    description: '查询一个 BigBotArt 任务的状态、进度与产物路径。',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: '任务 id（必填）' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    output: jobOutput,
    execute: async (args, exec) => {
      sweepActiveJobs()
      const job = await statusOf(String(args?.jobId ?? ''), exec?.signal)
      const payload = {
        jobId: String(job.id ?? args?.jobId ?? ''),
        status: job.status,
        kind: job.kind,
        progress: typeof job.progress === 'number' ? job.progress : undefined,
        stage: job.stage,
        resultPath: job.resultPath,
        executionMode: job.executionMode,
        error: job.error,
        externalRef: job.externalRef,
        next: TERMINAL_STATUS.has(job.status)
          ? '任务已结束。产物路径见 resultPath；图片会附在本条结果里，可直接在聊天中查看。'
          : '任务仍在进行，稍后用 bba_job_status 再查一次。',
      }
      return echoImage(payload)
    },
    // 会改插件本地的在途任务表（释放名额），不算并发安全。
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_job_cancel',
    description: '取消一个还在进行中的 BigBotArt 任务。',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: '任务 id（必填）' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    output: jobOutput,
    execute: async (args, exec) => {
      const jobId = String(args?.jobId ?? '')
      const result = await call('bridgeCancel', [jobId], exec?.signal)
      if (result && result.ok === true) trackJob(jobId, result.job)
      return {
        jobId,
        ok: result?.ok === true,
        status: result?.job?.status,
        error: result?.error,
        next: result?.ok === true ? '已请求取消。' : '取消未成功，请看 error 原文。',
      }
    },
    // 同样会改在途任务表。
    isConcurrencySafe: () => false,
  })

  register({
    name: 'bba_job_wait',
    description: '等待一个短任务（图片 / 语音）出结果，带硬超时（默认 180 秒）。成功后返回产物路径，图片会直接回显在聊天中；超时返回当前进度，不会假装成功；视频任务请用 bba_job_status 轮询。',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: '任务 id（必填）' },
        timeoutMs: { type: 'number', description: '最长等待毫秒数（可选，默认 180000，上限 600000）' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    output: jobOutput,
    execute: async (args, exec) => {
      const jobId = String(args?.jobId ?? '')
      const requested = Number(args?.timeoutMs)
      const timeoutMs = Math.min(
        Math.max(Number.isFinite(requested) && requested > 0 ? requested : JOB_WAIT_DEFAULT_MS, 1_000),
        JOB_WAIT_MAX_MS,
      )
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const job = await statusOf(jobId, exec?.signal)
        if (job.kind === 'video.shot') {
          throw new Error('视频任务可能要几十分钟，bba_job_wait 不适合。请改用 bba_job_status 轮询进度。')
        }
        if (TERMINAL_STATUS.has(job.status)) {
          return echoImage({
            jobId,
            status: job.status,
            kind: job.kind,
            progress: typeof job.progress === 'number' ? job.progress : undefined,
            stage: job.stage,
            resultPath: job.resultPath,
            executionMode: job.executionMode,
            error: job.error,
            timedOut: false,
            next: job.status === 'succeeded'
              ? '任务已完成。图片已附在本条结果里，可直接在聊天中查看；产物路径见 resultPath。'
              : '任务已结束但没有成功，请看 error 原文。',
          })
        }
        if (Date.now() >= deadline) {
          return {
            jobId,
            status: job.status,
            kind: job.kind,
            progress: typeof job.progress === 'number' ? job.progress : undefined,
            stage: job.stage,
            timedOut: true,
            next: `等待超过 ${Math.round(timeoutMs / 1000)} 秒仍未结束，这是当前进度，不是成功结果。请稍后用 bba_job_status 再查。`,
          }
        }
        await sleep(JOB_WAIT_POLL_MS, exec?.signal)
      }
    },
    isConcurrencySafe: () => false,
  })

  // 人类命令：/bba-probe。commands 服务是可选依赖，拿不到就不注册（工具仍然可用）。
  ctx.inject(['commands'], (child) => {
    child.effect(() => child.commands.register({
      name: 'bba-probe',
      description: '探测本机 BigBotArt 远程访问连接状态（BigBotArt 桥接插件）',
      handler: async (invocation) => {
        try {
          const result = await probe(invocation?.signal)
          const remote = result.remoteAccess ?? {}
          const lines = [
            `BigBotArt 连接正常：${result.baseUrl}`,
            `渲染模式：${result.renderMode ?? '未知'}（dry-run / real 由 BigBotArt 设置页决定）`,
            `默认档位：${result.defaultTier ?? '未知'}`,
            `远程访问：${remote.enabled === true ? '已开启' : '未开启'}${typeof remote.port === 'number' ? ` · 端口 ${remote.port}` : ''}`,
            `凭据：${result.authMode === 'passphrase' ? '访问口令' : result.authMode === 'local-token' ? '本机令牌（免粘贴）' : '未配置'} · ${result.localTokenPath}`,
            `工具模型：${result.toolModels ? JSON.stringify(result.toolModels) : '未配置（走 BigBotArt 内置默认）'}`,
          ]
          return { kind: 'success', text: lines.join('\n') }
        } catch (error) {
          // probe() 抛出的错误已经带 BigBotArt 原文 + 中文提示，不再二次包装。
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'bigbotart: register /bba-probe command')
  })
}
