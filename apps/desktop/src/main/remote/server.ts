/**
 * 可选的远程访问 HTTP 服务。默认不监听。
 *
 * 绑 Tailscale IPv4 + 127.0.0.1。没有 Tailscale、也没开中继时不对外监听。
 * 中继开启时即使没有 Tailscale 也只绑 127.0.0.1,供本机隧道回连。绝不绑 0.0.0.0。
 * BIGBOTART_REMOTE_LOOPBACK=1 只绑回环,给没有 Tailscale 的 dry-run 冒烟用。
 *
 * 回到 127.0.0.1 不等于免登录。/rpc 与 /events 要会话 cookie；/media 也接受 Bearer。
 * /mcp 是无状态 Streamable HTTP 端点，接受远程口令/本机令牌 Bearer 或有效会话。
 * 同机程序可以用 remote-local-token.json 里的本机令牌换 cookie(仅回环、非隧道;
 * 见 auth.ts 的 rotateLocalToken),免去手工粘贴口令;网页读不到该文件。
 * 只有带进程内隧道密钥的回环连接,才采信它带来的客户端 IP 和 https。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { WebSocket, WebSocketServer, type WebSocket as WebSocketSocket } from 'ws';
import { DEFAULT_REMOTE_PORT, type AppSettings, type RelayTunnelStatus, type RemoteAccessStatus } from '@bigbotart/shared';
import { CLIENT_IP_HEADER, PROTO_HEADER, TUNNEL_SECRET_HEADER, keysEqual } from '@bigbotart/relay/protocol';
import { DATA_DIR } from '../workspace-paths';
import { rangeFileResponse } from '../assets';
import type { DebugLogger } from '../logger';
import type { EventHub } from '../event-hub';
import {
  LOGIN_MAX_FAILS,
  LoginLimiter,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  SessionStore,
  ensureLocalToken,
  hasPassphrase,
  originAllowed,
  readCookie,
  rotateLocalToken,
  rotatePassphrase,
  sessionSetCookie,
  verifyLocalToken,
  verifyPassphrase,
} from './auth';
import { resolveAssetFile, resolveOutputFile } from './media';
import { isThumbWidth, thumbnailFor } from './thumbnail';
import { dispatchRpc, type IpcHandler } from './rpc';
import { handleBigBotArtMcpRequest } from './mcp';
import { isLoopback, tailscaleDnsName, tailscaleIpv4, tailscaleLogin } from './tailscale';

const BODY_LIMIT = 32 * 1024 * 1024;
/**
 * 媒体(资产/产物)的缓存时间。
 *
 * 文件名带 id/时间戳,内容不会被原地替换,所以可以放心缓存一周。
 * 没有这条,每次打开首页都要重下全部封面(实测 27.6MB / ~80 秒)。
 */
const MEDIA_CACHE_CONTROL = 'private, max-age=604800';
const PING_MS = 25_000;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

export interface RemoteServerDeps {
  hub: EventHub;
  handlers: Map<string, IpcHandler>;
  logger: Pick<DebugLogger, 'log'>;
  /** 构建好的渲染层目录(out/renderer)。可以不存在。 */
  staticDir: string;
  dataDir?: string;
  /** 测试注入,跳过真实 tailscale 子进程 */
  lookupTailscale?: () => Promise<{ ip: string | null; dns: string | null; selfLogin: string | null }>;
  /** 测试注入 whois。缺省走 `tailscale whois`。 */
  whois?: (ip: string) => Promise<string | null>;
  /** 隧道客户端才知道的进程内密钥。公网请求带不上。 */
  tunnelSecret?: string;
  /** 中继连接状态。缺省视为没开。 */
  getRelayStatus?: () => RelayTunnelStatus;
}

