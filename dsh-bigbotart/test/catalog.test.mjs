import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  APP_IMAGE_MODELS,
  DEFAULT_TOOL_MODELS,
  IMAGE_SIZE_PRESETS,
  VOICE_LANGUAGES,
  VOICE_PROFILES,
  maxEdgeFor,
  modelsFor,
  presetsFor,
} from '../lib/catalog.js'

const shared = await import('../../packages/shared/dist/index.js')

test('图片模型表与 shared 的能力矩阵一致', () => {
  const sharedTable = shared.MODEL_CAPABILITIES
  for (const model of APP_IMAGE_MODELS) {
    assert.deepEqual(
      [...(sharedTable[model.id] ?? [])].sort(),
      [...model.capabilities].sort(),
      `能力不一致：${model.id}`,
    )
  }
  // shared 中所有「文生图 / 编辑」模型都必须能在下拉里选到（up scale 除外）。
  const editable = Object.keys(sharedTable).filter((id) => sharedTable[id].some((cap) => cap !== 'image.upscale'))
  assert.deepEqual(
    APP_IMAGE_MODELS.map((model) => model.id).sort(),
    editable.sort(),
  )
})

test('默认模型表与 shared 一致', () => {
  assert.deepEqual(DEFAULT_TOOL_MODELS, shared.DEFAULT_TOOL_MODELS)
})

test('分辨率预设按模型给上限：H3 到 4K，其余到 2K', () => {
  assert.deepEqual(IMAGE_SIZE_PRESETS.map((preset) => preset.edge), [512, 1024, 1536, 2048, 4096])
  assert.equal(maxEdgeFor('MiniMax/MiniMax-H3-Image'), 4096)
  assert.equal(presetsFor('MiniMax/MiniMax-H3-Image').at(-1).edge, 4096)
  assert.equal(maxEdgeFor('Qwen/Qwen-Image-2.1'), 2048)
  assert.equal(presetsFor('Qwen/Qwen-Image-2.1').at(-1).edge, 2048)
  // 未知 / 自定义模型按保守上限。
  assert.equal(maxEdgeFor('someone/custom-model'), 2048)
})

test('模型按设置分组过滤', () => {
  const generate = modelsFor('generate').map((model) => model.id)
  assert.ok(generate.includes('MiniMax/MiniMax-H3-Image'))
  assert.ok(!generate.includes('mlx-community/Qwen-Image-Edit-8bit'), '纯编辑模型不应出现在文生图下拉')
  const edit = modelsFor('edit').map((model) => model.id)
  assert.ok(edit.includes('mlx-community/Qwen-Image-Edit-8bit'))
  assert.ok(edit.includes('AbstractFramework/z-image-turbo-8bit'), '支持 img2img 的模型应出现在编辑下拉')
})

test('音色与语言表与 shared 一致', () => {
  assert.deepEqual(
    VOICE_PROFILES.map((voice) => [voice.id, voice.label]),
    shared.QWEN3_TTS_PROFILES.map((voice) => [voice.id, voice.label]),
  )
  assert.deepEqual(
    VOICE_LANGUAGES.map((language) => [language.id, language.label]),
    shared.QWEN3_TTS_LANGUAGES.map((language) => [language.id, language.label]),
  )
})

test('Client 内嵌目录与 lib/catalog.js 完全一致', () => {
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const match = client.match(/const CATALOG = JSON\.parse\(`([\s\S]*?)`\)/)
  assert.ok(match, 'client.js 里没有内嵌 CATALOG')
  const embedded = JSON.parse(match[1])
  assert.deepEqual(embedded, {
    models: APP_IMAGE_MODELS,
    presets: IMAGE_SIZE_PRESETS,
    voices: VOICE_PROFILES,
    languages: VOICE_LANGUAGES,
  })
})
