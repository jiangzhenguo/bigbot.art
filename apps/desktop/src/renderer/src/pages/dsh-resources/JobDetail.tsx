import type { BridgeJob } from '@bigbotart/shared';
import { formatDuration, KIND_META, SOURCE_LABEL, STATUS_LABEL, stringifyParam, titleOf } from './model';
import { JobPreview } from './JobMedia';
import type { DshJobAction } from './useDshResources';

interface JobDetailProps {
  job: BridgeJob | null;
  now: number;
  busyAction: string | null;
  onAction: (action: DshJobAction, job: BridgeJob) => void;
  onZoom: (job: BridgeJob) => void;
  canReveal: boolean;
}

function ActionButton({
  action,
  job,
  label,
  busyAction,
  onAction,
  primary = false,
  danger = false,
  needsPath = false,
}: {
  action: DshJobAction;
  job: BridgeJob;
  label: string;
  busyAction: string | null;
  onAction: JobDetailProps['onAction'];
  primary?: boolean;
  danger?: boolean;
  needsPath?: boolean;
}) {
  const busy = busyAction === `${action}:${job.id}`;
  return (
    <button
      type="button"
      className={`dsh-btn dsh-btn-sm ${primary ? 'dsh-btn-p' : danger ? 'dsh-btn-g dsh-danger' : 'dsh-btn-s'}`}
      data-od-id={`dsh-action-${action}-${job.id}`}
      disabled={busyAction !== null || (needsPath && !job.resultPath)}
      title={needsPath && !job.resultPath ? '该任务没有产物路径' : undefined}
      onClick={() => onAction(action, job)}
    >
      {busy ? '处理中…' : label}
    </button>
  );
}

export function JobDetail({ job, now, busyAction, onAction, onZoom, canReveal }: JobDetailProps) {
  if (!job) {
    return <div className="dsh-detail-empty">选择左侧一条任务查看参数与产物</div>;
  }
  const kind = KIND_META[job.kind];
  const active = job.status === 'queued' || job.status === 'running';
  const progress = Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
  const terminal = job.status === 'failed' || job.status === 'cancelled' || job.status === 'succeeded';
  const traces: Array<[string, string, boolean?]> = [
    ['externalRef', job.externalRef ?? '—', true],
    ['providerJobId', job.providerJobId ?? '—', true],
    ['stage', job.stage || '—'],
    ['executionMode', job.executionMode ?? '—', true],
    ['createdAt', job.createdAt, true],
    ['updatedAt', job.updatedAt, true],
    ['finishedAt', job.finishedAt ?? '—', true],
    ['耗时', formatDuration(job, now), true],
    ...(job.resultPath ? [['resultPath', job.resultPath, true] as [string, string, boolean]] : []),
  ];

  return (
    <div className="dsh-detail-content" data-od-id={`dsh-detail-${job.id}`}>
      <div className="dsh-detail-head">
        <div className="dsh-grow">
          <h1>{titleOf(job)}</h1>
          <div className="dsh-detail-tags">
            <span className="dsh-badge">{SOURCE_LABEL[job.source]}</span>
            <span className="dsh-badge">{kind.badge}</span>
            <span className="dsh-badge">{kind.label}</span>
            <span className={`dsh-badge ${job.status}`}>{STATUS_LABEL[job.status]}</span>
          </div>
        </div>
        <span className="dsh-detail-id mono">{job.id}</span>
      </div>

      {active ? (
        <div className="dsh-progress-block" data-od-id={`dsh-progress-${job.id}`}>
          <div className="dsh-progress-stage">
            <span>{job.stage || STATUS_LABEL[job.status]}</span>
            <span className="mono">{job.status === 'queued' && job.queuePos ? `排队 #${job.queuePos}` : `${progress}%`}</span>
          </div>
          <div className="dsh-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <i style={{ width: `${job.status === 'queued' ? 4 : Math.max(4, progress)}%` }} />
          </div>
        </div>
      ) : null}

      <section className="dsh-section" data-od-id="dsh-detail-preview-section">
        <div className="dsh-lbl">产物预览</div>
        <JobPreview job={job} onZoom={onZoom} />
      </section>

      {job.error ? (
        <div className="dsh-error-box" data-od-id={`dsh-error-${job.id}`} role="alert">
          {job.error}
        </div>
      ) : null}

      <section className="dsh-section" data-od-id="dsh-detail-params">
        <div className="dsh-lbl">提交参数（只读快照）</div>
        <div className="dsh-kv">
          {Object.keys(job.params).length ? (
            Object.entries(job.params).map(([key, value]) => (
              <div className="dsh-kv-row" key={key}>
                <div className="dsh-k">{key}</div>
                <div className={`dsh-v${key === 'seed' || key === 'model' || key === 'refVoice' ? ' mono' : ''}`}>{stringifyParam(value)}</div>
              </div>
            ))
          ) : (
            <div className="dsh-params-empty">无参数</div>
          )}
        </div>
      </section>

      <section className="dsh-section" data-od-id="dsh-detail-traces">
        <div className="dsh-lbl">痕迹</div>
        <div className="dsh-kv">
          {traces.map(([key, value, mono]) => (
            <div className="dsh-kv-row" key={key}>
              <div className="dsh-k">{key}</div>
              <div className={`dsh-v${mono ? ' mono' : ''}`}>{value}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="dsh-actions" data-od-id={`dsh-actions-${job.id}`}>
        {active ? <ActionButton action="cancel" job={job} label="取消" busyAction={busyAction} onAction={onAction} /> : null}
        {terminal ? <ActionButton action="retry" job={job} label="重试" busyAction={busyAction} onAction={onAction} /> : null}
        {job.status === 'succeeded' ? (
          <>
            <ActionButton action="import" job={job} label="存入资产库" primary needsPath busyAction={busyAction} onAction={onAction} />
            <ActionButton action="copy" job={job} label="复制路径" needsPath busyAction={busyAction} onAction={onAction} />
            {canReveal ? <ActionButton action="reveal" job={job} label="在访达中显示" needsPath busyAction={busyAction} onAction={onAction} /> : null}
          </>
        ) : null}
        {terminal ? <ActionButton action="delete" job={job} label="删除记录" danger busyAction={busyAction} onAction={onAction} /> : null}
      </div>
      <div className="dsh-delete-note">删除仅移除任务记录，不会删除产物文件。</div>
    </div>
  );
}
