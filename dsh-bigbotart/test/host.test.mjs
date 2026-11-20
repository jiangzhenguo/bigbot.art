import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, Config, inject } from '../index.js'

/**
 * 假 fetch：/session 登录返回 cookie，/rpc 按 method 分发。
 * @param results - method → 返回值（可以是函数）
 * @returns { calls, fetch }
 */
function fakeBridge(results = {}) {
  const calls = []
  const sessions = []
  const fetchImpl = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/session')) {
      if (init?.body) {
        try {
          sessions.push(JSON.parse(init.body))
        } catch {
          sessions.push(init.body)
        }
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'bba_session=test-session; Path=/' },
      })
    }
    const body = JSON.parse(init.body)
    calls.push(body)
    const entry = results[body.method]
    if (typeof entry === 'function') return entry(body)
    if (entry instanceof Response) return entry
    return new Response(JSON.stringify({ ok: true, result: entry }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { calls, sessions, fetchImpl }
}

/**
 * 造一个假的 Cordis 上下文，收集注册的工具与命令。
 * @param options - 配置覆盖
 * @returns 测试用上下文
 */
function createHarness(options = {}) {
  const tools = new Map()
  const commands = new Map()
  const disposers = []
  const ctx = {
    effect(operation) {
      const dispose = operation()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(_dependencies, callback) {
      callback({
        effect(operation) {
          const dispose = operation()
          if (typeof dispose === 'function') disposers.push(dispose)
          return dispose
        },
        commands: {
          register(definition) {
            commands.set(definition.name, definition)
            return () => commands.delete(definition.name)
          },
        },
      })
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    logger: { warn() {}, error() {}, info() {} },
    get(name) {
      if (name === 'attachments') return options.attachments
      return undefined
    },
  }
  const config = {
    baseUrl: { get: () => options.baseUrl ?? 'http://127.0.0.1:47321' },
    accessToken: { get: () => options.accessToken ?? 'test-token' },
    defaults: { get: () => options.defaults ?? {} },
    allowRealIntent: { get: () => options.allowRealIntent ?? false },
    maxConcurrency: { get: () => options.maxConcurrency ?? 2 },
    dailyLimit: { get: () => options.dailyLimit ?? 20 },
    attachImages: { get: () => options.attachImages ?? true },
    mediaRoots: { get: () => options.mediaRoots ?? [] },
    // 默认指向不存在的临时路径：测试绝不能读到开发者机器上真实的 ~/.bigbotart 令牌。
    localTokenPath: { get: () => options.localTokenPath ?? join(tmpdir(), 'bba-plugin-test-no-token.json') },
  }
  apply(ctx, config)
  return { tools, commands, disposers }
}

/** 造一个工具执行上下文。 */
function executionContext(id = 'sess-1') {
  return { agent: { id }, signal: new AbortController().signal }
}

/**
 * 在指定的 fetch 替身下运行一段代码。
 * @param fetchImpl - fetch 替身
 * @param run - 回调
 * @returns 回调结果
 */
async function withFetch(fetchImpl, run) {
  const original = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

test('Config 暴露面板需要的全部字段，默认值安全', () => {
  const config = new Config()
  assert.equal(config.baseUrl.get(), 'http://127.0.0.1:47321')
  assert.equal(config.accessToken.get(), '')
  assert.equal(config.allowRealIntent.get(), false)
  assert.equal(config.maxConcurrency.get(), 2)
  assert.equal(config.dailyLimit.get(), 20)
  assert.equal(config.attachImages.get(), true)
  assert.ok(Array.isArray(config.mediaRoots.get()) && config.mediaRoots.get().length > 0)
  assert.equal(config.localTokenPath.get(), '')
  // 面板默认给出可用的初始值；steps/guidance/seed 仍留空 = 跟随模型。
  assert.deepEqual(config.defaults.get(), {
    video: { tier: 'default', aspect: '16:9', seconds: 5, accelEnabled: false, secondPass: false },
    imageGenerate: { model: '', customModel: '', width: 1024, height: 1024 },
    imageEdit: { mode: 'instruction', model: '', customModel: '' },
    audio: { voiceMode: 'design', voiceProfile: '', speed: 1, language: 'auto' },
  })
  assert.equal(inject.includes('tools'), true)
})

test('Config 拒绝非法值，面板默认按需保留', () => {
  const configured = new Config({ defaults: { video: { tier: 'preview', seconds: 8 } } })
  assert.deepEqual(configured.defaults.get().video, {
    tier: 'preview', aspect: '16:9', seconds: 8, accelEnabled: false, secondPass: false,
  })
  assert.deepEqual(configured.defaults.get().imageGenerate, {
    model: '', customModel: '', width: 1024, height: 1024,
  })
  assert.throws(() => new Config({ defaults: { video: { tier: 'bogus' } } }))
  assert.throws(() => new Config({ maxConcurrency: 'abc' }))
})

test('注册 9 个工具与一个人类命令，卸载时全部清理', () => {
  const { tools, commands, disposers } = createHarness()
  assert.deepEqual([...tools.keys()].sort(), [
    'bba_audio_dub',
    'bba_audio_tts',
    'bba_image_edit',
    'bba_image_generate',
    'bba_job_cancel',
    'bba_job_status',
    'bba_job_wait',
    'bba_probe',
    'bba_video_generate',
  ])
  assert.equal(commands.has('bba-probe'), true)
  for (const dispose of disposers) dispose()
  assert.equal(tools.size, 0)
  assert.equal(commands.size, 0)
})

test('提交类工具立即返回 jobId，不等待出片', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: (body) => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-1', job: { id: 'job-1', status: 'queued', kind: 'image.generate' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    const result = await tools.get('bba_image_generate').execute({ prompt: '一只猫' }, executionContext('sess-9'))
    assert.equal(result.jobId, 'job-1')
    assert.equal(result.status, 'queued')
    assert.equal(result.externalRef, 'dsh-session:sess-9')
    assert.equal(result.kind, 'image.generate')
  })
})

test('参数优先级落到 bridgeSubmit：单次入参 > 面板默认 > 不传', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: (body) => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-2', job: { id: 'job-2', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({
      defaults: { imageGenerate: { model: 'panel-model', width: 1024, height: 1024 } },
    })
    await tools.get('bba_image_generate').execute(
      { prompt: '一只猫', width: 512, height: undefined },
      executionContext(),
    )
    const submit = bridge.calls.find((call) => call.method === 'bridgeSubmit')
    assert.ok(submit)
    assert.deepEqual(submit.params[0].params, { model: 'panel-model', width: 512, height: 1024 })
  })
})

