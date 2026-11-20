/**
 * 设置页用的静态目录：图片模型、分辨率预设、语音音色/语言。
 *
 * 为什么是静态表：DSH 的 Client half 只允许 require 基线模块（react 等），
 * 不能在这里引用 `@bigbotart/shared`。所以这份表必须与
 * `packages/shared/src/tool-models.ts` / `tts-voice.ts` 保持一致；
 * `test/catalog.test.mjs` 会直接比对 shared dist，漂移即失败。
 */

/** 图片模型（与 BigBotArt 的 MODEL_CAPABILITIES 同步） */
export const APP_IMAGE_MODELS = [
  {
    id: 'MiniMax/MiniMax-H3-Image',
    label: 'MiniMax H3 Image',
    note: 'h3.c 图像模式 · 固定 6 步',
    maxEdge: 4096,
    capabilities: ['image.generate', 'image.instruction'],
  },
  {
    id: 'AbstractFramework/z-image-turbo-8bit',
    label: 'Z-Image Turbo 8bit',
    note: '快 · 默认文生图',
    maxEdge: 2048,
    capabilities: ['image.generate', 'image.img2img', 'image.inpaint'],
  },
  {
    id: 'Qwen/Qwen-Image-2.1',
    label: 'Qwen-Image 2.1',
    note: '文生图 / 参考编辑',
    maxEdge: 2048,
    capabilities: ['image.generate', 'image.img2img', 'image.instruction'],
  },
  {
    id: 'Qwen/Qwen-Image-2.1-Turbo',
    label: 'Qwen-Image 2.1 Turbo',
    note: '8 步蒸馏',
    maxEdge: 2048,
    capabilities: ['image.generate', 'image.img2img', 'image.instruction'],
  },
  {
    id: 'Qwen-Image-2.1-Turbo-Heretic',
    label: 'Qwen-Image 2.1 Turbo Heretic',
    note: '8 步 · 参考编辑',
    maxEdge: 2048,
    capabilities: ['image.generate', 'image.img2img', 'image.instruction'],
  },
  {
    id: 'Qwen-Image-2.1-Uncensored-MLX',
    label: 'Qwen-Image 2.1 Uncensored',
    note: '文生图 / 图生图',
    maxEdge: 2048,
    capabilities: ['image.generate', 'image.img2img'],
  },
  {
    id: 'mlx-community/Qwen-Image-Edit-8bit',
    label: 'Qwen-Image Edit 8bit',
    note: '指令 / inpaint / outpaint',
    maxEdge: 2048,
    capabilities: ['image.instruction', 'image.inpaint', 'image.outpaint'],
  },
  {
    id: 'AbstractFramework/flux.2-klein-9b-8bit',
    label: 'FLUX.2 Klein 9B 8bit',
    note: '多参考生成',
    maxEdge: 2048,
    capabilities: [
      'image.generate',
      'image.multiReference',
      'image.img2img',
      'image.instruction',
      'image.inpaint',
      'image.outpaint',
    ],
  },
]

/** 图片分辨率预设；4K 只有明确支持更大画幅的模型才出现。 */
export const IMAGE_SIZE_PRESETS = [
  { edge: 512, label: '512 × 512' },
  { edge: 1024, label: '1K · 1024 × 1024' },
  { edge: 1536, label: '1.5K · 1536 × 1536' },
  { edge: 2048, label: '2K · 2048 × 2048' },
  { edge: 4096, label: '4K · 4096 × 4096' },
]

/** 内置音色类型（与 shared 的 QWEN3_TTS_PROFILES 同步） */
export const VOICE_PROFILES = [
  { id: 'narrator-male', label: '沉稳男旁白', hint: '低沉温暖 · 平稳不急' },
  { id: 'narrator-female', label: '温暖女旁白', hint: '三十多岁 · 平静清晰' },
  { id: 'documentary', label: '纪录片解说', hint: '低沉克制 · 略带沙哑' },
  { id: 'news-anchor', label: '新闻播音', hint: '中性专业 · 吐字清楚' },
  { id: 'warm-female', label: '温柔女声', hint: '气声 · 带笑意' },
  { id: 'energetic-young', label: '明亮年轻', hint: '语速偏快 · 有活力' },
]

/** TTS 语言（与 shared 的 QWEN3_TTS_LANGUAGES 同步） */
export const VOICE_LANGUAGES = [
  { id: 'auto', label: '自动识别' },
  { id: 'chinese', label: '中文' },
  { id: 'english', label: 'English' },
  { id: 'japanese', label: '日本語' },
  { id: 'korean', label: '한국어' },
  { id: 'german', label: 'Deutsch' },
  { id: 'french', label: 'Français' },
  { id: 'russian', label: 'Русский' },
  { id: 'portuguese', label: 'Português' },
  { id: 'spanish', label: 'Español' },
  { id: 'italian', label: 'Italiano' },
]

/** 各能力的默认模型（与 shared 的 DEFAULT_TOOL_MODELS 同步）。 */
export const DEFAULT_TOOL_MODELS = {
  'image.generate': 'AbstractFramework/z-image-turbo-8bit',
  'image.multiReference': 'AbstractFramework/flux.2-klein-9b-8bit',
  'image.img2img': 'AbstractFramework/z-image-turbo-8bit',
  'image.instruction': 'Qwen/Qwen-Image-2.1',
  'image.inpaint': 'mlx-community/Qwen-Image-Edit-8bit',
  'image.outpaint': 'mlx-community/Qwen-Image-Edit-8bit',
  'image.upscale': 'AbstractFramework/seedvr2-3b-8bit',
}

/**
 * 按设置分组过滤模型。
 * @param kind - generate 取文生图；edit 取任一编辑能力；all 取全部
 * @returns 过滤后的模型
 */
export function modelsFor(kind) {
  if (kind === 'all') return APP_IMAGE_MODELS
  const caps = kind === 'edit'
    ? ['image.instruction', 'image.img2img', 'image.inpaint', 'image.outpaint']
    : ['image.generate']
  return APP_IMAGE_MODELS.filter((model) => model.capabilities.some((cap) => caps.includes(cap)))
}

/**
 * 模型可用的最大边长；未知/自定义模型按 2048 保守处理。
 * @param model - 模型 id
 * @returns 最大边长
 */
export function maxEdgeFor(model) {
  const found = APP_IMAGE_MODELS.find((item) => item.id === String(model ?? '').trim())
  return found ? found.maxEdge : 2048
}

/**
 * 该模型可用的分辨率预设。
 * @param model - 模型 id
 * @returns 预设列表
 */
export function presetsFor(model) {
  const max = maxEdgeFor(model)
  return IMAGE_SIZE_PRESETS.filter((preset) => preset.edge <= max)
}
