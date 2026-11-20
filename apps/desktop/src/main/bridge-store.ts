/**
 * 外部媒体任务索引。真源是 ~/.bigbotart/dsh-jobs.json，不投射成项目或画布节点。
 * 只管理元数据；删除记录绝不删除 outputs/ 下的用户产物。
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  BridgeJob,
  BridgeJobRequest,
  BridgeListFilter,
  BridgeJobPage,
  BridgeStatus,
} from '@bigbotart/shared';
import { DATA_DIR } from './workspace-paths';
import type { DebugLogger } from './logger';

const TERMINAL = new Set<BridgeStatus>(['succeeded', 'failed', 'cancelled']);
const MAX_HISTORY = 1000;

/** 内部归属不暴露到 RPC；用于避免另一个存活 App 实例的任务被误收口。 */
type StoredBridgeJob = BridgeJob & { _ownerPid?: number };

interface BridgeJobFile {
  version: 1;
  jobs: StoredBridgeJob[];
  /** 删除 tombstone 防止另一实例的旧内存副本在下次合并时复活记录。 */
  tombstones?: Record<string, string>;
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function publicJob(job: StoredBridgeJob): BridgeJob {
  const { _ownerPid: _internal, ...publicValue } = job;
  return copy(publicValue);
}

function processAlive(pid: number | undefined): boolean {
  // 同 PID 的新 Store 视为新实例（也兼容单测）；真实另一个 App 的 PID 必不同。
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function isBridgeTerminal(status: BridgeStatus): boolean {
  return TERMINAL.has(status);
}

const LOCK_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4));

/** 跨进程读－合并－写必须由同一把原子锁包住；否则两个 PID 同时 rename 仍会互相覆盖。 */
function acquireFileLock(file: string): () => void {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lock);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        // 进程崩溃留下的锁不能永久阻塞；正常 JSON 索引写入远短于 10 秒。
        if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock);
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
      }
      if (Date.now() >= deadline) throw new Error('DSH 任务索引正被另一个实例写入，请稍后重试');
      Atomics.wait(LOCK_WAIT_ARRAY, 0, 0, 10);
    }
  }
}

export class BridgeJobStore {
  private jobs: StoredBridgeJob[] = [];
  private tombstones: Record<string, string> = {};
  private dirtyIds = new Set<string>();
  private corruptBackupNeeded = false;
  /** 每次变化推送完整单条快照，IPC / WebSocket 共用。 */
  onChange: ((job: BridgeJob) => void) | null = null;

  constructor(
    private readonly file = join(DATA_DIR, 'dsh-jobs.json'),
    private readonly logger?: Pick<DebugLogger, 'log'>,
  ) {
    this.load();
  }

  private readDisk(reportError: boolean): BridgeJobFile | null {
    if (!existsSync(this.file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<BridgeJobFile>;
      return {
        version: 1,
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        tombstones: parsed.tombstones && typeof parsed.tombstones === 'object' ? parsed.tombstones : {},
      };
    } catch (e) {
      if (reportError) this.logger?.log('error', `[bridge] 任务索引读取失败:${(e as Error).message};首次写入前备份原文件`);
      return null;
    }
  }

  private load(): void {
    const parsed = this.readDisk(true);
    this.corruptBackupNeeded = existsSync(this.file) && !parsed;
    this.jobs = parsed?.jobs ?? [];
    this.tombstones = parsed?.tombstones ?? {};
    /* RenderQueue 与 TTS 子进程不跨应用重启恢复；但另一个 PID 仍存活时，不能抢标它的任务。 */
    const now = new Date().toISOString();
    let changed = false;
    for (const job of this.jobs) {
      if (!isBridgeTerminal(job.status) && !processAlive(job._ownerPid)) {
        job.status = 'failed';
        job.stage = '应用重启，任务已中断';
        job.error = 'BigBotArt 重启前任务仍在进行；原引擎进程未恢复。可用冻结参数重试。';
        job.updatedAt = now;
        job.finishedAt = now;
        delete job.queuePos;
        this.dirtyIds.add(job.id);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** 整文件写入前合并其他实例的新增/更新，删除以 tombstone 为准。 */
  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const release = acquireFileLock(this.file);
    try {
      if (this.corruptBackupNeeded && existsSync(this.file)) {
        const backup = `${this.file}.corrupt-${Date.now()}.bak`;
        try {
          copyFileSync(this.file, backup);
          this.logger?.log('warn', `[bridge] 损坏索引已备份:${backup}`);
        } catch (e) {
          this.logger?.log('error', `[bridge] 损坏索引备份失败，拒绝覆盖:${(e as Error).message}`);
          throw e;
        }
        this.corruptBackupNeeded = false;
      }
      const disk = this.readDisk(false);
      const tombstones = { ...this.tombstones, ...(disk?.tombstones ?? {}) };
      const byId = new Map<string, StoredBridgeJob>();
      for (const job of disk?.jobs ?? []) byId.set(job.id, job);
      for (const job of this.jobs) {
        const old = byId.get(job.id);
        if (!old || this.dirtyIds.has(job.id) || job.updatedAt > old.updatedAt) byId.set(job.id, job);
      }
      this.jobs = [...byId.values()].filter((job) => !tombstones[job.id]);
      this.tombstones = tombstones;
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, jobs: this.jobs, tombstones } satisfies BridgeJobFile, null, 2));
      renameSync(tmp, this.file);
      this.dirtyIds.clear();
    } finally {
      release();
    }
  }

