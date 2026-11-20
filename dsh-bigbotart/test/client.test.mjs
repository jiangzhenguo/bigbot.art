import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
const icon = readFileSync(new URL('../icon.svg', import.meta.url), 'utf8')

test('客户端用 ModuleLoader 注册，不依赖 JSX', () => {
  assert.match(client, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(client, /id: '@jiangzhenguo\/dsh-bigbotart'/)
  assert.equal(/<[A-Za-z][\w.]*[\s/>]/.test(client), false)
  assert.match(client, /React\.createElement/)
})

test('客户端注册 settings.section，id 与 Host 条目一致', () => {
  assert.match(client, /name: 'settings\.section', id: ENTRY_ID, order: 63/)
  assert.match(client, /const ENTRY_ID = 'bigbotart'/)
  assert.match(client, /inject: \['slots', 'locale', 'configForms'\]/)
})

test('客户端只用 --dsw-alias-* 主题 token，不硬编码颜色', () => {
  const css = client.match(/\.dsh-bba-section\{[\s\S]*?\n\s{6}\}/)?.[0] ?? ''
  assert.notEqual(css.length, 0)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false)
  assert.equal(/rgb\(|rgba\(|hsl\(/.test(css), false)
  assert.match(css, /var\(--dsw-alias-/)
})

test('客户端不引用不存在的 host.call 能力', () => {
  assert.equal(/host\.call\(/.test(client), false)
  assert.equal(/ctx\.remote\.[a-zA-Z]+\./.test(client), false)
})

test('客户端保存走 configForms 的 form.set / form.mutate', () => {
  assert.match(client, /ctx\.configForms\.get\(ENTRY_ID\)/)
  assert.match(client, /form\.set\(/)
  assert.match(client, /form\.mutate\(/)
})

test('locale 文件含 meta.title 与 meta.description', () => {
  for (const [name, bundle] of [['en', en], ['zh', zh]]) {
    assert.equal(typeof bundle.meta?.title, 'string', name)
    assert.equal(typeof bundle.meta?.description, 'string', name)
    assert.notEqual(bundle.meta.title.length, 0, name)
    assert.notEqual(bundle.meta.description.length, 0, name)
  }
  assert.match(en.meta.title, /^[A-Z]/)
  assert.match(en.meta.description, /^[A-Z]/)
})

test('图标是自绘的克制 SVG：无 text / script / style', () => {
  assert.match(icon, /viewBox="0 0 36 36"/)
  assert.equal(/<text[\s>]/.test(icon), false)
  assert.equal(/<script[\s>]/.test(icon), false)
  assert.equal(/<style[\s>]/.test(icon), false)
})

test('包声明满足 DSH 持久插件要求', () => {
  assert.equal(packageJson.name, '@jiangzhenguo/dsh-bigbotart')
  assert.equal(packageJson.type, 'module')
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(packageJson.dsh.client.platform, 'web')
  assert.equal(packageJson.dsh.client.immediately, true)
  assert.deepEqual(packageJson.dsh.client.inject, [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-ui-settings-general',
  ])
  for (const entry of ['./client', './locale/*.json', './icon']) {
    assert.ok(entry in packageJson.exports, entry)
  }
  assert.equal(packageJson.scripts.check, 'node --check index.js && node --check client.js')
  assert.equal(packageJson.scripts.test, 'node --test test/*.test.mjs')
})

test('聊天回显：只给查询工具注册视图，图片走授权 loader', () => {
  assert.match(client, /JOB_VIEW_KEYS = \['bba_job_status', 'bba_job_wait'\]/)
  assert.match(client, /name: 'tool\.call\.toolview'/)
  assert.match(client, /loadImage\(attachment\)/)
  assert.match(client, /type === 'image'/)
  // 不自己拼媒体地址：图片 URL 必须来自 Gateway 授权的 loader。
  assert.equal(/bba-output:\/\//.test(client), false)
  assert.equal(/file:\/\//.test(client), false)
})

test('设置页显示的版本与 package.json 一致', () => {
  const version = client.match(/const PLUGIN_VERSION = '([^']+)'/)?.[1]
  assert.equal(version, packageJson.version)
})

test('设置页暴露本机令牌文件路径，并说明口令优先', () => {
  assert.match(client, /bba-localTokenPath/)
  assert.match(client, /localTokenPath/)
  assert.match(client, /本机令牌文件/)
})
