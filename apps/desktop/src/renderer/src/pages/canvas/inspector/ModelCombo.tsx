/**
 * ModelCombo — 模型下拉(检查器)
 * - 数据源:内置已知模型清单(与 capabilities().models 同口径)+ 自定义 repoId
 * - 每项右侧徽章实时反映下载状态:已下载 ✓ / 待下载 ⤓ / 下载中 %(mlxgenModels / mlxgenDownload / mlxgenDownloadStatus)
 * - 点击「待下载」徽章直接发起下载;完成后自动选中
 */
import React, { useEffect, useRef, useState } from 'react';
import { isH3ImageModel } from '@bigbotart/shared';

export interface ModelItem {
  id: string;
  name: string;
  repoId: string;
  /** 兼容旧节点存的值(短别名等),匹配时按已登记显示 */
  alias?: string;
  desc: string;
  ico: string;
  /** 本地转换/组装包:不就绪时显示「手动构建」,不发起下载 */
  manualOnly?: boolean;
  /** 缺省 mlxgen;h3image 走独立目录探测,绝不进 mlxgen 下载通道。 */
  engine?: 'mlxgen' | 'h3image';
  /** 本地未就绪时的行动标签(如「设置目录」)。 */
  localLabel?: string;
}

/** 与 packages/providers capabilities().models 同口径的已知图片模型(大小 = HF 官方清单实测 2026-09) */
export const IMAGE_MODELS: ModelItem[] = [
  { id: 'minimax-h3-image', name: 'MiniMax H3 Image', repoId: 'MiniMax/MiniMax-H3-Image', alias: 'minimax-h3-image', desc: '文生图 / 多参考编辑 · 固定 6 步 · ~64 GB', ico: 'H3-I', engine: 'h3image', manualOnly: true, localLabel: '设置目录' },
  { id: 'z-image-turbo', name: 'Z-Image-Turbo', repoId: 'AbstractFramework/z-image-turbo-8bit', desc: '文生图 · ~11 GB', ico: 'Z-T' },
  // 2.1 统一 bf16 全量:文生图 + 参考编辑(1-10 张 / 原生 RGBA)三能力全有。
  // 原 8bit 社区导出无 vision tower、做不了编辑,已移除(2026-09-28)
  { id: 'qwen-image-2.1', name: 'Qwen-Image-2.1', repoId: 'Qwen/Qwen-Image-2.1', alias: 'qwen-image-2.1', desc: '文生图 / 参考编辑 · 7.1B · ~33 GB', ico: 'Q-2' },
  // Turbo(2026-10 接入):2.1 的 8 步蒸馏版,全量带 vision tower(参考编辑可做);
  // 采样表内置 checkpoint(sample_sigmas),步数锁定 8,--steps 被引擎忽略
  { id: 'qwen-image-2.1-turbo', name: 'Qwen-Image-2.1 Turbo', repoId: 'Qwen/Qwen-Image-2.1-Turbo', alias: 'qwen-image-2.1-turbo', desc: '文生图 / 参考编辑 · 8步蒸馏 · 快', ico: 'Q-T' },
  // Heretic 本地组装包:复用 Turbo 的 8 步采样表;新版转换保留 vision tower,
  // 支持文生图/latent 图生图/qwen21.edit 参考编辑。原始社区包需按引擎文档转换组装。
  { id: 'qwen-image-2.1-turbo-heretic', name: 'Qwen-Image-2.1-Turbo-Heretic', repoId: 'Qwen-Image-2.1-Turbo-Heretic', alias: 'qwen-image-2.1-turbo-heretic', desc: '文生图 / 图生图 / 参考编辑 · 8步 · 本地包', ico: 'Q-H', manualOnly: true },
  // Uncensored 本地包(2026-10 接入):纯文生图/图生图(text_encoder 无 vision tower,
  // 做不了参考编辑);无应用内下载通道,由 mlx-gen 构建脚本产出,就绪徽章按本地目录探测
  { id: 'qwen-image-2.1-uncensored', name: 'Qwen-Image-2.1 Uncensored', repoId: 'Qwen-Image-2.1-Uncensored-MLX', alias: 'qwen-image-2.1-uncensored', desc: '文生图 / 图生图 · 8bit · ~22 GB · 本地包', ico: 'Q-U', manualOnly: true },
  { id: 'qwen-image-edit', name: 'Qwen Image Edit', repoId: 'mlx-community/Qwen-Image-Edit-8bit', alias: 'qwen-image-edit', desc: '指令编辑 / mask · 8bit ~37.5 GB', ico: 'Q-E' },
  { id: 'flux2-klein-9b', name: 'Flux.2 Klein 9B', repoId: 'AbstractFramework/flux.2-klein-9b-8bit', desc: '多参考编辑 / outpaint · ~18 GB', ico: 'F-K' },
  { id: 'seedvr2-3b', name: 'SeedVR2 3B', repoId: 'AbstractFramework/seedvr2-3b-8bit', desc: '超分修复 · ~4.7 GB', ico: 'S-V' },
];

