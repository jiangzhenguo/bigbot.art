/**
 * 回显图片的受控读取：只允许产物根目录下的常规图片，按文件魔数识别真实格式。
 *
 * 这里刻意只依赖 node 内置模块，便于 `node --test` 直接覆盖路径白名单、魔数与大小限制；
 * 不 import Cordis，也不读 DSH 附件服务（那是 Host 的事）。
 */

import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, resolve, sep } from 'node:path'

/** 单张图允许读入内存的上限（真正的附件限制由 DSH 附件服务再判一次）。 */
export const MAX_EMBED_BYTES = 64 * 1024 * 1024

/** 默认允许回显的产物根：BigBotArt 的 outputs 目录。 */
export const DEFAULT_MEDIA_ROOTS = [resolve(homedir(), '.bigbotart', 'outputs')]

/** 图片扩展名（只用于「看起来是不是图片」的判断；真实类型看魔数）。 */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

/**
 * 展开路径里的 `~`。
 * @param value - 配置或调用方给的路径
 * @param home - 用户主目录（测试可注入）
 * @returns 绝对路径
 */
export function expandHome(value, home = homedir()) {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  if (raw === '~') return home
  if (raw.startsWith('~/')) return resolve(home, raw.slice(2))
  return resolve(raw)
}

/**
 * 路径是否等于根或位于根之下（前缀按目录边界比较，避免 /out2 命中 /out）。
 * @param file - 文件路径
 * @param root - 根目录
 * @returns 是否在根下
 */
export function isUnderRoot(file, root) {
  const f = resolve(file)
  const r = resolve(root)
  return f === r || f.startsWith(r + sep)
}

/**
 * 解析 realpath；不存在或不可读时返回 null。
 * @param value - 路径
 * @returns realpath 或 null
 */
function realOrNull(value) {
  try {
    return realpathSync(value)
  } catch {
    return null
  }
}

/**
 * 解析后是否落在任一媒体根内（符号链接按真实路径判定）。
 * @param file - 文件路径
 * @param roots - 允许的根目录
 * @returns 是否允许读取
 */
export function withinMediaRoots(file, roots = DEFAULT_MEDIA_ROOTS) {
  const target = realOrNull(file)
  if (!target) return false
  for (const root of roots ?? []) {
    const resolvedRoot = realOrNull(expandHome(root))
    if (resolvedRoot && isUnderRoot(target, resolvedRoot)) return true
  }
  return false
}

/**
 * 扩展名看起来是不是图片。只用于区分「本该是图片却读失败」与「视频/音频不参与回显」。
 * @param filePath - 文件路径
 * @returns 是否像图片
 */
export function looksLikeImagePath(filePath) {
  return IMAGE_EXTENSIONS.has(extname(String(filePath ?? '')).toLowerCase())
}

/**
 * 按文件签名识别图片类型；不信任扩展名。
 * @param bytes - 文件头字节
 * @returns MIME 或 null
 */
export function sniffImageMediaType(bytes) {
  if (!bytes || bytes.length < 4) return null
  const at = (offset) => (offset < bytes.length ? bytes[offset] : -1)
  if (
    bytes.length >= 8
    && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47
    && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
  ) return 'image/png'
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  const ascii = (offset, value) => {
    if (bytes.length < offset + value.length) return false
    for (let i = 0; i < value.length; i += 1) {
      if (at(offset + i) !== value.charCodeAt(i)) return false
    }
    return true
  }
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  return null
}

/**
 * 读取一张可回显的图片。
 *
 * 返回原因而不是抛错：调用方要把「图片没回显」写进工具结果，而不是让查询任务本身失败。
 * @param filePath - 产物绝对路径
 * @param roots - 允许的产物根
 * @param maxBytes - 读入上限
 * @returns 成功时的字节/类型/文件名，失败时的原因
 */
export function readEmbeddableImage(filePath, roots = DEFAULT_MEDIA_ROOTS, maxBytes = MAX_EMBED_BYTES) {
  const raw = String(filePath ?? '').trim()
  if (!raw) return { ok: false, reason: '产物路径为空' }
  let info
  try {
    info = statSync(raw)
  } catch {
    return { ok: false, reason: `产物文件不存在：${raw}` }
  }
  if (!withinMediaRoots(raw, roots)) {
    return { ok: false, reason: `产物不在允许回显的目录内：${raw}（可在插件设置 mediaRoots 里加入该目录）` }
  }
  if (!info.isFile()) return { ok: false, reason: `产物不是常规文件：${raw}` }
  if (info.size <= 0) return { ok: false, reason: `产物文件为空：${raw}` }
  if (maxBytes > 0 && info.size > maxBytes) {
    return { ok: false, reason: `产物太大（${info.size} 字节，上限 ${maxBytes}）` }
  }
  let bytes
  try {
    bytes = readFileSync(raw)
  } catch (error) {
    return { ok: false, reason: `产物读取失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const mediaType = sniffImageMediaType(bytes)
  if (!mediaType) return { ok: false, reason: `产物不是可回显的图片（PNG/JPEG/WebP/GIF）：${raw}` }
  return { ok: true, bytes, mediaType, name: basename(raw), size: bytes.byteLength }
}
