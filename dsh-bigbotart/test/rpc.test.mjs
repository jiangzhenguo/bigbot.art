import assert from 'node:assert/strict'
import test from 'node:test'

import { BridgeClient, clearSessionCache } from '../lib/rpc.js'

/**
 * 假 fetch：/session 返回 cookie，/rpc 返回结果。
 * @param options - 状态与错误覆盖
 * @returns 调用记录与实现
 */
function fakeFetch(options = {}) {
  const calls = []
  let rpcCalls = 0
  const impl = async (url, init) => {
    const target = String(url)
    let body
    try {
      body = init?.body ? JSON.parse(init.body) : undefined
    } catch {
      body = init?.body
    }
    calls.push({ url: target, body })
    if (target.endsWith('/session')) {
      return new Response(JSON.stringify(options.sessionBody ?? { ok: true }), {
        status: options.sessionStatus ?? 200,
        headers: {
          'content-type': 'application/json',
          ...(options.sessionStatus && options.sessionStatus !== 200 ? {} : { 'set-cookie': 'bba_session=s1; Path=/' }),
        },
      })
    }
    rpcCalls += 1
    if (options.rpc401Once && rpcCalls === 1) {
      return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify(options.rpcBody ?? { ok: true, result: { ok: true } }), {
      status: options.rpcStatus ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { calls, impl }
}

test('口令优先于本机令牌', async () => {
  clearSessionCache()
  const bridge = fakeFetch()
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47321',
    accessToken: 'pass-1',
    localToken: 'token-1',
    fetchImpl: bridge.impl,
  })
  await client.call('getSettings', [])
  assert.equal(client.authKind, 'passphrase')
  assert.deepEqual(bridge.calls[0].body, { passphrase: 'pass-1' })
})

test('没有口令时用本机令牌换取会话', async () => {
  clearSessionCache()
  const bridge = fakeFetch()
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47321',
    accessToken: '',
    localToken: 'token-2',
    fetchImpl: bridge.impl,
  })
  await client.call('getSettings', [])
  assert.equal(client.authKind, 'local-token')
  assert.deepEqual(bridge.calls[0].body, { localToken: 'token-2' })
})

test('两种凭据都没有时给出可执行错误', async () => {
  clearSessionCache()
  const bridge = fakeFetch()
  const client = new BridgeClient({ baseUrl: 'http://127.0.0.1:47321', fetchImpl: bridge.impl })
  await assert.rejects(
    () => client.call('getSettings', []),
    (error) => {
      assert.match(error.message, /没有可用的 BigBotArt 凭据/)
      assert.match(error.message, /远程访问/)
      return true
    },
  )
  assert.equal(bridge.calls.length, 0)
})

test('会话按凭据缓存，后续 RPC 不重复登录', async () => {
  clearSessionCache()
  const bridge = fakeFetch()
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47321',
    localToken: 'token-3',
    fetchImpl: bridge.impl,
  })
  await client.call('getSettings', [])
  await client.call('getSettings', [])
  const sessionCalls = bridge.calls.filter((call) => call.url.endsWith('/session'))
  assert.equal(sessionCalls.length, 1)
})

test('会话失效(401)时自动重登一次', async () => {
  clearSessionCache()
  const bridge = fakeFetch({ rpc401Once: true })
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47321',
    localToken: 'token-4',
    fetchImpl: bridge.impl,
  })
  const result = await client.call('getSettings', [])
  assert.deepEqual(result, { ok: true })
  assert.equal(bridge.calls.filter((call) => call.url.endsWith('/session')).length, 2)
})

test('登录失败时保留 BigBotArt 原文', async () => {
  clearSessionCache()
  const bridge = fakeFetch({ sessionStatus: 401, sessionBody: { ok: false, error: '本机令牌不正确' } })
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47321',
    localToken: 'stale',
    fetchImpl: bridge.impl,
  })
  await assert.rejects(() => client.call('getSettings', []), /本机令牌不正确/)
})
