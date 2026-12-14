/**
 * ImageGenInspector — 图片生成节点检查器(对齐设计稿 ①/②/③/⑧/⑨)
 * 提示词 + 负向提示词 + 模型下拉 + 画幅预设 + 采样滑块 + seed chips + 生成行动 + 产物预览
 * + ref-image 入边展示(与 image-edit 同卡 · × 删边)
 */
import React, { useState } from 'react';
import type { RenderJob } from '@bigbotart/shared';
import type { CanvasNode } from '../types';
import { ImagePreview } from './ImagePreview';
import { ImageTakeSection } from './ImageTakeSection';
import { useTakeResult } from './useTakeResult';
import { KVSection } from './fields';
import { ModelCombo, matchModel, useImageModelReady } from './ModelCombo';
import { capabilityOf, resolveImageModel, defaultGenerateSteps, isH3ImageModel, snapH3ImageSize } from '@bigbotart/shared';
import { useToolModels } from '../tool-models-store';
import { GenStatePanel } from './GenState';
import { AspectPresets, SeedEditor, StepsGuidanceField, ActionBar, RefImagesCard, resolveRefImages, H3_IMAGE_EXTRA_RESOLUTIONS } from './image-ui';
import { previewUrlOf } from '../media';
import { SaveToLibraryButton } from './SaveToLibraryButton';
import { PromptTranslationDialog } from './PromptTranslationDialog';
import { H3ImageLoraField, type H3ImageLoraValue } from './H3ImageLoraField';

export interface ImageGenInspectorProps {
  node: CanvasNode;
  setData: (patch: Record<string, unknown>) => void;
  jobs: RenderJob[];
  projectId: string | null;
  runNode: (nodeId: string) => void;
  toastMsg: (m: string) => void;
  onSelectTake?: (t: { id: string; attempt: number; status: string; resultPath?: string }) => void;
  /** 入库后刷新画布侧资产清单 */
  onSaved?: () => void;
  /** 画布节点(解析 ref-image 上游缩略图) */
  nodes?: CanvasNode[];
  assetCache?: Record<string, string>;
  /** 断开一条 ref-image 入边(× 删除) */
  onRemoveEdge?: (sourceId: string, targetId: string) => void;
}

