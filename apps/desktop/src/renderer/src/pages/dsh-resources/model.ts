import type { BridgeJob, BridgeSource } from '@bigbotart/shared';

export type DshStatusTab = 'active' | 'done' | 'failed';
export type DshMediaFilter = 'all' | 'video' | 'image' | 'audio';

/** 这个面板聚合所有外部桥接来源：DSH 插件、MCP(remote)、CLI。 */
export const EXTERNAL_SOURCES: readonly BridgeSource[] = ['dsh', 'remote', 'cli'];

export const SOURCE_LABEL: Record<BridgeSource, string> = {
  dsh: 'DSH',
  remote: 'MCP',
  cli: 'CLI',
};

export function isExternalBridgeJob(job: Pick<BridgeJob, 'source'>): boolean {
  return EXTERNAL_SOURCES.includes(job.source);
}

export const KIND_META: Record<BridgeJob['kind'], { media: Exclude<DshMediaFilter, 'all'>; label: string; badge: string }> = {
  'video.shot': { media: 'video', label: '视频镜头', badge: '视频' },
  'image.generate': { media: 'image', label: '图片生成', badge: '图片' },
  'image.edit': { media: 'image', label: '图片编辑', badge: '图片' },
  'audio.tts': { media: 'audio', label: '文生语音', badge: '音频' },
  'audio.dub': { media: 'audio', label: '视频配音', badge: '音频' },
};

export const STATUS_LABEL: Record<BridgeJob['status'], string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已生成',
  failed: '失败',
  cancelled: '已取消',
};

export function mediaOf(job: BridgeJob): Exclude<DshMediaFilter, 'all'> {
  return KIND_META[job.kind].media;
}

export function tabOf(job: BridgeJob): DshStatusTab {
  if (job.status === 'queued' || job.status === 'running') return 'active';
  if (job.status === 'succeeded') return 'done';
  return 'failed';
}

export function titleOf(job: BridgeJob): string {
  const fallback = job.params.prompt ?? job.params.text;
  return job.title.trim() || (typeof fallback === 'string' && fallback.trim()) || job.id;
}

/** 参数来自冻结的 IPC 快照；异常值也不能让搜索或详情页白屏。 */
export function stringifyParam(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function matchesSearch(job: BridgeJob, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [
    titleOf(job),
    job.id,
    job.externalRef ?? '',
    job.error ?? '',
    job.resultPath ?? '',
    stringifyParam(job.params ?? {}),
  ]
    .join(' ')
    .toLocaleLowerCase()
    .includes(needle);
}

/** 合并分页快照与增量事件；同 id 只保留 updatedAt 更新的一份。 */
export function mergeBridgeJobs(current: readonly BridgeJob[], incoming: readonly BridgeJob[]): BridgeJob[] {
  const byId = new Map<string, BridgeJob>();
  for (const job of [...current, ...incoming]) {
    if (!isExternalBridgeJob(job) || job.deleted) continue;
    const old = byId.get(job.id);
    if (!old || job.updatedAt >= old.updatedAt) byId.set(job.id, job);
  }
  return [...byId.values()];
}

export function filterDshJobs(
  jobs: readonly BridgeJob[],
  filters: { tab: DshStatusTab; media: DshMediaFilter; query: string },
): BridgeJob[] {
  return jobs
    .filter(isExternalBridgeJob)
    .filter((job) => tabOf(job) === filters.tab)
    .filter((job) => filters.media === 'all' || mediaOf(job) === filters.media)
    .filter((job) => matchesSearch(job, filters.query))
    .sort((a, b) => {
      const aTime = filters.tab === 'done' ? a.finishedAt ?? a.updatedAt : a.updatedAt;
      const bTime = filters.tab === 'done' ? b.finishedAt ?? b.updatedAt : b.updatedAt;
      return bTime.localeCompare(aTime);
    });
}

export function countDshJobs(
  jobs: readonly BridgeJob[],
  filters: { media: DshMediaFilter; query: string },
): Record<DshStatusTab, number> {
  const base = jobs
    .filter(isExternalBridgeJob)
    .filter((job) => filters.media === 'all' || mediaOf(job) === filters.media)
    .filter((job) => matchesSearch(job, filters.query));
  return {
    active: base.filter((job) => tabOf(job) === 'active').length,
    done: base.filter((job) => tabOf(job) === 'done').length,
    failed: base.filter((job) => tabOf(job) === 'failed').length,
  };
}

export function formatRelativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '—';
  const elapsed = Math.max(0, now - time);
  if (elapsed < 60_000) return '刚刚';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} 分钟前`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} 小时前`;
  return `${Math.floor(elapsed / 86_400_000)} 天前`;
}

export function formatDuration(job: BridgeJob, now = Date.now()): string {
  const start = new Date(job.createdAt).getTime();
  const end = new Date(job.finishedAt ?? (tabOf(job) === 'active' ? new Date(now).toISOString() : job.updatedAt)).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—';
  const seconds = Math.floor((end - start) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
