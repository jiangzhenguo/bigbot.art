import PageTopBar from '../../components/PageTopBar';
import { SafeImage } from '../../components/SafeImage';
import { outputUrlOf } from '../canvas/media';
import { isDesktopShell } from '../../api/shell';
import { JobCard } from './JobCard';
import { JobDetail } from './JobDetail';
import { titleOf, type DshMediaFilter, type DshStatusTab } from './model';
import type { DshResourcesController } from './useDshResources';

const TABS: Array<{ id: DshStatusTab; label: string }> = [
  { id: 'active', label: '在途' },
  { id: 'done', label: '已生成' },
  { id: 'failed', label: '失败' },
];
const MEDIA: Array<{ id: DshMediaFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'video', label: '视频' },
  { id: 'image', label: '图片' },
  { id: 'audio', label: '音频' },
];
const EMPTY_COPY: Record<DshStatusTab, { title: string; detail: string }> = {
  active: { title: '暂无在途任务', detail: '用 DSH、MCP 或 CLI 调用 BigBotArt 生成后会出现在这里。' },
  done: { title: '还没有成功产物', detail: '完成后会按时间倒序出现在此，可存入资产库再拖进画布。' },
  failed: { title: '没有失败记录', detail: '失败与取消会保留错误原文，方便对照重试。' },
};

