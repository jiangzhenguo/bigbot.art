import type { BridgeJob } from '@bigbotart/shared';
import { formatRelativeTime, KIND_META, SOURCE_LABEL, STATUS_LABEL, titleOf } from './model';
import { JobThumbnail } from './JobMedia';
import type { DshJobAction } from './useDshResources';

interface JobCardProps {
  job: BridgeJob;
  selected: boolean;
  now: number;
  busyAction: string | null;
  onSelect: (id: string) => void;
  onAction: (action: DshJobAction, job: BridgeJob) => void;
}

export function JobCard({ job, selected, now, busyAction, onSelect, onAction }: JobCardProps) {
  const kind = KIND_META[job.kind];
  const progress = Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
  const fileName = job.resultPath?.replace(/\\/g, '/').split('/').pop();
  return (
    <article className={`dsh-job-card${selected ? ' on' : ''}`} data-od-id={`dsh-job-${job.id}`}>
      <button
        type="button"
        className="dsh-job-select"
        data-od-id={`dsh-select-${job.id}`}
        aria-pressed={selected}
        onClick={() => onSelect(job.id)}
      >
        <JobThumbnail job={job} />
        <span className="dsh-job-body">
          <span className="dsh-job-title">{titleOf(job)}</span>
          <span className="dsh-job-sub">{job.stage || STATUS_LABEL[job.status]}</span>
          <span className="dsh-job-meta">
            <span className="dsh-badge">{SOURCE_LABEL[job.source]}</span>
            <span className="dsh-badge">{kind.badge}</span>
            <span className={`dsh-badge ${job.status}`}>{STATUS_LABEL[job.status]}</span>
            {job.status === 'running' ? <span className="dsh-job-pct">{progress}%</span> : null}
            {job.status === 'queued' && job.queuePos ? <span>排队 #{job.queuePos}</span> : null}
            {job.status === 'succeeded' && fileName ? <span className="dsh-job-file">{fileName}</span> : null}
            {job.executionMode && job.executionMode !== 'real' ? (
              <span className={`dsh-mode-tag ${job.executionMode}`}>
                {job.executionMode === 'mock' ? '演示产物' : 'dry-run 占位'}
              </span>
            ) : null}
          </span>
          {job.error && (job.status === 'failed' || job.status === 'cancelled') ? <span className="dsh-job-error">{job.error}</span> : null}
          <span className="dsh-job-foot">
            <span>{formatRelativeTime(job.updatedAt, now)}</span>
            <span className="mono">{job.id}</span>
          </span>
        </span>
      </button>
      {job.status === 'succeeded' ? (
        <div className="dsh-card-actions">
          <button
            type="button"
            className="dsh-btn dsh-btn-p dsh-btn-sm"
            data-od-id={`dsh-card-import-${job.id}`}
            disabled={busyAction !== null}
            onClick={() => onAction('import', job)}
          >
            {busyAction === `import:${job.id}` ? '正在入库…' : '存入资产库'}
          </button>
          <button
            type="button"
            className="dsh-btn dsh-btn-g dsh-btn-sm dsh-danger"
            data-od-id={`dsh-card-delete-${job.id}`}
            disabled={busyAction !== null}
            onClick={() => onAction('delete', job)}
          >
            删除记录
          </button>
        </div>
      ) : null}
    </article>
  );
}
