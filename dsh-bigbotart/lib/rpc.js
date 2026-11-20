/**
 * BigBotArt 远程访问 RPC 客户端。
 *
 * 契约（BigBotArt 侧 `apps/desktop/src/main/remote/server.ts`）：
 * - `POST /session`，请求体 `{ passphrase }`，成功后回 `Set-Cookie: bba_session=<id>`；
 * - `POST /rpc`，请求体 `{ method, params }`，响应 `{ ok: true, result }` 或 `{ ok: false, error }`。
 *
 * 这里只做传输：业务错误原样抛给调用方，由 `lib/core.js` 负责补中文提示。
 */

import { DEFAULT_BASE_URL } from './core.js'

/** 会话 cookie 名（BigBotArt 侧 remote/auth.ts 的 SESSION_COOKIE）。 */
const SESSION_COOKIE = 'bba_session'

/** 默认单次请求超时（毫秒）。 */
const DEFAULT_TIMEOUT_MS = 20_000

/**
 * 归一化地址：去掉尾部斜杠，只允许 http/https。
 * @param value - 用户配置的地址
 * @returns 归一化后的地址
 */
export function normalizeBaseUrl(value) {
  const raw = String(value ?? '').trim() || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`BigBotArt 地址无效：${raw}。请在 DSH 设置里填 http://127.0.0.1:47321 这样的地址。`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`BigBotArt 地址协议无效：${raw}。只支持 http:// 或 https://。`)
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

/**
 * 从 Set-Cookie 头里取出会话 cookie。
 * @param headers - 响应头
 * @returns `name=value` 形式的 cookie，没有则返回 undefined
 */
export function extractSessionCookie(headers) {
  if (!headers) return undefined
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  const candidates = list.length > 0
    ? list
    : [headers.get('set-cookie')].filter((value) => typeof value === 'string' && value.length > 0)
  for (const candidate of candidates) {
    const pair = candidate.split(';')[0]?.trim()
    if (pair && pair.startsWith(`${SESSION_COOKIE}=`)) return pair
  }
  return undefined
}

/**
 * 把两个信号合成一个：任一中止即中止。
 * @param signals - 候选信号
 * @returns 合成信号与清理函数
 */
function combineSignals(signals) {
  const controller = new AbortController()
  const listeners = []
  for (const signal of signals) {
    if (!signal) continue
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    const onAbort = () => controller.abort(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    listeners.push(() => signal.removeEventListener('abort', onAbort))
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const remove of listeners) remove()
    },
  }
}

/** 会话缓存：按「地址 + 口令」记住 cookie，避免每次调用都重新登录。 */
const sessionCache = new Map()

/**
 * 一个 BigBotArt 会话客户端。登录与 RPC 都走本机回环地址。
 */
export class BridgeClient {
  /**
   * @param options - 客户端选项
   * @param options.baseUrl - BigBotArt 地址
   * @param options.accessToken - 远程访问口令（BigBotArt 叫 passphrase）；优先级高于本机令牌
   * @param options.localToken - BigBotArt 写入的本机令牌（仅回环连接可用，免手工粘贴）
   * @param options.fetchImpl - fetch 实现（测试可注入）
   * @param options.timeoutMs - 单次请求超时
   */
  constructor(options = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.accessToken = String(options.accessToken ?? '')
    this.localToken = String(options.localToken ?? '')
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl
    this.cache = options.cache ?? sessionCache
  }

  /** @returns 凭据种类：口令优先，其次本机令牌 */
  get authKind() {
    if (this.accessToken) return 'passphrase'
    if (this.localToken) return 'local-token'
    return 'none'
  }

  /** @returns 当前使用的 fetch 实现（默认全局 fetch，测试可临时替换） */
  get fetch() {
    return this.fetchImpl ?? globalThis.fetch
  }

  /** @returns 会话缓存键 */
  get cacheKey() {
    return `${this.baseUrl}|${this.authKind}|${this.accessToken || this.localToken}`
  }

  /**
   * 读取响应体里的错误文本（BigBotArt 的 `{ ok:false, error }`）。
   * @param response - fetch 响应
   * @returns 错误文本
   */
  async readError(response) {
    try {
      const body = await response.json()
      if (body && typeof body === 'object' && typeof body.error === 'string' && body.error.length > 0) {
        return body.error
      }
      return `HTTP ${response.status}`
    } catch {
      return `HTTP ${response.status}`
    }
  }

  /**
   * 登录并取回会话 cookie。
   * @param signal - 调用方取消信号
   * @returns 会话 cookie
   */
  async login(signal) {
    if (this.authKind === 'none') {
      throw new Error(
        '没有可用的 BigBotArt 凭据：请在 BigBotArt 设置页打开「远程访问」（会生成本机令牌文件），或在 DSH 设置里填入访问口令。',
      )
    }
    const payload = this.authKind === 'passphrase'
      ? { passphrase: this.accessToken }
      : { localToken: this.localToken }
    const combined = combineSignals([signal, AbortSignal.timeout(this.timeoutMs)])
    try {
      const response = await this.fetch(`${this.baseUrl}/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: combined.signal,
      })
      if (!response.ok) {
        throw new Error(await this.readError(response))
      }
      const cookie = extractSessionCookie(response.headers)
      if (!cookie) throw new Error('登录成功但没有拿到会话 cookie')
      return cookie
    } finally {
      combined.dispose()
    }
  }

  /**
   * 取得（并缓存）会话 cookie。
   * @param signal - 调用方取消信号
   * @returns 会话 cookie
   */
  async session(signal) {
    const cached = this.cache.get(this.cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.cookie
    const cookie = await this.login(signal)
    this.cache.set(this.cacheKey, { cookie, expiresAt: Date.now() + 25 * 60 * 60 * 1000 })
    return cookie
  }

  /**
   * 调用一个 RPC 方法。
   *
   * 会话 cookie 只存在内存里；BigBotArt 重启或轮换口令后它会失效。
   * 收到 401 时清掉缓存并重新登录一次，避免插件在旧 cookie 上连续失败。
   * @param method - BigBotArtApi 方法名（如 bridgeSubmit）
   * @param params - 方法参数数组
   * @param signal - 调用方取消信号
   * @returns 方法返回值
   */
  async call(method, params = [], signal) {
    let cookie = await this.session(signal)
    let response = await this.request(method, params, cookie, signal)
    if (response.status === 401) {
      this.cache.delete(this.cacheKey)
      cookie = await this.session(signal)
      response = await this.request(method, params, cookie, signal)
    }
    if (!response.ok) {
      throw new Error(await this.readError(response))
    }
    const body = await response.json()
    if (!body || typeof body !== 'object') {
      throw new Error(`BigBotArt 返回了无法解析的响应（${method}）`)
    }
    if (body.ok !== true) {
      throw new Error(typeof body.error === 'string' && body.error.length > 0 ? body.error : `调用 ${method} 失败`)
    }
    return body.result
  }

  /**
   * 发一个 /rpc 请求（不判断业务结果）。
   * @param method - 方法名
   * @param params - 参数数组
   * @param cookie - 会话 cookie
   * @param signal - 取消信号
   * @returns fetch 响应
   */
  async request(method, params, cookie, signal) {
    const combined = combineSignals([signal, AbortSignal.timeout(this.timeoutMs)])
    try {
      return await this.fetch(`${this.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ method, params }),
        signal: combined.signal,
      })
    } finally {
      combined.dispose()
    }
  }
}

/**
 * 清空会话缓存（口令改了要重新登录时用）。
 */
export function clearSessionCache() {
  sessionCache.clear()
}