test('自定义模型 id 覆盖下拉选择，且不会把 customModel 当参数传下去', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: () => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-custom', job: { id: 'job-custom', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({
      defaults: {
        imageGenerate: { model: 'Qwen/Qwen-Image-2.1', customModel: 'My/Custom-Image', width: 512, height: 512 },
      },
    })
    await tools.get('bba_image_generate').execute({ prompt: '自定义模型' }, executionContext())
    const submit = bridge.calls.find((call) => call.method === 'bridgeSubmit')
    assert.equal(submit.params[0].params.model, 'My/Custom-Image')
    assert.equal('customModel' in submit.params[0].params, false)
  })
})

test('真实跑意愿位只是标志位：不会改 dry-run', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: (body) => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-3', job: { id: 'job-3', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ allowRealIntent: true })
    await tools.get('bba_video_generate').execute({ prompt: '海浪' }, executionContext())
    const submit = bridge.calls.find((call) => call.method === 'bridgeSubmit')
    const params = submit.params[0].params
    assert.equal(params.allowRealIntent, true)
    assert.equal('dryRun' in params, false)
    assert.equal('executionMode' in params, false)
    assert.equal('renderMode' in params, false)
  })
})

test('错误透传 BigBotArt 原文，并给可执行的中文提示', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: () => new Response(JSON.stringify({ ok: false, error: '口令不正确' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    await assert.rejects(
      () => tools.get('bba_image_generate').execute({ prompt: '一只猫' }, executionContext()),
      (error) => {
        assert.match(error.message, /口令不正确/)
        assert.match(error.message, /BigBotArt 设置页/)
        return true
      },
    )
  })
})

test('安全闸超额时拒绝提交，并给中文原因', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: () => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-4', job: { id: 'job-4', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ maxConcurrency: 1, dailyLimit: 0 })
    await tools.get('bba_image_generate').execute({ prompt: '一' }, executionContext())
    await assert.rejects(
      () => tools.get('bba_image_generate').execute({ prompt: '二' }, executionContext()),
      (error) => {
        assert.match(error.message, /并发任务已达上限/)
        return true
      },
    )
  })
})

test('每日上限超额时拒绝提交，并给中文原因', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: () => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-5', job: { id: 'job-5', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ maxConcurrency: 0, dailyLimit: 1 })
    await tools.get('bba_image_generate').execute({ prompt: '一' }, executionContext())
    await assert.rejects(
      () => tools.get('bba_image_generate').execute({ prompt: '二' }, executionContext()),
      (error) => {
        assert.match(error.message, /今日提交次数已达上限/)
        return true
      },
    )
  })
})

