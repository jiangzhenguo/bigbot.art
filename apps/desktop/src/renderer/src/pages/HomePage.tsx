import React, { useState, useEffect, useRef, useMemo } from 'react';
import type { AppSettings, Asset, LlmSource, RenderJob, Skill } from '@bigbotart/shared';
import { usePrompt } from '../components/usePrompt';
import { useRenderQueue } from './useRenderQueue';
import { useProjectCovers, ProjectCoverImage } from '../components/ProjectCover';
import { useT } from '../i18n';
import { llmDisplayName } from './agent/llm-display';
import brandIcon from '../assets/icon.png';
import { assetUrlOf } from './canvas/media';
import { isDesktopShell } from '../api/shell';

export type HomePageTarget =
  | 'home'
  | 'canvas'
  | 'assets'
  | 'dsh-resources'
  | 'skills'
  | 'timeline'
  | 'settings'
  | 'onboarding'
  | 'projects';

/** 生成请求附带的选项(技能 + 模型 + 参考附件),由 App 带新项目进画布 Agent */
export interface GenerateOpts {
  skillId?: string | null;
  /** 首页选择的 LLM 来源 → 写为新项目的项目级覆盖(画布 Agent 优先读项目级) */
  llm?: LlmSource | null;
  attachments?: Array<{ id: string; name: string; kind: string; localPath: string }>;
}

interface HomePageProps {
  onNavigate: (page: HomePageTarget) => void;
  onGenerate: (brief: string, opts?: GenerateOpts) => void;
  onNewProject: (name?: string) => void;
  projects: Array<{ id: string; name: string; createdAt: string }>;
  onSelectProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onRenameProject: (id: string, name: string) => void;
  /** 导入 .bba 项目包 → 新建项目并进入它的画布(id 由主进程分配) */
  onImportProject?: () => void;
  engineStatus: {
    h3c: { ready: boolean; text: string };
    mlxgen: { ready: boolean; text: string };
    llm: { ready: boolean; text: string };
  };
}

/**
 * 首页「从 Skill 模板开始」优先展示的内置技能(按顺序;库里没有的跳过)。
 * 不含「H3 提示词写作规范」——那是写作手册,不是创作入口。
 */
const HOME_QUICK_SKILL_IDS = [
  'minimalist-product-ad',
  '3d-animation-short',
  'brand-promo-video',
  'co-op-game-intro',
  'music-video-subtitle',
  'handdrawn-live-video',
  'paper-collage-explainer',
  'papercraft-stop-motion',
] as const;

/** 芯片用短名:去掉尾部「生成器」 */
function shortSkillLabel(name: string): string {
  return name.replace(/生成器$/, '');
}

/** 点选技能时预填到输入框的开场句 */
function skillStarterBrief(s: Skill, t: TFn): string {
  const desc = (s.description ?? '').trim();
  if (desc) return t('用「{name}」开始:{desc}', { name: s.name, desc });
  return t('用「{name}」技能开始创作', { name: s.name });
}

/** 附件媒体类型中文名(t() key,与 assets 字典共用) */
const KIND_LABEL: Record<string, string> = { image: '图片', video: '视频', audio: '音频', document: '文档' };

/** 资产缩略图(仅图片有;与 AssetCard.thumbOf 同口径) */
function thumbOf(a: { kind: string; localPath: string }): string | null {
  if (a.kind === 'image' && a.localPath) return assetUrlOf(a.localPath);
  return null;
}

const PROJ_THUMBS = ['./assets/shot-01.jpg', './assets/eclipse.jpg', './assets/prop-bottle.jpg', './assets/ink.jpg'];

/**
 * 无封面时的占位图。
 *
 * 保留静态图不是偷懒:空项目(还没出过任何图)总要显示点什么,而这里**必须**
 * 与「有真封面」在视觉上可区分 —— 所以叠一个淡淡的「暂无封面」角标,否则用户依旧
 * 分不清哪张是真图(那正是这次要修的问题)。
 */
function CoverPlaceholder({ index }: { index: number }) {
  const t = useT();
  const src = PROJ_THUMBS[index % PROJ_THUMBS.length] ?? './assets/shot-01.jpg';
  return (
    <span style={{ position: 'relative', display: 'block', width: '100%', height: '100%' }}>
      <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: 0.35 }} />
      <span
        style={{
          position: 'absolute',
          inset: 0,
          display: 'grid',
          placeItems: 'center',
          fontSize: '9px',
          color: 'var(--fg)',
          letterSpacing: '.02em',
        }}
      >
        {t('暂无封面')}
      </span>
    </span>
  );
}

function formatDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 文件体积人类可读(导出结果提示用) */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 引擎 provider 展示名(队列状态文案用) */
const PROVIDER_LABEL: Record<string, string> = { h3c: 'h3.c', mlxgen: 'mlxgen', mock: '演示', llm: 'LLM' };

/** t() 的函数签名(模块级纯函数无法直接用 hook,由组件注入) */
type TFn = (s: string, vars?: Record<string, string | number>) => string;

/** 首页 live-card 三态视图数据(纯函数;运行中 / 排队中 / 空闲) */
function liveCardView(
  t: TFn,
  running: RenderJob | null,
  queued: number,
  projects: Array<{ id: string; name: string }>,
): { title: string; badge: string; pct: number; showBar: boolean; note: string; projectId?: string } {
  if (running) {
    const provider = t(PROVIDER_LABEL[running.provider] ?? running.provider);
    const pct = Math.round((running.progress ?? 0) * 100);
    const name = running.projectId ? projects.find((p) => p.id === running.projectId)?.name : undefined;
    return {
      title: name ?? t('渲染任务'),
      badge: `${provider} · ${pct}%`,
      pct,
      showBar: true,
      note: `${provider} ${running.stage ?? t('生成中…')}`,
      projectId: running.projectId,
    };
  }
  if (queued > 0) {
    return {
      title: t('任务排队中'),
      badge: t('排队 #{n}', { n: queued }),
      pct: 0,
      showBar: false,
      note: t('{n} 个任务等待 · FIFO 串行', { n: queued }),
    };
  }
  return { title: t('队列空闲'), badge: t('空闲'), pct: 0, showBar: false, note: t('暂无进行中任务 · 点此进入画布') };
}

