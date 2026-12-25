import type { SubtitleCue } from '../hooks/useSubtitle';

const upperBoundStart = (cues: readonly SubtitleCue[], time: number): number => {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= time) low = mid + 1;
    else high = mid;
  }
  return low;
};

/**
 * 数据前提：cues 由主进程 loadSubtitle 归一化后传入，`start` / `end` 均为秒，
 * 且已按 `start` 升序排序。结束时间为开区间（time < cue.end），因此相邻字幕
 * 共享边界时不会同时命中。返回顺序始终与原始 cue 顺序一致。
 */
export function findSubtitleCuesAtTime(cues: readonly SubtitleCue[], time: number): SubtitleCue[] {
  if (!Number.isFinite(time)) return [];
  const end = upperBoundStart(cues, time);
  const active: SubtitleCue[] = [];
  for (let index = end - 1; index >= 0; index--) {
    const cue = cues[index];
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end)) continue;
    if (cue.start <= time && time < cue.end) active.push(cue);
  }
  return active.reverse();
}

/**
 * 重叠时优先 start 最大的有效 cue。若最后一条候选已经结束，则继续向前查找
 * 仍覆盖当前时间的长字幕，而不是错误地返回 null。
 */
export function findSubtitleAtTime(cues: readonly SubtitleCue[], time: number): SubtitleCue | null {
  if (!Number.isFinite(time)) return null;
  const end = upperBoundStart(cues, time);
  for (let index = end - 1; index >= 0; index--) {
    const cue = cues[index];
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end)) continue;
    if (cue.start <= time && time < cue.end) return cue;
  }
  return null;
}