test('音频输出名在提交前被清洗', async () => {
  const bridge = fakeBridge({
    bridgeSubmit: () => new Response(JSON.stringify({
      ok: true,
      result: { jobId: 'job-6', job: { id: 'job-6', status: 'queued' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    await tools.get('bba_audio_tts').execute(
      { text: '你好', outputName: '../../etc/passwd' },
      executionContext(),
    )
    const submit = bridge.calls.find((call) => call.method === 'bridgeSubmit')
    assert.equal(submit.params[0].params.outputName.includes('/'), false)
  })
})

test('bba_job_wait 不接受视频任务', async () => {
  const bridge = fakeBridge({
    bridgeStatus: {
      id: 'job-7',
      kind: 'video.shot',
      status: 'running',
      progress: 0.2,
    },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    await assert.rejects(
      () => tools.get('bba_job_wait').execute({ jobId: 'job-7' }, executionContext()),
      (error) => {
        assert.match(error.message, /bba_job_status/)
        return true
      },
    )
  })
})

test('bba_job_wait 超时返回当前进度，不假装成功', async () => {
  const bridge = fakeBridge({
    bridgeStatus: { id: 'job-8', kind: 'image.generate', status: 'running', progress: 0.42, stage: 'decode' },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    const result = await tools.get('bba_job_wait').execute(
      { jobId: 'job-8', timeoutMs: 1000 },
      executionContext(),
    )
    assert.equal(result.timedOut, true)
    assert.equal(result.status, 'running')
    assert.equal(result.progress, 0.42)
    assert.equal(result.stage, 'decode')
    assert.equal('resultPath' in result, false)
  })
})

test('bba_job_wait 成功时返回终态与产物路径', async () => {
  const bridge = fakeBridge({
    bridgeStatus: {
      id: 'job-9',
      kind: 'image.generate',
      status: 'succeeded',
      progress: 1,
      resultPath: '/Users/me/outputs/猫.png',
    },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    const result = await tools.get('bba_job_wait').execute({ jobId: 'job-9' }, executionContext())
    assert.equal(result.timedOut, false)
    assert.equal(result.status, 'succeeded')
    assert.equal(result.resultPath, '/Users/me/outputs/猫.png')
  })
})

test('任务成功后把图片写成 DSH 附件，并渲染 image 内容块', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bba-echo-'))
  const resultPath = join(dir, 'cat.png')
  writeFileSync(resultPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))
  const saved = []
  const attachments = {
    saveImage: async ({ data, mediaType, name }) => {
      saved.push({ bytes: data.byteLength, mediaType, name })
      return { attachmentId: 'att-1', mediaType, bytes: data.byteLength, width: 2, height: 2, name }
    },
  }
  const bridge = fakeBridge({
    bridgeStatus: { id: 'job-img', kind: 'image.generate', status: 'succeeded', progress: 1, resultPath },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ mediaRoots: [dir], attachments })
    const result = await tools.get('bba_job_status').execute({ jobId: 'job-img' }, executionContext())
    assert.equal(result.image.attachmentId, 'att-1')
    assert.deepEqual(saved, [{ bytes: 12, mediaType: 'image/png', name: 'cat.png' }])
    const content = tools.get('bba_job_status').output.render({}, result)
    assert.equal(content[0].type, 'text')
    assert.equal(content[0].text.includes('"image"'), false)
    assert.equal(content.some((part) => part.type === 'image' && part.attachment.attachmentId === 'att-1'), true)
  })
})

test('任务记录里的产物目录自动允许回显（兼容自定义 outputs）', async () => {
  const allowed = mkdtempSync(join(tmpdir(), 'bba-echo-allowed-'))
  const outside = mkdtempSync(join(tmpdir(), 'bba-echo-outside-'))
  const resultPath = join(outside, 'cat.png')
  writeFileSync(resultPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const saved = []
  const bridge = fakeBridge({
    bridgeStatus: { id: 'job-out', kind: 'image.generate', status: 'succeeded', resultPath },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({
      mediaRoots: [allowed],
      attachments: {
        saveImage: async ({ data, mediaType, name }) => {
          saved.push({ bytes: data.byteLength, mediaType, name })
          return { attachmentId: 'att-out', mediaType, bytes: data.byteLength, width: 2, height: 2, name }
        },
      },
    })
    const result = await tools.get('bba_job_status').execute({ jobId: 'job-out' }, executionContext())
    assert.equal(result.status, 'succeeded')
    assert.equal(result.image.attachmentId, 'att-out')
    assert.deepEqual(saved, [{ bytes: 8, mediaType: 'image/png', name: 'cat.png' }])
  })
})

test('没有附件服务时说明原因，任务结果照常返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bba-echo-noatt-'))
  const resultPath = join(dir, 'cat.png')
  writeFileSync(resultPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const bridge = fakeBridge({
    bridgeStatus: { id: 'job-noatt', kind: 'image.edit', status: 'succeeded', resultPath },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ mediaRoots: [dir] })
    const result = await tools.get('bba_job_wait').execute({ jobId: 'job-noatt' }, executionContext())
    assert.equal(result.status, 'succeeded')
    assert.match(result.imageError, /附件服务/)
  })
})

