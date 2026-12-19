/**
 * 学习统计的纯计算工具。
 *
 * 单独抽成模块是为了可单测：组件只负责渲染，比例/文案计算在这里完成。
 */
import type { HighlightsStats } from '../types/highlight';

export type MasteryLevel = 'learning' | 'reviewed' | 'mastered' | 'archived';

export interface MasterySegment {
  level: MasteryLevel;
  label: string;
  count: number;
  /** 占总数的百分比，0-100，已四舍五入 */
  percent: number;
}

export interface MasteryDistribution {
  total: number;
  segments: MasterySegment[];
}

const LEVEL_LABEL: Record<MasteryLevel, string> = {
  learning: '学习中',
  reviewed: '已复习',
  mastered: '已掌握',
  archived: '已归档'
};

/**
 * 把 HighlightsStats 拆成四个状态的占比。
 *
 * - 学习状态与到期数量分别统计，到期的已复习或已掌握卡片仍保持原学习状态。
 * - total 为 0 时返回全 0 段，percent 全为 0。
 */
export const buildMasteryDistribution = (
  stats: Partial<HighlightsStats> | null | undefined
): MasteryDistribution => {
  const total = Math.max(0, stats?.totalHighlights ?? 0);

  // total 为 0 说明没有任何数据（或后端字段不一致），直接返回全 0，
  // 避免出现「总数 0 但学习中 40」这种自相矛盾的展示。
  if (total === 0) {
    return {
      total: 0,
      segments: (['learning', 'reviewed', 'mastered', 'archived'] as MasteryLevel[]).map((level) => ({
        level,
        label: LEVEL_LABEL[level],
        count: 0,
        percent: 0
      }))
    };
  }

  const reviewed = Math.max(0, stats?.reviewedHighlights ?? 0);
  const archived = Math.max(0, stats?.archivedHighlights ?? 0);
  const mastered = Math.max(0, stats?.masteredHighlights ?? 0);
  const learning = Math.max(0, stats?.learningHighlights ?? total - reviewed - archived - mastered);

  const raw: Array<{ level: MasteryLevel; count: number }> = [
    { level: 'learning', count: learning },
    { level: 'reviewed', count: reviewed },
    { level: 'mastered', count: mastered },
    { level: 'archived', count: archived }
  ];

  const segments: MasterySegment[] = raw.map(({ level, count }) => ({
    level,
    label: LEVEL_LABEL[level],
    count,
    percent: total > 0 ? Math.round((count / total) * 100) : 0
  }));

  return { total, segments };
};

/** 掌握率：已掌握 / 总数，总数 0 时返回 0 */
export const calcMasteryRate = (stats: Partial<HighlightsStats> | null | undefined): number => {
  const total = stats?.totalHighlights ?? 0;
  if (total <= 0) return 0;
  return Math.round(((stats?.masteredHighlights ?? 0) / total) * 100);
};

/** 把秒数格式化成 "1h 5m" / "42m" */
export const formatDuration = (seconds: number): string => {
  if (!seconds || seconds <= 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const suffix = s > 0 ? ` ${s}s` : '';
  if (h > 0) return `${h}h ${m}m${suffix}`;
  if (m > 0) return `${m}m${suffix}`;
  return `${s}s`;
};

/** 本地自然日密钥，避免 UTC 日期在午夜附近错一天。 */
export const formatLocalDate = (date: Date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/** 校验 YYYY-MM-DD 是否为真实本地日历日期，并返回跨夏令时稳定的日序号。 */
export const parseLocalDate = (value: string): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
};

/**
 * 根据计划创建时间推算「今天是第几天」。
 * 返回 1..days 之间的整数；createdAt 缺失或非法时返回 1。
 * 只比较本地年月日，不使用 24 小时毫秒差，避免夏令时偏移。
 */
export const calcPlanDayIndex = (createdAt: string | undefined, days: number, today: Date = new Date()): number => {
  const safeDays = Math.max(1, Math.floor(days) || 1);
  if (!createdAt) return 1;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return 1;
  const start = parseLocalDate(formatLocalDate(created));
  const current = parseLocalDate(formatLocalDate(today));
  if (start === null || current === null) return 1;
  const diffDays = current - start;
  return Math.min(Math.max(diffDays + 1, 1), safeDays);
};

/** 实际进度只按去重后的打卡日期计算，跳过的日期不补算。 */
export const calcPlanProgress = (completedDates: readonly string[], days: number): number => {
  const safeDays = Math.max(1, Math.floor(days) || 1);
  const completed = new Set(completedDates.filter(date => parseLocalDate(date) !== null)).size;
  return Math.round((Math.min(completed, safeDays) / safeDays) * 100);
};

/** 日期必须位于计划周期内，且不能记录未来。 */
export const isPlanCheckinDate = (
  date: string,
  createdAt: string | undefined,
  days: number,
  today: Date = new Date()
): boolean => {
  const target = parseLocalDate(date);
  const todayKey = parseLocalDate(formatLocalDate(today));
  if (target === null || todayKey === null || !createdAt) return false;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  const start = parseLocalDate(formatLocalDate(created));
  const safeDays = Math.max(1, Math.floor(days) || 1);
  return start !== null && target >= start && target <= todayKey && target < start + safeDays;
};