  private emit(job: StoredBridgeJob): void {
    this.onChange?.(publicJob(job));
  }

  create(req: BridgeJobRequest, params: Record<string, unknown>, title: string): BridgeJob {
    const now = new Date().toISOString();
    const job: StoredBridgeJob = {
      id: `bridge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind: req.kind,
      source: req.source,
      status: 'queued',
      title: title.trim() || req.kind,
      progress: 0,
      stage: '等待执行',
      params: copy(params),
      ...(req.inputs ? { inputs: copy(req.inputs) } : {}),
      ...(req.externalRef?.trim() ? { externalRef: req.externalRef.trim() } : {}),
      createdAt: now,
      updatedAt: now,
      _ownerPid: process.pid,
    };
    this.jobs.push(job);
    this.dirtyIds.add(job.id);
    /* 只裁掉最老的终态索引；文件不动。在途任务永远不会因历史裁剪而丢失。 */
    if (this.jobs.length > MAX_HISTORY) {
      const overflow = this.jobs.length - MAX_HISTORY;
      const removable = this.jobs.filter((j) => isBridgeTerminal(j.status)).slice(0, overflow);
      const ids = new Set(removable.map((j) => j.id));
      for (const old of removable) this.tombstones[old.id] = now;
      this.jobs = this.jobs.filter((j) => !ids.has(j.id));
    }
    this.save();
    this.emit(job);
    return publicJob(job);
  }

  get(id: string): BridgeJob | null {
    const job = this.jobs.find((j) => j.id === id);
    return job ? publicJob(job) : null;
  }

  /** 队列投影只需要在途集合，避免每次队列通知都重写全部历史。 */
  active(): BridgeJob[] {
    return this.jobs.filter((job) => !isBridgeTerminal(job.status)).map(publicJob);
  }

  patch(id: string, patch: Partial<BridgeJob>): BridgeJob {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`DSH 任务不存在:${id}`);
    const terminalBefore = isBridgeTerminal(job.status);
    /* 取消/失败已是终态时，迟到的不同状态事件整条忽略，不能形成「已取消但有成功产物」。 */
    if (terminalBefore && patch.status && patch.status !== job.status) return publicJob(job);
    const next = { ...job, ...copy(patch), id: job.id, updatedAt: new Date().toISOString() };
    if (isBridgeTerminal(next.status)) {
      next.finishedAt = next.finishedAt ?? next.updatedAt;
      delete next.queuePos;
    }
    Object.assign(job, next);
    this.dirtyIds.add(id);
    this.save();
    this.emit(job);
    return publicJob(job);
  }

  list(filter: BridgeListFilter = {}): BridgeJobPage {
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 100)));
    const all = this.jobs
      .filter((j) => !filter.source || j.source === filter.source)
      .filter((j) => !filter.status || j.status === filter.status)
      .filter((j) => !filter.kind || j.kind === filter.kind)
      .map(publicJob)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { jobs: all.slice(offset, offset + limit), total: all.length, hasMore: offset + limit < all.length };
  }

  remove(id: string): { ok: boolean; job?: BridgeJob; error?: string } {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return { ok: false, error: 'DSH 任务不存在或记录已删除' };
    if (!isBridgeTerminal(job.status)) return { ok: false, error: '在途任务不能直接删除，请先取消' };
    const now = new Date().toISOString();
    this.tombstones[id] = now;
    this.jobs = this.jobs.filter((j) => j.id !== id);
    this.save();
    this.onChange?.({ ...publicJob(job), updatedAt: now, deleted: true });
    return { ok: true, job: publicJob(job) };
  }
}