export interface RemoteControl {
  apply(settings: AppSettings): Promise<void>;
  status(): RemoteAccessStatus;
  rotatePassphrase(): { ok: true; passphrase: string } | { ok: false; error: string };
  close(): Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error('请求体超过 32MB'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function clientIp(req: IncomingMessage): string {
  const addr = req.socket.remoteAddress ?? '';
  return addr.replace(/^::ffff:/, '');
}

/**
 * 浏览器发来的 Origin 是不是 https。
 *
 * 只用来决定 cookie 要不要加 Secure —— 加了更严,不会更松,
 * 所以即便被伪造,后果也只是「少了 Secure」这一档。
 */
function originIsHttps(origin: string | undefined): boolean {
  return typeof origin === 'string' && origin.toLowerCase().startsWith('https://');
}

/** MCP/媒体下载使用标准 Bearer；口令与本机令牌明文都不写日志。 */
function bearerToken(req: IncomingMessage): string | null {
  const raw = req.headers.authorization;
  if (typeof raw !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i.exec(raw);
  return match?.[1] ?? null;
}

const EMPTY_RELAY: RelayTunnelStatus = { enabled: false, url: '', connected: false, hasPairingKey: false };

async function pipeWebResponse(res: ServerResponse, web: Response): Promise<void> {
  const headers: Record<string, string> = {};
  web.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(web.status, headers);
  if (!web.body) {
    res.end();
    return;
  }
  await new Promise<void>((resolvePromise, reject) => {
    Readable.fromWeb(web.body as import('stream/web').ReadableStream).pipe(res);
    res.on('finish', () => resolvePromise());
    res.on('error', reject);
  });
}

/** URL 上的 ?w=<像素> → 缩略图宽度;非法或没给就是 null(发原图) */
function thumbWidth(url: URL): number | null {
  const raw = url.searchParams.get('w');
  if (raw === null) return null;
  const w = Number(raw);
  return isThumbWidth(w) ? w : null;
}

function safeStatic(root: string, urlPath: string): string | null {  const decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  const rel = decoded.replace(/^\/+/, '');
  const file = resolve(root, rel);
  const fromRoot = relative(root, file);
  if (fromRoot.startsWith('..') || fromRoot.includes(`..${sep}`)) return null;
  return file;
}

export function createRemoteServer(deps: RemoteServerDeps): RemoteControl {
  const dataDir = deps.dataDir ?? DATA_DIR;
  const sessions = new SessionStore();
  const limiter = new LoginLimiter();
  const mcpLimiter = new LoginLimiter();
  const sockets = new Set<WebSocketSocket>();
  const servers: Array<ReturnType<typeof createServer>> = [];
  let hosts: string[] = [];
  /** MCP 的 Host 允许清单：回环 + 实际绑定地址 + Tailscale DNS + 中继主机。 */
  let allowedHostNames = new Set<string>(['127.0.0.1', 'localhost', '::1']);
  let port = DEFAULT_REMOTE_PORT;
  let listening = false;
  let urls: string[] = [];
  let error: string | undefined;
  let enabled = false;
  let selfLogin: string | null = null;
  const loopbackOnly = process.env.BIGBOTART_REMOTE_LOOPBACK === '1';
  const wss = new WebSocketServer({ noServer: true });

  const unsub = deps.hub.subscribe((channel, payload) => {
    const frame = JSON.stringify({ channel, payload });
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        try {
          sock.send(frame);
        } catch (e) {
          deps.logger.log('warn', `远程事件发送失败 ${channel}: ${(e as Error).message}`);
        }
      }
    }
  });

  function pageReady(): boolean {
    return existsSync(join(deps.staticDir, 'index.html'));
  }

  function status(): RemoteAccessStatus {
    return {
      enabled,
      port,
      listening,
      urls: [...urls],
      hasPassphrase: hasPassphrase(dataDir),
      pageReady: pageReady(),
      relay: deps.getRelayStatus?.() ?? EMPTY_RELAY,
      ...(error ? { error } : {}),
    };
  }

  async function closeServers(): Promise<void> {
    for (const sock of sockets) {
      try {
        sock.close();
      } catch {
        /* 关闭中的 socket */
      }
    }
    sockets.clear();
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolvePromise) => {
            server.close(() => resolvePromise());
          }),
      ),
    );
    listening = false;
    urls = [];
    hosts = [];
  }

  function authed(req: IncomingMessage): boolean {
    return sessions.touch(readCookie(req.headers.cookie, SESSION_COOKIE));
  }

  /**
   * 回环(含中继转到 127.0.0.1)跳过 Tailscale whois。这不是免登录。
   */
  async function allowPeer(req: IncomingMessage): Promise<boolean> {
    const ip = clientIp(req);
    if (isLoopback(ip) || loopbackOnly) return true;
    if (!selfLogin) return false;
    const login = await (deps.whois ?? tailscaleLogin)(ip);
    return !!login && login === selfLogin;
  }

  /** 隧道密钥只在回环上认。认错或不带密钥时,忽略客户端自己写的转发头。 */
  function trustedTunnel(req: IncomingMessage): { ip: string; https: boolean } | null {
    const secret = deps.tunnelSecret;
    if (!secret || !isLoopback(clientIp(req))) return null;
    const got = req.headers[TUNNEL_SECRET_HEADER];
    if (typeof got !== 'string' || !keysEqual(got, secret)) return null;
    const forwarded = req.headers[CLIENT_IP_HEADER];
    const raw = typeof forwarded === 'string' ? forwarded.replace(/^::ffff:/, '') : '';
    const ip = raw && isIP(raw) ? raw : clientIp(req);
    return { ip, https: req.headers[PROTO_HEADER] === 'https' };
  }

  /** Bearer 口令可跨尾网使用；本机令牌仍严格限回环且非隧道。 */
  function bearerAuthed(req: IncomingMessage): boolean {
    const token = bearerToken(req);
    if (!token) return false;
    const localAllowed = isLoopback(clientIp(req)) && trustedTunnel(req) === null;
    if (localAllowed && verifyLocalToken(dataDir, token)) return true;
    return verifyPassphrase(dataDir, token);
  }

  function sessionOrBearerAuthed(req: IncomingMessage): boolean {
    return authed(req) || bearerAuthed(req);
  }

  /** Host 必须是我们实际服务的名字/IP；仅 Origin==Host 挡不住 DNS rebinding。 */
  function hostAllowed(req: IncomingMessage): boolean {
    const raw = req.headers.host;
    if (typeof raw !== 'string' || !raw) return false;
    let hostname = '';
    try {
      hostname = new URL(`http://${raw}`).hostname.toLowerCase();
    } catch {
      return false;
    }
    const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    return allowedHostNames.has(hostname) || allowedHostNames.has(bare);
  }

  function requestClient(req: IncomingMessage): { ip: string; secureCookie: boolean } {
    const trust = trustedTunnel(req);
    // 公网这一跳是 TLS 时要加 Secure。隧道自身看到的 scheme 取决于反代
    // 那一段(nginx → 中继 是明文),所以再问一次浏览器发来的 Origin。
    if (trust) return { ip: trust.ip, secureCookie: trust.https || originIsHttps(req.headers.origin) };
    return { ip: clientIp(req), secureCookie: false };
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!(await allowPeer(req))) {
        json(res, 403, { ok: false, error: 'Tailscale 身份不匹配' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      if (req.method === 'POST' && (path === '/session' || path === '/rpc' || path === '/session/logout')) {
        if (!originAllowed(req.headers.origin, req.headers.host)) {
          json(res, 403, { ok: false, error: 'Origin 与 Host 不一致' });
          return;
        }
      }
      if (path === '/mcp') {
        // MCP 是无状态 POST 端点；Host 允许清单 + Origin 校验共同防 DNS rebinding。
        if (!hostAllowed(req)) {
          json(res, 403, { ok: false, error: 'Host 不在允许清单内' });
          return;
        }
        if (!originAllowed(req.headers.origin, req.headers.host)) {
          json(res, 403, { ok: false, error: 'Origin 与 Host 不一致' });
          return;
        }
        if (req.method !== 'POST') {
          json(res, 405, {
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Method not allowed; use POST /mcp' },
            id: null,
          }, { allow: 'POST' });
          return;
        }
        const ip = requestClient(req).ip;
        if (mcpLimiter.isLocked(ip)) {
          json(res, 429, { ok: false, error: 'MCP 鉴权失败次数过多，请稍后再试' });
          return;
        }
        if (!sessionOrBearerAuthed(req)) {
          mcpLimiter.fail(ip);
          deps.logger.log('warn', `MCP 鉴权失败 ${ip}`);
          json(res, 401, { ok: false, error: 'MCP 需要 Bearer 口令、本机令牌或有效会话' }, {
            'www-authenticate': 'Bearer realm="bigbotart-mcp"',
          });
          return;
        }
        mcpLimiter.succeed(ip);
        const raw = await readBody(req);
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(raw.toString('utf8')) as unknown;
        } catch {
          json(res, 400, {
            jsonrpc: '2.0',
            error: { code: -32700, message: 'MCP 请求不是合法 JSON' },
            id: null,
          });
          return;
        }
        await handleBigBotArtMcpRequest(req, res, { handlers: deps.handlers, logger: deps.logger }, parsedBody);
        return;
      }
      if (req.method === 'GET' && path === '/session') {
        json(res, authed(req) ? 200 : 401, authed(req) ? { ok: true } : { ok: false, error: '未登录' });
        return;
      }
      if (req.method === 'POST' && path === '/session') {
        await handleLogin(req, res);
        return;
      }
      if (req.method === 'POST' && path === '/session/logout') {
        const client = requestClient(req);
        sessions.revoke(readCookie(req.headers.cookie, SESSION_COOKIE));
        json(res, 200, { ok: true }, { 'set-cookie': sessionSetCookie('', 0, client.secureCookie) });
        return;
      }
      if (path === '/rpc' || path === '/events') {
        if (!authed(req)) {
          json(res, 401, { ok: false, error: '未登录' });
          return;
        }
      }
      // MCP 返回的 mediaPath 使用同一 Bearer；浏览器仍可使用既有会话 cookie。
      if (path.startsWith('/media/') && !sessionOrBearerAuthed(req)) {
        json(res, 401, { ok: false, error: '未登录' });
        return;
      }
      if (req.method === 'POST' && path === '/rpc') {
        await handleRpc(req, res);
        return;
      }
      if (req.method === 'GET' && path.startsWith('/media/asset/')) {
        await handleMedia(res, 'asset', path.slice('/media/asset/'.length), req.headers.range, thumbWidth(url));
        return;
      }
      if (req.method === 'GET' && path.startsWith('/media/output/')) {
        await handleMedia(res, 'output', path.slice('/media/output/'.length), req.headers.range, thumbWidth(url));
        return;
      }
      if (req.method === 'GET') {
        serveStatic(req, res, path);
        return;
      }
      json(res, 404, { ok: false, error: '未找到' });
    } catch (e) {
      const statusCode = (e as { statusCode?: number }).statusCode ?? 500;
      const message = (e as Error).message || '服务器错误';
      if (statusCode >= 500) deps.logger.log('error', `远程请求失败: ${message}`);
      if (!res.headersSent) json(res, statusCode, { ok: false, error: message });
    }
  }

  async function handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const client = requestClient(req);
    const ip = client.ip;
    if (limiter.isLocked(ip)) {
      deps.logger.log('warn', `远程登录已锁定 ${ip}(15 分钟内失败达到 ${LOGIN_MAX_FAILS} 次)`);
      json(res, 429, { ok: false, error: '登录失败次数过多,请 15 分钟后再试' });
      return;
    }
    if (!(await allowPeer(req))) {
      json(res, 403, { ok: false, error: 'Tailscale 身份不匹配' });
      return;
    }
    const raw = await readBody(req);
    let passphrase = '';
    let localToken = '';
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as { passphrase?: unknown; localToken?: unknown };
      passphrase = typeof parsed.passphrase === 'string' ? parsed.passphrase : '';
      localToken = typeof parsed.localToken === 'string' ? parsed.localToken : '';
    } catch {
      json(res, 400, { ok: false, error: '登录请求不是 JSON' });
      return;
    }
    /* 本机令牌只认「回环且不是隧道转发」:隧道那一路虽然也来自 127.0.0.1,
       但它代表的是公网客户端,不能因为进程内密钥对得上就免口令。 */
    const localAllowed = isLoopback(clientIp(req)) && trustedTunnel(req) === null;
    let ok = false;
    let failure = '口令不正确';
    if (passphrase) {
      ok = verifyPassphrase(dataDir, passphrase);
    } else if (localToken) {
      failure = '本机令牌不正确';
      if (!localAllowed) {
        failure = '本机令牌只接受本机回环连接';
      } else {
        ok = verifyLocalToken(dataDir, localToken);
      }
    }
    if (!ok) {
      const count = limiter.fail(ip);
      deps.logger.log('warn', `远程登录失败 ${ip} · 第 ${count} 次`);
      json(res, 401, { ok: false, error: failure });
      return;
    }
    limiter.succeed(ip);
    const id = sessions.issue();
    json(res, 200, { ok: true }, { 'set-cookie': sessionSetCookie(id, Math.floor(SESSION_TTL_MS / 1000), client.secureCookie) });
  }

  async function handleRpc(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req);
    let parsed: { method?: unknown; params?: unknown };
    try {
      parsed = JSON.parse(raw.toString('utf8')) as { method?: unknown; params?: unknown };
    } catch {
      json(res, 400, { ok: false, error: 'RPC 请求不是 JSON' });
      return;
    }
    const outcome = await dispatchRpc(parsed.method, parsed.params, deps.handlers, deps.logger);
    json(res, outcome.status, outcome.body);
  }

  /**
   * 媒体文件(资产/产物)。
   *
   * 两处为公网链路做的处理:
   *  ① **缓存头**:文件名带 id/时间戳,内容不会变,所以给一周的 max-age。
   *    没有它,每次打开首页都要重下几十 MB(实测 27.6MB)。
   *  ② **缩略图**(?w=):全尺寸原图在 ~350KB/s 的链路上是灾难,
   *    首页 19 张封面原图实测 27.6MB。缩略图走 sips,失败就回退原图。
   */
  async function handleMedia(
    res: ServerResponse,
    kind: 'asset' | 'output',
    name: string,
    range: string | undefined,
    width: number | null,
  ): Promise<void> {
    const hit = kind === 'asset' ? resolveAssetFile(name) : resolveOutputFile(name);
    if (!hit.ok) {
      json(res, hit.status, { ok: false, error: hit.error });
      return;
    }
    let file = hit.file;
    if (width !== null) {
      const thumb = await thumbnailFor(file, width);
      // 缩略图拿不到就发原图 —— 宁可大,不能空
      if (thumb) file = thumb;
    }
    await pipeWebResponse(res, rangeFileResponse(file, range ?? null, { cacheControl: MEDIA_CACHE_CONTROL }));
  }

  /**
   * 静态资源的缓存策略。
   *
   * Vite 产物名带内容 hash(/assets/index-xxxx.js),内容变了文件名就变,
   * 所以可以放心长期缓存 —— 浏览器第二次打开直接用本地副本,一个字节都不用下载。
   * 这在公网链路上是最大的一笔收益(实测首屏 JS 1.4MB,gzip 后仍有 344KB)。
   *
   * index.html 必须每次校验:它引用着带 hash 的产物名,缓存住旧版会导致
   * 页面去要已经不存在的旧资源。
   */
  function staticCacheControl(urlPath: string): string {
    return urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  }

  /** 弱 ETag:mtime + size。不用算内容 hash —— 1.4MB 的文件每次请求都 sha1 反而更慢。 */
  function staticEtag(st: { size: number; mtimeMs: number }): string {
    return `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, urlPath: string): void {
    if (!pageReady()) {
      const html = '<!doctype html><meta charset="utf-8"><title>BigBotArt</title><p>远程页面还没构建。请在 Mac 上先完成一次渲染层构建(pnpm build),再刷新。</p>';
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    const root = resolve(deps.staticDir);
    let file = safeStatic(root, urlPath === '/' ? '/index.html' : urlPath);
    if (!file) {
      json(res, 403, { ok: false, error: '静态路径越界' });
      return;
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (urlPath === '/' || urlPath === '/index.html') file = join(root, 'index.html');
      else {
        json(res, 404, { ok: false, error: '未找到' });
        return;
      }
    }
    const st = statSync(file);
    const etag = staticEtag(st);
    const lastModified = st.mtime.toUTCString();
    const cacheControl = staticCacheControl(urlPath);

    // 客户端手上已经有这份内容 → 304,只回几十字节的头。
    // 公网链路上这一条比任何压缩都值钱。
    const inm = req.headers['if-none-match'];
    const ims = req.headers['if-modified-since'];
    const notModified =
      (typeof inm === 'string' && inm.split(',').some((tag) => tag.trim() === etag)) ||
      (typeof ims === 'string' && !inm && Date.parse(ims) >= Math.floor(st.mtimeMs / 1000) * 1000);
    if (notModified) {
      res.writeHead(304, { etag, 'last-modified': lastModified, 'cache-control': cacheControl });
      res.end();
      return;
    }

    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': st.size,
      'cache-control': cacheControl,
      etag,
      'last-modified': lastModified,
    });
    // 流式发送:1.4MB 的 JS 没必要整个读进内存
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  function attach(server: ReturnType<typeof createServer>): void {
    server.on('request', (req, res) => {
      void onRequest(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
      void (async () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const deny = (status: number) => {
          socket.write(`HTTP/1.1 ${status} Unauthorized\r\nConnection: close\r\n\r\n`);
          socket.destroy();
        };
        if (url.pathname !== '/events') {
          deny(404);
          return;
        }
        if (!originAllowed(req.headers.origin, req.headers.host)) {
          deny(403);
          return;
        }
        if (!(await allowPeer(req)) || !authed(req)) {
          deny(401);
          return;
        }
        wss.handleUpgrade(req, socket, head, (sock) => {
          sockets.add(sock);
          const timer = setInterval(() => {
            if (sock.readyState === WebSocket.OPEN) sock.ping();
          }, PING_MS);
          sock.on('close', () => {
            clearInterval(timer);
            sockets.delete(sock);
          });
          sock.on('error', (e) => {
            deps.logger.log('warn', `远程 WebSocket 错误: ${(e as Error).message}`);
          });
        });
      })().catch((e) => {
        deps.logger.log('error', `远程升级 WebSocket 失败: ${(e as Error).message}`);
        socket.destroy();
      });
    });
  }

  async function listenOn(host: string, listenPort: number): Promise<void> {
    const server = createServer();
    attach(server);
    await new Promise<void>((resolvePromise, reject) => {
      const onErr = (err: Error) => {
        server.off('listening', onOk);
        reject(err);
      };
      const onOk = () => {
        server.off('error', onErr);
        resolvePromise();
      };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(listenPort, host);
    });
    const addr = server.address();
    if (addr && typeof addr === 'object') port = addr.port;
    servers.push(server);
  }

  async function apply(settings: AppSettings): Promise<void> {
    enabled = settings.remoteAccess?.enabled === true;
    const requested = settings.remoteAccess?.port ?? DEFAULT_REMOTE_PORT;
    if (!enabled) {
      await closeServers();
      error = undefined;
      deps.logger.log('info', '远程访问关');
      return;
    }
    if (!hasPassphrase(dataDir)) {
      await closeServers();
      error = '还没有口令。请先在设置页生成口令,再打开远程访问。';
      deps.logger.log('warn', '远程访问未启动:未设置口令');
      return;
    }
    const relayOn = settings.remoteAccess?.relayEnabled === true;
    const relayUrl = (settings.remoteAccess?.relayUrl ?? '').trim().replace(/\/$/, '');
    let bindHosts: string[] = [];
    let dns: string | null = null;
    if (loopbackOnly) {
      bindHosts = ['127.0.0.1'];
      selfLogin = null;
    } else if (deps.lookupTailscale) {
      const found = await deps.lookupTailscale();
      if (found.ip) {
        bindHosts = [found.ip, '127.0.0.1'];
        dns = found.dns;
        selfLogin = found.selfLogin;
      } else if (relayOn) {
        bindHosts = ['127.0.0.1'];
        selfLogin = null;
      } else {
        await closeServers();
        error = '未检测到 Tailscale,远程访问未启动';
        deps.logger.log('warn', error);
        return;
      }
    } else {
      const ip = await tailscaleIpv4();
      if (ip) {
        bindHosts = [ip, '127.0.0.1'];
        dns = await tailscaleDnsName();
        selfLogin = await tailscaleLogin(ip);
        if (!selfLogin) deps.logger.log('warn', 'Tailscale whois 未得到本机用户,非回环连接会被拒绝');
      } else if (relayOn) {
        bindHosts = ['127.0.0.1'];
        selfLogin = null;
      } else {
        await closeServers();
        error = '未检测到 Tailscale,远程访问未启动';
        deps.logger.log('warn', error);
        return;
      }
    }
    const nextAllowedHosts = new Set<string>(['127.0.0.1', 'localhost', '::1']);
    for (const host of bindHosts) nextAllowedHosts.add(host.toLowerCase());
    if (dns) nextAllowedHosts.add(dns.toLowerCase());
    if (relayOn && relayUrl) {
      try {
        nextAllowedHosts.add(new URL(relayUrl).hostname.toLowerCase());
      } catch {
        /* 非法中继地址由隧道侧单独报错 */
      }
    }
    allowedHostNames = nextAllowedHosts;
    const buildUrls = (listenPort: number) => {
      const shown = new Set<string>();
      for (const host of bindHosts) shown.add(`http://${host}:${listenPort}/`);
      if (dns) shown.add(`http://${dns}:${listenPort}/`);
      // 中继地址可能自带公网路径前缀(https://host/bba)。展示给用户的地址
      // 要带上它,否则用户点开的是根路径,拿不到网页端。
      if (relayOn && relayUrl) shown.add(`${relayUrl.replace(/\/+$/, '')}/`);
      return [...shown];
    };
    const same =
      listening &&
      port === requested &&
      hosts.length === bindHosts.length &&
      hosts.every((h, i) => h === bindHosts[i]);
    if (same) {
      urls = buildUrls(port);
      return;
    }
    port = requested;
    await closeServers();
    try {
      for (const host of bindHosts) await listenOn(host, requested);
      hosts = bindHosts;
      listening = true;
      error = undefined;
      urls = buildUrls(port);
      try {
        // 本机令牌只服务回环免粘贴;写失败不影响口令登录。
        ensureLocalToken(dataDir);
      } catch (e) {
        deps.logger.log('warn', `本机令牌写入失败(不影响口令登录): ${(e as Error).message}`);
      }
      deps.logger.log('info', `远程访问开 · ${urls.join(' ')}`);
    } catch (e) {
      await closeServers();
      error = `端口 ${requested} 无法监听: ${(e as Error).message}`;
      deps.logger.log('error', `远程访问未启动: ${error}`);
    }
  }

  return {
    apply,
    status,
    rotatePassphrase: () => {
      try {
        const passphrase = rotatePassphrase(dataDir);
        // 口令轮换意味着"换锁":本机令牌与所有会话一起作废,避免旧凭据继续可用。
        rotateLocalToken(dataDir);
        sessions.clear();
        deps.logger.log('info', '远程访问口令与本机令牌已轮换,旧会话失效');
        return { ok: true, passphrase };
      } catch (e) {
        deps.logger.log('error', `远程访问口令写入失败: ${(e as Error).message}`);
        return { ok: false, error: (e as Error).message };
      }
    },
    close: async () => {
      unsub();
      wss.close();
      await closeServers();
    },
  };
}
