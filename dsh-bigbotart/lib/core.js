/**
 * BigBotArt 桥接的纯逻辑：参数合并、安全闸计数、输出名清洗、错误文案。
 *
 * 这个模块刻意不 import 任何运行时（不依赖 schemastery / cordis / node 内置模块），
 * 以便 `node --test` 直接单测，也让 Host 与测试共用同一份规则。
 */

/** BigBotArt 远程访问默认地址。 */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:47321'

/** 任务种类 → 允许透传给 BigBotArt 的参数白名单。白名单之外的键一律丢弃。 */
export const PARAM_ALLOWLIST = {
  'video.shot': ['tier', 'aspect', 'seconds', 'accelEnabled', 'secondPass'],
  'image.generate': ['model', 'width', 'height', 'steps', 'guidance', 'seed'],
  'image.edit': ['mode', 'model', 'outputResolution', 'width', 'height'],
  'audio.tts': ['voiceMode', 'voiceProfile', 'speed', 'language', 'outputName'],
  'audio.dub': ['voiceMode', 'voiceProfile', 'speed', 'language', 'outputName'],
}

/** 任务种类 → config.defaults 里的分组名。 */
export const GROUP_OF_KIND = {
  'video.shot': 'video',
  'image.generate': 'imageGenerate',
  'image.edit': 'imageEdit',
  'audio.tts': 'audio',
  'audio.dub': 'audio',
}

/**
 * 判断一个参数是否「有值」。
 * 空字符串与 null / undefined 都算没给：没给的键不写进 params，
 * BigBotArt 于是用它自己的内部默认（第三级）。
 * @param value - 候选参数值
 * @returns 是否应当透传
 */
export function isPresent(value) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  return true
}

/**
 * 合并三级参数：单次工具入参 > config.defaults 面板默认 > BigBotArt 内部默认。
 * 第三级靠「不写这个键」实现，所以返回对象里只含有前两级真正给过的键。
 * @param kind - BigBotArt 任务种类
 * @param groupDefaults - config.defaults 里对应分组的值
 * @param callArgs - 本次工具调用的入参
 * @returns 合并后的 params（可直接作为 bridgeSubmit 的 params）
 */
export function mergeParams(kind, groupDefaults, callArgs) {
  const allowed = PARAM_ALLOWLIST[kind] ?? []
  const merged = {}
  for (const key of allowed) {
    const fromDefaults = groupDefaults?.[key]
    if (isPresent(fromDefaults)) merged[key] = fromDefaults
  }
  for (const key of allowed) {
    const fromCall = callArgs?.[key]
    if (isPresent(fromCall)) merged[key] = fromCall
  }
  return merged
}

/**
 * 清洗音频输出名：只保留字母数字下划线点横线，去掉路径分隔符，限制长度。
 * 与 BigBotArt 侧的 safeOutputName 同口径，避免把路径语义带进产物名。
 * @param value - 调用方给的输出名
 * @param fallback - 空值时的兜底名
 * @returns 清洗后的输出名
 */
export function sanitizeOutputName(value, fallback) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^\w.-]+/g, '_')
    .replace(/^\.+$/, '_')
    .slice(0, 100)
  return cleaned || String(fallback ?? '')
}

/**
 * 把任意异常压成一句可读文本（保留 BigBotArt 原文，不吞错）。
 * @param error - 抛出的值
 * @returns 原文文本
 */
export function rawMessage(error) {
  if (typeof error === 'string') return error
  if (error && typeof error.message === 'string' && error.message.length > 0) return error.message
  if (error === undefined || error === null) return '未知错误'
  try {
    return String(error)
  } catch {
    return '未知错误'
  }
}

/**
 * 根据 BigBotArt 原文给出可执行的中文提示。
 * @param raw - BigBotArt 返回或抛出的原文
 * @param options - 连接信息，用于把地址写进提示
 * @returns 中文提示
 */
export function hintFor(raw, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL
  if (/本机令牌/.test(raw)) {
    if (/回环/.test(raw)) {
      return 'DSH 与 BigBotArt 必须在同一台机器上运行；本机令牌只接受本机回环连接。'
    }
    return '本机令牌已失效（BigBotArt 轮换口令时会一起轮换）。请在 BigBotArt 设置页重新生成口令，或在 DSH 设置里填入访问口令。'
  }
  if (/口令不正确|未登录|401|passphrase/i.test(raw)) {
    return '请在 BigBotArt 设置页「远程访问」里生成并复制口令，粘贴到 DSH 设置的「访问口令」后重试。'
  }
  if (/ECONNREFUSED|ECONNRESET|fetch failed|连接失败|无法连接|fetch\(\) failed/i.test(raw)) {
    return `请确认 BigBotArt 已启动，并在设置页打开「远程访问」（当前地址 ${baseUrl}，默认端口 47321）。`
  }
  if (/模型 .* 不支持|不支持 (image|video|audio)\.[a-z]+/i.test(raw)) {
    return '这个模型不支持当前能力：请在 BigBotArt 设置页「工具模型」改选支持该能力的模型，或在本次调用里显式传入 model。'
  }
  if (/Tailscale 身份不匹配|403|Origin 与 Host 不一致/i.test(raw)) {
    return '远程访问只允许本机或已授权的 Tailscale 设备；请确认 DSH 与 BigBotArt 在同一台机器上运行。'
  }
  if (/远程不支持|未知方法|未找到|不支持这个调用/i.test(raw)) {
    return '当前 BigBotArt 版本不支持这个调用；请升级 BigBotArt 或改用其他能力。'
  }
  return '请按上方 BigBotArt 原文错误排查；如果是参数问题，可在本次调用里显式覆盖参数后重试。'
}

