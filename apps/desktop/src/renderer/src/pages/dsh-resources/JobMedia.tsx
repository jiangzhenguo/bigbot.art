import { SafeImage } from '../../components/SafeImage';
import { outputUrlOf, VideoPoster } from '../canvas/media';
import type { BridgeJob } from '@bigbotart/shared';
import { mediaOf, titleOf } from './model';

export function JobThumbnail({ job }: { job: BridgeJob }) {
  const media = mediaOf(job);
  // 配音任务在筛选中归入音频，但主产物是带旁白的 MP4，必须用视频解码器。
  const previewMedia = job.kind === 'audio.dub' ? 'video' : media;
  const src = job.resultPath ? outputUrlOf(job.resultPath) : null;
  const statusClass = job.status === 'running' ? 'run' : job.status === 'queued' ? 'queue' : job.status === 'succeeded' ? 'ok' : 'err';
  return (
    <span className="dsh-job-thumb" data-od-id={`dsh-thumb-${job.id}`}>
      <span className={`dsh-status-dot ${statusClass}`} aria-hidden="true" />
      {src && previewMedia === 'image' ? (
        <SafeImage src={src} alt={titleOf(job)} loading="lazy" fill style={{ objectFit: 'cover' }} />
      ) : src && previewMedia === 'video' ? (
        <VideoPoster src={src} alt={titleOf(job)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        <span className="dsh-thumb-placeholder">
          {media === 'audio' ? '音频' : media === 'video' ? '视频' : '图片'}
          <small>{src ? '已生成' : job.status === 'running' ? '生成中' : job.status === 'queued' ? '排队中' : '尚无产物'}</small>
        </span>
      )}
    </span>
  );
}

export function JobPreview({ job, onZoom }: { job: BridgeJob; onZoom: (job: BridgeJob) => void }) {
  const media = mediaOf(job);
  // 配音任务在筛选中归入音频，但主产物是带旁白的 MP4，必须用视频解码器。
  const previewMedia = job.kind === 'audio.dub' ? 'video' : media;
  const src = job.resultPath ? outputUrlOf(job.resultPath) : null;
  const busy = job.status === 'queued' || job.status === 'running';
  const emptyText = busy ? (job.status === 'queued' ? '排队中，尚无产物预览' : '生成中，尚无产物预览') : '暂无产物预览';

  let content: React.ReactNode;
  if (!src) {
    content = <div className="dsh-preview-empty">{emptyText}</div>;
  } else if (media === 'image') {
    content = (
      <button
        type="button"
        className="dsh-image-zoom"
        data-od-id={`dsh-zoom-open-${job.id}`}
        aria-label="放大图片预览"
        onClick={() => onZoom(job)}
      >
        <SafeImage src={src} alt={titleOf(job)} fill style={{ objectFit: 'contain' }} />
        <span className="dsh-zoom-hint" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-3.2-3.2M11 8v6M8 11h6" />
          </svg>
          放大
        </span>
      </button>
    );
  } else if (previewMedia === 'video') {
    content = <video className="dsh-video-player" src={src} controls preload="metadata" aria-label={titleOf(job)} />;
  } else {
    content = (
      <div className="dsh-audio-player">
        <span className="dsh-audio-label">真实音频产物</span>
        <audio src={src} controls preload="metadata" aria-label={titleOf(job)} />
      </div>
    );
  }

  return (
    <div className={`dsh-preview ${media}`} data-od-id={`dsh-preview-${job.id}`}>
      <div className="dsh-preview-media">{content}</div>
      <div className="dsh-preview-cap">
        {src ? titleOf(job) : '产物路径将在任务完成后显示'}
        {job.resultPath ? <div className="dsh-preview-path">{job.resultPath}</div> : null}
      </div>
    </div>
  );
}