export default function HomePage({
  onNavigate,
  onGenerate,
  onNewProject,
  projects,
  onSelectProject,
  onDeleteProject,
  onRenameProject,
  onImportProject,
  engineStatus,
}: HomePageProps) {
  const t = useT();
  const [brief, setBrief] = useState('');
  /* ── 真实 LLM 来源(getSettings 回填;切换经 setSettings 持久化) ── */
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [llmSrc, setLlmSrc] = useState<LlmSource | null>(null);
  /* ── 真实技能列表(listSkills);skillId=null = 无技能 ── */
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillId, setSkillId] = useState<string | null>(null);
  const [showModelPop, setShowModelPop] = useState(false);
  const [showSkillPop, setShowSkillPop] = useState(false);
  /* ── 真实附件(importAssets 从磁盘导入进资产库) ── */
  const [attachments, setAttachments] = useState<Asset[]>([]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** 正在导出的项目 id(按钮转圈 + 防重复点击) */
  const [exportingId, setExportingId] = useState<string | null>(null);
  /** 导出结果轻提示(几秒后自动消失) */
  const [toast, setToast] = useState<string | null>(null);
  /** 正在换封面的项目 id(按钮转圈) */
  const [coverBusyId, setCoverBusyId] = useState<string | null>(null);
  /** 项目封面(真实产物;取代此前的静态轮播图) */
  const { covers, refresh: refreshCovers } = useProjectCovers();

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  /* 挂载时拉取设置与技能列表 */
  useEffect(() => {
    let alive = true;
    window.bigbotart
      .getSettings()
      .then((s) => {
        if (!alive) return;
        setAppSettings(s);
        setLlmSrc(s.llm ?? null);
      })
      .catch((e) => console.error('读取设置失败', e));
    window.bigbotart
      .listSkills()
      .then((list) => {
        if (alive) setSkills(list);
      })
      .catch((e) => console.error('读取技能列表失败', e));
    return () => {
      alive = false;
    };
  }, []);

  const llmLabel = llmDisplayName(llmSrc, appSettings);
  const skillName = skillId ? (skills.find((s) => s.id === skillId)?.name ?? t('无技能')) : t('无技能');
  const cloudProviders = appSettings?.cloudProviders ?? [];

  /* ── 真实渲染队列:主进程 RenderQueue 状态(提交/进度/完成/取消 均经 onQueueChanged 推送) ── */
  const { running, queued } = useRenderQueue();
  const live = liveCardView(t, running, queued, projects);

  /* ── 新建项目弹窗 ── */
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const newInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (newOpen) newInputRef.current?.focus();
  }, [newOpen]);
  const openNewProject = () => {
    setNewName('');
    setNewOpen(true);
  };
  const submitNewProject = () => {
    const name = newName.trim();
    onNewProject(name || t('未命名项目 {n}', { n: projects.length + 1 }));
    setNewOpen(false);
  };

  const areaRef = React.useRef<HTMLTextAreaElement>(null);
  const modelChipRef = React.useRef<HTMLButtonElement>(null);
  const modelPopRef = React.useRef<HTMLDivElement>(null);
  const skillChipRef = React.useRef<HTMLButtonElement>(null);
  const skillPopRef = React.useRef<HTMLDivElement>(null);

  // 弹层交互:点击弹层/按钮内部不动,点空白或 Esc 关闭(对应 home.js 的 closeAll / bindPop)
  React.useEffect(() => {
    if (!showModelPop && !showSkillPop) return;
    const insidePop = (t: Node | null) =>
      [modelChipRef, modelPopRef, skillChipRef, skillPopRef].some((r) => r.current?.contains(t));
    const onDown = (e: MouseEvent) => {
      if (!insidePop(e.target as Node)) {
        setShowModelPop(false);
        setShowSkillPop(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowModelPop(false);
        setShowSkillPop(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [showModelPop, showSkillPop]);

  const handleGenerate = () => {
    if (!brief.trim()) return;
    onGenerate(brief, {
      skillId,
      llm: llmSrc,
      attachments: attachments.map((a) => ({ id: a.id, name: a.name, kind: a.kind, localPath: a.localPath })),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleGenerate();
    }
  };

  /* 切换 LLM 来源:本地默认 / 云端供应商模型,写回 settings.json */
  const pickLlm = (src: LlmSource) => {
    setLlmSrc(src);
    setShowModelPop(false);
    window.bigbotart
      .setSettings({ llm: src })
      .then((s) => {
        setAppSettings(s);
        setLlmSrc(s.llm ?? src);
      })
      .catch((e) => console.error('保存 LLM 来源失败', e));
  };

  const handlePickSkill = (id: string | null) => {
    setSkillId(id);
    setShowSkillPop(false);
  };

  /** 首页快捷 chip / 底栏技能卡:选中真实技能 + 预填开场句 */
  const handleQuickSkill = (skill: Skill) => {
    setSkillId(skill.id);
    setBrief(skillStarterBrief(skill, t));
    setShowSkillPop(false);
    areaRef.current?.focus();
  };

  /** 快捷区:按 HOME_QUICK_SKILL_IDS 从真实列表取;不足时用其余内置补齐 */
  const quickSkills = useMemo(() => {
    const byId = new Map(skills.map((s) => [s.id, s]));
    const picked: Skill[] = [];
    for (const id of HOME_QUICK_SKILL_IDS) {
      const s = byId.get(id);
      if (s) picked.push(s);
      if (picked.length >= 5) break;
    }
    if (picked.length < 5) {
      for (const s of skills) {
        if (s.id === 'h3-prompt-writing') continue;
        if (picked.some((p) => p.id === s.id)) continue;
        picked.push(s);
        if (picked.length >= 5) break;
      }
    }
    return picked;
  }, [skills]);

  /** 「也可以这样开始」里两张技能卡(真实技能 + 导入包) */
  const altSkills = useMemo(() => quickSkills.slice(0, 2), [quickSkills]);

  /* 真实附件导入:系统对话框选文件 → 复制进资产库(全局);取消则静默 */
  const handleAddAttachment = async () => {
    try {
      const res = await window.bigbotart.importAssets();
      if (res.assets.length === 0) return;
      setAttachments((prev) => [...prev, ...res.assets.filter((a) => !prev.some((x) => x.id === a.id))]);
    } catch (e) {
      console.error('导入附件失败', e);
    }
  };

  const handleRemoveAttachment = (index: number) => {
    setAttachments(attachments.filter((_, i) => i !== index));
  };

  const { ask: askPrompt, dialog: promptDialog } = usePrompt();

  const handleRename = async (id: string, currentName: string) => {
    const next = await askPrompt({ title: t('重命名项目'), initial: currentName });
    if (next && next.trim() && next !== currentName) {
      onRenameProject(id, next.trim());
    }
  };

  const handleDelete = (id: string, name: string) => {
    if (confirm(t('确定删除项目「{name}」吗?此操作不可恢复。', { name }))) {
      onDeleteProject(id);
    }
  };

  /**
   * 导出项目为 .bba 包(结构 + Take 历史 + 记忆 + 附件实体;不含生成产物)。
   * 目标路径由主进程弹保存对话框;取消不算失败,静默返回。
   */
  const handleExport = async (id: string, name: string) => {
    setExportingId(id);
    try {
      const res = await window.bigbotart.exportProjectPackage({ projectId: id });
      if (res.canceled) return;
      if (!res.ok) {
        alert(t('导出失败:{msg}', { msg: res.error ?? t('未知错误') }));
        return;
      }
      setToast(
        t('已导出「{name}」:{n} 节点 · {m} 个附件 · {size}', {
          name,
          n: res.stats?.nodes ?? 0,
          m: res.stats?.mediaFiles ?? 0,
          size: formatBytes(res.bytes ?? 0),
        }),
      );
    } catch (e) {
      alert(t('导出失败:{msg}', { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      setExportingId(null);
    }
  };

  /**
   * 换封面:从本地选一张图 → 主进程拷进项目资源库并登记为手动封面。
   * 取消不算失败,静默返回。
   */
  const handleEditCover = async (id: string, name: string) => {
    setCoverBusyId(id);
    try {
      const res = await window.bigbotart.uploadProjectCover(id);
      if (res.canceled) return;
      if (!res.ok) {
        alert(t('设置封面失败:{msg}', { msg: res.error ?? t('未知错误') }));
        return;
      }
      refreshCovers();
      setToast(t('已更新「{name}」的封面', { name }));
    } catch (e) {
      alert(t('设置封面失败:{msg}', { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      setCoverBusyId(null);
    }
  };

  /** 清除手动封面 → 回到自动(跟随第一个产图节点) */
  const handleResetCover = async (id: string, name: string) => {
    setCoverBusyId(id);
    try {
      const res = await window.bigbotart.clearProjectCover(id);
      if (!res.ok) {
        alert(t('设置封面失败:{msg}', { msg: res.error ?? t('未知错误') }));
        return;
      }
      refreshCovers();
      setToast(t('「{name}」的封面已恢复为自动', { name }));
    } catch (e) {
      alert(t('设置封面失败:{msg}', { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      setCoverBusyId(null);
    }
  };

  const renderSideLink = (item: { label: string; page: HomePageTarget; odId?: string }, icon: React.ReactNode) => (
    <a
      className={`side-link${item.page === 'home' ? ' on' : ''}`}
      data-od-id={item.odId}
      href="#"
      onClick={(e) => {
        e.preventDefault();
        onNavigate(item.page);
      }}
    >
      {icon}
      {t(item.label)}
    </a>
  );

  return (
    <div className="pg-home">
      {promptDialog}
      {/* 导出结果轻提示(6s 自动消失;不阻塞,失败走 alert) */}
      {toast && (
        <div
          role="status"
          data-od-id="export-toast"
          style={{
            position: 'fixed',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 120,
            maxWidth: '80vw',
            padding: '10px 16px',
            borderRadius: 10,
            background: 'var(--glass-bg-strong)',
            WebkitBackdropFilter: 'var(--glass-blur)',
            backdropFilter: 'var(--glass-blur)',
            border: '1px solid var(--glass-border)',
            boxShadow: 'var(--glass-shadow), var(--glass-spec)',
            fontSize: 'var(--text-xs)',
          }}
        >
          {toast}
        </div>
      )}
      <div className="app" data-od-id="home-app">
        {/* 左导航 */}
        <aside className="side" data-od-id="home-nav">
          <a
            className="side-brand"
            href="#"
            title={t('返回原型总览')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('home');
            }}
          >
            <span className="mk has-img">
              <img src={brandIcon} alt="BigBotArt" />
            </span>
            BigBotArt
          </a>
          <div style={{ padding: '2px 12px 10px' }}>
            <button className="btn btn-s" style={{ width: '100%' }} id="newProject" data-od-id="home-new-project" onClick={openNewProject}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path d="M12 5v14M5 12h14" />
              </svg>
              {t('新建项目')}
            </button>
          </div>
          <nav className="side-nav">
            <div className="lbl">{t('创作')}</div>
            {renderSideLink(
              { label: '首页', page: 'home' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M3 10.5 12 3l9 7.5" />
                <path d="M5.5 9.5V21h13V9.5" />
              </svg>,
            )}
            {renderSideLink(
              { label: '画布工作台', page: 'canvas' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>,
            )}
            <div className="lbl">{t('资源')}</div>
            {renderSideLink(
              { label: '资产中心', page: 'assets' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="10" r="1.8" />
                <path d="m4.5 18 5-5 3.5 3.5 3-3 3.5 3.5" />
              </svg>,
            )}
            {renderSideLink(
              { label: 'DSH 资源', page: 'dsh-resources', odId: 'home-nav-dsh-resources' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5Z" />
                <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
              </svg>,
            )}
            {renderSideLink(
              { label: 'Skills 库', page: 'skills' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="m12 3 2.2 5.3L20 9.2l-4.2 3.9 1.2 5.9-5-3-5 3 1.2-5.9L4 9.2l5.8-.9Z" />
              </svg>,
            )}
            <div className="lbl">{t('系统')}</div>
            {renderSideLink(
              { label: '设置', page: 'settings' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <circle cx="12" cy="12" r="3" />
                <path d="M19 12a7 7 0 0 0-.14-1.4l2.1-1.63-2-3.46-2.48 1a7 7 0 0 0-2.42-1.4L13.7 2.5h-3.4l-.36 2.61a7 7 0 0 0-2.42 1.4l-2.48-1-2 3.46 2.1 1.63a7 7 0 0 0 0 2.8l-2.1 1.63 2 3.46 2.48-1a7 7 0 0 0 2.42 1.4l.36 2.61h3.4l.36-2.61a7 7 0 0 0 2.42-1.4l2.48 1 2-3.46-2.1-1.63c.09-.46.14-.93.14-1.4Z" />
              </svg>,
            )}
            {renderSideLink(
              { label: '引擎引导向导', page: 'onboarding' },
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M12 2 4 6v6c0 5 3.4 8.4 8 10 4.6-1.6 8-5 8-10V6Z" />
                <path d="m9 12 2 2 4-4.5" />
              </svg>,
            )}
          </nav>
          <div className="side-foot" data-od-id="home-engine-status">
            <div className="lbl" style={{ marginBottom: '8px' }}>{t('引擎状态')}</div>
            <div className="eng-card">
              <div className="row">
                <span className="row g6">
                  <span className={`dot${engineStatus.h3c.ready ? ' ok' : ''}`}></span>
                  {t('视频槽位 · h3.c')}
                </span>
                <span className="mono mut" style={{ fontSize: '11px' }}>{engineStatus.h3c.text}</span>
              </div>
              <div className="row">
                <span className="row g6">
                  <span className={`dot${engineStatus.mlxgen.ready ? ' ok' : ''}`}></span>
                  {t('图片槽位 · mlxgen')}
                </span>
                <span className="mono mut" style={{ fontSize: '11px' }}>{engineStatus.mlxgen.text}</span>
              </div>
              <div className="row">
                <span className="row g6">
                  <span className={`dot${engineStatus.llm.ready ? ' ok' : ''}`}></span>
                  LLM
                </span>
                <span className="mono" style={{ fontSize: '11px' }}>{engineStatus.llm.text}</span>
              </div>
            </div>
          </div>
        </aside>

        {/* 中间:需求输入 */}
        <main className="intake" data-od-id="home-intake">
          <p className="lbl" style={{ margin: 0 }}>{t('本地优先 · 全部数据留在本机')}</p>
          <h1>{t('今天想创作什么？')}</h1>

          <div className="composer" data-od-id="intake-composer">
            {attachments.length > 0 && (
              <div className="attach-row" id="attachRow">
                {attachments.map((att, i) => {
                  const thumb = thumbOf(att);
                  return (
                    <span className="attach" key={att.id}>
                      <span className="thumb">
                        {thumb ? <img src={thumb} alt="" /> : null}
                      </span>
                      <span>{att.name}</span>
                      <span className="mono mut" style={{ fontSize: '10px' }}>{t(KIND_LABEL[att.kind] ?? att.kind)}</span>
                      <button className="x" aria-label={t('移除附件')} onClick={() => handleRemoveAttachment(i)}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                          <path d="M6 6l12 12M18 6 6 18" />
                        </svg>
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            <textarea
              id="intakeText"
              ref={areaRef}
              placeholder={t('一句话描述你的视频 / 图片需求，例如：「帮我在导演台搭一场戏：男女主在草原上走，遇到一条很宽的河……」')}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <div className="row g8" style={{ borderTop: '1px solid var(--border-soft)', paddingTop: '10px', marginTop: '8px', position: 'relative' }}>
              {isDesktopShell() ? <button className="btn btn-g btn-sm" id="attachBtn" onClick={handleAddAttachment}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="m21 11.5-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.85 1.85 0 0 1-2.6-2.6l7.8-7.8" />
                </svg>
                {t('参考图 / 文件')}
              </button> : null}
              <button
                className="chip"
                id="modelChip"
                ref={modelChipRef}
                data-od-id="intake-model"
                onClick={() => {
                  setShowSkillPop(false);
                  setShowModelPop((v) => !v);
                }}
              >
                {llmLabel}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {showModelPop && (
                <div className="pop open" id="modelPop" ref={modelPopRef} style={{ bottom: '44px', left: '150px' }}>
                  <div className="pop-it" onClick={() => pickLlm({ kind: 'lmstudio', model: appSettings?.lmStudioModel })}>
                    {`${appSettings?.lmStudioModel ?? '默认模型'} · 本地`}
                    {llmSrc?.kind === 'lmstudio' && <span className="ck">✓</span>}
                  </div>
                  {cloudProviders.flatMap((p) =>
                    p.models.map((m) => (
                      <div
                        key={`${p.id}:${m}`}
                        className="pop-it"
                        onClick={() => pickLlm({ kind: 'cloud', provider: p.id, model: m })}
                      >
                        {m} · {p.name}
                        {llmSrc?.kind === 'cloud' && llmSrc.provider === p.id && llmSrc.model === m && <span className="ck">✓</span>}
                      </div>
                    )),
                  )}
                  <div
                    className="pop-it dim"
                    onClick={() => {
                      setShowModelPop(false);
                      onNavigate('settings');
                    }}
                  >
                    {t('更多模型 · 到设置页配置…')}
                  </div>
                </div>
              )}
              <button
                className="chip"
                id="skillChip"
                ref={skillChipRef}
                data-od-id="intake-skill"
                onClick={() => {
                  setShowModelPop(false);
                  setShowSkillPop((v) => !v);
                }}
              >
                {skillName}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {showSkillPop && (
                <div className="pop open" id="skillPop" ref={skillPopRef} style={{ bottom: '44px', left: '290px' }}>
                  <div className="pop-it" onClick={() => handlePickSkill(null)}>
                    {t('无技能 · 自由编排')}
                    {skillId === null && <span className="ck">✓</span>}
                  </div>
                  {[...skills]
                    .sort((a, b) => Number(!!b.builtin) - Number(!!a.builtin) || a.name.localeCompare(b.name, 'zh'))
                    .map((s) => (
                      <div key={s.id} className="pop-it" data-skill={s.id} onClick={() => handlePickSkill(s.id)}>
                        {s.name}
                        {skillId === s.id && <span className="ck">✓</span>}
                      </div>
                    ))}
                  {skills.length === 0 && <div className="pop-it dim">{t('技能库为空 · 可在 Skills 库页创建')}</div>}
                </div>
              )}
              <span className="spacer"></span>
              <button
                type="button"
                className="send-orb"
                id="goBtn"
                data-od-id="intake-generate"
                onClick={handleGenerate}
                aria-label={t('生成')}
                title={t('生成')}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 19V5M6 11l6-6 6 6" />
                </svg>
              </button>
            </div>
          </div>

          <div className="skill-quick" data-od-id="skill-quick">
            <span className="lbl" style={{ width: '100%', textAlign: 'center', marginBottom: '2px' }}>{t('从 Skill 模板开始')}</span>
            {quickSkills.map((s) => (
              <button
                key={s.id}
                type="button"
                className="chip"
                data-skillpick={s.id}
                title={s.description ?? s.name}
                onClick={() => handleQuickSkill(s)}
              >
                {shortSkillLabel(s.name)}
              </button>
            ))}
            {quickSkills.length === 0 && (
              <span className="mut" style={{ fontSize: 'var(--text-xs)' }}>{t('技能库为空 · 可在 Skills 库页创建')}</span>
            )}
          </div>

          <div style={{ width: '100%', maxWidth: '660px', marginTop: '34px' }}>
            <span className="lbl">{t('也可以这样开始')}</span>
            <div className="alt-grid">
              {altSkills.map((s) => (
                <div
                  key={s.id}
                  className="card"
                  data-od-id={`alt-skill-${s.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleQuickSkill(s)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleQuickSkill(s);
                    }
                  }}
                  style={{ cursor: 'pointer' }}
                  title={s.description ?? s.name}
                >
                  <b>{shortSkillLabel(s.name)}</b>
                  <span className="mut">{s.description ?? t('官方精选技能')}</span>
                </div>
              ))}
              {isDesktopShell() ? (
              <div className="card" data-od-id="alt-import" onClick={() => onImportProject?.()} style={{ cursor: 'pointer' }}>
                <b>{t('导入项目包(.bba)')}</b>
                <span className="mut">{t('换机 / 协作 · 结构+历史+附件')}</span>
              </div>
              ) : null}
            </div>
          </div>
        </main>

        {/* 右:项目流 */}
        <aside className="proj" data-od-id="home-projects">
          <div className="proj-head">
            <b style={{ fontSize: 'var(--text-sm)' }}>{t('项目流')}</b>
            <button className="btn btn-g btn-sm" onClick={() => onNavigate('projects')}>
              {t('全部项目')}
            </button>
          </div>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-soft)' }}>
            <div className="lbl" style={{ marginBottom: '8px' }}>{t('进行中')}</div>
            <div
              className="live-card"
              data-od-id="live-project"
              onClick={() => {
                // 有活跃任务时精确进入其所属项目(否则当前会话没有项目上下文,App 会先跳项目列表)
                const pid = live.projectId && projects.some((p) => p.id === live.projectId) ? live.projectId : null;
                if (pid) onSelectProject(pid);
                else onNavigate('canvas');
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>{live.title}</b>
                <span className="badge">
                  <span className={`dot${live.showBar ? ' live' : ''}`}></span>
                  {live.badge}
                </span>
              </div>
              {live.showBar ? (
                <div className="pbar" style={{ margin: '10px 0 8px' }}>
                  <i style={{ width: `${live.pct}%` }}></i>
                </div>
              ) : (
                <div style={{ height: '5px', margin: '10px 0 8px' }} />
              )}
              <div className="mono mut" style={{ fontSize: '11px' }}>{live.note}</div>
            </div>
          </div>
          <div className="proj-body">
            <span className="lbl">{t('最近项目')}</span>
            {projects.length === 0 ? (
              <div className="mut" style={{ textAlign: 'center', padding: '26px 0', fontSize: 'var(--text-xs)' }}>
                {t('暂无项目，点「生成」开始')}
              </div>
            ) : (
              projects.map((p, i) => {
                const showActions = hoverId === p.id;
                const cover = covers[p.id];
                const coverIsManual = cover?.mode === 'manual';
                return (
                  <div
                    key={p.id}
                    className="proj-card"
                    style={{ position: 'relative' }}
                    onClick={() => onSelectProject(p.id)}
                    onMouseEnter={() => setHoverId(p.id)}
                    onMouseLeave={() => setHoverId(null)}
                  >
                    <span className="thumb" title={cover?.path ? cover.path : t('暂无封面')}>
                      {/* 真封面:自动 = 画布第一个产图节点的产物;手动 = 用户上传的图 */}
                      <ProjectCoverImage
                        cover={cover}
                        alt={t('{name}封面', { name: p.name })}
                        placeholder={<CoverPlaceholder index={i} />}
                      />
                      {coverIsManual && (
                        <span
                          style={{
                            position: 'absolute',
                            left: 3,
                            bottom: 3,
                            padding: '1px 5px',
                            borderRadius: 4,
                            fontSize: '9px',
                            background: 'var(--on-media-bg)',
                            color: 'var(--on-media)',
                          }}
                        >
                          {t('手动')}
                        </span>
                      )}
                    </span>
                    <div className="grow">
                      <b>{p.name}</b>
                      <div className="mut" style={{ fontSize: 'var(--text-xs)' }}>
                        {t('创建于 {date}', { date: formatDate(p.createdAt) })}
                      </div>
                    </div>
                    {/* 悬停时出现的重命名 / 删除操作(静态结构保持不变,仅获焦时显示) */}
                    {showActions && (
                      <span
                        className="row g6"
                        style={{
                          position: 'absolute',
                          top: '50%',
                          right: '6px',
                          transform: 'translateY(-50%)',
                          background: 'var(--bg)',
                          borderRadius: 'var(--radius-sm)',
                          padding: '2px',
                          boxShadow: 'var(--elev-raised)',
                          zIndex: 2,
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isDesktopShell() ? <button
                          className="ibtn"
                          style={{ width: '24px', height: '24px' }}
                          aria-label={t('编辑封面')}
                          title={coverBusyId === p.id ? t('处理中…') : t('编辑封面')}
                          disabled={coverBusyId === p.id}
                          onClick={() => void handleEditCover(p.id, p.name)}
                        >
                          {/* 图片 + 画笔:与「重命名」的纯画笔区分开 */}
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                            <rect x="3" y="4" width="18" height="16" rx="2" />
                            <circle cx="8.5" cy="9.5" r="1.5" />
                            <path d="m4 17 4.5-4.5 3.5 3.5 3-3L20 17" />
                          </svg>
                        </button> : null}
                        {coverIsManual && (
                          <button
                            className="ibtn"
                            style={{ width: '24px', height: '24px' }}
                            aria-label={t('恢复自动封面')}
                            title={t('恢复自动封面(跟随第一个出图节点)')}
                            disabled={coverBusyId === p.id}
                            onClick={() => void handleResetCover(p.id, p.name)}
                          >
                            {/* 回转箭头 */}
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                              <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />
                            </svg>
                          </button>
                        )}
                        {isDesktopShell() ? <button
                          className="ibtn"
                          style={{ width: '24px', height: '24px' }}
                          aria-label={t('导出项目包')}
                          title={exportingId === p.id ? t('导出中…') : t('导出项目包(.bba)')}
                          disabled={exportingId === p.id}
                          onClick={() => void handleExport(p.id, p.name)}
                        >
                          {/* 导出 = 向下箭头落入托盘:与「导入」的 + 号一眼区分 */}
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                            <path d="M12 3v11m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                          </svg>
                        </button> : null}
                        <button
                          className="ibtn"
                          style={{ width: '24px', height: '24px' }}
                          aria-label={t('重命名项目')}
                          title={t('重命名')}
                          onClick={() => handleRename(p.id, p.name)}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                            <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                          </svg>
                        </button>
                        <button
                          className="ibtn"
                          style={{ width: '24px', height: '24px' }}
                          aria-label={t('删除项目')}
                          title={t('删除')}
                          onClick={() => handleDelete(p.id, p.name)}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                            <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" />
                          </svg>
                        </button>
                      </span>
                    )}
                  </div>
                );
              })
            )}
            {isDesktopShell() ? <div
              className="proj-card"
              data-od-id="project-import"
              style={{ borderStyle: 'dashed', justifyContent: 'center', color: 'var(--muted)', cursor: 'pointer' }}
              onClick={() => onImportProject?.()}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 5v14M5 12h14" />
              </svg>
              {t('导入项目包(.bba)…')}
            </div> : null}
          </div>
        </aside>
      </div>

      {/* 新建项目弹窗 */}
      {newOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'var(--scrim)',
            WebkitBackdropFilter: 'blur(3px)',
            backdropFilter: 'blur(3px)',
            zIndex: 100,
            display: 'grid',
            placeItems: 'center',
          }}
          onClick={() => setNewOpen(false)}
        >
          <div
            style={{
              width: 380,
              boxSizing: 'border-box',
              background: 'var(--glass-bg-strong)',
              WebkitBackdropFilter: 'var(--glass-blur)',
              backdropFilter: 'var(--glass-blur)',
              border: '1px solid var(--glass-border)',
              borderRadius: 16,
              boxShadow: 'var(--glass-shadow), var(--glass-spec)',
              padding: 22,
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setNewOpen(false);
            }}
          >
            <h3
              style={{
                margin: 0,
                fontFamily: 'var(--font-display)',
                fontSize: 'var(--text-lg)',
                fontWeight: 600,
                letterSpacing: '-.01em',
              }}
            >
              {t('新建项目')}
            </h3>
            <p style={{ margin: '4px 0 14px', color: 'var(--muted)', fontSize: 'var(--text-xs)', lineHeight: 1.6 }}>
              {t('为你的创作单独建一个画布与资产空间，数据全部留在本机。')}
            </p>
            <input
              ref={newInputRef}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitNewProject();
                if (e.key === 'Escape') setNewOpen(false);
              }}
              placeholder={t('项目名称，如：草原之河 · 短剧')}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '9px 12px',
                border: '1px solid var(--border)',
                borderRadius: 10,
                fontSize: 'var(--text-sm)',
                background: 'var(--bg)',
                color: 'var(--fg)',
                outline: 'none',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button className="btn btn-g btn-sm" onClick={() => setNewOpen(false)}>
                {t('取消')}
              </button>
              <button className="btn btn-p btn-sm" onClick={submitNewProject}>
                {t('创建项目')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}