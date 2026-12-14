/**
 * 工具桥 — Agent 可调用的工具 handler 集合
 * worker 通过反向 JSON-RPC 调主进程,主进程路由到这里执行,结果回传 worker
 *
 * 八域:canvas / engine / assets / web / skills / timeline / memory / continuity
 * 设计原则:每个工具返回 { ok, result(人读摘要), nodeId? } — 渲染层据此画工具卡
 */
import type { CanvasNode, CanvasEdge, CanvasSnapshot, PromptSubject } from '@bigbotart/shared';
import {
  connectorSummary,
  nodeKindGuide,
  NODE_KIND_GUIDE,
  isHiddenNodeKind,
  HIDDEN_NODE_REASONS,
  parseGfmTable,
  tableToGfm,
  assembleH3Prompt,
  assembleH3SegmentPrompt,
  assembleZImagePrompt,
  rowSeconds,
  resolveMaterializeSeconds,
  rowCell,
  SB_SIZE,
  planStoryboardMaterializeRows,
  checkStoryboardCharacterGate,
  storyboardCharacterGateMessage,
  checkStoryboardSceneGate,
  storyboardSceneGateMessage,
  checkStoryboardSchema,
  storyboardSchemaGateMessage,
  storyboardTableShapeIssue,
  keyframeEdgeLabel,
  existingShotByRow,
  storyboardLinkOf,
  storyboardLinkFields,
  summarizeMaterializeSegments,
  groupMaterializeSegments,
  blockedSegmentMessage,
  chunkText,
  chunkNav,
  validateEdge,
  PIECE_LABEL_RE,
  deriveShotRefsFromEdges,
  pendingImageUpstreamLabels,
  isStaleRefImageLock,
  validateRefsForSubmit,
  validateTodoList,
  formatTodoResult,
  validatePlanMarkdown,
  openShots,
  normalizeVoiceMode,
  shotSubmitAllowed,
  referenceMediaIssues,
  referenceCombinationIssues,
  capabilityOf,
  resolveImageModel,
  healModelForRefImages,
  imageProviderForModel,
  isH3ImageModel,
  VIDEO_ASPECTS,
  VIDEO_TIERS,
  resolveShotSpecForRole,
  normalizeShotDuration,
  parseTotalDurationHint,
  snapShotDimensions,
  validateShotSubmitParams,
  isPluginNodeKind,
  validateNodePluginData,
  validateNodePluginDataForCreate,
  nodePluginAgentSummary,
  type VideoAspect,
  type DerivedRef,
  type ToolModelBinding,
} from '@bigbotart/shared';
import type { ProjectStore } from './store';
import { formatAssetBrief, syncAssetNodeLabels, type AssetStore } from './assets';
import type { SkillStore } from './skills';
import type { ExportService } from './export';
import { resolveExportFile } from './export';
import type { RenderQueue } from './render-queue';
import { requiredH3Transformer, type AccelStore } from './lora';
import type { MemoryStore } from './memory';
import type { TakeStore } from './takes';
import type { TimelineExportCoordinator } from './timeline-auto-export';
import type { NodePluginManager } from './node-plugins';
import { unlinkSync } from 'node:fs';
import { cropImage, extractFrame, extractAudio } from './frames';
import { downloadImage, imageLabelFromUrl, searchWeb, type WebDeps } from './web-fetch';
import { captionImage, type VisionRoute } from './vision';
import { checkSkillSubmitGates } from './skill-gates';
import {
  H3_PROMPT_WRITING_SPEC,
  SHOT_PROMPT_VIA_CREATE,
  buildH3WriteMessages,
  classifyH3PromptMode,
  describeInboundRefs,
  extractPromptText,
  standingCardPoseWarning,
  rejectDirectShotPrompt,
  shotCreateCarriesPrompt,
  type CompleteH3Prompt,
} from './h3-prompt';
import { stitchImages, splitImage } from './stitch';
import { videoUpscale, videoDepth, probeVideo, probeVideoPostTooling, normalizeVideoPost, checkToolingFor, planVideoPostStages, estimateVideoPostSeconds } from './video-post';
import { synthesizeSpeech, estimateAudioSeconds, ensureSampleVoice } from './tts';
import {
  placeMaterializeRows,
  placeNode,
  rectOf,
  PLACE_GAP,
  tidyNodes,
  type Occupant,
  type PlaceRequest,
} from './canvas-placement';
export { toolDefinitions } from '@bigbotart/shared';

export interface ToolContext {
  projectId: string;
  canvasId: string;
  /** Agent 会话 id(engine.submit 透传到 RenderJob,供自动续跑回到正确会话) */
  threadId?: string;
  /**
   * 本轮用户选中/引用的节点。新建节点没给 place / 坐标时,放在它右侧。
   * 只在用户主动发起的那一轮带上;自动续跑不沿用,避免连着往同一侧堆。
   */
  selectedNodeId?: string;
}

export interface ToolResult {
  ok: boolean;
  result: string;
  nodeId?: string;
}

type Handler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;

const nid = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

/** 从路径后缀推断媒体 kind(提交引用映射用;与 shared referenceMediaIssues 同口径) */
const kindFromPath = (p: string): 'image' | 'video' | 'audio' | undefined =>
  /\.(png|jpe?g|webp|gif|bmp)$/i.test(p) ? 'image'
  : /\.(mp4|mov|mkv)$/i.test(p) ? 'video'
  : /\.(mp3|wav|m4a|aac)$/i.test(p) ? 'audio'
  : undefined;

const basenameOf = (p: string) => (p.split(/[\\/]/).pop() ?? p);

/**
 * 节点 data 的 Agent 默认摘要(P1)。
 * 为什么:canvas.get_node 曾被 Agent 用来反复读 4–8 千字 prompt / 整份分镜表,
 * 每次结果都完整回注上下文。默认只给长度 + 短预览,长内容必须显式 detail=true。
 */
function summarizeNodeDataForAgent(data: unknown): string {
  const source = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string') {
      if (value.length <= 160) {
        out[key] = value;
        continue;
      }
      const lines = value.split('\n').length;
      out[key] = `${value.length} 字 / ${lines} 行 · 摘要:${value.replace(/\s+/g, ' ').slice(0, 120)}${value.length > 120 ? '…' : ''}`;
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = `[${value.length} 项]`;
      continue;
    }
    if (value && typeof value === 'object') {
      const json = JSON.stringify(value);
      out[key] = json.length > 240 ? `[对象 · ${json.length} 字符]` : value;
      continue;
    }
    out[key] = value;
  }
  return JSON.stringify(out, null, 1);
}