export function matchModel(value: string): ModelItem | undefined {
  const raw = String(value ?? '').trim();
  const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? raw;
  return IMAGE_MODELS.find(
    (m) => m.repoId === raw || m.alias === raw || m.id === raw || m.repoId.split('/').pop() === base,
  );
}

/** 节点检查器统一的模型就绪探测:H3 看独立 Provider,其它模型仍查 mlxgen 清单。 */
export function useImageModelReady(model: string): boolean {
  const [ready, setReady] = useState(true);
  useEffect(() => {
    let alive = true;
    if (isH3ImageModel(model)) {
      void window.bigbotart.h3ImageStatus().then((st) => {
        if (alive) setReady(st.ready);
      }).catch(() => {});
      return () => { alive = false; };
    }
    const repo = matchModel(model)?.repoId;
    if (!repo) {
      setReady(true);
      return () => { alive = false; };
    }
    void window.bigbotart.mlxgenModels().then((list) => {
      if (alive) setReady(!!list.find((m) => m.repoId === repo)?.downloaded);
    }).catch(() => {});
    return () => { alive = false; };
  }, [model]);
  return ready;
}

export function ModelCombo({
  value,
  onChange,
  disabled,
  filter,
}: {
  value: string;
  onChange: (repoId: string) => void;
  disabled?: boolean;
  /** 🆕 可选:按能力过滤可选项(如设置页「工具模型」各行只列支持该能力的模型);
   *  当前已选值即使不满足 filter 也会正常显示(存量/自定义不隐藏) */
  filter?: (m: ModelItem) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [dls, setDls] = useState<Record<string, { pct?: number; error?: string }>>({});
  const [custom, setCustom] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);

  const refresh = () => {
    void Promise.all([window.bigbotart.mlxgenModels(), window.bigbotart.h3ImageStatus()]).then(([list, h3]) => {
      setReady({
        ...Object.fromEntries(list.map((m) => [m.repoId, m.downloaded])),
        'MiniMax/MiniMax-H3-Image': h3.ready,
      });
    }).catch(() => {});
  };
  useEffect(() => {
    refresh();
  }, [open]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const startDl = (repoId: string) => {
    void window.bigbotart.mlxgenDownload(repoId).then((res) => {
      const jobId = res.jobId;
      if (!res.ok || !jobId) {
        setDls((d) => ({ ...d, [repoId]: { error: res.error ?? '下载失败' } }));
        return;
      }
      const t = window.setInterval(() => {
        void window.bigbotart.mlxgenDownloadStatus(jobId).then((st) => {
          if (st.status === 'running') {
            setDls((d) => ({ ...d, [repoId]: { pct: st.pct ?? 0 } }));
            return;
          }
          window.clearInterval(t);
          setDls((d) => ({ ...d, [repoId]: st.status === 'done' ? { pct: 100 } : { error: st.error ?? '下载失败' } }));
          refresh();
          if (st.status === 'done') onChange(repoId);
        }).catch(() => {});
      }, 700);
    }).catch(() => setDls((d) => ({ ...d, [repoId]: { error: '下载启动失败' } })));
  };

  const cur = matchModel(value);
  const curDl = cur ? dls[cur.repoId] : undefined;
  const label = cur?.name ?? (value ? value : '选择模型');

  return (
    <div className="combo" ref={rootRef} data-od-id="field-model-combo">
      <button
        className="combo-btn"
        type="button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={disabled ? { opacity: 0.55 } : undefined}
      >
        <span className="ico">{cur?.ico ?? '···'}</span>
        <span className="meta">
          <span className="name">{label}</span>
          <span className="desc">{cur?.repoId ?? (value ? '自定义 repoId' : '来自 capabilities().models')}</span>
        </span>
        {cur ? (
          ready[cur.repoId] ? (
            <span className="badge ok">已下载</span>
          ) : cur.manualOnly ? (
            <span className="badge">{cur.localLabel ?? '手动构建'}</span>
          ) : curDl?.pct != null && curDl.pct < 100 ? (
            <span className="badge dl">下载中 {curDl.pct}%</span>
          ) : (
            <span className="badge dl">待下载</span>
          )
        ) : null}
        <span className="caret"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.7}><path d="m3 4.5 3 3 3-3" /></svg></span>
      </button>

      {open ? (
        <div className="combo-menu open" data-od-id="combo-menu-open">
          {IMAGE_MODELS.filter((m) => !filter || filter(m) || m.repoId === value || m.alias === value).map((m) => {
            const dl = dls[m.repoId];
            const bad = dl?.error;
            return (
              <div
                key={m.id}
                className={`combo-opt${value === m.repoId || value === m.alias ? ' sel' : ''}`}
                onClick={() => {
                  if (dl && dl.pct != null && dl.pct! < 100) return; // 下载中不可选
                  onChange(m.repoId);
                  setOpen(false);
                }}
              >
                <span className="ico">{m.ico}</span>
                <span className="meta">
                  <span className="name">{m.name}</span>
                  <span className="desc">{m.repoId} · {m.desc}</span>
                </span>
                {ready[m.repoId] ? (
                  <span className="badge ok">已下载</span>
                ) : m.manualOnly ? (
                  <span className="badge" title={m.engine === 'h3image' ? '到设置 → 引擎配置图像模型与文本编码器目录' : '按 mlx-gen 对应模型文档在本地转换或组装'}>{m.localLabel ?? '手动构建'}</span>
                ) : dl && dl.pct != null && dl.pct < 100 ? (
                  <span className="badge dl" onClick={(e) => { e.stopPropagation(); }}>下载中 {Math.round(dl.pct)}%</span>
                ) : (
                  <span
                    className="badge dl"
                    title="点击开始下载"
                    onClick={(e) => {
                      e.stopPropagation();
                      startDl(m.repoId);
                    }}
                  >
                    {bad ? `${bad.slice(0, 18)} · 重试` : `待下载 · ${m.desc.split('·')[1]?.trim() ?? ''}`}
                  </span>
                )}
              </div>
            );
          })}
          <div className="combo-opt" style={{ borderTop: '1px solid var(--border-soft)', marginTop: 4, paddingTop: 10 }}>
            <span className="ico" style={{ background: 'transparent', color: 'var(--muted)' }}>···</span>
            <span className="meta">
              <span className="name">输入自定义 repoId</span>
              <span className="desc"><input
                className="f-in"
                placeholder="owner/repo"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && custom.trim()) {
                    onChange(custom.trim());
                    setOpen(false);
                    setCustom('');
                  }
                }}
              /></span>
            </span>
          </div>
          <div className="combo-foot">在「设置 → 模型」可管理下载 / 删除缓存</div>
        </div>
      ) : null}
    </div>
  );
}