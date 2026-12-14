import { describe, expect, it } from 'vitest';
import type { BridgeJob } from '@bigbotart/shared';
import {
  countDshJobs,
  filterDshJobs,
  formatDuration,
  formatRelativeTime,
  matchesSearch,
  mediaOf,
  mergeBridgeJobs,
  stringifyParam,
  tabOf,
  titleOf,
} from '../model';

function job(patch: Partial<BridgeJob> = {}): BridgeJob {
  return {
    id: 'bridge-1',
    kind: 'image.generate',
    source: 'dsh',
    status: 'running',
    title: '测试图片',
    progress: 0.4,
    stage: '采样中',
    params: { prompt: '金色黄昏', seed: 42 },
    createdAt: '2026-11-13T07:00:00.000Z',
    updatedAt: '2026-11-13T07:01:00.000Z',
    ...patch,
  };
}

describe('生成任务模型', () => {
  it('按契约映射媒体与状态组，取消归入失败', () => {
    expect(mediaOf(job({ kind: 'video.shot' }))).toBe('video');
    expect(mediaOf(job({ kind: 'image.edit' }))).toBe('image');
    expect(mediaOf(job({ kind: 'audio.dub' }))).toBe('audio');
    expect(tabOf(job({ status: 'queued' }))).toBe('active');
    expect(tabOf(job({ status: 'running' }))).toBe('active');
    expect(tabOf(job({ status: 'succeeded' }))).toBe('done');
    expect(tabOf(job({ status: 'failed' }))).toBe('failed');
    expect(tabOf(job({ status: 'cancelled' }))).toBe('failed');
  });

  it('增量合并聚合 DSH / MCP / CLI 外部来源；同 id 保留更新快照', () => {
    const old = job();
    const latest = job({ status: 'succeeded', progress: 1, updatedAt: '2026-11-13T07:02:00.000Z' });
    const other = job({ id: 'remote-1', source: 'remote' });
    const added = job({ id: 'bridge-2', status: 'queued', source: 'cli' });
    expect(mergeBridgeJobs([old], [other, latest, added])).toEqual([latest, other, added]);
    expect(mergeBridgeJobs([latest], [old])).toEqual([latest]);
  });

  it('筛选 MCP(remote) 任务与 DSH/CLI 同列展示', () => {
    const remote = job({ id: 'mcp-image', source: 'remote', status: 'succeeded', kind: 'image.generate' });
    const dsh = job({ id: 'dsh-video', source: 'dsh', status: 'succeeded', kind: 'video.shot' });
    const cli = job({ id: 'cli-audio', source: 'cli', status: 'running', kind: 'audio.tts' });
    expect(filterDshJobs([remote, dsh, cli], { tab: 'done', media: 'all', query: '' }).map((item) => item.id)).toEqual([
      'mcp-image',
      'dsh-video',
    ]);
    expect(filterDshJobs([remote, dsh, cli], { tab: 'active', media: 'all', query: '' }).map((item) => item.id)).toEqual(['cli-audio']);
  });

  it('筛选排序：成功组按 finishedAt 倒序，其余按 updatedAt 倒序', () => {
    const older = job({ id: 'older', status: 'succeeded', finishedAt: '2026-11-13T07:02:00.000Z' });
    const newer = job({ id: 'newer', status: 'succeeded', finishedAt: '2026-11-13T07:03:00.000Z' });
    const active = job({ id: 'active', status: 'running' });
    expect(filterDshJobs([older, active, newer], { tab: 'done', media: 'all', query: '' }).map((item) => item.id)).toEqual(['newer', 'older']);
    expect(filterDshJobs([older, active, newer], { tab: 'active', media: 'all', query: '' }).map((item) => item.id)).toEqual(['active']);
  });

  it('搜索覆盖标题、id、externalRef、错误、产物路径与参数 JSON', () => {
    const target = job({
      id: 'bridge-search-id',
      title: '黄昏镜头',
      externalRef: 'session:abc turn 7',
      error: 'ENGINE_REJECTED',
      resultPath: '/tmp/outputs/dsh/river.png',
      params: { prompt: '河谷', nested: { seed: 90817 } },
    });
    for (const query of ['黄昏', 'SEARCH-ID', 'turn 7', 'engine_rejected', 'river.png', '90817']) {
      expect(matchesSearch(target, query), query).toBe(true);
    }
    expect(matchesSearch(target, '不存在')).toBe(false);
    expect(matchesSearch(target, '  ')).toBe(true);
  });

  it('状态计数沿用类型与搜索条件', () => {
    const jobs = [
      job({ id: 'a', status: 'running' }),
      job({ id: 'b', status: 'succeeded', kind: 'video.shot', title: '视频产物' }),
      job({ id: 'c', status: 'failed', kind: 'audio.tts', title: '失败旁白' }),
      job({ id: 'd', status: 'cancelled', kind: 'image.edit', title: '取消修图' }),
      job({ id: 'e', source: 'cli', status: 'running' }),
    ];
    expect(countDshJobs(jobs, { media: 'all', query: '' })).toEqual({ active: 2, done: 1, failed: 2 });
    expect(countDshJobs(jobs, { media: 'image', query: '' })).toEqual({ active: 2, done: 0, failed: 1 });
    expect(countDshJobs(jobs, { media: 'all', query: '旁白' })).toEqual({ active: 0, done: 0, failed: 1 });
  });

  it('标题、参数与时间显示对异常输入有明确兜底', () => {
    expect(titleOf(job({ title: ' ', params: { text: '旁白正文' } }))).toBe('旁白正文');
    expect(titleOf(job({ title: ' ', params: {} }))).toBe('bridge-1');
    expect(stringifyParam({ a: 1 })).toBe('{"a":1}');
    expect(stringifyParam(undefined)).toBe('undefined');
    expect(formatRelativeTime('2026-11-13T07:00:00.000Z', Date.parse('2026-11-13T07:05:00.000Z'))).toBe('5 分钟前');
    expect(formatRelativeTime('bad')).toBe('—');
    expect(formatDuration(job({ finishedAt: '2026-11-13T07:01:05.000Z' }))).toBe('1 分 5 秒');
    expect(formatDuration(job(), Date.parse('2026-11-13T07:00:30.000Z'))).toBe('30 秒');
  });
});