/** 可选数字参数:缺省 / 空串 / 非数字 → undefined,不把 NaN 写进坐标 */
function finiteNum(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * canvas.create_node 的 place 参数。
 * 对象直接用;本地小模型有时会把对象再序列化成字符串,这里同样接住。
 * 缺 relativeTo 则当作没传(退回自动落点),不因此拒绝创建。
 */
function parsePlace(raw: unknown): { relativeTo: string; dir: 'right' | 'below' } | undefined {
  let v = raw;
  if (typeof v === 'string' && v.trim()) {
    try {
      v = JSON.parse(v) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const relativeTo = String(o.relativeTo ?? '').trim();
  if (!relativeTo) return undefined;
  const dir = String(o.dir ?? 'right') === 'below' ? 'below' : 'right';
  return { relativeTo, dir };
}

/**
 * 节点 data 里的**布尔开关字段**清单。
 *
 * 为什么需要它(2026-10-09 事故):模型调 `canvas.update_node` 时把布尔值写成了
 * **字符串** `"true"`(`{"mode":"ref-image","modeOverride":"true"}`),而渲染层所有
 * 判定都是严格比较 `=== true` —— 字符串 `"true" === true` 为 **false**,
 * 于是「用户已手动选过模式,别再自动推导」这道闸**失效**,模式被入边推导顶掉,
 * 参考图连线随之在提交时丢失,用户看到的就是「人物根本没绑定上角色卡」。
 *
 * 这类 bug 的特点是**静默**:工具返回 ✓、节点上确实写着 "true"、界面看着也是开的,
 * 只有严格比较的那一行知道它是假的。所以统一在**写入端**归一化,而不是逐个判断点去放宽比较
 * (放宽比较要改十几处,还会把真正的 false 也放进来)。
 */
const BOOLEAN_DATA_FIELDS = [
  'modeOverride', // shot:用户手动选过生成模式
  'specOverride', // shot:用户手动改过画幅/档位
  'manualOrder', // timeline:用户手动排过序
  'refVideoSilent', // shot:参考视频只取画面(忽略音轨)
  'secondPass', // shot:二采开关(可写 true;详细参数是对象 {enabled,mode,fraction})
  'ssdStreaming', // shot:SSD 流式读权重
  'keepWav', // video-dub:保留旁白 wav(布尔;Agent 常写 "true")
  'specFrom', // 仅作删除标记用,不参与布尔语义
] as const;

/**
 * 把 data 里的布尔字段从「字符串形式」归一化成真布尔。
 *
 * 接受:`true/false` 布尔本身、`"true"/"false"`(含大小写与空白)、`1/0`、`"1"/"0"`、`"yes"/"no"`。
 * 其余值(含 `undefined`)**原样保留**,不猜测 —— 宁可留着让后续逻辑按原值处理,
 * 也不要凭空造一个布尔出来(那会引入新的静默行为)。
 *
 * @returns 归一化后的新对象(不修改入参)
 */
export function normalizeBooleanFields(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const key of BOOLEAN_DATA_FIELDS) {
    if (!(key in out)) continue;
    const v = out[key];
    if (typeof v === 'boolean') continue;
    if (typeof v === 'number' && (v === 1 || v === 0)) {
      out[key] = v === 1;
      continue;
    }
    if (typeof v === 'string') {
      const t = v.trim().toLowerCase();
      if (t === 'true' || t === '1' || t === 'yes') out[key] = true;
      else if (t === 'false' || t === '0' || t === 'no') out[key] = false;
      // 其它字符串(如 "maybe")保持原样,不猜
    }
  }
  return out;
}

/**
 * 规整工具参数里的 `data` 字段为普通对象。
 *
 * 为什么需要:工具 schema 把 `data` 声明为 object,但**本地小模型(Ornith 等)常把它
 * 序列化成 JSON 字符串**再传(`"{\"prompt\": \"...\"}"`)。旧实现在 update_node 里用
 * `typeof a.data === 'object'` 判断,对字符串为 false → 整段 patch 被**静默跳过**,
 * 函数却返回「✓ 已更新节点」:模型写了几百字 prompt 而节点 prompt 长度仍为 0,
 * h3 在很远的地方才炸 `prompt must not be empty`(2026-09-28 真实事故)。
 *
 * 语义:对象直接用;字符串尝试 JSON.parse(必须是对象,不能是数组/标量);
 * 解析失败**明确报错**——绝不静默放行,因为「报告成功但没做」比直接失败更难查。
 */
export function normalizeDataArg(
  raw: unknown,
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, data: {} };
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return { ok: true, data: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(s);
    } catch (e) {
      return {
        ok: false,
        error: `data 是字符串但不是合法 JSON,无法应用:${(e as Error).message}。请直接传对象(不要用字符串包裹)。`,
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        error: `data 解析后不是对象(收到 ${Array.isArray(parsed) ? '数组' : typeof parsed})。请传形如 {"prompt":"..."} 的对象。`,
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ok: true, data: raw as Record<string, unknown> };
  return { ok: false, error: `data 必须是对象,收到 ${Array.isArray(raw) ? '数组' : typeof raw}。` };
}

/**
 * 按「id 优先、标题兜底」解析工具参数里的节点引用(nodeId / from / to 等)。
 *
 * 为什么需要:主对话 LLM 拿到的节点信息是「标题为主、id 在行尾」(`canvas.list_nodes` /
 * `get_node` 都这么排版,出自「对用户称呼用标题」的产品规则),模型很容易把**标题**当 id 回传。
 * 原实现只做 `n.id === nodeId` 严格匹配,于是必然报「节点 镜头 03 不存在」——
 * 白烧一整轮往返(本机单轮实测 78 秒),把静默看门狗推向超时。真实事故见 2026-09 主画布对话失败。
 *
 * 容错策略(保守,宁可报歧义也不猜):
 *   1. id 精确命中 → 直接用(零风险,绝不被标题同名干扰);
 *   2. 标题**去空白后**精确命中且**唯一** → 用;
 *   3. 命中多个 → 不猜,返回 candidates 让调用方报「歧义,请用 id」;
 *   4. 都没命中 → node undefined。
 *
 * 去空白是为了容忍模型排版差异(「镜头 03」vs「镜头03」)。
 */
export function resolveNodeRef(
  nodes: CanvasNode[],
  ref: string,
): { node: CanvasNode | undefined; ambiguous: CanvasNode[] } {
  const raw = String(ref ?? '').trim();
  if (!raw) return { node: undefined, ambiguous: [] };
  const byId = nodes.find((n) => n.id === raw);
  if (byId) return { node: byId, ambiguous: [] };
  const norm = (s: string) => s.replace(/\s+/g, '');
  const target = norm(raw);
  const hits = nodes.filter((n) => norm(String(n.label ?? '')) === target);
  if (hits.length === 1) return { node: hits[0], ambiguous: [] };
  if (hits.length > 1) return { node: undefined, ambiguous: hits };
  return { node: undefined, ambiguous: [] };
}

/**
 * resolveNodeRef 的「解析或给出友好报错」包装,供各工具入口统一使用。
 * 命中 id/唯一标题 → 返回节点;歧义/不存在 → 返回可直接当 result 用的错误文案。
 */
export function resolveNodeRefOrError(
  nodes: CanvasNode[],
  ref: string,
  role = '节点',
): { ok: true; node: CanvasNode } | { ok: false; error: string } {
  const hit = resolveNodeRef(nodes, ref);
  if (hit.node) return { ok: true, node: hit.node };
  if (hit.ambiguous.length > 0) {
    const list = hit.ambiguous.map((n) => `「${n.label || n.id}」 (id=${n.id})`).join('、');
    return { ok: false, error: `${role}「${ref}」匹配到多个节点:${list}。请改用 id 精确指定。` };
  }
  return { ok: false, error: `${role} ${ref} 不存在` };
}

/* ── ffmpeg 本地图片节点(image-crop / image-stitch / image-split)输入解析:纯函数,与渲染层
 * CanvasPage.upstreamImagePath 同口径,供 engine.submit 本地执行路径与单测复用 ── */

/** 解析上游节点的图片产物路径:asset → 资产本地路径;image-split + piece-N 边 → 第 N 片;其余 → data.resultPath */
export function resolveNodeImagePath(
  src: CanvasNode | undefined,
  edgeLabel: string | undefined,
  assetPath: (assetId: string) => string | undefined,
): string | undefined {
  if (!src) return undefined;
  const sd = (src.data ?? {}) as Record<string, unknown>;
  if (src.kind === 'asset') return assetPath(String(sd.assetId ?? ''));
  if (src.kind === 'image-split') {
    const m = PIECE_LABEL_RE.exec(edgeLabel ?? '');
    if (m) {
      const pieces = Array.isArray(sd.pieces) ? (sd.pieces as string[]) : [];
      return pieces[Number(m[1]) - 1] || undefined;
    }
  }
  const rp = String(sd.resultPath ?? '');
  return rp || undefined;
}

/** 裁切/拆分的单值输入图:连线(input / piece-N)> data.inputImageFrom(渲染层边派生)> data.inputAssetId(检查器手填) */
export function resolveSingleImageInput(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
): string | undefined {
  const d = (node.data ?? {}) as Record<string, unknown>;
  for (const e of canvas.edges) {
    if (e.target !== node.id) continue;
    if (!(e.label === 'input' || PIECE_LABEL_RE.test(e.label ?? ''))) continue;
    const p = resolveNodeImagePath(canvas.nodes.find((n) => n.id === e.source), e.label, assetPath);
    if (p) return p;
  }
  const imgFrom = d.inputImageFrom as { nodeId?: string } | undefined;
  if (imgFrom?.nodeId) {
    const edge = canvas.edges.find((e) => e.source === imgFrom.nodeId && e.target === node.id);
    const p = resolveNodeImagePath(canvas.nodes.find((n) => n.id === imgFrom.nodeId), edge?.label, assetPath);
    if (p) return p;
  }
  const assetId = String(d.inputAssetId ?? '');
  return assetId ? assetPath(assetId) : undefined;
}

/**
 * 上游节点的**视频**产物路径解析(video-upscale 用):与 resolveNodeImagePath 同形状,但只认视频产物。
 *  - asset 节点 → 资产本地路径(须为视频)
 *  - shot / video-upscale 等视频产物节点 → data.resultPath
 *  - timeline 节点 → data.resultPath;缺失(旧数据,修复前导出的成片)时按
 *    lastExport.name 回退解析导出目录(resolveExportFile,白名单 + 必须存在)
 */
export function resolveNodeVideoPath(
  src: CanvasNode | undefined,
  assetPath: (assetId: string) => string | undefined,
): string | undefined {
  if (!src) return undefined;
  const sd = (src.data ?? {}) as Record<string, unknown>;
  if (src.kind === 'asset') return assetPath(String(sd.assetId ?? '')) || undefined;
  const p = String(sd.resultPath ?? '');
  if (p) return p;
  if (src.kind === 'timeline') {
    const name = (sd.lastExport as { name?: string } | undefined)?.name;
    return resolveExportFile(name) ?? undefined;
  }
  return undefined;
}

/**
 * 视频输入节点的单值视频输入:连线(input / input-video 端口)> data.inputVideoFrom(渲染层边派生)> data.inputAssetId(检查器手填)。
 * 与 resolveSingleImageInput 同口径(单值端口 + 逐级回退)。
 * 端口兼容两种:video-upscale 用 `input`,frame-grab / video-depth 用 `input-video`。
 */
export function resolveSingleVideoInput(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
): string | undefined {
  const d = (node.data ?? {}) as Record<string, unknown>;
  for (const e of canvas.edges) {
    if (e.target !== node.id || (e.label !== 'input' && e.label !== 'input-video')) continue;
    const p = resolveNodeVideoPath(canvas.nodes.find((n) => n.id === e.source), assetPath);
    if (p) return p;
  }
  const from = d.inputVideoFrom as { nodeId?: string } | undefined;
  if (from?.nodeId) {
    const p = resolveNodeVideoPath(canvas.nodes.find((n) => n.id === from.nodeId), assetPath);
    if (p) return p;
  }
  const assetId = String(d.inputAssetId ?? '');
  return assetId ? assetPath(assetId) : undefined;
}

/**
 * CosyVoice3 的参考音色解析(ref-voice 单值端口 > data.refVoiceFrom > data.refVoiceAssetId)。
 *
 * 与 resolveSingleVideoInput 同口径,但音色来源多一类:
 *  - asset 节点 → 资产本地路径(须为音频;视频会在提交前抽音轨)
 *  - audio-ref 节点 → 它绑定的音频资产
 *  - tts-gen 节点 → 它上一次产出的 wav(data.resultPath)
 *  - video-dub / 其它产物节点 → data.resultPath(允许带人声短视频,提交前抽音轨)
 */
export function resolveRefVoicePath(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
): string | undefined {
  const d = (node.data ?? {}) as Record<string, unknown>;
  const pathOf = (src: CanvasNode | undefined): string | undefined => {
    if (!src) return undefined;
    const sd = (src.data ?? {}) as Record<string, unknown>;
    if (src.kind === 'asset' || src.kind === 'audio-ref') {
      return assetPath(String(sd.assetId ?? '')) || undefined;
    }
    return String(sd.resultPath ?? '') || undefined;
  };
  for (const e of canvas.edges) {
    if (e.target !== node.id || (e.label ?? '') !== 'ref-voice') continue;
    const p = pathOf(canvas.nodes.find((n) => n.id === e.source));
    if (p) return p;
  }
  const from = d.refVoiceFrom as { nodeId?: string } | undefined;
  if (from?.nodeId) {
    const p = pathOf(canvas.nodes.find((n) => n.id === from.nodeId));
    if (p) return p;
  }
  const assetId = String(d.refVoiceAssetId ?? '');
  return assetId ? assetPath(assetId) : undefined;
}

/** image-gen 的参考图输入:ref-image 入边 → 上游图片路径数组(资产节点取资产路径,产物节点取 resultPath)。 *  真实事故:Agent 连了两张参考图到 image-gen,提交时 references 只给 shot 推导,
 *  图片节点的 ref-image 边被静默丢弃,生成了纯文生图。 */
/**
 * 连线后同步 shot.mode(无 modeOverride 时)。
 * 2026-10-12「测试技能2」:Agent 连了 ref-image 却不改 mode → 节点一直显示「文生」。
 * 渲染层 edge-dispatch 会再推一遍;这里写盘即生效,避免 Agent 路径只见边不见模式。
 */
export function syncShotModeForEdgeLabel(
  data: Record<string, unknown>,
  label: string,
): Record<string, unknown> | null {
  if (data.modeOverride === true) return null;
  const mode = String(data.mode ?? 'text2video');
  if (label === 'first-frame' && (mode === 'text2video' || mode === 'ref-image')) {
    return { ...data, mode: 'first-frame' };
  }
  if (label === 'ref-image' && (mode === 'text2video' || mode === 'first-frame')) {
    // 仅当尚未有 first-frame 语义时切关联;connect 单次只知本条 label,
    // 若节点已有 first-frame 入边,调用方应先查边(见 applyShotModeSyncOnConnect)。
    return { ...data, mode: 'ref-image' };
  }
  return null;
}

/** 在 canvas.connect 成功后写回 shot.mode;有 first-frame 入边时优先首帧。 */
export function applyShotModeSyncOnConnect(
  node: CanvasNode,
  edges: CanvasEdge[],
  newLabel: string,
): boolean {
  if (node.kind !== 'shot') return false;
  const d = (node.data ?? {}) as Record<string, unknown>;
  const inbound = edges.filter((e) => e.target === node.id).map((e) => e.label ?? '');
  /* 过期的 ref-image 锁(跳舞项目):参考边已拆、静帧已改连首帧。
     这把锁是铺节点留下的,不代表用户还要参考图模式。改回首帧后锁保留。 */
  if (isStaleRefImageLock(String(d.mode ?? ''), d.modeOverride === true, inbound)) {
    node.data = { ...d, mode: 'first-frame' } as CanvasNode['data'];
    node.updatedAt = new Date().toISOString();
    return true;
  }
  if (d.modeOverride === true) return false;
  const hasFirst = edges.some((e) => e.target === node.id && e.label === 'first-frame');
  const hasRef = edges.some((e) => e.target === node.id && e.label === 'ref-image') || newLabel === 'ref-image';
  const mode = String(d.mode ?? 'text2video');
  let next: string | null = null;
  if (hasFirst || newLabel === 'first-frame') {
    if (mode === 'text2video' || mode === 'ref-image') next = 'first-frame';
  } else if (hasRef && (mode === 'text2video' || mode === 'first-frame')) {
    next = 'ref-image';
  }
  if (!next || next === mode) return false;
  node.data = { ...d, mode: next } as CanvasNode['data'];
  node.updatedAt = new Date().toISOString();
  return true;
}

/**
 * 提交前按已推导的 refs 愈合 shot.mode(无 modeOverride)。
 * 覆盖「边已在、mode 仍文生」的存量脏状态(测试技能2 画布)。
 */
export function healShotModeFromRefs(
  data: Record<string, unknown>,
  refs: Array<{ role: string }>,
): Record<string, unknown> | null {
  if (data.modeOverride === true) return null;
  const mode = String(data.mode ?? 'text2video');
  const hasFF = refs.some((r) => r.role === 'first-frame');
  const hasRI = refs.some((r) => r.role === 'ref-image');
  let next = mode;
  if (hasFF && (mode === 'text2video' || mode === 'ref-image')) next = 'first-frame';
  else if (!hasFF && hasRI && (mode === 'text2video' || mode === 'first-frame')) next = 'ref-image';
  if (next === mode) return null;
  return { ...data, mode: next };
}

/**
 * 提交前解开过期的 ref-image 锁。`healShotModeFromRefs` 见 modeOverride 就停,
 * 那条锁正是「静帧已改连首帧、图却没进命令」的原因。只在有已解析的首帧、
 * 且没有任何全参考时改 mode,不碰用户手选的文生。
 */
export function healStaleRefImageLock(
  data: Record<string, unknown>,
  refs: Array<{ role: string }>,
): Record<string, unknown> | null {
  if (!isStaleRefImageLock(String(data.mode ?? ''), data.modeOverride === true, refs.map((r) => r.role))) {
    return null;
  }
  return { ...data, mode: 'first-frame' };
}

export function resolveRefImagePaths(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
): string[] {
  return canvas.edges
    .filter((e) => e.target === node.id && e.label === 'ref-image')
    .map((e) => resolveNodeImagePath(canvas.nodes.find((n) => n.id === e.source), e.label, assetPath))
    .filter((p): p is string => !!p);
}

/** image 类节点的提交参数(与渲染层 runNode 同口径,真实事故修复):
 *  - kind 从节点类型/编辑模式推导——node.data 里没有 kind 字段,直传 data 会让 Provider
 *    缺省成 'generate',image-edit 被当成纯文生图,input 连线的图被静默丢弃
 *  - image-edit / image-upscale 的 inputPath 从连线解析(input / piece-N 入边 > inputImageFrom > inputAssetId) */
export function buildImageSubmitParams(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
  toolModels?: ToolModelBinding,
): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  const d = (node.data ?? {}) as Record<string, unknown>;
  const params: Record<string, unknown> = { ...d };
  params.kind =
    node.kind === 'image-upscale' ? 'upscale' : node.kind === 'image-edit' ? String(d.mode ?? 'instruction') : 'generate';
  // 🆕 缺省模型解析(2026-09-29 v1):节点未显式选模型时按能力取「工具模型 > 内置默认」,
  // 与渲染层 runNode 同口径(显式值永远优先)
  const hasRefs =
    node.kind === 'image-gen' || node.kind === 'image-edit'
      ? resolveRefImagePaths(canvas, node, assetPath).length > 0
      : false;
  if (!String(d.model ?? '').trim()) {
    const cap = capabilityOf(String(node.kind ?? ''), String(d.mode ?? 'instruction'), hasRefs);
    const m = resolveImageModel(toolModels, cap);
    if (m) params.model = m;
  }
  // 带参考图时纠正不兼容模型(Uncensored 等纯文生图粘在节点上 → 入队后才炸、Agent 盲重提)
  if (node.kind === 'image-gen' || node.kind === 'image-edit') {
    const healed = healModelForRefImages(String(params.model ?? ''), hasRefs, toolModels);
    if (healed.model) params.model = healed.model;
    if (healed.healed) {
      params.__modelHealedFrom = healed.from;
      params.__modelHealNote = `带参考图但原模型「${healed.from}」不支持参考编辑,已自动改为「${healed.model}」`;
    }
  }
  if (node.kind === 'image-edit' || node.kind === 'image-upscale') {
    if (!params.inputPath) {
      const input = resolveSingleImageInput(canvas, node, assetPath);
      if (input) params.inputPath = input;
    }
    if (!params.inputPath) {
      /* 2026-09-29:Qwen-Image-2.1 的 qwen21.edit 允许「只有参考图、无底图」;
         其它模型必须给输入图,维持原拦截(与渲染层 runNode 同口径) */
      // 用解析后的模型,不能只看节点上的 data.model。
      // create_node 故意不写 model,缺省在上面才解析成 Qwen/Qwen-Image-2.1;
      // 只看 d.model 会把「只有 ref-image」的 2.1 编辑误拦成「没有输入图」。
      const model = String(params.model ?? d.model ?? '');
      const supportsReferenceOnlyEdit = /qwen.*2\.1/i.test(model) || isH3ImageModel(model);
      const hasRefs = node.kind === 'image-edit' && resolveRefImagePaths(canvas, node, assetPath).length > 0;
      if (node.kind === 'image-upscale' || !(supportsReferenceOnlyEdit && hasRefs)) {
        return {
          ok: false,
          error: `节点「${node.label || node.id}」没有输入图:请先用 canvas.connect 把图片/资产节点连到它的 input 端口(Qwen-Image-2.1 / MiniMax H3 Image 指令编辑可只连 ref-image 参考图)`,
        };
      }
    }
  }
  return { ok: true, params };
}

/** 拼接的多值输入:piece / piece-N 入边按源节点画布位置排序(row 按 x,column/grid 按 y)> data.piecesFrom 回退 */
export function resolveStitchInputs(
  canvas: Pick<CanvasSnapshot, 'nodes' | 'edges'>,
  node: CanvasNode,
  assetPath: (assetId: string) => string | undefined,
): string[] {
  const d = (node.data ?? {}) as Record<string, unknown>;
  const mode = String(d.mode ?? 'column');
  const pieceEdges = canvas.edges.filter((e) => e.target === node.id && (e.label === 'piece' || PIECE_LABEL_RE.test(e.label ?? '')));
  if (pieceEdges.length > 0) {
    const sorted = pieceEdges
      .map((e) => ({ e, src: canvas.nodes.find((n) => n.id === e.source) }))
      .sort((a, b) => {
        const pa = a.src?.position ?? { x: 0, y: 0 };
        const pb = b.src?.position ?? { x: 0, y: 0 };
        return mode === 'row' ? pa.x - pb.x : pa.y - pb.y;
      });
    const paths = sorted
      .map(({ e, src }) => resolveNodeImagePath(src, e.label, assetPath))
      .filter((p): p is string => !!p);
    if (paths.length > 0) return paths;
  }
  const piecesFrom = Array.isArray(d.piecesFrom) ? (d.piecesFrom as Array<{ nodeId?: string }>) : [];
  const out: string[] = [];
  for (const pf of piecesFrom) {
    const edge = canvas.edges.find((e) => e.source === pf.nodeId && e.target === node.id);
    const p = resolveNodeImagePath(canvas.nodes.find((n) => n.id === pf.nodeId), edge?.label, assetPath);
    if (p) out.push(p);
  }
  return out;
}

/** 分镜表规划服务(由主进程注入,内部走 agent.planStoryboard → LLM / 确定性兜底) */
export interface StoryboardPlanFn {
  (
    brief: string,
    opts?: { projectId?: string; basePrompt?: string; autoMaterialize?: boolean },
  ): Promise<{
    storyboard: CanvasNode;
    images: CanvasNode[];
    shots: CanvasNode[];
    edges: CanvasEdge[];
    report: string;
  }>;
}

export class ToolHandlers {
  private planStoryboard?: StoryboardPlanFn;
  private accel?: AccelStore;
  private takes?: TakeStore;
  private getToolModels?: () => ToolModelBinding | undefined;
  private resolveVisionOverride?: () => Promise<VisionRoute | undefined>;
  /** 镜头提示词的无工具写作调用(主进程注入当前项目的 LLM;测试注入桩) */
  private completeH3Prompt?: CompleteH3Prompt;
  /** 时间线导出协调器:手动 timeline.export 与自动拼接共用同一份入轨顺序/回写逻辑 */
  private timelineExporter?: TimelineExportCoordinator;
  private nodePlugins?: NodePluginManager;

  constructor(
    private store: ProjectStore,
    private assets: AssetStore,
    private skills: SkillStore,
    private exportSvc: ExportService,
    private queue: RenderQueue,
    private memory: MemoryStore,
    opts: {
      planStoryboard?: StoryboardPlanFn;
      accel?: AccelStore;
      takes?: TakeStore;
      /** 🆕 工具模型设置(v1):图片节点缺省模型 / vision 端点覆盖,从 SettingsStore 实时读 */
      getToolModels?: () => ToolModelBinding | undefined;
      /** 🆕 看图通道覆盖(v1):settings.toolModels.{captionLocal,vision} → VisionRoute;未配置返回 undefined(走 auto/env 回退链) */
      resolveVisionOverride?: () => Promise<VisionRoute | undefined>;
      /** 联网搜索/图片下载的 fetch 与 DNS(测试注入;缺省走真实网络) */
      web?: WebDeps;
      /** h3.write_prompt 的写作调用;未注入时工具明确失败,不自己编提示词 */
      completeH3Prompt?: CompleteH3Prompt;
      /** 时间线成片导出协调器(timeline.export / 全部入轨镜头就绪后的自动拼接) */
      timelineExporter?: TimelineExportCoordinator;
      /** 节点插件注册与执行；测试不注入时保持内置节点行为不变。 */
      nodePlugins?: NodePluginManager;
    } = {},
  ) {
    this.planStoryboard = opts.planStoryboard;
    this.accel = opts.accel;
    this.takes = opts.takes;
    this.getToolModels = opts.getToolModels;
    this.resolveVisionOverride = opts.resolveVisionOverride;
    this.webDeps = opts.web ?? {};
    this.completeH3Prompt = opts.completeH3Prompt;
    this.timelineExporter = opts.timelineExporter;
    this.nodePlugins = opts.nodePlugins;
  }

  private webDeps: WebDeps = {};

  /** 工具路由表 */
  private handlers: Record<string, Handler> = {
    /* ── canvas 域 ── */
    'canvas.list_nodes': async (_a, ctx) => {
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      // 节点行附尺寸:asset 取资产库元数据宽高,图片/视频节点取 data.width/height ——
      // 让 Agent 建下游节点(如 shot)时能读到上游图片/视频尺寸并沿用
      const sizeOfNode = (n: CanvasNode): string => {
        const d = (n.data ?? {}) as Record<string, unknown>;
        if (n.kind === 'asset') {
          const a = this.assets.get(String(d.assetId ?? ''));
          if (a?.width && a?.height) return ` (${a.width}×${a.height})`;
          return '';
        }
        const w = Number(d.width ?? 0);
        const h = Number(d.height ?? 0);
        return w > 0 && h > 0 ? ` (${w}×${h})` : '';
      };
      // ⚡ 标记:已开启加速 LoRA 的 shot
      const accelMark = (n: CanvasNode): string => {
        const d = (n.data ?? {}) as Record<string, unknown>;
        const acc = (d.accel ?? {}) as { enabled?: boolean };
        return acc.enabled ? ' ⚡' : '';
      };
      // 资源节点:标题优先用资产名(节点标题常是泛称「资源」),有文案标「有文案」
      const assetMark = (n: CanvasNode): string => {
        if (n.kind !== 'asset') return '';
        const a = this.assets.get(String(((n.data ?? {}) as Record<string, unknown>).assetId ?? ''));
        if (!a) return '';
        const nameNote = a.name && a.name !== (n.label || '') ? ` 资源名=「${a.name}」` : '';
        const capNote = a.caption?.trim() ? ' ·有文案' : '';
        return `${nameNote}${capNote}`;
      };
      // 画布坐标 + 卡片宽高:模型以前看不到布局,只能瞎填 x/y。高度未实测时用估算。
      const layoutOf = (n: CanvasNode): string => {
        const box = rectOf(this.occupantOf(n));
        return ` @(${Math.round(box.x)},${Math.round(box.y)} 卡片${Math.round(box.w)}×${Math.round(box.h)})`;
      };
      const lines = cur.nodes
        .map((n) => `- 「${n.label || n.id}」 [${n.kind}]${sizeOfNode(n)}${layoutOf(n)}${accelMark(n)}${assetMark(n)} (id=${n.id})`)
        .join('\n');
      return { ok: true, result: `当前画布 ${cur.nodes.length} 个节点:\n${lines || '(空)'}` };
    },
    'canvas.tidy': async (a, ctx) => {
      const scope = String(a.scope ?? 'all') === 'selected' ? 'selected' : 'all';
      const listed = Array.isArray(a.selectedIds) ? a.selectedIds.map((id) => String(id)).filter(Boolean) : [];
      const res = this.tidyCanvas({
        projectId: ctx.projectId,
        canvasId: ctx.canvasId,
        scope,
        selectedIds: listed.length ? listed : undefined,
        gap: finiteNum(a.gap),
        selectedNodeId: ctx.selectedNodeId,
      });
      if (!res.ok) return { ok: false, result: res.error ?? '整理失败' };
      return {
        ok: true,
        result: res.moved
          ? `已整理 ${res.moved} 个节点的位置(只改了坐标,节点内容与连线未动)。`
          : '位置已经整齐,没有节点需要移动。',
      };
    },
    'canvas.get_node': async (a, ctx) => {
      const rawId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      // 按 id 精确查;查不到再容错按「标题」查(见 resolveNodeRef 说明)。
      // 真实事故:模型拿到 list_nodes 的「镜头 03」后把它当 nodeId 传回来,原实现直接报
      // 「节点 镜头 03 不存在」,白烧一整轮往返(单轮实测 78 秒),把看门狗推向超时。
      const hit = cur ? resolveNodeRef(cur.nodes, rawId) : { node: undefined, ambiguous: [] };
      const node = hit.node;
      if (!node) {
        if (hit.ambiguous.length > 0) {
          const list = hit.ambiguous.map((n) => `「${n.label || n.id}」 (id=${n.id})`).join('、');
          return { ok: false, result: `标题「${rawId}」匹配到 ${hit.ambiguous.length} 个节点,无法确定:${list}。请改用 id 精确指定。` };
        }
        return { ok: false, result: `节点 ${rawId} 不存在` };
      }
      const nodeId = node.id;
      // 入/出边用对端标题展示(id 兜底),与「标题为主、id 为辅」的称呼规则一致
      const idToLabel = new Map((cur?.nodes ?? []).map((n) => [n.id, n.label || n.id]));
      const ins = (cur?.edges ?? [])
        .filter((e) => e.target === nodeId)
        .map((e) => `  ← 「${idToLabel.get(e.source) ?? e.source}」${e.label ? ` [${e.label}]` : ''}`)
        .join('\n');
      const outs = (cur?.edges ?? [])
        .filter((e) => e.source === nodeId)
        .map((e) => `  → 「${idToLabel.get(e.target) ?? e.target}」${e.label ? ` [${e.label}]` : ''}`)
        .join('\n');
      const detail = a.detail === true;
      const dataJson = detail
        ? JSON.stringify(node.data ?? {}, null, 1)
        : summarizeNodeDataForAgent(node.data);
      // 资源节点:把资产库里的名称/文案一并注入(Agent 读画布就能拿到,不必再 assets.get)
      let assetNote = '';
      if (node.kind === 'asset') {
        const aid = String(((node.data ?? {}) as Record<string, unknown>).assetId ?? '').trim();
        const as = aid ? this.assets.get(aid) : undefined;
        if (as) assetNote = `\n${formatAssetBrief(as, { captionMax: 800 })}\n`;
        else if (aid) assetNote = `\n资产库中找不到 assetId=${aid}(节点显示「资产未加载」)\n`;
      }
      const card = rectOf(this.occupantOf(node));
      return {
        ok: true,
        result:
          `节点「${node.label}」 [${node.kind}] (id=${nodeId})\n` +
          `位置 (${node.position.x}, ${node.position.y}) · 卡片约 ${Math.round(card.w)}×${Math.round(card.h)}\n入边:\n${ins || '  (无)'}\n出边:\n${outs || '  (无)'}` +
          assetNote +
          `\ndata${detail ? '(完整)' : '(摘要)'}:\n${dataJson}` +
          (detail ? '' : '\n需要完整 data 时用 canvas.get_node(nodeId=…, detail=true)。'),
      };
    },
    'canvas.connectors': async () => ({
      ok: true,
      result: `节点类型:\n${nodeKindGuide()}\n\n可连线关系与端口语义:\n${connectorSummary()}` +
        `\n\n${nodePluginAgentSummary(this.nodePlugins?.listDefinitions() ?? [])}`,
    }),
    'plugins.list': async () => {
      const defs = this.nodePlugins?.listDefinitions({ includeDisabled: true }) ?? [];
      const installed = this.nodePlugins?.listInstalled() ?? [];
      const states = installed.map((p) =>
        `- ${p.displayName} [${p.id}@${p.version}] ${p.enabled ? '已启用' : '已停用'}${p.error ? ` · 错误:${p.error}` : ''}`,
      );
      return {
        ok: true,
        result: `${nodePluginAgentSummary(defs)}${states.length ? `\n\n安装状态:\n${states.join('\n')}` : ''}`,
      };
    },
    'plugins.read': async (a) => {
      const kind = String(a.kind ?? '');
      const def = this.nodePlugins?.listDefinitions({ includeDisabled: true }).find((d) => d.kind === kind);
      if (!def) return { ok: false, result: `插件节点 ${kind || '(空)'} 不存在。请先 plugins.list 获取真实 kind，不要编造。` };
      if (!def.enabled) return { ok: false, result: `插件节点「${def.title}」已停用或不可用，不能创建/运行。` };
      return { ok: true, result: JSON.stringify(def, null, 2) };
    },
    // 分段读取文档节点全文:先看 chunk=0 结构,再按需逐段读(长文档不一次性全量返回)
    'document.read': async (a, ctx) => {
      const nodeId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      const node = cur?.nodes.find((n) => n.id === nodeId);
      if (!node) return { ok: false, result: `节点 ${nodeId} 不存在` };
      if (node.kind !== 'document' && node.kind !== 'storyboard') {
        return { ok: false, result: `节点 ${nodeId} 不是文档节点(${node.kind})· document.read 只读 document/storyboard 的 markdown` };
      }
      const md = String((node.data as { markdown?: unknown } | undefined)?.markdown ?? '');
      if (!md.trim()) return { ok: false, result: `文档节点「${node.label}」内容为空(markdown 未填写)` };
      const lines = md.split('\n');
      const totalLines = lines.length;
      const totalChars = md.length;
      /* P1:行范围读取。长分镜文档按 S01–S07 逐块读会烧多次往返;
         一次给 startLine/endLine 直接取目标区间,不再受 chunk 边界限制。 */
      if (a.startLine !== undefined || a.endLine !== undefined) {
        const parseLine = (value: unknown, name: string): number | string => {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 1) return `${name} 必须是 ≥1 的整数(1-based 行号)`;
          return n;
        };
        const start = parseLine(a.startLine, 'startLine');
        if (typeof start === 'string') return { ok: false, result: start };
        const end = a.endLine === undefined
          ? Math.min(totalLines, start + 199)
          : parseLine(a.endLine, 'endLine');
        if (typeof end === 'string') return { ok: false, result: end };
        if (start > end) return { ok: false, result: `startLine(${start})不能大于 endLine(${end})` };
        if (end > totalLines) {
          return { ok: false, result: `endLine(${end})超出文档行数(共 ${totalLines} 行);请把 endLine 改为 ≤${totalLines}` };
        }
        const segment = lines.slice(start - 1, end).join('\n');
        if (segment.length > 20000) {
          return { ok: false, result: `所选范围 ${start}–${end} 有 ${segment.length} 字符,超过单次上限 20000;请缩小行范围或分段读取。` };
        }
        const tail = end < totalLines
          ? `\n---\n[继续读下一段] document.read(nodeId=${nodeId}, startLine=${end + 1}, endLine=${Math.min(totalLines, end + 200)})`
          : '\n---\n[本段已到文档末尾]';
        return {
          ok: true,
          result:
            `文档「${node.label}」(${node.kind})· ${totalLines} 行 / ${totalChars} 字符 · 行 ${start}–${end}(共 ${end - start + 1} 行)\n` +
            `===== 行 ${start}–${end} =====\n${segment}${tail}`,
          nodeId,
        };
      }
      const size = Number(a.size ?? 0) > 0 ? Number(a.size) : 4000;
      const { chunks } = chunkText(md, { maxChars: size });
      if (chunks.length === 0) return { ok: false, result: `文档节点「${node.label}」无内容可读` };
      let idx = Number.isInteger(a.chunk) ? Number(a.chunk) : 0;
      if (idx < 0) idx = 0;
      if (idx >= chunks.length) {
        return {
          ok: false,
          result: `块序号越界:chunk=${idx},该文档共 ${chunks.length} 块(0–${chunks.length - 1})· 已读完全部;如需重新分析可从 chunk=0 再读`,
        };
      }
      const c = chunks[idx]!;
      const nav = chunkNav(chunks, c);
      const tail =
        idx < chunks.length - 1
          ? `\n---\n[继续读下一段] document.read(nodeId=${nodeId}, chunk=${idx + 1})· 剩余 ${chunks.length - 1 - idx} 段`
          : '\n---\n[本块是最后一段 · 全文已读完]';
      return {
        ok: true,
        result:
          `文档「${node.label}」(${node.kind})· ${totalLines} 行 / ${totalChars} 字符 · ${nav}\n` +
          `===== 第 ${idx + 1} 段(行 ${c.startLine}–${c.endLine})=====\n${c.text}${tail}`,
        nodeId,
      };
    },
    'storyboard.plan': async (a, ctx) => {
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      let brief = String(a.brief ?? '');
      const rawNodeId = String(a.nodeId ?? '');
      /* ⚠️ 必须走 resolveNodeRef(2026-10-09 补):此前是裸 find(n => n.id === nodeId),
         模型把标题当 id 传回来时(真实事故形态)会静默拿不到 brief,报「需要 brief 文本」
         —— 用户明明传了一个存在的 document 节点,却被告知没给内容,无从排查。
         与 canvas.get_node / engine.submit 等入口同口径(id 精确优先 → 标题唯一才采用)。 */
      let nodeId = '';
      if (rawNodeId) {
        const hit = resolveNodeRefOrError(cur.nodes, rawNodeId, '节点');
        if (!hit.ok) return { ok: false, result: hit.error };
        nodeId = hit.node.id;
      }
      if (!brief.trim() && nodeId) {
        const src = cur.nodes.find((n) => n.id === nodeId);
        brief = String((src?.data as { markdown?: string } | undefined)?.markdown ?? '');
      }
      if (!brief.trim()) {
        return { ok: false, result: '需要 brief 文本,或 nodeId 指向一个有 markdown 的 document 节点' };
      }
      if (!this.planStoryboard) return { ok: false, result: '分镜表规划服务未注入(主进程未接线)' };
      const res = await this.planStoryboard(brief, {
        projectId: ctx.projectId,
        basePrompt: a.basePrompt ? String(a.basePrompt) : undefined,
        autoMaterialize: a.autoMaterialize === true,
      });
      const now = new Date().toISOString();
      const sb = res.storyboard;
      const autoMaterialize = a.autoMaterialize === true;
      const explicitTarget = a.targetSeconds === undefined ? undefined : Number(a.targetSeconds);
      if (explicitTarget !== undefined && (!Number.isFinite(explicitTarget) || explicitTarget <= 0)) {
        return { ok: false, result: 'targetSeconds 必须是正数(秒)' };
      }
      const targetSeconds = explicitTarget ?? parseTotalDurationHint(brief);
      if (targetSeconds !== undefined) {
        sb.data = { ...(sb.data as Record<string, unknown>), targetSeconds } as CanvasNode['data'];
      }
      const plannedTable = parseGfmTable(String((sb.data as Record<string, unknown>).markdown ?? ''));
      const plannedShapeIssue = storyboardTableShapeIssue(plannedTable);
      if (plannedShapeIssue) {
        return {
          ok: false,
          result: `${plannedShapeIssue}不要手工逐镜补节点,修正表格后重试。`,
        };
      }
      const plannedRows = plannedTable!;
      const plannedSchemaIssues = checkStoryboardSchema({ head: plannedRows.head, rows: plannedRows.rows, targetSeconds });
      const plannedSchemaError = storyboardSchemaGateMessage(plannedSchemaIssues);
      if (plannedSchemaError) return { ok: false, result: plannedSchemaError };
      const plannedSchemaWarning = storyboardSchemaGateMessage(plannedSchemaIssues, 'warning');
      /* LLM 规划可能耗时数十秒,进入工具时加载的快照早已被渲染层/队列顶版。
       * 绝不能持旧快照整体保存后不看结果:2026-10-28「剧本生成测试」实测工具返回了新 sb id,
       * 但保存被版本防护拒绝,画布上根本没有该节点;Agent 随后只能手工改写旧 10 列表,
       * 新增摄影列看起来就像「没有生效」。规划结果只生成一次,保存时每次重载最新快照。 */
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const cur = this.store.loadProjectCanvases(ctx.projectId).canvases.find((c) => c.id === ctx.canvasId);
        if (!cur) return { ok: false, result: '画布不存在' };
        if (autoMaterialize) {
          const skillId = this.memory.getActiveSkillId?.(ctx.projectId, ctx.canvasId);
          const characterIssues = checkStoryboardCharacterGate({
            head: plannedRows.head,
            rows: plannedRows.rows,
            canvasNodes: cur.nodes,
            activeSkillId: skillId,
          });
          if (characterIssues.length) return { ok: false, result: storyboardCharacterGateMessage(characterIssues) };
          const sceneIssues = checkStoryboardSceneGate({
            head: plannedRows.head,
            rows: plannedRows.rows,
            canvasNodes: cur.nodes,
            activeSkillId: skillId,
          });
          if (sceneIssues.length) return { ok: false, result: storyboardSceneGateMessage(sceneIssues) };
        }
        this.placePlannedStoryboard(cur.nodes, sb, res.images, res.shots);
        cur.nodes.push(sb);
        if (nodeId && cur.nodes.some((n) => n.id === nodeId)) {
          cur.edges.push({ id: nid('edge'), source: nodeId, target: sb.id, label: 'prompt' });
        }
        for (const n of [...res.images, ...res.shots]) cur.nodes.push(n);
        // 方案 A:LLM/规划器产出的边同样强制过校验,非法边丢弃并注明(不给画布留脏)
        let droppedEdges = 0;
        const keptEdges: CanvasEdge[] = [];
        for (const e of res.edges) {
          const v = validateEdge(cur.nodes, cur.edges.concat(keptEdges), e, {
            resolveAssetMedia: (assetId) => this.assets.get(assetId)?.kind,
          });
          if (v.ok) keptEdges.push(e);
          else droppedEdges++;
        }
        for (const e of keptEdges) cur.edges.push(e);
        cur.updatedAt = now;
        cur.version = (cur.version ?? 0) + 1;
        const saved = this.store.saveCanvasSnapshot(cur);
        if (saved && saved.ok === false) continue;
        const extra =
          res.shots.length || res.images.length
            ? ` · 已铺 ${res.shots.length} shot + ${res.images.length} image-gen${droppedEdges ? ` · 已丢弃 ${droppedEdges} 条非法连线(端口/媒体不匹配)` : ''}`
            : '';
        return { ok: true, result: `${res.report}${extra}${plannedSchemaWarning ? `\n${plannedSchemaWarning}` : ''}`, nodeId: sb.id };
      }
      return {
        ok: false,
        result: '分镜表已生成,但保存画布连续 3 次被快照版本防护拒绝。未创建节点;请刷新画布后重试,不要重复生成同一份分镜表。',
      };
    },
    'storyboard.materialize': async (a, ctx) => {
      const rawNodeId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      /* ⚠️ 两级解析(2026-10-09 事故修复,二合一):
         ① **标题容错**:与 canvas.get_node / engine.submit 等入口同口径,模型把标题当 id 传时能救回;
         ② **失败必须给候选**:本工具原先是裸 find + 一句「不是分镜表节点」,
            模型传了一个**幻觉 id**(真实事故:传 storyboard-1791532265048-7l8p,
            该 id 在画布上根本不存在,它是把「项目简报的时间戳」和「storyboard 前缀」拼出来的),
            报错既不说画布上有哪些分镜表,也不说 id 长什么样 → 模型下一轮只能继续猜,
            而它甚至直接宣布「12 个 shot 已铺出」骗过了用户。
            现在 id 不存在时,把画布上**真实的分镜表节点**列出来,让模型照着改。 */
      const sbList = cur.nodes.filter((n) => n.kind === 'storyboard');
      const hit = resolveNodeRef(cur.nodes, rawNodeId);
      let sb = hit.node?.kind === 'storyboard' ? hit.node : undefined;
      if (!sb && hit.node) {
        // 解析到了节点但不是分镜表(如传了 document 的 id)→ 说清它是什么,并给出真正的分镜表
        return {
          ok: false,
          result: `节点「${hit.node.label || hit.node.id}」(id=${hit.node.id})是 ${hit.node.kind} 节点,不是分镜表(storyboard)${sbList.length ? `。画布上的分镜表:${sbList.map((n) => `「${n.label || n.id}」(id=${n.id})`).join('、')}` : '(画布上没有分镜表节点,请先用 storyboard.plan 生成)'}`,
        };
      }
      if (!sb) {
        if (hit.ambiguous.length > 0) {
          return {
            ok: false,
            result: `「${rawNodeId}」匹配到多个节点:${hit.ambiguous.map((n) => `「${n.label || n.id}」(id=${n.id})`).join('、')}。请改用 id 精确指定。`,
          };
        }
        return {
          ok: false,
          result: `节点 ${rawNodeId} 不存在${sbList.length ? `。画布上的分镜表:${sbList.map((n) => `「${n.label || n.id}」(id=${n.id})`).join('、')} —— 请用其中一个 id 重试,或先 canvas.list_nodes 现拉最新 id(不要凭记忆拼 id)` : '(画布上没有分镜表节点,请先用 storyboard.plan 生成)'}`,
        };
      }
      const nodeId = sb.id;
      const sd = (sb.data ?? {}) as Record<string, unknown>;
      const explicitTarget = a.targetSeconds === undefined ? undefined : Number(a.targetSeconds);
      if (explicitTarget !== undefined && (!Number.isFinite(explicitTarget) || explicitTarget <= 0)) {
        return { ok: false, result: 'targetSeconds 必须是正数(秒)' };
      }
      const storedTarget = finiteNum(sd.targetSeconds);
      const targetSeconds = explicitTarget ?? (storedTarget && storedTarget > 0 ? storedTarget : undefined) ?? parseTotalDurationHint(String(sd.markdown ?? ''));
      const tb = parseGfmTable(String(sd.markdown ?? ''));
      if (!tb) return { ok: false, result: '分镜表缺少表格块 · 无法铺节点' };
      const tableShapeIssue = storyboardTableShapeIssue(tb);
      if (tableShapeIssue) return { ok: false, result: tableShapeIssue };
      const schemaIssues = checkStoryboardSchema({ head: tb.head, rows: tb.rows, targetSeconds });
      const schemaError = storyboardSchemaGateMessage(schemaIssues);
      if (schemaError) return { ok: false, result: schemaError };
      const schemaWarning = storyboardSchemaGateMessage(schemaIssues, 'warning');
      const skillId = this.memory.getActiveSkillId?.(ctx.projectId, ctx.canvasId);
      const characterIssues = checkStoryboardCharacterGate({
        head: tb.head,
        rows: tb.rows,
        canvasNodes: cur.nodes,
        activeSkillId: skillId,
      });
      if (characterIssues.length) return { ok: false, result: storyboardCharacterGateMessage(characterIssues) };
      const sceneIssues = checkStoryboardSceneGate({
        head: tb.head,
        rows: tb.rows,
        canvasNodes: cur.nodes,
        activeSkillId: skillId,
      });
      if (sceneIssues.length) return { ok: false, result: storyboardSceneGateMessage(sceneIssues) };
      // 已铺行:storyboardRow 优先(边分派清不掉),否则 promptFrom。与渲染层同口径
      /* 段内多切:一个 shot 覆盖多行,要把 rows 全部记进来 —— 只记首行的话,
         重新铺时其余切会被当成「未铺的新行」再铺一遍(同一段生成两条视频)。 */
      const doneRows = new Set<number>();
      for (const n of cur.nodes) {
        const link = storyboardLinkOf(n.data);
        if (link?.nodeId !== nodeId) continue;
        for (const row of link.rows ?? (typeof link.row === 'number' ? [link.row] : [])) doneRows.add(row);
      }
      const base = String(sd.basePrompt ?? '');
      const aspect = String(a.aspect ?? sd.aspect ?? '16:9');
      const tier = String(a.tier ?? sd.tier ?? 'default');
      const size = SB_SIZE[aspect] ?? SB_SIZE['16:9']!;
      const now = new Date().toISOString();
      const gfm = tableToGfm(tb.head, tb.rows);
      let created = 0;
      let imgs = 0;
      /* 🚀 加速默认(2026-10-09):用户在设置页开了「新建 shot 默认开启加速」时,
         铺出来的每个 shot 都带上同一份 accel。取一次、循环内复用 —— 保证同一批节点
         的 packId/steps 完全一致(逐行各取一次会在用户中途改设置时产出参数不齐的一批)。
         未开启/无可用包 → null,不写 accel(存量行为不变)。 */
      const defaultAccel = this.accel?.defaultShotAccel() ?? null;
      /* 智能铺表(2026-10-15):有角色卡/场景卡 → Ref2VA;后续镜接续上一镜尾帧 → FL2VA;
         不再机械「每行一个 image-gen」。策略见 planStoryboardMaterializeRows。 */
      const plans = planStoryboardMaterializeRows({
        head: tb.head,
        rows: tb.rows,
        doneRows,
        canvasNodes: cur.nodes,
      });
      if (!plans.length) return { ok: true, result: '当前行均已铺出 · 新增行后可追加铺' };
      /* 段(2026-10-30 第 4 步):同段的多行是**一次生成里的多个切**,按段建一个 shot。
         段是原子单位,半铺出的段直接拒铺(不猜半段,见 groupMaterializeSegments)。 */
      const grouping = groupMaterializeSegments({ head: tb.head, rows: tb.rows, plans, doneRows });
      if (grouping.blocked.length) return { ok: false, result: blockedSegmentMessage(grouping.blocked) };
      const segments = grouping.segments;
      /* 整批当一块矩形来放:行距按卡片高(9:16 比 16:9 高),批内用本批序号而不是表行号 r。
         追加铺时接在这张表已有镜头的下方,不再按 r*186 跳到很远或叠回原处。
         两张表锚点靠近时,后一张的整块会避开前一张已经占住的区域。 */
      const sbBox = rectOf(this.occupantOf(sb));
      const prior = cur.nodes.filter((n) => storyboardLinkOf(n.data)?.nodeId === nodeId);
      const placed = placeMaterializeRows(
        cur.nodes.map((n) => this.occupantOf(n)),
        this.occupantOf(sb),
        segments.map((seg, batchRow) => ({
          row: batchRow,
          shotKey: `shot-${seg.rowNos[0]}`,
          imageKey: seg.plan.createKeyframe ? `img-${seg.rowNos[0]}` : undefined,
          mediaWidth: size.width,
          mediaHeight: size.height,
        })),
        prior.map((n) => this.occupantOf(n)),
      );
      const at = (key: string) => {
        const hit = placed.find((p) => p.key === key);
        return hit ?? { x: sbBox.x + sbBox.w + PLACE_GAP, y: sbBox.y, width: 236, height: 220 };
      };
      const shotIdByRow = existingShotByRow(cur.nodes, nodeId);
      const pad2 = (n: number) => String(n).padStart(2, '0');
      for (const seg of segments) {
        const firstRowNo = seg.rowNos[0]!;
        const lastRowNo = seg.rowNos[seg.rowNos.length - 1]!;
        const firstRow = tb.rows[firstRowNo - 1] ?? [];
        const cutRows = seg.rowNos.map((rowNo) => tb.rows[rowNo - 1] ?? []);
        const shotId = nid('shot');
        const segPlans = seg.rowNos
          .map((rowNo) => plans.find((p) => p.rowNo === rowNo))
          .filter((p): p is NonNullable<typeof p> => !!p);
        /* 段的参考素材 = 各切选中卡的并集。顺序即连线顺序 = <Picture n> 编号,
           与 assembleH3SegmentPrompt 的 subjects 必须是同一份。 */
        const refIds: string[] = [];
        const subjects: PromptSubject[] = [];
        for (const segPlan of segPlans) {
          for (const refId of segPlan.refNodeIds) if (!refIds.includes(refId)) refIds.push(refId);
          for (const subject of segPlan.subjects) {
            const key = `${subject.kind}:${subject.name}`;
            if (!subjects.some((s) => `${s.kind}:${s.name}` === key)) subjects.push(subject);
          }
        }
        const p = assembleH3SegmentPrompt(
          cutRows.map((row, i) => ({ row, seconds: seg.cuts[i]?.seconds ?? 0 })),
          tb.head,
          base,
          subjects,
        );
        /* 时长:段总秒数 = 各切之和;列值与画面/提示词里的总时长标记取大(技能4:
           列写 4、文案写单镜15秒 → 15)。单切时与加「段」之前逐字等价。 */
        const sec = resolveMaterializeSeconds(
          seg.seconds,
          cutRows.map((row) => rowCell(row, tb.head, '画面描述')).join('\n'),
          cutRows.map((row) => rowCell(row, tb.head, '提示词(可选)')).filter(Boolean).join('\n'),
          p.text,
        );
        const label = seg.rowNos.length > 1 ? `镜头 ${pad2(firstRowNo)}–${pad2(lastRowNo)}` : `镜头 ${pad2(firstRowNo)}`;
        const dur = normalizeShotDuration(
          { engine: 'h3c', prompt: p.text, seconds: sec || undefined },
          { label, prompt: p.text },
        );
        const shotSpot = at(`shot-${firstRowNo}`);
        cur.nodes.push({
          id: shotId, kind: 'shot', label,
          position: { x: shotSpot.x, y: shotSpot.y }, width: shotSpot.width, height: shotSpot.height,
          data: {
            /* ⚠️ engine 必须与渲染层「+」弹层建 shot 同口径(h3c)。这里曾长期写死 'mock',
               后果是「用分镜表铺节点」得到的永远是 ffmpeg 占位片 —— 2026-10-09「测试1」
               事故:8 个镜头全部落 outputs/mock/,用户以为在跑真模型,实际上没走 h3。
               演示态由 settings.renderMode 决定(mock 只在 demo 模式启用),节点不该自己写死。 */
            engine: 'h3c',
            mode: seg.plan.shotMode,
            ...(seg.plan.modeOverride ? { modeOverride: true } : {}),
            prompt: p.text,
            width: size.width, height: size.height,
            seconds: Number(dur.data.seconds),
            frames: Number(dur.data.frames),
            steps: 30, layers: 50, reuse: 1, tier, seed: 42 + (firstRowNo - 1), refs: [],
            /* 段内多切:把切表写进节点,检查器/审阅能看出「一次生成里有几个切、各自多长」 */
            ...(seg.cuts.length > 1 ? { segment: { rows: seg.rowNos, seconds: seg.seconds, cuts: seg.cuts } } : {}),
            ...(defaultAccel ? { accel: defaultAccel } : {}),
            ...storyboardLinkFields(nodeId, firstRowNo, seg.rowNos),
          } as CanvasNode['data'],
          createdAt: now, updatedAt: now,
        });
        cur.edges.push({ id: nid('edge'), source: nodeId, target: shotId, label: 'prompt' });
        created++;
        for (const rowNo of seg.rowNos) shotIdByRow.set(rowNo, shotId);

        if (seg.plan.strategy === 'continue' && seg.plan.continueFromRow != null) {
          const prevId = shotIdByRow.get(seg.plan.continueFromRow);
          if (prevId) {
            cur.edges.push({ id: nid('edge'), source: prevId, target: shotId, label: 'first-frame' });
          }
        }
        for (const refId of refIds) {
          if (cur.nodes.some((n) => n.id === refId)) {
            cur.edges.push({ id: nid('edge'), source: refId, target: shotId, label: 'ref-image' });
          }
        }
        if (seg.plan.createKeyframe) {
          imgs++;
          const imgId = nid('img');
          /* 段内只为首切建静帧(v1):多切的逐切关键帧要连「Picture k 对齐切点」那一段,
             比这条链路大一档,留到后续版本;这里不假装支持。 */
          const z = assembleZImagePrompt(firstRow, tb.head, base);
          const imgSpot = at(`img-${firstRowNo}`);
          cur.nodes.push({
            id: imgId, kind: 'image-gen', label: `图片生成 · 分镜静帧 ${pad2(firstRowNo)}`,
            position: { x: imgSpot.x, y: imgSpot.y }, width: imgSpot.width, height: imgSpot.height,
            data: {
              // 🆕 不写 model(2026-09-29 v1 工具模型):留给提交时缺省解析
              // 🆕 不写 steps(2026-10-14):缺省按模型走 defaultGenerateSteps(Turbo=8)
              engine: 'mlxgen', prompt: z.text,
              width: size.width, height: size.height, guidance: 1.0, seeds: [42],
              ...(seg.cuts.length > 1 ? { segment: { rows: seg.rowNos, seconds: seg.seconds, cuts: seg.cuts } } : {}),
              ...storyboardLinkFields(nodeId, firstRowNo, seg.rowNos),
            } as CanvasNode['data'],
            createdAt: now, updatedAt: now,
          });
          const port = keyframeEdgeLabel(seg.plan);
          cur.edges.push({ id: nid('edge'), source: nodeId, target: imgId, label: 'prompt' });
          cur.edges.push({ id: nid('edge'), source: imgId, target: shotId, label: port });
          if (port === 'ref-image') {
            for (const refId of refIds) {
              if (cur.nodes.some((n) => n.id === refId)) {
                cur.edges.push({ id: nid('edge'), source: refId, target: imgId, label: 'ref-image' });
              }
            }
          }
        }
      }
      sb.data = { ...sd, lastTable: gfm } as CanvasNode['data'];
      sb.updatedAt = now;
      cur.updatedAt = now;
      cur.version += 1;
      this.store.saveCanvasSnapshot(cur);
      return {
        ok: true,
        result:
          `已从分镜表铺出 ${summarizeMaterializeSegments(segments)}(共 ${created + imgs} 节点)· 未触发运行 · ` +
          `「衔接=硬切」按「角色」「场景」列挂卡;需配图=是才建静帧。「接尾帧」接上一镜尾帧。改表后需「重新同步」` +
          `${schemaWarning ? `\n${schemaWarning}` : ''}`,
      };
    },
    'canvas.create_node': async (a, ctx) => {
      const kind = String(a.kind ?? 'document');
      const label = String(a.label ?? '新节点');
      /*
       * ── 未实现节点:创建入口下架(2026-10-08)──
       *
       * `director` / `workflow-input` / `workflow-output` 在渲染层没有任何执行分支,
       * 建出来就是「连得起来、点运行没反应」的空壳。以前只把它们的**面板入口**去掉还不够:
       * Agent 手里有 `canvas.create_node`,而且 systemPrompt 的节点清单会主动告诉它有哪些 kind ——
       * 不在这里拦,模型换个入口照样能把空壳节点建回画布(用户看到的是「Agent 建了个没用的节点」)。
       *
       * 拒绝而不是静默忽略:给模型一句**可执行的替代方案**,它才知道该改用什么。
       */
      if (isHiddenNodeKind(kind)) {
        return {
          ok: false,
          result: `节点类型「${kind}」尚未实现,已下架不可创建:${HIDDEN_NODE_REASONS[kind] ?? '没有执行分支'}。请改用已实现的节点(document/storyboard/asset/image-gen/image-edit/image-upscale/image-crop/image-stitch/image-split/frame-grab/video-upscale/video-depth/shot/timeline/audio-ref/video-dub/tts-gen)。`,
        };
      }
      if (!kind.startsWith('plugin:') && !NODE_KIND_GUIDE.some(([known]) => known === kind)) {
        return { ok: false, result: `未知节点类型「${kind}」，未创建。内置 kind 以 canvas.connectors 返回为准；插件 kind 必须先经 plugins.list 获取。` };
      }
      // data 同样容忍字符串化(本地小模型常见退化;旧实现在这里直接当对象用,
      // 传字符串会让 `'refs' in rawData` 抛错或把字符串当 data 存进节点)
      const normCreate = normalizeDataArg((a as { data?: unknown }).data);
      if (!normCreate.ok) return { ok: false, result: normCreate.error };
      const rawData = normCreate.data;
      const pluginDef = isPluginNodeKind(kind)
        ? this.nodePlugins?.listDefinitions({ includeDisabled: true }).find((d) => d.kind === kind)
        : undefined;
      if (kind.startsWith('plugin:') && !pluginDef) {
        return { ok: false, result: `插件节点类型「${kind}」格式非法、未安装或未注册。请先 plugins.list 获取真实 kind，禁止凭空创建。` };
      }
      if (pluginDef && !pluginDef.enabled) {
        return { ok: false, result: `插件节点「${pluginDef.title}」已停用或不可用，不能创建。请先启用对应插件。` };
      }
      // 方案 B:refs 由连线推导,创建时直写 refs 一律忽略
      let refsNote = '';
      let data = rawData;
      if ('refs' in rawData) {
        const { refs: _ignored, ...rest } = rawData;
        data = rest;
        refsNote = ` · refs 由连线推导已忽略(用 canvas.connect 管理参考)`;
      }
      if (pluginDef) {
        // picker 独占的参数建节点时可能还没选（值由用户在检查器里挑），
        // 不豁免的话 Agent 永远建不出这类节点。
        const checked = validateNodePluginDataForCreate(
          { ...pluginDef.defaultData, ...data },
          pluginDef.parametersSchema,
          pluginDef.ui,
        );
        if (!checked.ok) {
          return { ok: false, result: `插件节点「${pluginDef.title}」参数不合法:${checked.errors.map((e) => `${e.path} ${e.message}`).join('; ')}` };
        }
        const primary = pluginDef.outputs.find((o) => o.primary) ?? pluginDef.outputs[0];
        data = {
          ...checked.data,
          ...(primary ? { mediaType: primary.media } : {}),
          __plugin: { id: pluginDef.pluginId, version: pluginDef.pluginVersion },
        };
      }
      // 图片节点默认 engine/model/mode(与检查器/渲染层默认同口径)——真实事故:Agent 建 image-edit
      // 只写了 prompt,缺省模型落到 z-image 纯文生图,提交时 CLI auto 路由 latent i2i 缺参数报错
      // 🆕 不写 model(2026-09-29 v1 工具模型):留给 buildImageSubmitParams 按能力缺省解析;
      // Agent 显式传 model 仍优先(...data 在后)
      if (kind === 'image-edit') {
        data = { engine: 'mlxgen', mode: 'instruction', ...data };
      } else if (kind === 'image-gen') {
        data = { engine: 'mlxgen', ...data };
      } else if (kind === 'image-upscale') {
        data = { engine: 'mlxgen', ...data };
      } else if (kind === 'video-upscale') {
        // 本地后处理节点(无 engine/模型),默认走 POST_PROCESSING.md §9.1 标准配方:
        // Real-ESRGAN ×2(真人模型 realesrgan-x4plus)+ GFPGAN 修脸(强度 0.5),去块默认关
        data = {
          scale: 2,
          superRes: 'realesrgan',
          srModel: 'realesrgan-x4plus',
          faceModel: 'gfpgan',
          faceWeight: 0.5,
          device: 'mps',
          ...data,
        };
      } else if (kind === 'tts-gen' || kind === 'video-dub') {
        // 语音节点:默认 clone(CosyVoice3 + 参考音);design(Qwen3-TTS 文字设计音色)由
        // data.voiceMode='design' + voiceDescription/voiceProfile 显式启用。
        data = {
          voiceMode: 'clone',
          speed: 1,
          seed: 42,
          ...(kind === 'video-dub' ? { mixMode: 'replace', origVolume: 0.15, ttsVolume: 1, keepWav: false } : {}),
          ...data,
        };
      }
      // 布尔字段归一化(与 update_node 同口径):模型常把 true 写成 "true",
      // 而渲染层判定全是严格 `=== true`(见 BOOLEAN_DATA_FIELDS 注释)
      data = normalizeBooleanFields(data) as typeof data;
      /*
       * ── asset 节点:assetId 必须真实存在(2026-10-14「测试技能5」事故)──
       *
       * 模型曾在 assets.import 之后凭记忆**编造**了一个不存在的资产 id
       * (asset-c7aab6029a87,库里真实 id 是 asset-1791945001082-lqcr),
       * 旧实现零校验照样建节点、返回「✓ 已创建」—— 画布资源节点永远「资产未加载」,
       * 下游 ref-image 连线在提交时被静默吞掉,参考图根本没进生成命令。
       * 这里在写入点拦下,并把真实候选列出来让模型照抄(与 storyboard.materialize
       * 的「幻觉 id → 列出真实分镜表」同一手法)。
       */
      let resolvedAssetLabel: string | undefined;
      if (kind === 'asset') {
        const bindId = String((data as Record<string, unknown>).assetId ?? '').trim();
        if (!bindId) {
          return {
            ok: false,
            result:
              '创建资源(asset)节点必须在 data.assetId 里绑定一个真实资产 id。' +
              '先用 assets.list 查看现有资产,或 assets.import 导入后用返回的 id 原样照抄。',
          };
        }
        const bound = this.assets.get(bindId);
        if (!bound) {
          const all = this.assets.list();
          const candidates = all
            .slice(0, 15)
            .map((x) => `- ${x.id} [${x.kind}] ${x.name}`)
            .join('\n');
          return {
            ok: false,
            result:
              `资产 ${bindId} 在资产库中不存在,节点未创建(禁止绑定凭空编造的 id)。\n` +
              `请用 assets.import 返回的 id 或 assets.list 里的真实 id 原样照抄。` +
              (candidates ? `\n当前资产库 ${all.length} 项(前 15):\n${candidates}` : '\n当前资产库为空,请先 assets.import 导入。'),
          };
        }
        // 未显式起名时用资产名当节点标题(否则全是「新节点/资源」,Agent 与用户都难认)
        if (!a.label || String(a.label) === '新节点' || String(a.label) === '资源') {
          resolvedAssetLabel = bound.name;
        }
      }
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };

      /*
       * ── shot 画幅缺省(2026-10,与渲染层「+」弹层同口径)──
       *
       * ⚠️ **分辨率一律由档位决定,绝不用图片尺寸**(2026-10 修正):
       * 曾经这里会把上游图片的宽高直接当视频尺寸写进 data —— 那等于让 4K 参考图
       * 把「预览档」顶成 4K 出片,用户选的档位失效、耗时与显存失控。
       * 现在:预设比例查 `SHOT_SIZES[aspect][tier]`；非预设首帧比例保留为 custom，
       * 由同一档位的尺寸预算生成合法宽高(与渲染层共用 `resolveShotSpecForRole`)。
       *
       * 只在 data **缺 width/height** 时补,且档位取 data.tier(缺省 default)。
       */
      let durationNote = '';
      if (kind === 'shot') {
        if (shotCreateCarriesPrompt(data)) {
          return { ok: false, result: SHOT_PROMPT_VIA_CREATE };
        }
        const dd = data as Record<string, unknown>;
        const explicitW = Number(dd.width ?? 0);
        const explicitH = Number(dd.height ?? 0);
        if (explicitW <= 0 || explicitH <= 0) {
          const rawTier = String(dd.tier ?? 'default') || 'default';
          const tier = (VIDEO_TIERS as readonly string[]).includes(rawTier)
            ? (rawTier as 'preview' | 'draft' | 'default' | 'reference')
            : 'default';
          // 角色:Agent 可能已表达首帧/参考意图(data.mode)或经 refs;拿不到就不干预
          const role = String(dd.mode ?? '');
          const upstreamSize = (() => {
            const upId = (a as { from?: string }).from;
            const up = upId ? cur.nodes.find((n) => n.id === upId) : undefined;
            if (!up) return undefined;
            const ud = (up.data ?? {}) as Record<string, unknown>;
            if (up.kind === 'asset') {
              const asset = this.assets.get(String(ud.assetId ?? ''));
              if (asset?.width && asset?.height) return { width: asset.width, height: asset.height };
            }
            const w = Number(ud.width ?? 0);
            const h = Number(ud.height ?? 0);
            return w > 0 && h > 0 ? { width: w, height: h } : undefined;
          })();
          const rawAspect = String(dd.aspect ?? '') || '16:9';
          const selectedAspect = (VIDEO_ASPECTS as readonly string[]).includes(rawAspect)
            ? (rawAspect as VideoAspect)
            : '16:9';
          const spec = resolveShotSpecForRole(role, selectedAspect, tier, upstreamSize);
          data = { engine: 'h3c', ...spec, tier, ...dd } as Record<string, unknown>;
        }
        // 显式尺寸规整:模型常照抄参考图尺寸(实测 2752×1536 直接进 data),
        // 创建不规整 → 提交才被 validateShotSubmitParams 拒,白烧往返(2026-10-15「骑士小猫」)
        const snapped = snapShotDimensions(data as Record<string, unknown>);
        data = snapped.data;
        if (snapped.note) durationNote = ` · ${snapped.note}`;
        // 时长归一化(2026-10-13):标题写「15s」却不写 data.seconds → 提交落到 preview 22 帧
        const dur = normalizeShotDuration(
          { engine: 'h3c', ...(data as Record<string, unknown>) },
          { label },
        );
        data = dur.data;
        if (dur.note) durationNote += ` · ${dur.note}`;
      }

      const finalLabel = resolvedAssetLabel ?? (pluginDef && (!a.label || label === '新节点') ? pluginDef.title : label);
      const now = new Date().toISOString();
      const place = parsePlace(a.place);
      let mediaWidth: number | undefined;
      let mediaHeight: number | undefined;
      if (kind === 'asset') {
        const bound = this.assets.get(String((data as Record<string, unknown>).assetId ?? ''));
        if (bound?.width && bound?.height) {
          mediaWidth = bound.width;
          mediaHeight = bound.height;
        }
      } else {
        mediaWidth = finiteNum((data as Record<string, unknown>).width);
        mediaHeight = finiteNum((data as Record<string, unknown>).height);
      }
      const spot = placeNode(cur.nodes.map((n) => this.occupantOf(n)), {
        kind,
        width: finiteNum(a.width) ?? 236,
        data,
        mediaWidth,
        mediaHeight,
        x: finiteNum(a.x),
        y: finiteNum(a.y),
        place,
        selectedNodeId: ctx.selectedNodeId,
      });
      const placeNote = spot.unresolvedRelative
        ? ` · place.relativeTo「${place?.relativeTo ?? ''}」不在画布上,已改为自动避让`
        : '';
      const node: CanvasNode = {
        id: nid(kind), kind: kind as CanvasNode['kind'], label: finalLabel,
        position: { x: spot.x, y: spot.y },
        width: spot.width,
        height: spot.height,
        data: data as CanvasNode['data'],
        createdAt: now, updatedAt: now,
      };
      cur.nodes.push(node);
      cur.updatedAt = now;
      cur.version += 1;
      this.store.saveCanvasSnapshot(cur);
      return { ok: true, result: `已创建节点「${finalLabel}」(${kind})${refsNote}${durationNote}${placeNote}`, nodeId: node.id };
    },
    'canvas.update_node': async (a, ctx) => {
      const rawId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const hit = resolveNodeRefOrError(cur.nodes, rawId);
      if (!hit.ok) return { ok: false, result: hit.error };
      const node = hit.node;
      const nodeId = node.id;
      let refsNote = '';
      // 参数规整:本地小模型常把嵌套对象序列化成 JSON 字符串再传(见 normalizeDataArg)。
      // 原实现 `typeof a.data === 'object'` 对字符串为 false → 整段 patch 被**静默跳过**
      // 却仍返回「✓ 已更新节点」= 假成功(2026-09-28 模型写了几百字 prompt、节点仍为空)。
      const norm = normalizeDataArg((a as { data?: unknown }).data);
      if (!norm.ok) return { ok: false, result: norm.error };
      let patch: Record<string, unknown> | undefined = Object.keys(norm.data).length > 0 ? { ...norm.data } : undefined;
      // 顶层 prompt 参数(B 方案,2026-09-28):长文本走**独立字符串参数**,不走 data 对象。
      //
      // 为什么:`data` 是 object,本地小模型总想把整个对象**序列化成 JSON 字符串**再传
      // (`data:"{\"prompt\":\"…\"}"`),转义符 + 引号放大输出量;而模型在 thinking 里往往
      // 还把内容再"想"一遍 —— 两者叠加把 maxTokens 烧光,JSON 被腰斩成非法值(实测在
      // 552 字符处截断),下一轮重试又截断,最终 0 工具调用 / 0 字回复。
      // 顶层 `prompt` 是**纯字符串参数**,模型没有"要不要序列化"的歧义空间,直击根因。
      //
      // 图片节点:旧的 `data.prompt` 写法仍有效(顶层优先)。shot 的 prompt 在下面整单拒绝。
      const topPrompt = (a as { prompt?: unknown }).prompt;
      if (typeof topPrompt === 'string') {
        patch = { ...(patch ?? {}), prompt: topPrompt };
      } else if (topPrompt !== undefined) {
        return { ok: false, result: `prompt 必须是字符串,收到 ${Array.isArray(topPrompt) ? '数组' : typeof topPrompt}。` };
      }
      // 镜头提示词只能走 h3.write_prompt。拒绝必须发生在任何字段写入之前,
      // 否则「prompt + width」会被收成半次成功(宽高落了、提示词没有,或反过来)。
      const blockedPrompt = rejectDirectShotPrompt(node.kind, patch);
      if (blockedPrompt) return { ok: false, result: blockedPrompt };
      if (a.label !== undefined) node.label = String(a.label);
      let durationNote = '';
      if (patch) {
        // 布尔字段归一化:模型常把 true 写成 "true",而渲染层全是严格 `=== true` 判定
        // (见 BOOLEAN_DATA_FIELDS 注释,2026-10-09 modeOverride 事故)
        const norm = normalizeBooleanFields({ ...(node.data as Record<string, unknown>), ...patch });
        let next = { ...norm };
        if (isPluginNodeKind(node.kind)) {
          const def = this.nodePlugins?.listDefinitions({ includeDisabled: true }).find((d) => d.kind === node.kind);
          if (!def || !def.enabled) {
            return { ok: false, result: `插件节点「${node.label || node.id}」的定义缺失或已停用，参数保持只读；请重新安装/启用插件后再修改。` };
          }
          const unknown = Object.keys(patch).filter((k) => !(k in def.parametersSchema.properties));
          if (unknown.length > 0) {
            return { ok: false, result: `插件节点「${def.title}」不接受参数:${unknown.join('、')}。可用字段:${Object.keys(def.parametersSchema.properties).join('、') || '(无)'}` };
          }
          const input = Object.fromEntries(Object.keys(def.parametersSchema.properties).map((k) => [k, next[k]]));
          const checked = validateNodePluginData(input, def.parametersSchema);
          if (!checked.ok) return { ok: false, result: `插件参数不合法:${checked.errors.map((e) => `${e.path} ${e.message}`).join('; ')}` };
          next = { ...next, ...checked.data };
        }
        // 方案 B:refs 由连线推导,直写 refs 一律忽略(消除双写漂移)
        if ('refs' in patch) {
          delete next.refs;
          refsNote = ' · refs 由连线推导已忽略(用 canvas.connect/disconnect 管理参考)';
        }
        // 尺寸规整(与 create_node 同口径):shot 的 width/height 落盘前 snap 到 h3 合法档
        // (32 倍数 + 面积上限),否则非法尺寸要到 engine.submit 才被拒,白烧往返(2026-10-15)
        if (node.kind === 'shot' && ('width' in patch || 'height' in patch)) {
          const snapped = snapShotDimensions(next);
          next = snapped.data;
          if (snapped.note) durationNote += ` · ${snapped.note}`;
        }
        // 改了时长相关字段或标题时,把 seconds/frames 对齐(写了 >15 截到 15、补 frames)
        if (node.kind === 'shot' && ('seconds' in patch || 'frames' in patch || a.label !== undefined)) {
          const dur = normalizeShotDuration(next, { label: node.label });
          next = dur.data;
          if (dur.note) durationNote += ` · ${dur.note}`;
        }
        node.data = next as CanvasNode['data'];
      } else if (node.kind === 'shot' && a.label !== undefined) {
        // 只改标题但标题里带「15s」→ 也要回填时长
        const dur = normalizeShotDuration((node.data ?? {}) as Record<string, unknown>, { label: node.label });
        if (dur.changed) {
          node.data = dur.data as CanvasNode['data'];
          if (dur.note) durationNote = ` · ${dur.note}`;
        }
      }
      node.updatedAt = new Date().toISOString();
      cur.updatedAt = node.updatedAt;
      this.store.saveCanvasSnapshot(cur);
      // 写入后**回读校验**:请求里要写的关键字段必须真的落进 node.data。
      // 防的是「patch 因某种原因没生效但函数照样返回成功」——一次假的 ✓ 会让模型
      // 以为已完成而继续 engine.submit,错误被推到很远的地方(空 prompt 的 h3 exit 1)。
      const missed = patch
        ? Object.keys(patch).filter((k) => {
            if (k === 'refs') return false; // 有意忽略,不算未生效
            // seconds/frames 可能被 normalizeShotDuration 改写(截断/对齐),不算未生效
            if (k === 'seconds' || k === 'frames') return false;
            // shot 的 width/height 可能被 snapShotDimensions 规整(32 倍数/面积上限),不算未生效
            if (node.kind === 'shot' && (k === 'width' || k === 'height')) return false;
            /* ⚠️ 期望值必须取**归一化后**的 patch,不能拿原始 patch 比(2026-10-09)。
               布尔字段在写入前被 normalizeBooleanFields 转过:
               patch 里是 "true"(字符串)、节点里存的是 true(布尔),
               拿原始 patch 比会 JSON.stringify('true') !== JSON.stringify(true) → 误报「未生效」,
               而其实写入完全成功。这类误报会让模型以为失败而反复重试。 */
            const expected = normalizeBooleanFields(patch)[k];
            return JSON.stringify((node.data as Record<string, unknown>)[k]) !== JSON.stringify(expected);
          })
        : [];
      if (missed.length > 0) {
        return { ok: false, result: `更新未生效(写入后校验失败):${missed.join('、')} 没有落进节点。请重试或检查参数类型。` };
      }
      return { ok: true, result: `已更新节点「${node.label}」${refsNote}${durationNote}`, nodeId };
    },
    'h3.write_prompt': async (a, ctx) => {
      if (!this.completeH3Prompt) {
        return { ok: false, result: 'h3.write_prompt 未接上文本补全,无法写镜头提示词。' };
      }
      const rawId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const hit = resolveNodeRefOrError(cur.nodes, rawId);
      if (!hit.ok) return { ok: false, result: hit.error };
      const node = hit.node;
      if (node.kind !== 'shot') {
        return {
          ok: false,
          result: `「${node.label || node.id}」是 ${node.kind},不是镜头。h3.write_prompt 只写 shot 的视频提示词;图片提示词用 canvas.update_node 的顶层 prompt。`,
        };
      }
      const byId = new Map(cur.nodes.map((n) => [n.id, n]));
      const inbounds = cur.edges
        .filter((e) => e.target === node.id)
        .map((e) => ({
          label: e.label,
          sourceTitle: byId.get(e.source)?.label || e.source,
        }));
      const mode = classifyH3PromptMode(inbounds);
      const stored = this.skills.get('h3-prompt-writing')?.instructions?.trim();
      const spec = stored || H3_PROMPT_WRITING_SPEC;
      const activeId = this.memory.getActiveSkillId?.(ctx.projectId, ctx.canvasId);
      let skillName: string | undefined;
      let skillInstructions: string | undefined;
      if (activeId && activeId !== 'h3-prompt-writing') {
        const sk = this.skills.get(activeId);
        const text = sk?.instructions?.trim();
        if (sk && text) {
          skillName = sk.name;
          skillInstructions = text;
        }
      }
      const d = (node.data ?? {}) as { prompt?: unknown; seconds?: unknown };
      const rawSec = Number(d.seconds);
      const seconds = Number.isFinite(rawSec) && rawSec > 0 ? rawSec : 5;
      const existing = typeof d.prompt === 'string' ? d.prompt.trim() : '';
      const briefArg = typeof a.brief === 'string' ? a.brief.trim() : '';
      const brief = briefArg || existing || (node.label || '').trim();
      if (!brief) return { ok: false, result: '请提供 brief:这一镜要拍什么。' };
      const messages = buildH3WriteMessages({
        spec,
        mode,
        title: node.label || node.id,
        seconds,
        brief,
        previous: briefArg && existing ? existing : undefined,
        refsText: describeInboundRefs(inbounds),
        skillName,
        skillInstructions,
      });
      const done = await this.completeH3Prompt(ctx.projectId, messages);
      if (!done.ok) return { ok: false, result: done.error };
      const extracted = extractPromptText(done.text);
      if (!extracted.ok) return { ok: false, result: extracted.error };
      // ⚠️ 写回必须基于「此刻最新」的画布快照:completeH3Prompt 是数十秒级的 LLM 调用,
      // 进入工具时加载的 cur 在这期间常被渲染层/队列的新保存顶掉版本(saveCanvasSnapshot
      // 的版本防护会拒绝整体覆盖)——实测「骑士小猫」项目连续 11 次「快照被拒绝」,
      // 模型每次都重新生成提示词再写,白烧数分钟。改为:LLM 完成后重新加载 →
      // 在最新快照上落 prompt → 立即保存;仍被拒(并发写)时重载重试,全程不重新生成。
      const WRITE_RETRY = 3;
      let savedNode: CanvasNode | null = null;
      for (let attempt = 0; attempt < WRITE_RETRY && !savedNode; attempt += 1) {
        const fresh = this.store.loadProjectCanvases(ctx.projectId).canvases.find((c) => c.id === ctx.canvasId);
        if (!fresh) return { ok: false, result: '画布不存在' };
        const target = fresh.nodes.find((n) => n.id === node.id);
        if (!target) {
          return { ok: false, result: `节点「${node.label || node.id}」(${node.id})已不存在(可能被删除),提示词未写回。` };
        }
        const prev = (target.data as { prompt?: unknown } | undefined)?.prompt;
        target.data = { ...(target.data as Record<string, unknown>), prompt: extracted.text } as CanvasNode['data'];
        target.updatedAt = new Date().toISOString();
        fresh.updatedAt = target.updatedAt;
        const saved = this.store.saveCanvasSnapshot(fresh);
        if (saved && saved.ok === false) {
          // 回滚内存修改,避免把未落盘的新 prompt 留在被拒绝的快照对象上
          target.data = { ...(target.data as Record<string, unknown>), prompt: prev } as CanvasNode['data'];
          continue;
        }
        savedNode = target;
      }
      if (!savedNode) {
        return {
          ok: false,
          result: `提示词已生成,但写回画布失败(快照被拒绝,已重载重试 ${WRITE_RETRY} 次)。节点上的旧提示词未改。`,
        };
      }
      const written = String((savedNode.data as { prompt?: string }).prompt ?? '');
      if (written !== extracted.text) {
        return { ok: false, result: '提示词写回后校验失败,节点上的 prompt 与生成结果不一致。' };
      }
      const poseWarn = standingCardPoseWarning(mode, describeInboundRefs(inbounds), brief);
      return {
        ok: true,
        result:
          (poseWarn ? `${poseWarn}\n` : '') +
          `已按 ${mode} 写回镜头「${savedNode.label || savedNode.id}」的提示词(${written.length} 字)。` +
          `摘要:${written.replace(/\s+/g, ' ').slice(0, 120)}${written.length > 120 ? '…' : ''}\n` +
          `完整提示词用 canvas.get_node(nodeId=${savedNode.id}, detail=true) 查看;尚未提交生成,需要出片时再 engine.submit。`,
        nodeId: savedNode.id,
      };
    },
    'h3.write_prompts': async (a, ctx) => {
      const shots = Array.isArray(a.shots) ? a.shots : [];
      if (shots.length === 0) return { ok: false, result: 'shots 不能为空:请传 [{nodeId,brief?}] 数组。' };
      if (shots.length > 50) return { ok: false, result: '单次最多 50 个镜头;请分批调用。' };
      const single = this.handlers['h3.write_prompt'];
      if (!single) return { ok: false, result: 'h3.write_prompt 未注册,无法批量写提示词。' };
      let okCount = 0;
      const failures: string[] = [];
      const summaries: string[] = [];
      for (let i = 0; i < shots.length; i += 1) {
        const item = (shots[i] ?? {}) as Record<string, unknown>;
        const nodeId = String(item.nodeId ?? '');
        if (!nodeId) {
          failures.push(`第 ${i + 1} 个:nodeId 必填`);
          continue;
        }
        const r = await single({ nodeId, brief: item.brief }, ctx);
        if (!r.ok) {
          failures.push(`第 ${i + 1} 个「${nodeId}」:${r.result}`);
          continue;
        }
        okCount += 1;
        summaries.push(`- ${r.result.split('\n')[0]!.slice(0, 180)}`);
      }
      return {
        ok: failures.length === 0,
        result:
          `${okCount} 条成功${failures.length ? `,${failures.length} 条失败` : ''}` +
          (summaries.length ? `:\n${summaries.join('\n')}` : '') +
          (failures.length ? `\n失败明细:\n${failures.map((f) => `- ${f}`).join('\n')}` : '') +
          (okCount > 0 && failures.length > 0 ? '\n成功的镜头提示词已写回,不要重复生成。' : ''),
      };
    },
    'canvas.delete_node': async (a, ctx) => {
      const rawId = String(a.nodeId ?? '');
      // 删到 0 节点时 saveCanvasSnapshot 默认拒绝空快照(防渲染层 flush 把画布覆盖空)。
      // 2026-10-16「开始制作」:删光其它节点后,最后的「镜头 05」每次都回「已删除」,
      // list_nodes 却还在 —— 保存被拒,返回值没看。这里显式 allowEmpty,并在拒绝时重试、仍失败就报失败。
      const DELETE_RETRY = 3;
      for (let attempt = 0; attempt < DELETE_RETRY; attempt += 1) {
        const pc = this.store.loadProjectCanvases(ctx.projectId);
        const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
        if (!cur) return { ok: false, result: '画布不存在' };
        const hit = resolveNodeRefOrError(cur.nodes, rawId);
        if (!hit.ok) {
          if (attempt > 0) return { ok: true, result: `节点已不在画布上(${rawId})` };
          return { ok: false, result: hit.error };
        }
        const nodeId = hit.node.id;
        const label = hit.node.label || nodeId;
        const before = cur.nodes.length;
        cur.nodes = cur.nodes.filter((n) => n.id !== nodeId);
        cur.edges = cur.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
        if (Array.isArray(cur.groups)) {
          cur.groups = cur.groups
            .map((g) => ({ ...g, members: g.members.filter((id) => id !== nodeId) }))
            .filter((g) => g.members.length > 0);
        }
        if (cur.nodes.length === before) return { ok: false, result: `节点 ${nodeId} 不存在` };
        cur.updatedAt = new Date().toISOString();
        cur.version += 1;
        const saved = this.store.saveCanvasSnapshot(cur, { allowEmpty: cur.nodes.length === 0 });
        if (saved.ok) return { ok: true, result: `已删除节点 ${nodeId} 及其连线`, nodeId };
        if (!saved.stale) {
          return { ok: false, result: `删除「${label}」未落盘,节点仍在画布上。` };
        }
      }
      return {
        ok: false,
        result: `删除未落盘(快照被拒绝,已重试 ${DELETE_RETRY} 次)。节点仍在画布上,请再 canvas.list_nodes 确认后重试。`,
      };
    },
    'canvas.connect_many': async (a, ctx) => {
      const rawEdges = Array.isArray(a.edges) ? a.edges : [];
      if (rawEdges.length === 0) return { ok: false, result: 'edges 不能为空:请传 [{from,to,label}] 数组。' };
      if (rawEdges.length > 200) return { ok: false, result: '单次最多 200 条连线;请分批调用。' };
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      let accepted = 0;
      let changed = 0;
      const failures: string[] = [];
      rawEdges.forEach((raw, index) => {
        const item = (raw ?? {}) as Record<string, unknown>;
        const from = String(item.from ?? '');
        const to = String(item.to ?? '');
        const label = String(item.label ?? '');
        if (!from || !to) {
          failures.push(`第 ${index + 1} 条:from / to 必填`);
          return;
        }
        const r = this.applyConnect(cur, from, to, label);
        if (!r.ok) {
          failures.push(`第 ${index + 1} 条 ${from} → ${to}${label ? `[${label}]` : ''}:${r.result}`);
          return;
        }
        accepted += 1;
        if (r.changed) changed += 1;
      });
      if (changed > 0) {
        cur.updatedAt = new Date().toISOString();
        cur.version += 1;
        const saved = this.store.saveCanvasSnapshot(cur);
        if (saved && saved.ok === false) {
          return { ok: false, result: `批量连线未落盘(快照被拒绝),画布未改变。已校验 ${accepted} 条,请刷新后重试。` };
        }
      }
      const head = `${accepted} 条成功${changed !== accepted ? `(其中 ${accepted - changed} 条原本已存在)` : ''}${failures.length ? `,${failures.length} 条失败` : ''}`;
      return {
        ok: failures.length === 0,
        result: failures.length
          ? `${head}:\n${failures.map((f) => `- ${f}`).join('\n')}\n成功的连线已保存;不要重复提交这些边。`
          : head,
      };
    },
    'canvas.connect': async (a, ctx) => {
      const rawFrom = String(a.from ?? '');
      const rawTo = String(a.to ?? '');
      const label = String(a.label ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const r = this.applyConnect(cur, rawFrom, rawTo, label);
      if (!r.ok) return { ok: false, result: r.result };
      if (!r.changed) return { ok: true, result: r.result };
      cur.updatedAt = new Date().toISOString();
      cur.version += 1;
      const saved = this.store.saveCanvasSnapshot(cur);
      if (saved && saved.ok === false) {
        return { ok: false, result: `连线未落盘(快照被拒绝),画布未改变。请刷新后重试。` };
      }
      return { ok: true, result: r.result };
    },
    'canvas.disconnect': async (a, ctx) => {
      const from = String(a.from ?? '');
      const to = String(a.to ?? '');
      const label = String(a.label ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const removed = label
        ? cur.edges.filter((e) => e.source === from && e.target === to && (e.label ?? '') === label)
        : cur.edges.filter((e) => e.source === from && e.target === to);
      if (removed.length === 0) {
        return { ok: false, result: `连线不存在:${from} → ${to}${label ? ` [${label}]` : ''}` };
      }
      cur.edges = cur.edges.filter((e) => !removed.includes(e));
      cur.updatedAt = new Date().toISOString();
      cur.version += 1;
      this.store.saveCanvasSnapshot(cur);
      return {
        ok: true,
        result: `已移除 ${removed.length} 条连线:${from} → ${to}${label ? ` [${label}]` : ''}`,
      };
    },

    /* ── engine 域 ── */
    'engine.submit': async (a, ctx) => {
      const rawSubmitId = String(a.nodeId ?? '');
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      // id 优先、标题兜底(与 canvas.get_node 同口径)
      const submitHit = resolveNodeRefOrError(cur.nodes, rawSubmitId, '节点');
      if (!submitHit.ok) return { ok: false, result: submitHit.error };
      const node = submitHit.node;
      const nodeId = node.id;
      if (node.kind === 'shot') {
        const planGate = shotSubmitAllowed({
          nodeId,
          nodes: cur.nodes,
          // 可选调用(与紧邻的 getActiveSkillId 同口径):缺失时按「未批准」处理 ——
          // 缺方法会让 ≥2 个未出片镜头继续被拦(**fail-closed**),不会因为存根不全就放宽闸门。
          // 不加可选调用的后果(2026-10-20):5 个 engine.submit 测试的文件级存根 memory 是 `{}`,
          // 直接抛 `getApprovedShotIds is not a function`,被包成「工具执行异常」,整批提交全部失败。
          approvedShotIds: this.memory.getApprovedShotIds?.(ctx.projectId, ctx.canvasId),
        });
        if (!planGate.ok) return { ok: false, result: planGate.reason };
      }
      const gate = checkSkillSubmitGates(
        this.memory.getActiveSkillId?.(ctx.projectId, ctx.canvasId),
        node,
        cur.nodes,
        cur.edges,
      );
      if (!gate.ok) return { ok: false, result: gate.reason };
      if (node.kind.startsWith('plugin:') && !isPluginNodeKind(node.kind)) {
        return { ok: false, result: `插件节点 kind「${node.kind}」格式非法，拒绝运行；请重新安装插件或修正项目数据。` };
      }
      if (isPluginNodeKind(node.kind)) {
        if (!this.nodePlugins) return { ok: false, result: '节点插件服务未初始化，无法运行该插件节点。' };
        const ran = await this.nodePlugins.run({ projectId: ctx.projectId, canvasId: ctx.canvasId, nodeId });
        if (!ran.ok) return { ok: false, result: `插件节点「${node.label || nodeId}」运行失败:${ran.error ?? '未知错误'}`, nodeId };
        return {
          ok: true,
          result: `插件节点「${node.label || nodeId}」已完成${ran.resultPath ? `，产物:${ran.resultPath}` : ''}${ran.takeId ? ` · Take 已归档` : ''}`,
          nodeId,
        };
      }
      if (node.kind === 'image-crop' || node.kind === 'image-stitch' || node.kind === 'image-split' || node.kind === 'frame-grab' || node.kind === 'video-upscale' || node.kind === 'video-depth') {
        // 本地处理节点:不进渲染队列,主进程同步执行(ffmpeg 秒级;video-upscale 是分钟级长任务),产物回写 + 记 Take
        return this.runLocalImageNode(ctx, cur, node);
      }
      if (node.kind === 'tts-gen' || node.kind === 'video-dub') {
        // 语音合成 / 视频配音(CosyVoice3):本地 CPU 长任务,不进渲染队列;产物回写 + 记 Take
        return this.runTtsNode(ctx, cur, node);
      }
      /*
       * ── 同节点在途任务预查(2026-10-14「技能5测试」双提交事故)──
       *
       * 渲染层 cascade 接力与 Agent 自动推进曾对同一 shot 各提交一次(间隔 28s),
       * 两条 h3 任务各跑几十分钟。queue.submit 已有同 nodeId 去重硬闸(抛错),
       * 这里提前用友好文案返回 —— 更重要的是**先于 takes.append**:硬闸抛错时
       * 若 Take 已落 queued,会留下一条永远等不到终态的孤儿记录(违反 R6)。
       */
      const inFlight = this.queue
        .list()
        .find((j) => j.nodeId === nodeId && (j.status === 'queued' || j.status === 'running'));
      if (inFlight) {
        return {
          ok: false,
          result:
            `「${node.label || nodeId}」已有任务${inFlight.status === 'running' ? '正在渲染' : '排队中'}(${inFlight.id}),不重复提交。` +
            `等它完成即可;确要重跑,先 engine.cancel({"jobId":"${inFlight.id}"}) 再提交。`,
        };
      }
      const isImage = node.kind === 'image-gen' || node.kind === 'image-edit' || node.kind === 'image-upscale' || node.kind === 'asset';
      // 方案 B+D:shot 的参考引用由连线推导(不再信任 agent 直写的 data.refs),提交前防呆拦截
      const d = (node.data ?? {}) as Record<string, unknown>;
      let references: Array<{ asset: import('@bigbotart/shared').Asset; role: string; localPath: string }> = [];
      let warnNote = '';
      if (node.kind === 'shot') {
        /*
         * ── 静帧/参考图必须先出图(2026-10-22 麦麦画布)──
         *
         * deriveShotRefsFromEdges 对无 resultPath 的图片上游是静默跳过的,
         * 镜头会以「缺参考」入队,视频先跑完、分镜静帧后跑完却接不上。
         * pendingImageUpstreamLabels 点名未出图的上游,拒绝提交。
         */
        const pendingImageRefs = pendingImageUpstreamLabels(cur.nodes, cur.edges, nodeId);
        if (pendingImageRefs.length > 0) {
          return {
            ok: false,
            result:
              `「${node.label || nodeId}」的参考图/首帧上游还未出图:${pendingImageRefs.join('、')}。` +
              `请先 engine.submit 这些图片节点,等出图后再提交本镜头(静帧完成后 cascade 也会自动接力)。`,
          };
        }
        const refs = deriveShotRefsFromEdges(
          cur.nodes,
          cur.edges,
          nodeId,
          Array.isArray(d.refs) ? (d.refs as DerivedRef[]) : undefined,
          Array.isArray(d.refsSuppressed) ? (d.refsSuppressed as string[]) : undefined,
        );
        // 愈合存量「有 ref-image 边但 mode 仍文生」(测试技能2),以及过期的 ref-image 锁
        // (参考边已拆、静帧以首帧连入)。写回节点让 UI/Take 与真正提交的模式一致。
        const healed = healShotModeFromRefs(d, refs) ?? healStaleRefImageLock(d, refs);
        if (healed) {
          node.data = healed as CanvasNode['data'];
          node.updatedAt = new Date().toISOString();
          Object.assign(d, healed);
          cur.updatedAt = node.updatedAt;
          cur.version += 1;
          this.store.saveCanvasSnapshot(cur);
        }
        const issues = validateRefsForSubmit(nodeId, 'shot', refs, d);
        const errs = issues.filter((i) => i.severity === 'error');
        if (errs.length > 0) return { ok: false, result: `提交被拒绝:${errs.map((i) => i.message).join('; ')}` };
        const warns = issues.filter((i) => i.severity === 'warn');
        if (warns.length > 0) warnNote = ` · 警告:${warns.map((i) => i.message).join('; ')}`;
        const now = new Date().toISOString();
        const resolved: Array<{ asset: import('@bigbotart/shared').Asset; role: string; localPath: string }> = [];
        /* 与下方 image-gen 分支同口径(2026-10-14):asset 节点绑了不存在的资产 id 时,
           旧实现 `if (!as) continue` 会把这条参考**静默吞掉**,references 为空照样提交 ——
           连线画了、参考没进命令。这里改为指名拒绝。 */
        const missingRefAssets: string[] = [];
        for (const r of refs) {
          /* 音频参考的视频源 → 现场抽音轨(「视频节点 → 音频参考」连接器,2026-10-08)。
             派生层登记的是**视频路径**(纯函数不能有 ffmpeg 副作用),提交这一步换成 wav;
             抽不出来就明确失败 —— 让 h3 拿到一个 mp4 当音轨用只会得到一句看不懂的报错。 */
          let refPath = r.path;
          if (r.role === 'ref-audio' && refPath && /\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(refPath)) {
            const ex = await extractAudio(refPath);
            if (!ex.ok || !ex.path) {
              return { ok: false, result: `音频参考抽取失败:${ex.error ?? '未知错误'}` };
            }
            refPath = ex.path;
          }
          if (r.assetId) {
            const as = this.assets.get(r.assetId);
            if (!as) {
              missingRefAssets.push(`${r.role} ← 资产 ${r.assetId}(资产库中不存在)`);
              continue;
            }
            resolved.push({ asset: as, role: r.role, localPath: as.localPath });
          } else if (refPath) {
            resolved.push({
              asset: {
                id: `shot-frame:${nodeId}`,
                kind: kindFromPath(refPath) ?? 'image',
                name: basenameOf(refPath),
                localPath: refPath,
                tags: [],
                createdAt: now,
              },
              role: r.role,
              localPath: refPath,
            });
          }
        }
        references = resolved;
        if (missingRefAssets.length > 0) {
          return {
            ok: false,
            result:
              `提交被拒绝:${missingRefAssets.length} 条参考指向不存在的资产:${missingRefAssets.join('; ')}。` +
              `请用 canvas.update_node 把源资源节点的 data.assetId 改成 assets.list 里的真实 id(或 canvas.disconnect 去掉该连线)后再提交。`,
          };
        }
        const mediaIssues = referenceMediaIssues(resolved.map((x) => ({ role: x.role, kind: x.asset.kind, path: x.localPath })));
        if (mediaIssues.length > 0) {
          return { ok: false, result: `提交被拒绝:${mediaIssues.map((i) => i.message).join('; ')}` };
        }
        /* 参考组合守卫(h3 的两条硬校验):放在**逐项校验之后**(资产是否存在、音轨能不能抽出来),
           因为那些是更具体、更可操作的诊断 ——「这个视频没音轨」比「组合不合法」更能让人下一步。
           校验顺序 = 逐项 → 媒体类型 → 跨项组合,与渲染层 submit-render 同口径。
           守卫覆盖两条规则:①references 与 frame anchors 互斥;②--ref-audio 不能单独存在。 */
        const comboIssues = referenceCombinationIssues(resolved);
        if (comboIssues.length > 0) {
          return {
            ok: false,
            result:
              `提交被拒绝:${comboIssues.map((i) => i.message).join('; ')} ` +
              `请 canvas.disconnect 去掉其中一侧后再提交。关联生成:环境图/角色卡/手部参考全部改为 label="ref-image",不要留 first-frame;` +
              `要带主音轨(ref-audio)时,必须再连至少一条 ref-image 参考边。`,
          };
        }
      }
      // image-gen / image-edit:ref-image 连线 → 参考图(多参考生成 / 2.1 多参考编辑;
      // mlxgen 侧对不支持的模型给指引报错。2026-09-29:此前只认 image-gen,
      // Agent 连到 image-edit 的参考图被静默丢弃,2.1 的 qwen21.edit 永远只有 1 张图)
      if (node.kind === 'image-gen' || node.kind === 'image-edit') {
        const assetPathFn = (id: string) => this.assets.get(id)?.localPath;
        /*
         * ── 连线必须真的解析出图(2026-10-14「测试技能5」事故)──
         *
         * 资源节点绑了不存在的资产 id 时,resolveRefImagePaths 的 .filter(Boolean) 会
         * 把这条边**静默吞掉**:references 为空、任务照样「成功」,生成的是纯文生图 ——
         * 用户看到的是「连线画了、参考没用上」。这里逐边解析,任何一条 ref-image 边
         * 解析不到图片就拒绝提交,并指名是哪个源节点、为什么。
         */
        const refEdges = cur.edges.filter((e) => e.target === nodeId && e.label === 'ref-image');
        const resolvedRefs: string[] = [];
        const failedRefs: string[] = [];
        for (const e of refEdges) {
          const src = cur.nodes.find((n) => n.id === e.source);
          const p = resolveNodeImagePath(src, e.label, assetPathFn);
          if (p) resolvedRefs.push(p);
          else {
            const srcLabel = src?.label || e.source;
            const why = !src
              ? '源节点不存在'
              : src.kind === 'asset'
                ? `绑定的资产 ${String((src.data as Record<string, unknown> | undefined)?.assetId ?? '(未绑定)')} 在资产库中不存在`
                : '源节点还没有图片产物(未生成)';
            failedRefs.push(`「${srcLabel}」(${why})`);
          }
        }
        if (failedRefs.length > 0) {
          return {
            ok: false,
            result:
              `提交被拒绝:${failedRefs.length} 条 ref-image 连线解析不到参考图:${failedRefs.join('、')}。` +
              `请修复后再提交——资产节点用 canvas.update_node 把 data.assetId 改成 assets.list 里的真实 id;` +
              `图片节点先 engine.submit 让它出图;不需要该参考就 canvas.disconnect 去掉这条边。`,
          };
        }
        const now = new Date().toISOString();
        for (const p of resolvedRefs) {
          references.push({
            asset: {
              id: `ref:${basenameOf(p)}`,
              kind: 'image',
              name: basenameOf(p),
              localPath: p,
              tags: [],
              createdAt: now,
            },
            role: 'ref-image',
            localPath: p,
          });
        }
      }
      // 提交前防呆:视频节点必须有提示词。h3 会以 `h3: prompt must not be empty` 退 1,
      // 但那时任务已入队、错误发生在很远的地方(2026-09-28 正是被 update_node 的假成功
      // 推到这里才炸)。在入口拦下并给出**可执行的下一步**。
      if (node.kind === 'shot' && !String((node.data as { prompt?: string }).prompt ?? '').trim()) {
        return {
          ok: false,
          result: `「${node.label || nodeId}」的提示词为空,无法提交(生成视频必须有 prompt)。请先 h3.write_prompt({ nodeId: "${nodeId}", brief: "这一镜要拍什么" }),再 engine.submit。`,
        };
      }
      // image 类节点:kind 推导 + input 连线解析(直传 node.data 会让 image-edit 缺省成 generate 丢输入图)
      let submitParams: Record<string, unknown> = (node.data as Record<string, unknown>) ?? {};
      let durationHealNote = '';
      if (node.kind === 'shot') {
        // 提交前再愈合一次时长(存量脏节点:标题写 15s、data.seconds=0、frames=22)
        const dur = normalizeShotDuration(submitParams, { label: node.label });
        if (dur.changed) {
          node.data = { ...(node.data as Record<string, unknown>), ...dur.data } as CanvasNode['data'];
          node.updatedAt = new Date().toISOString();
          cur.updatedAt = node.updatedAt;
          cur.version += 1;
          this.store.saveCanvasSnapshot(cur);
          submitParams = { ...submitParams, ...dur.data };
          if (dur.note) durationHealNote = ` · ${dur.note}`;
        }
        // 尺寸 + 时长硬校验:不合法直接拒绝,禁止入队后才被 h3 exit 1
        const geom = validateShotSubmitParams(submitParams);
        if (geom.length > 0) {
          return {
            ok: false,
            result: `「${node.label || nodeId}」提交被拒绝(尺寸/时长不合规):${geom.join('; ')}。请先 canvas.update_node 改 width/height/seconds 再 engine.submit。`,
          };
        }
      }
      let modelHealNote = '';
      if (node.kind === 'image-gen' || node.kind === 'image-edit' || node.kind === 'image-upscale') {
        const built = buildImageSubmitParams(cur, node, (id) => this.assets.get(id)?.localPath, this.getToolModels?.());
        if (!built.ok) return { ok: false, result: built.error };
        submitParams = built.params;
        /* 粘住的不兼容模型写回纠正值(2026-10-28):否则下次提交仍读到 Uncensored,
           Agent 盲重提会再次入队后炸。纠正只发生在「有参考图且原模型不支持参考编辑」。 */
        const healNote = String(submitParams.__modelHealNote ?? '');
        if (healNote && submitParams.model) {
          modelHealNote = ` · ${healNote}`;
          node.data = { ...(node.data as Record<string, unknown>), model: String(submitParams.model) } as CanvasNode['data'];
          node.updatedAt = new Date().toISOString();
          cur.updatedAt = node.updatedAt;
          cur.version += 1;
          this.store.saveCanvasSnapshot(cur);
        }
        delete submitParams.__modelHealNote;
        delete submitParams.__modelHealedFrom;
      }
      if (isImage && imageProviderForModel(String(submitParams.model ?? '')) === 'h3image') {
        const count = (submitParams.inputPath ? 1 : 0) + references.filter((r) => r.role === 'ref-image').length;
        if (count > 16) {
          return {
            ok: false,
            result: `「${node.label || nodeId}」的输入图与 ref-image 合计 ${count} 张,超过 MiniMax H3 Image 的 16 张上限;请 canvas.disconnect 减少参考边后再提交。`,
          };
        }
      }
      /* 🚀 模型包(加速/风格)解析(2026-10-09 事故修复)。
       *
       * 问题:本工具**直接** `queue.submit`,绕过了渲染层的 `submit-render` IPC ——
       * 而 accel → `modelDir`(-d)+ `steps` 的解析只写在那个 IPC 里。
       * 后果:Agent 提交的视频即使节点开着模型包(h3c.ts 只认 `params.modelDir`),
       * 也**永远走默认模型 + 默认步数**,模型包静默失效 —— 与检查器显示的状态不符。
       * 这里补齐,与 index.ts 的 submit-render 同口径、同报错文案。 */
      const accelReq = submitParams.accel as { enabled?: boolean; packId?: string; steps?: number } | undefined;
      if (accelReq?.enabled && !isImage) {
        const target = requiredH3Transformer(submitParams, references);
        const resolved = this.accel?.resolveAccel(accelReq, target) ?? null;
        if (!resolved) {
          return {
            ok: false,
            result: this.accel?.unavailableReason?.(accelReq, target)
              ?? '模型包已启用但不可用(未安装或目录缺失) · 请到设置页「h3 模型包」检查,或先用 canvas.update_node 关闭该节点的 data.accel',
          };
        }
        submitParams.modelDir = resolved.modelDir;
        submitParams.steps = resolved.steps;
        // kind 透传给 provider:风格包 ETA 不打加速折扣(与 submit-render 同口径)
        submitParams.accel = { ...accelReq, kind: resolved.kind };
      }
      // H3 Image LoRA:Agent 与画布 submit-render 同口径,解析为本次图片 -d;固定 6 步,不传 steps。
      const imageLoraReq = submitParams.lora as { enabled?: boolean; packId?: string; modelDir?: string; name?: string } | undefined;
      if (imageLoraReq?.enabled && isImage && imageProviderForModel(String(submitParams.model ?? '')) === 'h3image') {
        const resolved = this.accel?.resolveImageLora(imageLoraReq) ?? null;
        if (!resolved) {
          return {
            ok: false,
            result: this.accel?.imageLoraUnavailableReason(imageLoraReq)
              ?? '图片 LoRA 已启用但模型包库不可用 · 请关闭 data.lora,或先到设置页安装 H3 Image LoRA',
          };
        }
        submitParams.modelDir = resolved.modelDir;
      }
      /* ⚠️ 提交必须带全 projectId/canvasId/takeId,缺一个就会「生成成功但画布上什么都没有」
         (2026-09-28 真实事故):Agent 侧此前只传 provider/nodeId/slot/params/references,
         takeId 缺失 ⇒ 队列完成时 index.ts 的 onJobFinish 两个分支全落空(有 takeId 才 patch、
         没有则按 projectId 补 append)——Take 历史里根本没有这条任务;projectId 缺失更糟,
         连失败任务都不归档,**看门狗超时后完全无从回查**。
         渲染层 runNode 早已是同口径(先 takesCreate(queued) 拿 takeId 再提交),这里补齐对齐。 */
      let takeId: string | undefined;
      if (this.takes && ctx.projectId) {
        takeId = this.takes.append(ctx.projectId, {
          shotNodeId: nodeId,
          status: 'queued',
          params: { ...submitParams, __refRoles: references.map((r) => r.role) },
        }).id;
      }
      /* MiniMax H3 Image 的输入图上限是 16 张(底图 + ref-image),超了在 provider 侧报错更晚。 */
      if (isImage && imageProviderForModel(String(submitParams.model ?? '')) === 'h3image') {
        const count = (submitParams.inputPath ? 1 : 0) + references.filter((r) => r.role === 'ref-image').length;
        if (count > 16) {
          return {
            ok: false,
            result: `「${node.label || nodeId}」的输入图与 ref-image 合计 ${count} 张,超过 MiniMax H3 Image 的 16 张上限;请 canvas.disconnect 减少参考边后再提交。`,
          };
        }
      }
      const handle = this.queue.submit({
        provider: isImage ? imageProviderForModel(String(submitParams.model ?? '')) : 'h3c',
        nodeId,
        slot: isImage ? 'image' : 'video',
        projectId: ctx.projectId || undefined,
        canvasId: ctx.canvasId || undefined,
        takeId,
        /* 标记 Agent 来源(2026-10-10 自动续跑):任务成功后 onJobFinish 据此唤醒
           Agent 自动推进任务链;用户在画布手点的提交不带此标记,不触发。 */
        source: 'agent',
        threadId: ctx.threadId,
        params: submitParams,
        references,
      });
      return {
        ok: true,
        result: `已提交生成任务(${handle.providerTaskId})${warnNote}${durationHealNote}${modelHealNote}`,
        nodeId,
      };
    },
    'engine.queue_status': async () => {
      const jobs = this.queue.list();
      const lines = jobs.slice(-8).map((j) => `- [${j.status}] ${j.slot} ${j.nodeId} ${j.stage ?? ''}`).join('\n');
      return { ok: true, result: jobs.length ? `队列 ${jobs.length} 个任务:\n${lines}` : '队列空闲' };
    },
    'engine.cancel': async (a) => {
      const jobId = String(a.jobId ?? '');
      this.queue.cancel({ providerTaskId: jobId });
      return { ok: true, result: `已取消任务 ${jobId}` };
    },

    /* ── 模型包域(加速 / 风格) ── */
    'accel.list': async () => {
      const packs = this.accel?.list() ?? [];
      if (packs.length === 0) {
        return { ok: true, result: '未安装 h3 模型包 · 请先到设置页「h3 模型包」安装;未开启时用常规档位生成' };
      }
      const lines = packs.map((p) => {
        const isImage = p.domain === 'image' || p.targets?.includes('Image');
        const kind = isImage ? '图片 LoRA' : p.kind === 'style' ? '风格' : p.kind === 'style-accel' ? '风格加速' : '加速';
        const parts = [`- ${p.id} [${p.name}](${kind})`, isImage ? '固定 steps=6' : p.steps ? `steps=${p.steps}` : 'steps=默认'];
        if (p.default) parts.push('· 默认');
        if (p.exists === false) parts.push('· ⚠️ 目录缺失,不可用');
        return parts.join(' ');
      });
      return {
        ok: true,
        result:
          `已安装 h3 模型包:\n${lines.join('\n')}\n` +
          `(镜头 data.accel={enabled:true, packId, steps} 启用;H3 Image 图片节点用 data.lora={enabled:true,packId} 启用图片 LoRA;packId 用上面 id。` +
          `加速包=蒸馏提速(4/6/8 步);风格包=画风融合(20/30 步,不提速);图片包只替换 -d 且固定 6 步。视频包与图片包互不混用)`,
      };
    },

    /* ── assets 域 ── */
    'assets.list': async () => {
      const list = this.assets.list();
      const lines = list
        .slice(0, 20)
        .map((a) => {
          const size = `${a.width ?? '?'}×${a.height ?? '?'}`;
          const cap = a.caption?.trim() ? ' ·有文案' : '';
          return `- 「${a.name}」 [${a.kind}] ${size}${cap} (assetId=${a.id})`;
        })
        .join('\n');
      return {
        ok: true,
        result:
          `资产库 ${list.length} 项(名称优先,建节点时 data.assetId 必须原样照抄 id):\n${lines || '(空)'}` +
          (list.length > 20 ? `\n…另有 ${list.length - 20} 项,用 assets.get 按 id 查详情` : ''),
      };
    },
    'assets.get': async (a) => {
      const asset = this.assets.get(String(a.assetId ?? ''));
      if (!asset) return { ok: false, result: '资产不存在' };
      const tags = (asset.tags ?? []).length ? ` · 标签:${asset.tags.join(',')}` : '';
      return {
        ok: true,
        result:
          `${formatAssetBrief(asset, { captionMax: 1200 })}\n` +
          `路径:${asset.localPath}${tags}\n` +
          `(改名/改文案用 assets.update;看图反推用 vision.caption,成功后会自动写入文案)`,
      };
    },
    'assets.update': async (a) => {
      const assetId = String(a.assetId ?? '').trim();
      if (!assetId) return { ok: false, result: '需要 assetId' };
      const hasName = typeof a.name === 'string';
      const hasCaption = a.caption !== undefined;
      if (!hasName && !hasCaption) {
        return { ok: false, result: '至少传 name 或 caption 之一(caption 传空字符串可清空文案)' };
      }
      const patch: { name?: string; caption?: string | null } = {};
      if (hasName) patch.name = String(a.name);
      if (hasCaption) patch.caption = a.caption == null ? '' : String(a.caption);
      const res = this.assets.update(assetId, patch);
      if (!res.ok) return { ok: false, result: res.error ?? '更新失败' };
      if (patch.name) syncAssetNodeLabels(this.store, assetId, patch.name.trim());
      const asset = this.assets.get(assetId)!;
      return { ok: true, result: `已更新资源:\n${formatAssetBrief(asset, { captionMax: 400 })}` };
    },
    // 资产导入:headless paths 仅允许应用数据/产物目录;任意本机文件必须 openDialog=true
    // ⚠️ 必须带 projectId(2026-10-14「测试技能5」事故):此前裸调用,用户经 Agent 导入的素材
    //    全部落进**全局库**,项目资源库(workspaces/<pid>/assets.json)里什么都没有。
    //    与 web.fetch_image / frames.extract 同口径。
    'assets.import': async (a, ctx) => {
      const paths = Array.isArray(a.paths)
        ? (a.paths as unknown[]).filter((p): p is string => typeof p === 'string' && p.length > 0)
        : [];
      const openDialog = a.openDialog === true;
      if (paths.length === 0 && !openDialog) {
        return { ok: false, result: '需要传 paths 数组(仅应用数据/产物目录)或 openDialog=true 弹出系统对话框' };
      }
      let res;
      try {
        res = openDialog
          ? await this.assets.importFromDialog(ctx.projectId)
          : await this.assets.importFromPaths(paths, { projectId: ctx.projectId });
      } catch (e) {
        return { ok: false, result: `导入失败: ${(e as Error).message}` };
      }
      if (res.canceled) return { ok: false, result: '用户取消文件选择' };
      // 组装给 Agent 的人读摘要
      if (res.assets.length === 0 && res.failed.length === 0) {
        return { ok: false, result: '未选中任何文件' };
      }
      const okLines = res.assets.map((x) =>
        `- ${x.id} [${x.kind}] ${x.name}` +
        (x.width ? ` ${x.width}×${x.height}` : '') +
        (x.durationSec ? ` ${x.durationSec}s` : '') +
        ` mime=${x.mime ?? '-'}`,
      );
      const failLines = res.failed.map((f) => `- ❌ ${f.name}: ${f.error}`);
      const summary = [
        `导入完成:${res.assets.length} 个成功,${res.failed.length} 个失败(已归属当前项目资源库)`,
        ...okLines,
        ...failLines,
        // 防幻觉:模型曾把资产 id 改写成不存在的值再建资源节点(2026-10-14 测试技能5 事故)
        '⚠️ 上面每行的 id 是资产的真实 id,建资源节点时 canvas.create_node(kind="asset", data={"assetId":"<原样照抄>"}) 必须逐字使用,禁止凭记忆改写;',
        '画布上引用该素材的正确做法:canvas.create_node(kind="asset") 绑定后 canvas.connect 连到下游(ref-image/input/first-frame)。',
      ].join('\n');
      return {
        ok: res.failed.length === 0,
        result: summary + (res.failed.length > 0 && res.assets.length > 0 ? '\n(部分失败但有资产已加入)' : ''),
      };
    },

    /* ── web 域:联网搜索(只读)与图片直链下载 ── */
    'web.search': async (a) => {
      const query = String(a.query ?? '');
      const found = await searchWeb(query, a.limit, this.webDeps);
      if (!found.ok) return { ok: false, result: found.error };
      return { ok: true, result: found.text };
    },
    'web.fetch_image': async (a, ctx) => {
      const url = String(a.url ?? '').trim();
      if (!url) return { ok: false, result: '需要图片的 http(s) 直链(参数 url)' };
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const got = await downloadImage(url, this.webDeps);
      if (!got.ok) return { ok: false, result: got.error };
      let assetId: string | undefined;
      try {
        const imported = await this.assets.importFromPaths([got.path], { projectId: ctx.projectId });
        if (imported.assets.length > 0) assetId = imported.assets[0]!.id;
        else {
          const why = imported.failed[0]?.error ?? '未知错误';
          return { ok: false, result: `图片已下载但导入资产库失败:${why}` };
        }
      } catch (e) {
        console.error('[web.fetch_image] 导入资产库异常', (e as Error).message);
        return { ok: false, result: `图片已下载但导入资产库异常:${(e as Error).message}` };
      } finally {
        try {
          unlinkSync(got.path);
        } catch (e) {
          console.error('[web.fetch_image] 清理暂存失败', (e as Error).message);
        }
      }
      if (!assetId) return { ok: false, result: '图片已下载但没有得到资产 id' };
      const label = String(a.label ?? '').trim() || imageLabelFromUrl(url);
      const now = new Date().toISOString();
      const fetched = this.assets.get(assetId);
      const node: CanvasNode = {
        id: nid('asset'),
        kind: 'asset',
        label,
        position: { x: 0, y: 0 },
        width: 236,
        data: {
          assetId,
          mediaType: 'image',
          webSource: { url, fetchedAt: now },
        } as CanvasNode['data'],
        createdAt: now,
        updatedAt: now,
      };
      const appended = this.appendNodeWithRetry(ctx.projectId, ctx.canvasId, node, now, {
        kind: 'asset',
        width: 236,
        x: finiteNum(a.x),
        y: finiteNum(a.y),
        mediaWidth: fetched?.width,
        mediaHeight: fetched?.height,
        selectedNodeId: ctx.selectedNodeId,
      });
      if (!appended.ok) {
        return {
          ok: false,
          result: `图片已下载并导入资产库(资产 id:${assetId}),但画布快照保存连续被拒绝,资源节点未创建。请重试 web.fetch_image 或用 assets.import 后的 id 手动 canvas.create_node。`,
        };
      }
      return {
        ok: true,
        result:
          `已下载图片并建成画布资源节点「${label}」(${Math.round(got.bytes / 1024)}KB)\n` +
          `- 节点 id:${node.id}(画布操作用它:canvas.get_node / canvas.connect)\n` +
          `- 资产 id:${assetId}(vision.caption 的 assetId 用这个)\n` +
          `- 来源:${url}\n` +
          `看画面:vision.caption(nodeId="${node.id}")。当作参考:canvas.connect 到下游的 ref-image / input / first-frame。`,
        nodeId: node.id,
      };
    },

    /* ── frames 域:从视频抽一帧存成图片资源节点(ffmpeg 秒级同步) ── */
    /* ── vision 域:看图反推提示词(主对话模型纯文本,这是唯一的读图通道) ── */
    'vision.caption': async (a, ctx) => {
      // 参数校验优先于来源解析:非法 style 不该被「资产/节点不存在」抢先掩盖(报错要指向真因)
      const style = String(a.style ?? 'prompt');
      if (!['prompt', 'prompt-en', 'zimage', 'h3', 'json'].includes(style)) {
        return { ok: false, result: `style 非法: ${style}(可选 prompt=中文详述(默认)/ prompt-en=英文 / zimage=中文六段 / h3=中文五段 / json=结构化)` };
      }
      const nodeId = String(a.nodeId ?? '');
      const assetIdArg = String(a.assetId ?? '');
      if (!nodeId && !assetIdArg) {
        return { ok: false, result: '需要给图片来源:nodeId(画布节点)或 assetId(资产库)' };
      }
      // 来源解析:assetId 直取;nodeId 走画布产物解析(asset 节点 → 资产路径;其余 → data.resultPath)
      let imagePath: string | undefined;
      let srcLabel = '';
      /** 若来源落在资产库,反推成功后把文案写回该资产 */
      let persistAssetId = '';
      const assetPath = (id: string) => this.assets.get(id)?.localPath;
      // 报错要给出**可执行的下一步**:模型曾把节点 id 当 assetId 传 → 「资产不存在」后
      // 绕道 assets.list 翻全库找 id(47 项),白烧 2 轮。这里直接告诉它去哪查。
      if (assetIdArg) {
        const asset = this.assets.get(assetIdArg);
        if (!asset) {
          return {
            ok: false,
            result:
              `资产 ${assetIdArg} 不存在。若你手上的其实是**画布节点 id**,请改用参数 nodeId;` +
              `要查真实资产 id 用 assets.list(或用 canvas.list_nodes 拿节点 id 后传 nodeId)。`,
          };
        }
        imagePath = asset.localPath;
        srcLabel = asset.name ?? assetIdArg;
        persistAssetId = asset.id;
      } else {
        const pc = this.store.loadProjectCanvases(ctx.projectId);
        const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
        // id 优先、标题兜底(与 canvas.get_node 同口径;模型常把标题当 id)
        const srcHit = cur ? resolveNodeRefOrError(cur.nodes, nodeId, '节点') : { ok: false as const, error: '画布不存在' };
        if (!srcHit.ok) {
          return {
            ok: false,
            result:
              `${srcHit.error}(提示:先用 canvas.list_nodes 拉当前画布的最新节点 id,不要用标题拼 id;` +
              `本工具需要**图片**来源,视频请先用 frames.extract 取帧)`,
          };
        }
        const srcNode = srcHit.node;
        srcLabel = srcNode.label || srcNode.id;
        if (srcNode.kind === 'asset') {
          persistAssetId = String(((srcNode.data ?? {}) as Record<string, unknown>).assetId ?? '');
        }
        imagePath = resolveNodeImagePath(srcNode, undefined, assetPath);
        if (!imagePath) {
          return {
            ok: false,
            result:
              `「${srcLabel}」没有可读的图片产物:asset 节点请确认已绑定资产;图片节点请先 engine.submit 生成。` +
              `若它是**视频**(如 shot / 视频资产),本工具看不了视频,请先用 frames.extract 取一帧再调本工具。`,
          };
        }
      }
      // 🆕 设置页「工具模型 → 看图反推」绑定(本地 mlxgen-caption / 端点),未配置则走 auto/env 回退链
      const overrideRoute = this.resolveVisionOverride ? await this.resolveVisionOverride() : undefined;
      const res = await captionImage(imagePath, style, a.extra ? String(a.extra) : undefined, overrideRoute);
      if (!res.ok || !res.caption) {
        // 决策 7(§4.2.1):未单独配置看图模型时,报错必须给出可执行的下一步 ——
        // 最常见的失败就是「回退到了无视觉能力的主 LLM」,裸错误用户无从下手
        const hint = overrideRoute
          ? ''
          : `。当前未单独配置看图模型(可能回退到了无视觉能力的端点,如 LM Studio 没在跑);` +
            `可到「设置 → 工具模型 → 看图反推」选「本地 · mlxgen-caption」(免 LM Studio,留空即自动发现本机 MLX Qwen3-VL),` +
            `或选一个视觉端点 / 设 BIGBOTART_VL_MODEL`;
        return { ok: false, result: `反推失败:${res.error ?? '未知错误'}${hint}` };
      }
      const via = res.backend === 'mlxgen' ? '本地引擎 mlxgen-caption' : '视觉端点';
      // 反推结果落盘到资产库 caption,下次 canvas.get_node / assets.get 直接可读,不必重看图
      let persistNote = '';
      if (
        persistAssetId &&
        typeof this.assets.update === 'function' &&
        this.assets.get(persistAssetId)
      ) {
        const wr = this.assets.update(persistAssetId, { caption: res.caption });
        persistNote = wr.ok
          ? `\n(已写入资产「${this.assets.get(persistAssetId)!.name}」的文案,之后可用 assets.get / canvas.get_node 直接读)`
          : `\n(写入资产文案失败:${wr.error ?? '未知'})`;
      }
      return {
        ok: true,
        result:
          `已用${via}(${res.model})反推「${srcLabel}」:\n\n${res.caption}\n\n` +
          (res.note ? `(注意:${res.note})\n` : '') +
          `(说明:这是对图片内容的文字描述,可据此填写 shot/image-gen 的 prompt;` +
          `需要调整侧重可再调本工具并传 extra)` +
          persistNote,
      };
    },
    'frames.extract': async (a, ctx) => {
      const nodeId = String(a.nodeId ?? '');
      const videoPathArg = String(a.videoPath ?? '');
      if (!nodeId && !videoPathArg) {
        return { ok: false, result: '需要给视频来源:nodeId(画布节点)或 videoPath(绝对路径)' };
      }
      // at:first(默认)/ last / 数字(秒)。字符串数字也接受(模型常把 3.5 写成 "3.5")
      const rawAt = a.at ?? 'first';
      let mode: 'first' | 'last' | 'at' = 'first';
      let seconds: number | undefined;
      let atLabel = '首帧';
      if (typeof rawAt === 'string' && rawAt === 'last') {
        mode = 'last';
        atLabel = '尾帧';
      } else if (typeof rawAt === 'string' && rawAt === 'first') {
        mode = 'first';
      } else {
        const n = typeof rawAt === 'number' ? rawAt : Number(rawAt);
        if (!Number.isFinite(n) || n < 0) {
          return { ok: false, result: `取帧位置非法: ${String(rawAt)}(只接受 first / last / 非负秒数)` };
        }
        mode = 'at';
        seconds = n;
        atLabel = `第 ${n}s 帧`;
      }
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      // 来源解析:nodeId 优先(走画布产物解析,含 asset 节点);否则用 videoPath(白名单在 frames.ts 内校验)
      let videoPath = videoPathArg;
      let srcNode: CanvasNode | undefined;
      if (nodeId) {
        // id 优先、标题兜底(与 canvas.get_node 同口径)
        const srcHit = resolveNodeRefOrError(cur.nodes, nodeId, '节点');
        if (!srcHit.ok) return { ok: false, result: srcHit.error };
        srcNode = srcHit.node;
        const resolved = resolveNodeVideoPath(srcNode, (id) => this.assets.get(id)?.localPath);
        if (!resolved) {
          return {
            ok: false,
            result: `「${srcNode.label || srcNode.id}」还没有视频产物,无法取帧:先 engine.submit 把它生成出来(或改用 videoPath 指定文件)`,
          };
        }
        videoPath = resolved;
      }
      const res = await extractFrame(videoPath, mode, seconds);
      if (!res.ok || !res.path) return { ok: false, result: `取帧失败:${res.error ?? '未知错误'}` };
      // 抽出的 PNG → 导入资产库(项目归属,walk 白名单:产物目录在允许范围内)
      let assetId: string | undefined;
      try {
        const imported = await this.assets.importFromPaths([res.path], { projectId: ctx.projectId });
        if (imported.assets.length > 0) assetId = imported.assets[0]!.id;
        else if (imported.failed.length > 0) {
          // 帧已抽出但入资产库失败:不能静默吞(R6),但也不必让整次调用失败——回传路径让 Agent 可继续
          return {
            ok: false,
            result: `已抽出帧但导入资产库失败:${imported.failed[0]!.error}(帧文件:${basenameOf(res.path)})`,
          };
        }
      } catch (e) {
        return { ok: false, result: `已抽出帧但导入资产库异常:${(e as Error).message}(帧文件:${basenameOf(res.path)})` };
      }
      const srcName = srcNode ? srcNode.label || srcNode.id : basenameOf(videoPath);
      const label = String(a.label ?? '').trim() || `${srcName} · ${atLabel}`;
      const now = new Date().toISOString();
      const hintedX = finiteNum(a.x);
      const hintedY = finiteNum(a.y);
      const frameAsset = assetId ? this.assets.get(assetId) : undefined;
      const node: CanvasNode = {
        id: nid('asset'),
        kind: 'asset',
        label,
        position: { x: 0, y: 0 },
        width: 236,
        data: {
          assetId,
          // 记下取帧来源,便于检查器回看与后续「重新取帧」
          frameSource: { fromNodeId: srcNode?.id ?? null, videoPath, mode, seconds },
        } as CanvasNode['data'],
        createdAt: now,
        updatedAt: now,
      };
      // 没给坐标时贴在来源节点右侧;给了坐标只当提示,仍做避让。无来源节点则走自动锚点。
      const appended = this.appendNodeWithRetry(ctx.projectId, ctx.canvasId, node, now, {
        kind: 'asset',
        width: 236,
        x: hintedX,
        y: hintedY,
        mediaWidth: frameAsset?.width,
        mediaHeight: frameAsset?.height,
        place: srcNode && hintedX == null && hintedY == null ? { relativeTo: srcNode.id, dir: 'right' } : undefined,
        selectedNodeId: ctx.selectedNodeId,
      });
      if (!appended.ok) {
        return {
          ok: false,
          result: `帧已抽出并导入资产库(帧:${basenameOf(res.path)},资产 id:${assetId ?? '无'}),但画布快照保存连续被拒绝,资源节点未创建。请重试 frames.extract。`,
        };
      }
      // 返回文案必须把「节点 id」与「资产 id」分开写清:两者长的很像(都以 asset- 开头),
      // 模型曾把节点 id 当 assetId 传给 vision.caption → 「资产不存在」,再绕道 assets.list
      // 翻全库找 id。这里显式标注用途,并顺带给下一步可用的工具。
      return {
        ok: true,
        result:
          `已抽出「${srcName}」的${atLabel},建为画布资源节点「${label}」· ${basenameOf(res.path)}\n` +
          `- 节点 id:${node.id}(画布操作用它:canvas.get_node / canvas.connect)\n` +
          `- 资产 id:${assetId ?? '(导入失败,无)'}(资产库操作与 vision.caption 的 assetId 用这个)\n` +
          `若要看这一帧的画面/反推提示词:vision.caption(nodeId="${node.id}") 或 vision.caption(assetId="${assetId ?? ''}")${seconds !== undefined ? `;该帧是视频第 ${seconds}s 处` : ''}`,
        nodeId: node.id,
      };
    },

    /* ── skills 域(画布模板 + Agent 指令段双形态,见 docs/Agent技能-指令模板与对话自动加载-产品设计与技术方案.md) ── */
    'skills.list': async () => {
      const list = this.skills.list();
      const lines = list.map((s) => `- ${s.id} ${s.name}(${s.nodes.length} 节点${s.instructions ? ' · 有操作指令' : ''})`).join('\n');
      return { ok: true, result: `Skills 库 ${list.length} 个:\n${lines || '(空)'}` };
    },
    'skills.read': async (a) => {
      const skill = this.skills.get(String(a.skillId ?? ''));
      if (!skill) return { ok: false, result: 'Skill 不存在' };
      if (!skill.instructions) return { ok: true, result: `Skill「${skill.name}」仅画布模板,无操作指令段` };
      const injectNote = skill.inject === 'summary' ? '(summary 模式:上下文只注摘要,以下为全文)' : '';
      return { ok: true, result: `【${skill.name} 操作指令】${injectNote}\n${skill.instructions}` };
    },
    'skills.activate': async (a, ctx) => {
      const skillId = String(a.skillId ?? '');
      const skill = this.skills.get(skillId);
      if (!skill) return { ok: false, result: 'Skill 不存在' };
      if (!ctx.canvasId) return { ok: false, result: '当前无画布上下文,无法激活' };
      this.memory.setActiveSkillId(ctx.projectId, ctx.canvasId, skillId);
      const preview = (skill.instructions ?? '').slice(0, 60).replace(/\n/g, ' ');
      return {
        ok: true,
        result: skill.instructions
          ? `已激活技能「${skill.name}」,操作指令已注入当前画布上下文${skill.inject === 'summary' ? '(summary 模式,可 skills.read 读全文)' : ''} · ${preview}…`
          : `已激活技能「${skill.name}」,但该技能无操作指令(仅画布模板)`,
      };
    },
    'skills.deactivate': async (_a, ctx) => {
      if (!ctx.canvasId) return { ok: false, result: '当前无画布上下文' };
      this.memory.setActiveSkillId(ctx.projectId, ctx.canvasId, null);
      return { ok: true, result: '已停用当前画布技能,不再注入指令' };
    },
    'skills.apply': async (a, ctx) => {
      const skillId = String(a.skillId ?? '');
      const projectName = String(a.projectName ?? `Skill 应用 ${Date.now()}`);
      try {
        const project = this.skills.apply(skillId, projectName, this.store);
        // 可选:应用后直接在新项目主画布激活该技能(铺结构 + 载入操作指令)
        if (a.activate === true) {
          const canvasId = project.activeCanvasId || 'main';
          this.memory.setActiveSkillId(project.id, canvasId, skillId);
          return { ok: true, result: `已应用 Skill 到新项目「${project.name}」(${project.id})并激活该技能指令` };
        }
        return { ok: true, result: `已应用 Skill 到新项目「${project.name}」(${project.id})` };
      } catch (e) {
        return { ok: false, result: `应用失败: ${(e as Error).message}` };
      }
    },
    'skills.save': async (a, ctx) => {
      const name = String(a.name ?? `画布模板 ${Date.now()}`);
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '当前画布不存在' };
      const instructions = a.instructions != null ? String(a.instructions) : undefined;
      const inject = instructions != null ? (a.inject === 'summary' ? 'summary' : 'full') : undefined;
      const skill = this.skills.save(name, cur, { instructions, inject });
      return {
        ok: true,
        result: `已保存 Skill「${skill.name}」(${skill.nodes.length} 节点${skill.instructions ? ' · 含操作指令段' : ''})`,
      };
    },

    /* ── timeline 域 ── */
    'timeline.export': async (a, ctx) => {
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      const rawNodeId = String(a.nodeId ?? '');
      if (rawNodeId && this.timelineExporter) {
        const hit = resolveNodeRefOrError(cur?.nodes ?? [], rawNodeId, '时间线');
        if (!hit.ok) return { ok: false, result: hit.error };
        if (hit.node.kind !== 'timeline') {
          return { ok: false, result: `节点「${hit.node.label || hit.node.id}」是 ${hit.node.kind},不是时间线。` };
        }
        try {
          const res = await this.timelineExporter.exportNode(
            ctx.projectId,
            ctx.canvasId,
            hit.node.id,
            a.outputName ? String(a.outputName) : undefined,
          );
          return {
            ok: true,
            result: `已发起导出(${res.taskId})「${hit.node.label || hit.node.id}」· ${res.clipCount} 个片段按入轨顺序合成;完成后成片路径会自动写回时间线`,
            nodeId: hit.node.id,
          };
        } catch (e) {
          return { ok: false, result: `导出失败:${(e as Error).message}` };
        }
      }
      // 兼容旧调用(未传 nodeId / 未注入协调器):合成画布上全部已生成镜头
      const shots = (cur?.nodes ?? []).filter((n) => n.kind === 'shot');
      const clips = shots
        .map((n) => {
          const rp = (n.data as { resultPath?: string }).resultPath;
          return rp ? { path: rp, label: n.label, nodeId: n.id } : null;
        })
        .filter(Boolean) as Array<{ path: string; label: string; nodeId: string }>;
      if (clips.length === 0) return { ok: false, result: '画布上还没有已生成的镜头产物' };
      const res = this.exportSvc.submit({ projectId: ctx.projectId, clips, outputName: String(a.outputName ?? 'timeline') });
      return { ok: true, result: `已发起导出(${res.taskId}),${clips.length} 个片段合成中` };
    },

    /* ── 任务清单 / 多镜确认 ── */
    'todo.write': async (a, ctx) => {
      const parsed = validateTodoList(a.todos);
      if (!parsed.ok) return { ok: false, result: parsed.error };
      this.memory.setTodos(ctx.projectId, ctx.canvasId, parsed.todos);
      return { ok: true, result: formatTodoResult(parsed.todos) };
    },
    'plan.present': async (a, ctx) => {
      const markdown = String(a.markdown ?? '');
      const text = validatePlanMarkdown(markdown);
      if (!text.ok) return { ok: false, result: text.error };
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      if (!cur) return { ok: false, result: '画布不存在' };
      const open = openShots(cur.nodes);
      if (open.length < 2) {
        return { ok: false, result: `未出片镜头只有 ${open.length} 个,不必计划确认。单镜直接 engine.submit。` };
      }
      this.memory.setPendingShotPlan(ctx.projectId, ctx.canvasId, {
        shotIds: open.map((s) => s.id),
        markdown: markdown.trim(),
      });
      const titles = open.map((s) => `「${s.label}」`).join('、');
      return {
        ok: true,
        result: `计划已交给用户确认。未出片镜头:${titles}。等用户点「按此执行」后再 engine.submit;本轮不要提交。`,
      };
    },

    /* ── memory 域 ── */
    'memory.update_core': async (a, ctx) => {
      const section = String(a.section ?? '') as 'projectGoal' | 'styleGuide' | 'constraints' | 'userPreferences';
      if (!['projectGoal', 'styleGuide', 'constraints', 'userPreferences'].includes(section)) {
        return { ok: false, result: `无效 section:${section}(可选 projectGoal/styleGuide/constraints/userPreferences)` };
      }
      this.memory.updateCore(ctx.projectId, section, String(a.content ?? ''));
      return { ok: true, result: `核心记忆已更新:${section}` };
    },
    'memory.remember': async (a, ctx) => {
      const text = String(a.text ?? '');
      const tags = Array.isArray(a.tags) ? a.tags.map(String) : [];
      if (!text) return { ok: false, result: '内容为空' };
      this.memory.addArchival(ctx.projectId, text, tags, ctx.canvasId);
      return { ok: true, result: '已记入项目记忆' };
    },
    'memory.recall_search': async (a, ctx) => {
      const q = String(a.query ?? '');
      const hits = this.memory.searchArchival(ctx.projectId, q, 5);
      return { ok: true, result: hits.length ? hits.map((h) => `- ${h.text}`).join('\n') : '没有相关记忆' };
    },

    /* ── continuity 域 ── */
    'continuity.check': async (_a, ctx) => {
      const pc = this.store.loadProjectCanvases(ctx.projectId);
      const cur = pc.canvases.find((c) => c.id === ctx.canvasId);
      const nodes = cur?.nodes ?? [];
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const shots = nodes.filter((n) => n.kind === 'shot');
      if (shots.length < 2) return { ok: true, result: '镜头不足 2 个,无需连续性校验' };
      // 基于图边:shot→shot 的接续边才是连续性依据(不再按节点数组顺序推断)
      const edges = (cur?.edges ?? []).filter((e) => {
        const s = byId.get(e.source);
        const t = byId.get(e.target);
        return s?.kind === 'shot' && t?.kind === 'shot';
      });
      if (edges.length === 0) {
        return {
          ok: true,
          result: `存在 ${shots.length} 个镜头但无 shot→shot 接续边 · 建议把镜头连成链后重跑校验`,
        };
      }
      const issues: string[] = [];
      for (const e of edges) {
        const sA = byId.get(e.source);
        const sB = byId.get(e.target);
        const a2 = (sA?.data ?? {}) as { resultPath?: string; tailFramePath?: string };
        const b2 = (sB?.data ?? {}) as { resultPath?: string };
        const name = sB?.label?.slice(0, 12) || e.target;
        if (!a2.resultPath) {
          issues.push(`建议先重跑上游镜头(尾帧未产出),再校验「${name}」接续`);
          continue;
        }
        if (!a2.tailFramePath) {
          issues.push(`上游尾帧未归档(待抽帧),「${name}」首帧参考缺失`);
          continue;
        }
        if (!b2.resultPath) {
          issues.push(`「${name}」未生成,首帧参考已备(上游尾帧)但缺镜头本体`);
          continue;
        }
        issues.push(`尾帧 → 「${name}」首帧:均已产出 ✓(骨架期仅查文件,建议人眼抽检)`);
      }
      return { ok: true, result: issues.length ? issues.join('\n') : '连续性:所有 shot→shot 接续边尾帧/首帧齐备' };
    },
  };

  /** 执行工具 */
  async call(tool: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
    const h = this.handlers[tool];
    if (!h) return { ok: false, result: `未知工具:${tool}` };
    try {
      return await h(args, ctx);
    } catch (e) {
      return { ok: false, result: `工具执行异常:${(e as Error).message}` };
    }
  }

  /**
   * 单条连线的纯画布写入(不落盘)。单条与批量入口共用,保证端口校验、
   * 单值端口替换、shot mode 同步三条语义完全一致。
   */
  private applyConnect(
    cur: CanvasSnapshot,
    rawFrom: string,
    rawTo: string,
    label: string,
  ): { ok: boolean; changed: boolean; result: string } {
    const srcHit = resolveNodeRefOrError(cur.nodes, rawFrom, '源节点');
    if (!srcHit.ok) return { ok: false, changed: false, result: srcHit.error };
    const dstHit = resolveNodeRefOrError(cur.nodes, rawTo, '目标节点');
    if (!dstHit.ok) return { ok: false, changed: false, result: dstHit.error };
    const from = srcHit.node.id;
    const to = dstHit.node.id;
    if (cur.edges.some((e) => e.source === from && e.target === to)) {
      return { ok: true, changed: false, result: '连线已存在' };
    }
    const v = validateEdge(
      cur.nodes,
      cur.edges,
      { source: from, target: to, label },
      {
        resolveAssetMedia: (assetId) => this.assets.get(assetId)?.kind,
        nodePlugins: this.nodePlugins?.listDefinitions({ includeDisabled: true }) ?? [],
      },
    );
    if (!v.ok) {
      const replaced = v.errors.find((e) => e.replaceable)?.replacedEdge;
      if (!replaced) {
        return { ok: false, changed: false, result: `连线被拒绝:${v.errors[0]!.message}` };
      }
      cur.edges = cur.edges.filter(
        (e) => !(e.source === replaced.source && e.target === replaced.target && e.label === replaced.label),
      );
      cur.edges.push({ id: nid('edge'), source: from, target: to, label });
      const dstNode = cur.nodes.find((n) => n.id === to);
      const modeNote = dstNode && applyShotModeSyncOnConnect(dstNode, cur.edges, label)
        ? ` · 已同步 mode=${String((dstNode.data as { mode?: string }).mode)}`
        : '';
      return {
        ok: true,
        changed: true,
        result: `已连线 ${from} → ${to}[${label}] · ⚠️ 单值端口冲突,已自动替换旧边 ${replaced.source} → ${replaced.target}[${replaced.label ?? ''}](旧来源不再生效,下游受影响节点会标记 stale)${modeNote}`,
      };
    }
    cur.edges.push({ id: nid('edge'), source: from, target: to, label });
    const dstNode = cur.nodes.find((n) => n.id === to);
    const modeNote = dstNode && applyShotModeSyncOnConnect(dstNode, cur.edges, label)
      ? ` · 已同步 mode=${String((dstNode.data as { mode?: string }).mode)}`
      : '';
    return { ok: true, changed: true, result: `已连线 ${from} → ${to}[${label}]${modeNote}` };
  }

  /**
   * 规划器给出的分镜表/镜头用固定行距。落到画布前改走与 materialize 相同的整块避让,
   * 避免 autoMaterialize 叠在已有内容上或按行号把 y 拉得很远。
   */
  private placePlannedStoryboard(existing: CanvasNode[], sb: CanvasNode, images: CanvasNode[], shots: CanvasNode[]): void {
    const occ = existing.map((n) => this.occupantOf(n));
    const spot = placeNode(occ, {
      kind: 'storyboard',
      width: sb.width ?? 318,
      data: sb.data,
      x: sb.position?.x,
      y: sb.position?.y,
    });
    sb.position = { x: spot.x, y: spot.y };
    sb.width = sb.width ?? spot.width;
    if (!sb.height) sb.height = spot.height;
    const fresh = [...images, ...shots];
    if (!fresh.length) return;
    const byRow = new Map<number, { shot?: CanvasNode; img?: CanvasNode }>();
    const rowOf = (n: CanvasNode) => {
      const row = storyboardLinkOf(n.data)?.row;
      return typeof row === 'number' ? row : 0;
    };
    for (const n of shots) {
      const row = rowOf(n);
      const slot = byRow.get(row) ?? {};
      slot.shot = n;
      byRow.set(row, slot);
    }
    for (const n of images) {
      const row = rowOf(n);
      const slot = byRow.get(row) ?? {};
      slot.img = n;
      byRow.set(row, slot);
    }
    const rowNos = [...byRow.keys()].sort((a, b) => a - b);
    const sbOcc = this.occupantOf(sb);
    const placed = placeMaterializeRows(
      [...occ, sbOcc],
      sbOcc,
      rowNos.map((rowNo, i) => {
        const slot = byRow.get(rowNo)!;
        const d = (slot.shot?.data ?? slot.img?.data ?? {}) as { width?: number; height?: number };
        return {
          row: i,
          shotKey: slot.shot?.id ?? `missing-${rowNo}`,
          imageKey: slot.img?.id,
          mediaWidth: typeof d.width === 'number' ? d.width : undefined,
          mediaHeight: typeof d.height === 'number' ? d.height : undefined,
        };
      }),
    );
    const at = new Map(placed.map((p) => [p.key, p]));
    for (const n of fresh) {
      const p = at.get(n.id);
      if (!p) continue;
      n.position = { x: p.x, y: p.y };
      n.width = n.width ?? p.width;
      if (!n.height) n.height = p.height;
    }
  }

  /**
   * 整理画布坐标。工具和工具栏共用。只写 position,不改 data / 连线 / 分组。
   */
  tidyCanvas(input: {
    projectId: string;
    canvasId: string;
    scope?: 'all' | 'selected';
    selectedIds?: string[];
    gap?: number;
    selectedNodeId?: string;
  }): { ok: boolean; moved?: number; error?: string; bbox?: { x: number; y: number; w: number; h: number } } {
    const pc = this.store.loadProjectCanvases(input.projectId);
    const cur = pc.canvases.find((c) => c.id === input.canvasId);
    if (!cur) return { ok: false, error: '画布不存在' };
    const scope = input.scope === 'selected' ? 'selected' : 'all';
    let selectedIds = (input.selectedIds ?? []).map((id) => String(id)).filter(Boolean);
    if (scope === 'selected' && selectedIds.length === 0 && input.selectedNodeId) {
      selectedIds = [input.selectedNodeId];
    }
    if (scope === 'selected' && selectedIds.length === 0) {
      return { ok: false, error: 'scope=selected 但没有要整理的节点。请传入 selectedIds,或先在画布上选中节点。' };
    }
    const result = tidyNodes(
      cur.nodes.map((n) => this.occupantOf(n)),
      cur.edges.map((e) => ({ source: e.source, target: e.target })),
      {
        scope,
        selectedIds,
        gap: input.gap,
        groups: (cur.groups ?? []).map((g) => ({ members: g.members })),
      },
    );
    const byId = new Map(result.moves.map((m) => [m.id, m]));
    let moved = 0;
    for (const n of cur.nodes) {
      const m = byId.get(n.id);
      if (!m) continue;
      if (n.position?.x === m.x && n.position?.y === m.y) continue;
      n.position = { x: m.x, y: m.y };
      moved += 1;
    }
    if (moved > 0) {
      cur.updatedAt = new Date().toISOString();
      cur.version = (cur.version ?? 0) + 1;
      const saved = this.store.saveCanvasSnapshot(cur);
      if (saved && saved.ok === false) return { ok: false, error: '整理结果未能写入画布' };
    }
    return { ok: true, moved, bbox: result.bbox };
  }

  /**
   * 把快照节点收成落点模块的占位。
   * asset 的媒体宽高在资产库,不在 data.width —— 不读的话竖图会被估成 16:9,右侧节点会盖上去。
   */
  private occupantOf(n: CanvasNode): Occupant {
    const d = (n.data ?? {}) as Record<string, unknown>;
    let mediaWidth = finiteNum(d.width);
    let mediaHeight = finiteNum(d.height);
    if (n.kind === 'asset' && typeof this.assets?.get === 'function') {
      const asset = this.assets.get(String(d.assetId ?? ''));
      if (asset?.width && asset?.height) {
        mediaWidth = asset.width;
        mediaHeight = asset.height;
      }
    }
    return {
      id: n.id,
      kind: n.kind,
      x: Number(n.position?.x ?? 0),
      y: Number(n.position?.y ?? 0),
      width: n.width,
      height: n.height,
      data: n.data,
      mediaWidth,
      mediaHeight,
    };
  }

  /**
   * 把「新建的节点」挂到画布并落盘,带 stale 重试(与 h3.write_prompt 的写回防护同口径)。
   *
   * 用于带长 await(网络下载 / ffmpeg 抽帧)的工具:进入工具时加载的快照在 await 期间
   * 常被渲染层/队列的新保存顶掉版本,持旧快照整体保存会被 saveCanvasSnapshot 的
   * 版本防护拒绝。改为:落盘前重新加载 → 按**最新**节点避让落点 → 挂载 → 立即保存;被拒则重载重试。
   */
  private appendNodeWithRetry(
    projectId: string,
    canvasId: string,
    node: CanvasNode,
    now: string,
    place?: PlaceRequest,
  ): { ok: boolean } {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fresh = this.store.loadProjectCanvases(projectId).canvases.find((c) => c.id === canvasId);
      if (!fresh) return { ok: false };
      if (place) {
        const spot = placeNode(fresh.nodes.map((n) => this.occupantOf(n)), place);
        node.position = { x: spot.x, y: spot.y };
        node.width = spot.width;
        node.height = spot.height;
      }
      fresh.nodes.push(node);
      fresh.updatedAt = now;
      fresh.version = (fresh.version ?? 0) + 1;
      const saved = this.store.saveCanvasSnapshot(fresh);
      if (!(saved && saved.ok === false)) return { ok: true };
      // 回滚挂载,避免在被拒绝的快照对象上残留重复节点
      fresh.nodes = fresh.nodes.filter((n) => n.id !== node.id);
    }
    return { ok: false };
  }

  /**
   * ffmpeg 本地图片节点(image-crop / image-stitch / image-split)的 engine.submit 执行路径:
   * 同步执行(秒级,不进渲染队列)→ 记一条 succeeded Take → 产物路径/分片回写节点 data →
   * saveCanvasSnapshot 落盘并广播(渲染层据 canvas-snapshot-updated 同步)。
   * 与渲染层 runNode 快路径同口径(输入解析、Take 参数形状、data 字段一致)。
   */
  private async runLocalImageNode(ctx: ToolContext, cur: CanvasSnapshot, node: CanvasNode): Promise<ToolResult> {
    const d = (node.data ?? {}) as Record<string, unknown>;
    const assetPath = (id: string): string | undefined => (id ? this.assets.get(id)?.localPath : undefined);
    /* 🧹 兜底:旧版本渲染层把「生成中/排队中」这类瞬态标签写进过节点(它们不属于快照字段,
       重新加载后渲染层读不出来 → 卡片上永远挂着一个假的「生成中」)。提交前显式清掉。 */
    const staleUi = node as unknown as { badge?: unknown; running?: unknown };
    if (staleUi.badge !== undefined || staleUi.running !== undefined) {
      delete staleUi.badge;
      delete staleUi.running;
      cur.version += 1;
      this.store.saveCanvasSnapshot(cur);
    }
    /** Take 归档 + 产物回写 + 落盘(saveCanvasSnapshot 自带版本防护与写盘广播) */
    const finish = (
      resultPath: string,
      params: Record<string, unknown>,
      extra?: Record<string, unknown>,
      takeExtra?: { elapsedSec?: number; durationSec?: number },
    ): void => {
      const takeId = this.takes?.append(ctx.projectId, {
        shotNodeId: node.id,
        status: 'succeeded',
        resultPath,
        params,
        ...(takeExtra ?? {}),
      }).id;
      node.data = {
        ...(node.data as Record<string, unknown>),
        resultPath,
        ...(extra ?? {}),
        ...(takeId ? { currentTakeId: takeId } : {}),
      } as unknown as CanvasNode['data'];
      cur.updatedAt = new Date().toISOString();
      cur.version += 1;
      this.store.saveCanvasSnapshot(cur);
    };
    try {
      if (node.kind === 'video-upscale') return await this.runVideoUpscale(ctx, cur, node, assetPath);
      if (node.kind === 'video-depth') {
        const srcVideo = resolveSingleVideoInput(cur, node, assetPath);
        if (!srcVideo) {
          return {
            ok: false,
            result: '深度灰度需要视频输入:把 镜头 / 视频增强 / 时间线成片 / 视频配音 / 视频素材(asset) 连到本节点(input-video 端口),或在检查器填输入视频 Asset ID',
            nodeId: node.id,
          };
        }
        const device = d.device === 'cpu' ? 'cpu' : 'mps';
        const res = await videoDepth({ inputPath: srcVideo, nodeId: node.id, device });
        if (!res.ok || !res.path) {
          const cancelled = (res.error ?? '').includes('已取消');
          return { ok: false, result: cancelled ? '深度估计已取消' : `深度估计失败:${res.error ?? '未知错误'}`, nodeId: node.id };
        }
        finish(
          res.path,
          { kind: 'video-depth', inputPath: srcVideo, device, elapsedSec: res.elapsedSec, durationSec: res.durationSec },
          { elapsedSec: res.elapsedSec, durationSec: res.durationSec, width: res.width, height: res.height, device },
          { elapsedSec: res.elapsedSec, durationSec: res.durationSec },
        );
        return {
          ok: true,
          result: `已生成深度灰度视频:${res.path}(近亮远暗的相对深度,${res.width ?? '?'}×${res.height ?? '?'},耗时 ${res.elapsedSec ?? '?'}s)。产物仍是视频,可接镜头参考、取帧、增强、配音或再估一次深度`,
          nodeId: node.id,
        };
      }
      if (node.kind === 'image-crop') {
        const srcPath = resolveSingleImageInput(cur, node, assetPath);
        if (!srcPath) return { ok: false, result: '图片裁切需要输入图:把图片节点/asset 连到本节点(input 端口),或在检查器填输入图 Asset ID' };
        const aspect = String(d.aspect ?? '9:16');
        const focus = String(d.focus ?? 'center') as 'center' | 'top' | 'bottom' | 'left' | 'right';
        const res = await cropImage(srcPath, aspect, focus);
        if (!res.ok || !res.path) return { ok: false, result: `裁切失败:${res.error ?? '未知错误'}` };
        finish(res.path, { kind: 'crop', aspect, focus, inputPath: srcPath });
        return { ok: true, result: `已裁切至 ${aspect}:${basenameOf(res.path)}`, nodeId: node.id };
      }
      if (node.kind === 'frame-grab') {
        // 视频裁切取帧:输入**视频**(镜头成片 / 视频增强产物 / 视频素材),产出 PNG 并导入资产库
        const srcVideo = resolveSingleVideoInput(cur, node, assetPath);
        if (!srcVideo) {
          return {
            ok: false,
            result: '视频裁切取帧需要视频输入:把 镜头 / 视频增强 / 视频素材(asset) 连到本节点(input-video 端口),或在检查器填输入视频 Asset ID',
          };
        }
        const mode = String(d.mode ?? 'first') as 'first' | 'last' | 'at';
        const rawSec = Number(d.seconds);
        if (mode === 'at' && (!Number.isFinite(rawSec) || rawSec < 0)) {
          return { ok: false, result: '指定时间点取帧需要一个非负秒数(如 3.5)' };
        }
        const res = await extractFrame(srcVideo, mode, mode === 'at' ? rawSec : undefined);
        if (!res.ok || !res.path) return { ok: false, result: `取帧失败:${res.error ?? '未知错误'}` };
        // 产物 PNG → 导入资产库(source='product',归本项目);失败不阻断产物可用性
        let resultAssetId: string | undefined;
        try {
          const imported = await this.assets.importFromPaths([res.path], { projectId: ctx.projectId });
          if (imported.assets.length > 0) resultAssetId = imported.assets[0]!.id;
        } catch {
          /* 入资产库失败不影响节点产物 */
        }
        finish(
          res.path,
          { kind: 'frame-grab', mode, seconds: mode === 'at' ? rawSec : undefined, inputPath: srcVideo },
          resultAssetId ? { resultAssetId } : undefined,
        );
        const atLabel = mode === 'last' ? '尾帧' : mode === 'at' ? `第 ${rawSec}s 帧` : '首帧';
        return {
          ok: true,
          result: `已裁切「${basenameOf(srcVideo)}」的${atLabel} → 图片资源 ${basenameOf(res.path)}${resultAssetId ? `(资产 ${resultAssetId})` : '(未入资产库)'};产物是**图片**,可连给 图片编辑 / 图片增强 的 input 端口`,
          nodeId: node.id,
        };
      }
      if (node.kind === 'image-stitch') {
        const paths = resolveStitchInputs(cur, node, assetPath);
        if (paths.length < 2) return { ok: false, result: `图片拼接需要 ≥2 张有产物的拼接件(已解析 ${paths.length} 张):把多个图片节点/asset 连到本节点(piece 端口)` };
        const mode = String(d.mode ?? 'column') as 'row' | 'column' | 'grid';
        const gridCols = Number(d.gridCols ?? 3);
        const gap = Number(d.gap ?? 0);
        const bg = String(d.bg ?? 'white');
        const res = await stitchImages(paths, { mode, gridCols, gap, bg });
        if (!res.ok || !res.path) return { ok: false, result: `拼接失败:${res.error ?? '未知错误'}` };
        finish(res.path, { kind: 'stitch', mode, gridCols, gap, bg, inputs: paths });
        return { ok: true, result: `已拼接 ${paths.length} 张图:${basenameOf(res.path)}`, nodeId: node.id };
      }
      // image-split
      const srcPath = resolveSingleImageInput(cur, node, assetPath);
      if (!srcPath) return { ok: false, result: '图片拆分需要输入图:把图片节点/asset 连到本节点(input 端口),或在检查器填输入图 Asset ID' };
      const mode = String(d.mode ?? 'grid') as 'rows' | 'cols' | 'grid';
      const count = Number(d.count ?? 3);
      const gridCols = Number(d.gridCols ?? 3);
      const gridRows = Number(d.gridRows ?? 3);
      const res = await splitImage(srcPath, { mode, count, gridCols, gridRows });
      if (!res.ok || !res.paths || res.paths.length === 0) return { ok: false, result: `拆分失败:${res.error ?? '未知错误'}` };
      // resultPath = 第 1 片(下游不选片时的默认);pieces = 全部切片(piece-N 端口按序号取)
      const first = res.paths[0]!; // 上面已保证 paths.length > 0
      finish(first, { kind: 'split', mode, count, gridCols, gridRows, inputPath: srcPath, pieces: res.paths }, { pieces: res.paths });
      return { ok: true, result: `已拆分 ${res.paths.length} 片:${basenameOf(first)} 等`, nodeId: node.id };
    } catch (e) {
      return { ok: false, result: `本地图像处理异常:${(e as Error).message}`, nodeId: node.id };
    }
  }

  /**
   * video-upscale 节点执行路径:去块 → Real-ESRGAN 超分 → GFPGAN/CodeFormer 合修脸。
   *
   * ⚠️ 与另外三个本地节点不同,这是**分钟级长任务**(每帧 1.2-1.5s,20s 片约 10-12 分钟),
   * 工具调用会同步阻塞到出片;失败信息带工具链缺失指引(不让用户白等)。
   * 与渲染层 runNode 同口径:同样调 video-post.ts 的 videoUpscale(单一实现,无分叉)。
   */
  private async runVideoUpscale(
    ctx: ToolContext,
    cur: CanvasSnapshot,
    node: CanvasNode,
    assetPath: (assetId: string) => string | undefined,
  ): Promise<ToolResult> {
    const d = (node.data ?? {}) as Record<string, unknown>;
    const srcPath = resolveSingleVideoInput(cur, node, assetPath);
    if (!srcPath) {
      return {
        ok: false,
        result: `视频增强需要输入视频:把镜头(shot)成片或视频 asset 连到「${node.label || node.id}」的 input 端口,或在检查器填输入视频 Asset ID`,
      };
    }
    const req = {
      inputPath: srcPath,
      scale: Number(d.scale ?? 2),
      superRes: (d.superRes as 'realesrgan' | 'seedvr2' | 'none' | undefined) ?? 'realesrgan',
      seedvrModel: typeof d.seedvrModel === 'string' ? d.seedvrModel : undefined,
      srModel: d.srModel as never,
      faceModel: d.faceModel as never,
      faceWeight: d.faceWeight === undefined ? undefined : Number(d.faceWeight),
      fidelityWeight: d.fidelityWeight === undefined ? undefined : Number(d.fidelityWeight),
      deblock: d.deblock === true,
      deblockCrf: d.deblockCrf === undefined ? undefined : Number(d.deblockCrf),
      crf: d.crf === undefined ? undefined : Number(d.crf),
      device: (d.device as 'mps' | 'cpu' | undefined) ?? 'mps',
    };
    const n = normalizeVideoPost(req);
    const tooling = probeVideoPostTooling();
    const toolErr = checkToolingFor(n, tooling);
    if (toolErr) return { ok: false, result: `工具链未就绪:${toolErr}(见 POST_PROCESSING.md)` };
    const meta = probeVideo(srcPath);
    const eta = estimateVideoPostSeconds(meta.durationSec ?? 0, meta.fps ?? 24, n);
    const res = await videoUpscale(req);
    if (!res.ok || !res.path) return { ok: false, result: `视频增强失败:${res.error ?? '未知错误'}`, nodeId: node.id };
    const applied = res.stages ?? planVideoPostStages(n);
    const takeId = this.takes?.append(ctx.projectId, {
      shotNodeId: node.id,
      status: 'succeeded',
      resultPath: res.path,
      params: { kind: 'video-upscale', ...req, inputPath: srcPath, stages: applied },
      durationSec: res.durationSec,
      elapsedSec: res.elapsedSec,
    }).id;
    node.data = {
      ...(node.data as Record<string, unknown>),
      resultPath: res.path,
      appliedStages: applied,
      durationSec: res.durationSec,
      width: res.width,
      height: res.height,
      ...(takeId ? { currentTakeId: takeId } : {}),
    } as unknown as CanvasNode['data'];
    cur.updatedAt = new Date().toISOString();
    cur.version += 1;
    this.store.saveCanvasSnapshot(cur);
    const etaNote = eta > 0 ? `(预估 ${Math.round(eta / 60)} 分钟,实际 ${res.elapsedSec ?? '?'}s)` : '';
    return {
      ok: true,
      result:
        `视频增强完成${etaNote}:${basenameOf(res.path)}\n` +
        `执行阶段:${applied.join(' → ')}\n` +
        (res.width && res.height ? `输出 ${res.width}×${res.height} · ${res.durationSec ?? '?'}s` : ''),
      nodeId: node.id,
    };
  }

  /**
   * tts-gen / video-dub 节点执行路径(CosyVoice3 `mlxgen tts` / `mlxgen dub`)。
   *
   * 本地 CPU 长任务,不进 RenderQueue;与渲染层 runNode 同口径(同一份 tts.ts 实现)。
   * 失败信息带「缺什么、怎么补」的指引(ref-voice 缺失 / 未 prepare / dry-run),
   * 绝不在没产物时伪造 resultPath。
   */
  private async runTtsNode(ctx: ToolContext, cur: CanvasSnapshot, node: CanvasNode): Promise<ToolResult> {
    const d = (node.data ?? {}) as Record<string, unknown>;
    const kind = node.kind === 'video-dub' ? 'video-dub' : 'tts-gen';
    const assetPath = (id: string): string | undefined => (id ? this.assets.get(id)?.localPath : undefined);
    const text = String(d.text ?? '').trim();
    if (!text) {
      return {
        ok: false,
        result: `「${node.label || node.id}」的旁白文本为空:请先 canvas.update_node 写 data.text(旁白正文写 text,不是 prompt)`,
        nodeId: node.id,
      };
    }
    const voiceMode = normalizeVoiceMode(d.voiceMode);
    const designMode = voiceMode === 'design';
    const voiceDescription = String(d.voiceDescription ?? '').trim();
    const voiceProfile = String(d.voiceProfile ?? '').trim();
    if (designMode && !voiceDescription && !voiceProfile) {
      return {
        ok: false,
        result:
          `「${node.label || node.id}」是「文字设计音色」模式,但还没有音色描述:请 canvas.update_node 写 data.voiceDescription` +
          `(如「一位三十多岁的女性,声音温暖沉稳,语速偏慢」),或 data.voiceProfile 选一个内置类型` +
          `(narrator-male / narrator-female / documentary / news-anchor / warm-female / energetic-young)。` +
          `该模式不需要 ref-voice。`,
        nodeId: node.id,
      };
    }
    let refVoicePath = designMode ? undefined : resolveRefVoicePath(cur, node, assetPath);
    /** 是否因为「用户没给音色」而回落到官方示例音色(结果/参数里注明,不冒充用户音色) */
    let usedSampleVoice = false;
    if (!designMode && !refVoicePath) {
      // 未指定音色 → 官方示例音色(引擎包自带的真实参考音,3.5s)。
      // 这仍然是一次真实合成;示例音色不可用才拒绝,并给出可执行指引。
      const sample = ensureSampleVoice();
      if (!sample.ok || !sample.path) {
        return {
          ok: false,
          result:
            `「${node.label || node.id}」没有可用的参考音色,官方示例音色也不可用:${sample.error ?? '未知错误'}。` +
            `请先让用户导入一段 3–30 秒干净人声并连到 ref-voice,或完成 mlxgen prepare --model cosyvoice3。`,
          nodeId: node.id,
        };
      }
      refVoicePath = sample.path;
      usedSampleVoice = true;
      // 顺手登记成项目资源并绑定,让检查器/后续重跑看到同一个音色(而不是每次再复制)
      try {
        const imported = await this.assets.importFromPaths([sample.path], { projectId: ctx.projectId });
        const first = imported.assets[0];
        if (first) node.data = { ...(node.data as Record<string, unknown>), refVoiceAssetId: first.id } as CanvasNode['data'];
      } catch {
        /* 登记失败不影响本次合成(路径已可用) */
      }
    }
    let inputVideoPath: string | undefined;
    if (kind === 'video-dub') {
      inputVideoPath = resolveSingleVideoInput(cur, node, assetPath);
      if (!inputVideoPath) {
        return {
          ok: false,
          result:
            `「${node.label || node.id}」缺少输入视频:把镜头(shot)成片 / 视频增强 / 时间线成片 / 视频 asset 连到 input-video 端口` +
            `(或在检查器填输入视频 Asset ID)。`,
          nodeId: node.id,
        };
      }
    }
    const res = await synthesizeSpeech({
      nodeId: node.id,
      kind,
      text,
      voiceMode,
      voiceDescription: designMode ? voiceDescription : undefined,
      voiceProfile: designMode ? voiceProfile : undefined,
      language: designMode ? String(d.language ?? 'auto') : undefined,
      temperature:
        designMode && d.temperature != null && Number.isFinite(Number(d.temperature))
          ? Number(d.temperature)
          : undefined,
      refVoicePath,
      inputVideoPath,
      refText: typeof d.refText === 'string' ? d.refText : undefined,
      instruct: typeof d.instruct === 'string' ? d.instruct : undefined,
      speed: d.speed === undefined ? undefined : Number(d.speed),
      seed: d.seed === undefined ? undefined : Number(d.seed),
      mixMode: d.mixMode === 'mix' ? 'mix' : 'replace',
      origVolume: d.origVolume === undefined ? undefined : Number(d.origVolume),
      ttsVolume: d.ttsVolume === undefined ? undefined : Number(d.ttsVolume),
      keepWav: d.keepWav === true,
    });
    if (!res.ok || !res.path) {
      const prefix = res.dryRun ? 'dry-run 未真实合成' : kind === 'video-dub' ? '视频配音失败' : '文生语音失败';
      return { ok: false, result: `${prefix}:${res.error ?? '未知错误'}`, nodeId: node.id };
    }
    const takeId = this.takes?.append(ctx.projectId, {
      shotNodeId: node.id,
      status: 'succeeded',
      resultPath: res.path,
      params: {
        kind,
        text,
        voiceMode,
        voiceDescription: designMode ? voiceDescription : undefined,
        voiceProfile: designMode ? voiceProfile : undefined,
        language: designMode ? String(d.language ?? 'auto') : undefined,
        temperature: designMode ? d.temperature : undefined,
        refVoicePath,
        inputVideoPath,
        refText: d.refText,
        instruct: d.instruct,
        speed: d.speed,
        seed: d.seed,
        mixMode: d.mixMode,
        origVolume: d.origVolume,
        ttsVolume: d.ttsVolume,
        keepWav: d.keepWav,
        sampleVoice: usedSampleVoice,
      },
      durationSec: res.durationSec,
      elapsedSec: res.elapsedSec,
    }).id;
    node.data = {
      ...(node.data as Record<string, unknown>),
      resultPath: res.path,
      narrationPath: res.narrationPath,
      durationSec: res.durationSec,
      ...(takeId ? { currentTakeId: takeId } : {}),
    } as unknown as CanvasNode['data'];
    cur.updatedAt = new Date().toISOString();
    cur.version += 1;
    this.store.saveCanvasSnapshot(cur);
    const chars = text.replace(/\s/g, '').length;
    return {
      ok: true,
      result:
        `${kind === 'video-dub' ? '视频配音' : '文生语音'}完成:${basenameOf(res.path)}\n` +
        `${chars} 字 · ${designMode ? 'Qwen3-TTS 文字设计音色' : `模式 ${res.mode ?? 'cross_lingual'}${usedSampleVoice ? ' · 官方示例音色' : ''}`} · 耗时 ${res.elapsedSec ?? '?'}s` +
        ` · 音频约 ${res.durationSec ?? estimateAudioSeconds(text)}s` +
        (res.narrationPath ? `\n旁白 wav:${basenameOf(res.narrationPath)}` : ''),
      nodeId: node.id,
    };
  }

}