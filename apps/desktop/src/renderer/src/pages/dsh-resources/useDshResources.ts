import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BridgeJob } from '@bigbotart/shared';
import {
  countDshJobs,
  errorMessage,
  filterDshJobs,
  isExternalBridgeJob,
  mergeBridgeJobs,
  type DshMediaFilter,
  type DshStatusTab,
} from './model';

export type DshJobAction = 'cancel' | 'retry' | 'import' | 'copy' | 'reveal' | 'delete';

export interface DshNotice {
  tone: 'ok' | 'error';
  text: string;
}

/** 生成任务页唯一容器：聚合 DSH / MCP / CLI 外部任务，分页、订阅、筛选与操作都在这里。 */
export function useDshResources() {
  const [jobs, setJobs] = useState<BridgeJob[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [limit, setLimit] = useState(100);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 这个面板现在主要用来回看外部生成结果，默认停在「已生成」；在途/失败各有点击入口。
  const [tab, setTab] = useState<DshStatusTab>('done');
  const [media, setMedia] = useState<DshMediaFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoomJobId, setZoomJobId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<DshNotice | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const aliveRef = useRef(false);
  const requestRef = useRef(0);

  const notify = useCallback((text: string, tone: DshNotice['tone'] = 'ok') => {
    if (aliveRef.current) setNotice({ text, tone });
  }, []);

  const loadPage = useCallback(
    async (nextLimit: number, more: boolean) => {
      const requestId = ++requestRef.current;
      if (more) setLoadingMore(true);
      else setLoading(true);
      setLoadError(null);
      try {
        // 不按 source 过滤：DSH / MCP(remote) / CLI 都聚到这个面板。
        const page = await window.bigbotart.bridgeList({ limit: nextLimit });
        if (!aliveRef.current || requestId !== requestRef.current) return;
        setJobs((current) => mergeBridgeJobs(current, page.jobs));
        setTotal(page.total);
        setHasMore(page.hasMore);
        setLimit(nextLimit);
      } catch (error) {
        console.error('加载生成任务失败', error);
        if (aliveRef.current && requestId === requestRef.current) setLoadError(errorMessage(error));
      } finally {
        if (aliveRef.current && requestId === requestRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    aliveRef.current = true;
    const unsubscribe = window.bigbotart.onBridgeChanged((job) => {
      if (!isExternalBridgeJob(job)) return;
      if (job.deleted) {
        setJobs((current) => current.filter((item) => item.id !== job.id));
        setTotal((current) => Math.max(0, current - 1));
        return;
      }
      setJobs((current) => mergeBridgeJobs(current, [job]));
    });
    void loadPage(100, false);
    return () => {
      aliveRef.current = false;
      requestRef.current += 1;
      unsubscribe();
    };
  }, [loadPage]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.tone === 'error' ? 6000 : 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!zoomJobId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoomJobId(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [zoomJobId]);

  const visibleJobs = useMemo(() => filterDshJobs(jobs, { tab, media, query }), [jobs, tab, media, query]);
  const counts = useMemo(() => countDshJobs(jobs, { media, query }), [jobs, media, query]);
  const selectedJob = visibleJobs.find((job) => job.id === selectedId) ?? visibleJobs[0] ?? null;
  const zoomJob = jobs.find((job) => job.id === zoomJobId && isExternalBridgeJob(job)) ?? null;

  const runAction = useCallback(
    async (action: DshJobAction, job: BridgeJob) => {
      if (busyAction) return;
      if (action === 'delete') {
        const confirmed = window.confirm(`确定删除「${job.title || job.id}」的任务记录吗？\n只删除记录，不会删除产物文件。`);
        if (!confirmed) return;
      }
      if ((action === 'import' || action === 'copy' || action === 'reveal') && !job.resultPath) {
        notify('这条任务没有产物路径', 'error');
        return;
      }

      const busyKey = `${action}:${job.id}`;
      setBusyAction(busyKey);
      try {
        if (action === 'cancel') {
          const result = await window.bigbotart.bridgeCancel(job.id);
          if (!result.ok || !result.job) {
            notify(result.error ?? '取消失败：未返回任务快照', 'error');
            return;
          }
          setJobs((current) => mergeBridgeJobs(current, [result.job!]));
          setSelectedId(result.job.id);
          setTab('failed');
          notify('已取消任务');
          return;
        }
        if (action === 'retry') {
          const result = await window.bigbotart.bridgeRetry(job.id);
          setJobs((current) => mergeBridgeJobs(current, [result.job]));
          setSelectedId(result.jobId);
          setTab('active');
          notify('已用冻结参数重新入队');
          return;
        }
        if (action === 'delete') {
          const result = await window.bigbotart.bridgeDelete(job.id);
          if (!result.ok) {
            notify(result.error ?? '删除任务记录失败', 'error');
            return;
          }
          // onBridgeChanged(deleted) 已同步扣 total；这里只处理选中态，避免本页扣两次。
          setJobs((current) => current.filter((item) => item.id !== job.id));
          setSelectedId(null);
          setZoomJobId(null);
          notify('已删除任务记录，产物文件保留');
          return;
        }
        if (action === 'import') {
          const result = await window.bigbotart.importAssets({ paths: [job.resultPath!] });
          const details = result.failed.map((item) => `${item.name}: ${item.error}`).join('；');
          if (result.failed.length) {
            notify(
              result.assets.length
                ? `已入库 ${result.assets.length} 项，另有 ${result.failed.length} 项失败：${details}`
                : `存入资产库失败：${details}`,
              'error',
            );
          } else if (result.assets.length) {
            notify(`已存入资产库：${result.assets.map((asset) => asset.name).join('、')}`);
          } else {
            notify('资产库未新增记录', 'error');
          }
          return;
        }
        if (action === 'copy') {
          await navigator.clipboard.writeText(job.resultPath!);
          notify('已复制产物路径');
          return;
        }
        const result = await window.bigbotart.revealInFinder({ path: job.resultPath! });
        if (!result.ok) notify(result.error ?? '无法在访达中显示该文件', 'error');
        else notify('已在访达中显示');
      } catch (error) {
        console.error(`生成任务操作失败:${action}`, error);
        notify(`${action === 'import' ? '存入资产库' : '操作'}失败：${errorMessage(error)}`, 'error');
      } finally {
        if (aliveRef.current) setBusyAction(null);
      }
    },
    [busyAction, notify],
  );

  return {
    jobs,
    visibleJobs,
    counts,
    total,
    hasMore,
    loading,
    loadingMore,
    loadError,
    tab,
    media,
    query,
    selectedJob,
    zoomJob,
    busyAction,
    notice,
    now,
    setTab,
    setMedia,
    setQuery,
    setSelectedId,
    setZoomJobId,
    onAction: (action: DshJobAction, job: BridgeJob) => void runAction(action, job),
    reload: () => void loadPage(100, false),
    loadMore: () => {
      if (!loading && !loadingMore && hasMore) void loadPage(limit + 100, true);
    },
  };
}

export type DshResourcesController = ReturnType<typeof useDshResources>;