/**
 * 组合 BigBotArt 原文与中文提示：错误信息不吞原文，也不只给空泛提示。
 * @param error - 抛出的值
 * @param options - 连接信息
 * @returns 完整错误文案
 */
export function describeBridgeFailure(error, options = {}) {
  const raw = rawMessage(error)
  return `${raw}\n${hintFor(raw, options)}`
}

/**
 * 把配置里的限流值规整成正整数；非正数表示「不限」。
 * @param value - 配置值
 * @param fallback - 缺省值
 * @returns 规整后的上限
 */
export function normalizeLimit(value, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return 0
  return Math.floor(numeric)
}

/**
 * 本地安全闸：并发上限 + 每日提交上限。
 *
 * 计数只发生在插件本地（Host 进程内存），重启即清零 —— 这是刻意的：
 * 它是「别把本机队列打爆」的护栏，不是配额账本。
 */
export class SafetyGate {
  #active = 0
  #daily = new Map()

  /**
   * @param options - 限流配置
   * @param options.limits - 返回当前上限的函数（配置是 volatile 的，读实时值）
   * @param options.now - 当前时间（毫秒），测试可注入
   */
  constructor(options = {}) {
    this.limits = typeof options.limits === 'function'
      ? options.limits
      : () => ({
        maxConcurrency: options.maxConcurrency,
        dailyLimit: options.dailyLimit,
      })
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
  }

  /**
   * 本地自然日键（按 Host 机器时区）。
   * @param at - 时间戳
   * @returns 日期键
   */
  dayKey(at = this.now()) {
    const date = new Date(at)
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
  }

  /** @returns 当前生效的上限 */
  currentLimits() {
    const limits = this.limits() ?? {}
    return {
      maxConcurrency: normalizeLimit(limits.maxConcurrency, 0),
      dailyLimit: normalizeLimit(limits.dailyLimit, 0),
    }
  }

  /**
   * 今日已提交次数。
   * @param at - 时间戳
   * @returns 次数
   */
  usedToday(at = this.now()) {
    return this.#daily.get(this.dayKey(at)) ?? 0
  }

  /** @returns 当前在途（已提交未确认结束）的任务数 */
  get active() {
    return this.#active
  }

  /**
   * 只检查不占用。
   * @param at - 时间戳
   * @returns { ok: true } 或 { ok: false, reason }
   */
  check(at = this.now()) {
    const { maxConcurrency, dailyLimit } = this.currentLimits()
    if (maxConcurrency > 0 && this.#active >= maxConcurrency) {
      return {
        ok: false,
        reason: `并发任务已达上限（${maxConcurrency} 个）。请等已有任务结束，或在 DSH 设置里调高「最大并发」。`,
      }
    }
    if (dailyLimit > 0 && this.usedToday(at) >= dailyLimit) {
      return {
        ok: false,
        reason: `今日提交次数已达上限（${dailyLimit} 次）。请明天再试，或在 DSH 设置里调高「每日上限」。`,
      }
    }
    return { ok: true }
  }

  /**
   * 占用一个名额（提交前调用）。
   * @param at - 时间戳
   * @returns { ok: true } 或 { ok: false, reason }
   */
  reserve(at = this.now()) {
    const check = this.check(at)
    if (!check.ok) return check
    this.#active += 1
    const key = this.dayKey(at)
    this.#daily.set(key, (this.#daily.get(key) ?? 0) + 1)
    return { ok: true }
  }

  /**
   * 释放一个在途名额（任务结束或提交失败时调用）。
   */
  release() {
    this.#active = Math.max(0, this.#active - 1)
  }

  /**
   * 回滚一次占用（提交失败时调用，不计入今日配额）。
   * @param at - 时间戳
   */
  rollback(at = this.now()) {
    this.release()
    const key = this.dayKey(at)
    const used = (this.#daily.get(key) ?? 0) - 1
    if (used <= 0) this.#daily.delete(key)
    else this.#daily.set(key, used)
  }
}

/**
 * 读取配置值：兼容 volatile 引用（.get()）与普通值两种形态。
 * @param value - 配置字段
 * @returns 实际值
 */
export function readConfig(value) {
  if (value && typeof value.get === 'function') return value.get()
  return value
}

/**
 * 拼 externalRef：会话 id → `dsh-session:<id>`。
 * @param agentId - 当前 Agent（会话）id
 * @returns externalRef，没有会话 id 时返回 undefined
 */
export function externalRefOf(agentId) {
  const id = typeof agentId === 'string' ? agentId.trim() : ''
  return id.length > 0 ? `dsh-session:${id}` : undefined
}

/**
 * 组装 bridgeSubmit 的请求体。
 * @param options - 请求片段
 * @param options.kind - 任务种类
 * @param options.prompt - 提示词
 * @param options.text - 文本（音频）
 * @param options.title - 任务标题
 * @param options.inputs - 资产 id
 * @param options.params - 合并后的参数
 * @param options.externalRef - 会话痕迹
 * @returns 请求体
 */
export function buildSubmitRequest(options) {
  const request = {
    kind: options.kind,
    source: 'dsh',
  }
  if (options.externalRef !== undefined) request.externalRef = options.externalRef
  if (options.title !== undefined && options.title !== '') request.title = options.title
  if (options.prompt !== undefined && options.prompt !== '') request.prompt = options.prompt
  if (options.text !== undefined && options.text !== '') request.text = options.text
  if (options.inputs !== undefined && options.inputs !== null) request.inputs = options.inputs
  if (options.params !== undefined && Object.keys(options.params).length > 0) request.params = options.params
  return request
}