test('视频产物不参与图片回显，也不写错误', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bba-echo-video-'))
  const resultPath = join(dir, 'clip.mp4')
  writeFileSync(resultPath, Buffer.from('not really a video'))
  const bridge = fakeBridge({
    bridgeStatus: { id: 'job-v', kind: 'video.shot', status: 'succeeded', resultPath },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ mediaRoots: [dir] })
    const result = await tools.get('bba_job_status').execute({ jobId: 'job-v' }, executionContext())
    assert.equal(result.status, 'succeeded')
    assert.equal('image' in result, false)
    assert.equal('imageError' in result, false)
  })
})

test('未填口令时自动读取本机令牌文件，并用 localToken 登录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bba-local-token-'))
  const file = join(dir, 'remote-local-token.json')
  writeFileSync(file, JSON.stringify({ version: 1, token: 'local-token-abc' }))
  const bridge = fakeBridge({ getSettings: { renderMode: 'demo' } })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ accessToken: '', localTokenPath: file })
    const result = await tools.get('bba_probe').execute({}, executionContext())
    assert.deepEqual(bridge.sessions[0], { localToken: 'local-token-abc' })
    assert.equal(result.authMode, 'local-token')
    assert.equal(result.localTokenPath, file)
  })
})

test('填了口令时优先用口令，不读令牌文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bba-local-token-priority-'))
  const file = join(dir, 'remote-local-token.json')
  writeFileSync(file, JSON.stringify({ version: 1, token: 'local-token-should-not-be-used' }))
  const bridge = fakeBridge({ getSettings: { renderMode: 'demo' } })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ accessToken: 'pass-from-config', localTokenPath: file })
    const result = await tools.get('bba_probe').execute({}, executionContext())
    assert.deepEqual(bridge.sessions[0], { passphrase: 'pass-from-config' })
    assert.equal(result.authMode, 'passphrase')
  })
})

test('凭据都没有时给出可执行错误', async () => {
  const bridge = fakeBridge({})
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness({ accessToken: '' })
    await assert.rejects(
      () => tools.get('bba_probe').execute({}, executionContext()),
      (error) => {
        assert.match(error.message, /没有可用的 BigBotArt 凭据/)
        assert.match(error.message, /远程访问/)
        return true
      },
    )
  })
})

test('bba_probe 返回渲染模式与工具模型绑定', async () => {
  const bridge = fakeBridge({
    getSettings: { renderMode: 'real', defaultTier: 'default', toolModels: { image: { 'image.generate': 'm' } } },
    remoteAccessStatus: { enabled: true, listening: true, port: 47321, hasPassphrase: true },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { tools } = createHarness()
    const result = await tools.get('bba_probe').execute({}, executionContext())
    assert.equal(result.ok, true)
    assert.equal(result.renderMode, 'real')
    assert.equal(result.defaultTier, 'default')
    assert.deepEqual(result.toolModels, { image: { 'image.generate': 'm' } })
    assert.equal(result.remoteAccess.enabled, true)
  })
})

test('/bba-probe 命令返回中文摘要，失败时返回错误文案', async () => {
  const bridge = fakeBridge({
    getSettings: { renderMode: 'dry-run' },
    remoteAccessStatus: { enabled: false, listening: false, port: 47321, hasPassphrase: false },
  })
  await withFetch(bridge.fetchImpl, async () => {
    const { commands } = createHarness()
    const command = commands.get('bba-probe')
    const ok = await command.handler({ signal: new AbortController().signal })
    assert.equal(ok.kind, 'success')
    assert.match(ok.text, /BigBotArt 连接正常/)
    assert.match(ok.text, /dry-run/)
  })
})
