import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SafetyGate,
  buildSubmitRequest,
  describeBridgeFailure,
  externalRefOf,
  hintFor,
  mergeParams,
  rawMessage,
  sanitizeOutputName,
} from '../lib/core.js'

test('参数优先级：单次入参 > 面板默认 > BigBotArt 内部默认', () => {
  const defaults = { model: 'panel-model', width: 1024, height: 1024, seed: 7 }
  const merged = mergeParams('image.generate', defaults, { width: 512, seed: 99 })
  assert.deepEqual(merged, { model: 'panel-model', width: 512, height: 1024, seed: 99 })
})

test('参数优先级：面板没配且本次也没给时，键不出现（交给 BigBotArt 内部默认）', () => {
  assert.deepEqual(mergeParams('image.generate', {}, {}), {})
  assert.deepEqual(mergeParams('video.shot', { tier: 'preview' }, {}), { tier: 'preview' })
})

test('参数优先级：空串视为「没给」，不会覆盖面板默认', () => {
  const merged = mergeParams('image.generate', { model: 'panel-model' }, { model: '  ' })
  assert.deepEqual(merged, { model: 'panel-model' })
})

test('参数白名单：不在白名单里的键一律丢弃', () => {
  const merged = mergeParams('image.generate', {}, { model: 'm', engine: 'mlxgen', providerJobId: 'x' })
  assert.deepEqual(merged, { model: 'm' })
  assert.equal(Object.prototype.hasOwnProperty.call(merged, 'engine'), false)
})

test('安全闸：并发上限拦住第二次提交，并给出中文原因', () => {
  const gate = new SafetyGate({ maxConcurrency: 1, dailyLimit: 0, now: () => 1_700_000_000_000 })
  assert.equal(gate.check().ok, true)
  assert.equal(gate.reserve().ok, true)
  const refused = gate.reserve()
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /并发任务已达上限/)
  gate.release()
  assert.equal(gate.reserve().ok, true)
})

test('安全闸：每日上限按本地自然日计数', () => {
  const day = Date.UTC(2026, 0, 2, 3, 0, 0)
  const gate = new SafetyGate({ maxConcurrency: 0, dailyLimit: 2, now: () => day })
  assert.equal(gate.reserve().ok, true)
  assert.equal(gate.reserve().ok, true)
  const refused = gate.reserve()
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /今日提交次数已达上限/)
  // 次日重置。
  const nextDay = Date.UTC(2026, 0, 3, 3, 0, 0)
  assert.equal(gate.check(nextDay).ok, true)
})

test('安全闸：提交失败回滚后不占每日配额', () => {
  const gate = new SafetyGate({ maxConcurrency: 1, dailyLimit: 1, now: () => 1_700_000_000_000 })
  assert.equal(gate.reserve().ok, true)
  gate.rollback()
  assert.equal(gate.usedToday(), 0)
  assert.equal(gate.active, 0)
  assert.equal(gate.reserve().ok, true)
})

test('安全闸：0 表示不限', () => {
  const gate = new SafetyGate({ maxConcurrency: 0, dailyLimit: 0, now: () => 1_700_000_000_000 })
  for (let index = 0; index < 5; index += 1) {
    assert.equal(gate.reserve().ok, true)
  }
})

test('输出名清洗：去掉路径分隔符与控制字符', () => {
  assert.equal(sanitizeOutputName('my voice/v2.wav', 'fallback'), 'my_voice_v2.wav')
  assert.equal(sanitizeOutputName('..', 'fallback'), '_')
  assert.equal(sanitizeOutputName('', 'fallback'), 'fallback')
  assert.equal(sanitizeOutputName(undefined, 'fallback'), 'fallback')
  assert.equal(sanitizeOutputName('../../etc/passwd', 'fallback').includes('/'), false)
  assert.equal(sanitizeOutputName('a'.repeat(200), 'fallback').length, 100)
})

test('错误文案不吞错：BigBotArt 原文必须出现，并附中文提示', () => {
  const message = describeBridgeFailure(new Error('口令不正确'), { baseUrl: 'http://127.0.0.1:47321' })
  assert.match(message, /口令不正确/)
  assert.match(message, /远程访问/)
  assert.match(message, /口令/)
})

test('错误文案：连接失败与参数错误给不同提示', () => {
  assert.match(hintFor('fetch failed'), /BigBotArt 已启动/)
  assert.match(hintFor('未知方法: bridgeSubmit'), /不支持/)
  assert.match(hintFor('随便一个错误'), /排查/)
})

test('错误文案：模型能力错误指向「工具模型」，不误报升级', () => {
  const message = hintFor('模型 MiniMax/MiniMax-H3-Image 不支持 image.generate；请在 BigBotArt 设置页「工具模型」选择匹配模型')
  assert.match(message, /工具模型/)
  assert.equal(/升级/.test(message), false)
})

test('错误文案：非 Error 的抛出值也能读出原文', () => {
  assert.equal(rawMessage('纯字符串'), '纯字符串')
  assert.equal(rawMessage({ message: '对象里的原文' }), '对象里的原文')
  assert.equal(rawMessage(undefined), '未知错误')
})

test('externalRef 用会话 id 拼 dsh-session:<id>', () => {
  assert.equal(externalRefOf('abc-123'), 'dsh-session:abc-123')
  assert.equal(externalRefOf(''), undefined)
  assert.equal(externalRefOf(undefined), undefined)
})

test('提交请求体只带给了的字段，source 固定为 dsh', () => {
  const request = buildSubmitRequest({
    kind: 'image.generate',
    prompt: '一只猫',
    params: { model: 'm' },
    externalRef: 'dsh-session:x',
  })
  assert.deepEqual(request, {
    kind: 'image.generate',
    source: 'dsh',
    externalRef: 'dsh-session:x',
    prompt: '一只猫',
    params: { model: 'm' },
  })
})