export function DshResourcesView({
  controller: c,
  onBack,
  backLabel,
}: {
  controller: DshResourcesController;
  onBack: () => void;
  backLabel: string;
}) {
  const empty = EMPTY_COPY[c.tab];
  return (
    <div className="pg-dsh-resources">
      <div className="app" data-od-id="dsh-resources-app">
        <PageTopBar
          odId="dsh-top"
          backLabel={backLabel}
          onBack={onBack}
          crumb={
            <>
              <span>资源</span>
              <span className="dsh-crumb-sep">/</span>
              <b>生成任务</b>
            </>
          }
        >
          <span className="dsh-badge" title="聚合 DSH、MCP 与 CLI 的外部生成任务">DSH · MCP · CLI</span>
          <span className="dsh-spacer" />
          <div className="dsh-search" data-od-id="dsh-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              data-od-id="dsh-search-input"
              aria-label="搜索生成任务"
              placeholder="搜索标题 / 提示词 / externalRef…"
              value={c.query}
              onChange={(event) => c.setQuery(event.target.value)}
            />
          </div>
        </PageTopBar>

        <div className="dsh-toolbar" data-od-id="dsh-toolbar">
          <div className="dsh-seg" role="tablist" aria-label="任务状态" data-od-id="dsh-status-tabs">
            {TABS.map((tab) => (
              <button
                type="button"
                role="tab"
                aria-selected={c.tab === tab.id}
                className={c.tab === tab.id ? 'on' : ''}
                data-od-id={`dsh-tab-${tab.id}`}
                key={tab.id}
                onClick={() => c.setTab(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="n">{c.counts[tab.id]}</span>
              </button>
            ))}
          </div>
          <span className="dsh-toolbar-sep" aria-hidden="true" />
          <div className="dsh-type" data-od-id="dsh-type-filters" role="group" aria-label="媒体类型">
            <span className="dsh-type-label">类型</span>
            <div className="dsh-type-seg">
              {MEDIA.map((media) => (
                <button
                  type="button"
                  className={c.media === media.id ? 'on' : ''}
                  aria-pressed={c.media === media.id}
                  data-od-id={`dsh-type-${media.id}`}
                  key={media.id}
                  onClick={() => c.setMedia(media.id)}
                >
                  {media.label}
                </button>
              ))}
            </div>
          </div>
          <span className="dsh-spacer" />
          <span className="dsh-toolbar-hint">与画布 / 本机 Agent 队列隔离</span>
          <button
            type="button"
            className="dsh-icon-btn"
            data-od-id="dsh-refresh"
            aria-label={c.loading ? '正在刷新' : '刷新'}
            aria-busy={c.loading}
            title="刷新"
            disabled={c.loading}
            onClick={c.reload}
          >
            <svg
              className={c.loading ? 'spin' : undefined}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
        </div>

        <main className="dsh-work" data-od-id="dsh-work">
          <section className="dsh-list-pane" data-od-id="dsh-list" aria-label="生成任务列表">
            <div className="dsh-list-head">
              <h2>{TABS.find((tab) => tab.id === c.tab)?.label}</h2>
              <span>{c.visibleJobs.length ? `${c.visibleJobs.length} 条` : ''}</span>
            </div>
            <div className="dsh-list-scroll" data-od-id="dsh-list-scroll">
              {c.loadError && c.jobs.length > 0 ? (
                <div className="dsh-list-error" role="alert" data-od-id="dsh-load-error-inline">
                  <span>刷新失败：{c.loadError}</span>
                  <button type="button" className="dsh-btn dsh-btn-s dsh-btn-sm" onClick={c.reload}>重新加载</button>
                </div>
              ) : null}
              {c.loading && c.jobs.length === 0 ? (
                <div className="dsh-empty" data-od-id="dsh-loading">正在加载生成任务…</div>
              ) : c.loadError && c.jobs.length === 0 ? (
                <div className="dsh-empty dsh-empty-error" data-od-id="dsh-load-error" role="alert">
                  <b>生成任务加载失败</b>
                  <span>{c.loadError}</span>
                  <button type="button" className="dsh-btn dsh-btn-s dsh-btn-sm" data-od-id="dsh-reload" onClick={c.reload}>重新加载</button>
                </div>
              ) : c.visibleJobs.length === 0 ? (
                <div className="dsh-empty" data-od-id="dsh-empty">
                  <b>{empty.title}</b>
                  <span>{empty.detail}</span>
                </div>
              ) : (
                c.visibleJobs.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    selected={c.selectedJob?.id === job.id}
                    now={c.now}
                    busyAction={c.busyAction}
                    onSelect={c.setSelectedId}
                    onAction={c.onAction}
                  />
                ))
              )}
              {c.hasMore && !c.loading ? (
                <div className="dsh-load-more-wrap">
                  <button
                    type="button"
                    className="dsh-btn dsh-btn-s dsh-btn-sm"
                    data-od-id="dsh-load-more"
                    disabled={c.loadingMore}
                    onClick={c.loadMore}
                  >
                    {c.loadingMore ? '正在加载…' : `加载更多（已加载 ${c.jobs.length} / ${c.total}）`}
                  </button>
                </div>
              ) : null}
            </div>
          </section>

          <aside className="dsh-detail-pane" data-od-id="dsh-detail" aria-label="任务详情">
            <div className="dsh-detail-scroll">
              <JobDetail
                job={c.selectedJob}
                now={c.now}
                busyAction={c.busyAction}
                onAction={c.onAction}
                onZoom={(job) => c.setZoomJobId(job.id)}
                canReveal={isDesktopShell()}
              />
            </div>
          </aside>
        </main>
      </div>

      {c.notice ? (
        <div className={`dsh-toast ${c.notice.tone}`} data-od-id="dsh-toast" role={c.notice.tone === 'error' ? 'alert' : 'status'} aria-live="polite">
          {c.notice.text}
        </div>
      ) : null}

      {c.zoomJob?.resultPath ? (
        <div
          className="dsh-lightbox"
          data-od-id="dsh-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="图片放大预览"
          onClick={(event) => {
            if (event.target === event.currentTarget) c.setZoomJobId(null);
          }}
        >
          <div className="dsh-lightbox-panel">
            <button
              type="button"
              className="dsh-lightbox-close"
              data-od-id="dsh-lightbox-close"
              aria-label="关闭预览（Escape）"
              autoFocus
              onClick={() => c.setZoomJobId(null)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
            <div className="dsh-lightbox-media">
              <SafeImage src={outputUrlOf(c.zoomJob.resultPath)} alt={titleOf(c.zoomJob)} style={{ objectFit: 'contain' }} />
            </div>
            <div className="dsh-lightbox-cap">
              <div className="dsh-grow">
                <div className="dsh-lightbox-title">{titleOf(c.zoomJob)}</div>
                <div className="dsh-lightbox-path mono">{c.zoomJob.resultPath}</div>
              </div>
              <button type="button" className="dsh-btn dsh-btn-s dsh-btn-sm" onClick={() => c.setZoomJobId(null)}>关闭</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