export function ImageGenInspector(p: ImageGenInspectorProps) {
  const {
    node,
    setData,
    jobs,
    projectId,
    runNode,
    toastMsg,
    onSelectTake,
    onSaved,
    nodes = [],
    assetCache = {},
    onRemoveEdge,
  } = p;
  const d = (node.data ?? {}) as Record<string, unknown>;
  // 未显式选模型时显示缺省解析结果(设置页工具模型 > 内置默认;2026-09-29 v1)
  // ⚠️ 必须用订阅式 useToolModels(2026-10-14):getToolModelsSync 冷启动时缓存未加载,
  //    会显示内置默认 z-image 而非设置页配置的模型(实际提交是对的,显示在说谎)。
  const toolModels = useToolModels();
  // 有 ref-image 入边时缺省走参考编辑(image.instruction → 2.1),不是 Klein multi-reference
  const refImageFrom = Array.isArray(d.refImageFrom)
    ? (d.refImageFrom as Array<{ nodeId?: string }>)
    : undefined;
  const refImages = resolveRefImages({ refImageFrom, nodes, assetCache });
  const hasRefImages = refImages.length > 0;
  const model =
    String(d.model ?? '').trim() ||
    (resolveImageModel(toolModels, capabilityOf('image-gen', undefined, hasRefImages)) ?? '');
  const prompt = String(d.prompt ?? '');
  const negative = String(d.negativePrompt ?? '');
  const w = Number(d.width ?? 1024);
  const h = Number(d.height ?? 1024);
  // 缺省步数按解析出的模型走(2026-10-14):Turbo=8 / Qwen-2.1=40 / 其它=24,
  // 与 provider 同一份表(defaultGenerateSteps);节点创建不再写死 steps:24
  const steps = Number(d.steps ?? defaultGenerateSteps(model));
  const guidance = Number(d.guidance ?? 1.0);
  const seeds = Array.isArray(d.seeds) ? (d.seeds as number[]) : [];
  // 产物路径:节点 data 优先,缺失时回退 Take 历史里最新成功产物(2026-09-29 事故修复)
  const resultPath = useTakeResult(node.id, projectId, d.resultPath, jobs) ?? '';
  const hasTake = !!d.currentTakeId || !!resultPath;

  const running = jobs.some((j) => j.nodeId === node.id && j.status === 'running');
  const h3Image = isH3ImageModel(model);
  const h3ImageLora = (d.lora ?? {}) as H3ImageLoraValue;
  const modelReady = useImageModelReady(model);
  const [translationOpen, setTranslationOpen] = useState(false);
  const promptZh = String(d.promptZh ?? '');
  const promptTranslationSource = String(d.promptTranslationSource ?? '');
  const promptChangedAfterTranslation = !!promptZh.trim() && promptTranslationSource !== prompt;

  const onDownloadModel = () => {
    if (h3Image) { toastMsg('MiniMax H3 Image 请先到「设置 → 引擎」配置图像模型与文本编码器目录'); return; }
    const repo = matchModel(model)?.repoId;
    if (!repo) { toastMsg(`当前为自定义模型 ${model},请到设置页下载`); return; }
    void window.bigbotart.mlxgenDownload(repo).then((r) => toastMsg(r.ok ? `已开始下载 ${repo} · 完成后点重新生成` : `下载启动失败:${r.error ?? ''}`));
  };

  const removeRefEdge = (sourceId: string) => {
    if (!onRemoveEdge) return;
    onRemoveEdge(sourceId, node.id);
    toastMsg('已断开参考图连线');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <GenStatePanel
        node={node}
        jobs={jobs}
        takesCount={hasTake ? 1 : 0}
        runNode={runNode}
        toastMsg={toastMsg}
        modelDownloaded={modelReady}
        onDownloadModel={onDownloadModel}
      />

      {resultPath ? (
        <div className="kv">
          <div className="f-sec-h"><span className="lbl">产物预览</span><span className="mut" style={{ fontSize: 10.5 }}>{hasTake ? 'Take · 可点下方历史切换' : ''}</span></div>
          <ImagePreview src={previewUrlOf(resultPath)} label="" />
          <div className="row g6">
            <SaveToLibraryButton
              projectId={projectId}
              items={[{ nodeId: node.id, path: resultPath, name: node.title, caption: prompt }]}
              toastMsg={toastMsg}
              onSaved={onSaved}
            />
          </div>
        </div>
      ) : null}

      {/* 有 ref-image 入边就展示(含单张);× 走 onRemoveEdge 真删边 */}
      {hasRefImages ? (
        <RefImagesCard
          items={refImages}
          caption="连入的参考图 · 提交时按顺序注入"
          onRemove={onRemoveEdge ? removeRefEdge : undefined}
        />
      ) : null}

      <div style={running ? { opacity: 0.55, pointerEvents: 'none' } : undefined}>
        <div className="f-sec">
          <div className="f-sec-h" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="lbl">提示词</span>
            <button
              type="button"
              className="btn btn-s btn-sm"
              style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() => setTranslationOpen(true)}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
                <path d="M4 5h9M8.5 3v2M6 5c.7 4.4 3.2 7.5 7 9M11 5c-.8 3.5-3 6.2-6 7.5" />
                <path d="m12.5 20 3.5-9 3.5 9M14 17h4M19 20h2" />
              </svg>
              中英翻译
            </button>
          </div>
          <textarea
            className="f-ta"
            rows={4}
            placeholder="晨雾弥漫的针叶林,远处湖面反射柔光,电影感广角"
            value={prompt}
            onChange={(e) => setData({ prompt: e.target.value })}
          />
        </div>
        {!h3Image ? (
          <div className="f-sec">
            <div className="f-sec-h"><span className="lbl">负向提示词</span><span className="mut" style={{ fontSize: 10.5 }}>→ <code>--negative-prompt</code> · 蒸馏模型不支持会报错</span></div>
            <textarea
              className="f-ta short mono"
              rows={2}
              placeholder="低饱和,模糊,变形,水印"
              value={negative}
              onChange={(e) => setData({ negativePrompt: e.target.value })}
            />
          </div>
        ) : (
          <div className="f-hint">H3 Image 使用完整正向描述 · 固定 6 步 · 不支持负向提示词、guidance 或自定义步数</div>
        )}
      </div>

      <div className="f-sec">
        <div className="f-sec-h"><span className="lbl">模型</span><span className="mut" style={{ fontSize: 10.5 }}>来自 capabilities().models</span></div>
        <ModelCombo
          value={model}
          onChange={(v) => setData(isH3ImageModel(v) ? { model: v, ...snapH3ImageSize(w, h) } : { model: v })}
          disabled={running}
        />
        {hasRefImages ? (
          <div className="f-hint" style={{ marginTop: 6 }}>
            {h3Image
              ? '已连参考图 · 按顺序作为 <Picture 1>、<Picture 2>… 注入(合计最多 16 张)'
              : '已连参考图 · 缺省走 Qwen-Image-2.1 参考编辑(指令驱动);要「首图定构图」的多参考生成请显式选 Flux.2 Klein'}
          </div>
        ) : null}
      </div>

      {h3Image ? (
        <H3ImageLoraField
          value={h3ImageLora}
          disabled={running}
          onChange={(lora) => setData({ lora })}
        />
      ) : null}

      <AspectPresets
        width={w}
        height={h}
        disabled={running}
        extraResolutions={h3Image ? H3_IMAGE_EXTRA_RESOLUTIONS : undefined}
        onChange={(patch) => setData(h3Image ? snapH3ImageSize(patch.width, patch.height) : { ...patch })}
      />
      {h3Image ? <div className="f-hint">H3 宽高须为 32 倍数(32–4096),选择与手填后会在节点中直接显示合法尺寸</div> : null}

      {!h3Image ? (
        <>
          <StepsGuidanceField
            steps={steps}
            guidance={guidance}
            disabled={running}
            onChange={(patch) => setData({ ...patch })}
          />
          <SeedEditor
            seeds={seeds}
            disabled={running}
            onChange={(v) => setData({ seeds: v })}
          />
        </>
      ) : (
        <div className="f-sec">
          <div className="f-sec-h"><span className="lbl">随机种子</span><span className="mut" style={{ fontSize: 10.5 }}>单 seed · 固定 6 步</span></div>
          <input
            key={`${node.id}-h3-image-seed`}
            className="f-in full mono"
            type="number"
            step={1}
            defaultValue={seeds[0] ?? 42}
            disabled={running}
            onBlur={(e) => {
              const n = Number(e.currentTarget.value);
              setData({ seeds: Number.isInteger(n) ? [n] : [] });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          />
        </div>
      )}

      <KVSection
        rows={[
          ['引擎', h3Image ? 'h3.c · MiniMax-H3-Image' : 'mlxgen'],
          ['产物', h3Image ? `1 × PNG · ${w}×${h}` : `${Math.max(1, seeds.length)} × PNG · ${w}×${h}`],
          ['预计', h3Image ? '固定 6 步 · 默认 SSD 流式读权重' : `≈ ${Math.round(8 + seeds.length * 30)} 秒 · 显存 ≈ 12 GB`],
        ]}
      />

      <ImageTakeSection
        node={node}
        projectId={projectId}
        jobs={jobs}
        onSelectTake={onSelectTake}
        toastMsg={toastMsg}
      />

      {/* 运行行动条放最底部,与检查器面板的「仅重跑该节点」按钮相邻(「保存预设」未实现已下线) */}
      <ActionBar
        primary={() => runNode(node.id)}
        primaryLabel={hasTake ? '重新生成' : '生成'}
        primaryIcon={hasTake ? 'regen' : 'gen'}
        disabled={running}
      />

      {translationOpen ? (
        <PromptTranslationDialog
          key={node.id}
          nodeTitle={node.title}
          projectId={projectId}
          initialEnglish={prompt}
          initialChinese={promptZh}
          initialEnglishDirty={promptChangedAfterTranslation}
          onClose={() => setTranslationOpen(false)}
          onSave={({ english, chinese }) => {
            setData({ prompt: english, promptZh: chinese, promptTranslationSource: english });
            setTranslationOpen(false);
            toastMsg('提示词与中文翻译已保存');
          }}
        />
      ) : null}
    </div>
  );
}