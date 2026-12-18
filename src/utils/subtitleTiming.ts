import type { SubtitleCue } from '../hooks/useSubtitle';

/**
 * 数据前提：cues 由主进程 loadSubtitle 归一化后传入，`start` / `end` 均为秒，
 * 且已按 `start` 升序排序、无非法项。二分查找沿用该前提，不要在调用方传入
 * 未排序或仍以毫秒/嵌套 data 表示的原始 parseSync 结果。
 * 结束时间为开区间（time < cue.end），因此相邻字幕共享边界时不会同时命中。
 */
export function findSubtitleAtTime(cues: SubtitleCue[], time: number): SubtitleCue | null {
  let low = 0;
  let high = cues.length - 1;
  let candidate = -1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= time) {
      candidate = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (candidate < 0) return null;
  const cue = cues[candidate];
  // End is exclusive so adjacent cues do not both match at a shared boundary.
  return time >= cue.start && time < cue.end ? cue : null;
}
