/** @jest-environment node */
const {
  formatLocalDate, parseLocalDate, addLocalDays, calcPlanDayIndex, calcPlanProgress, isPlanCheckinDate
} = require('./studyPlanProgress');

describe('学习计划本地日期', () => {
  it('以本地年月日生成日期密钥并拒绝不存在的日期', () => {
    expect(formatLocalDate(new Date(2026, 0, 2, 23, 59))).toBe('2026-01-02');
    expect(parseLocalDate('2026-02-30')).toBeNull();
    expect(parseLocalDate('2026-02-28')).not.toBeNull();
    expect(addLocalDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addLocalDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('按本地日序号计算第几天，不使用 24 小时毫秒差', () => {
    const createdAt = new Date(2026, 2, 7, 23, 30).toISOString();
    expect(calcPlanDayIndex(createdAt, 7, new Date(2026, 2, 10, 0, 1))).toBe(4);
  });

  it('真实进度按去重日期计算，跳过日期不补算', () => {
    expect(calcPlanProgress(['2026-01-03'], 7)).toBe(14);
    expect(calcPlanProgress(['2026-01-03', '2026-01-03', '2026-01-05'], 7)).toBe(29);
    expect(calcPlanProgress(['bad', '2026-02-30'], 7)).toBe(0);
  });

  it('只允许计划周期内且不晚于今天的打卡日期', () => {
    const createdAt = new Date(2026, 0, 1, 22).toISOString();
    const today = new Date(2026, 0, 3, 9);
    expect(isPlanCheckinDate('2026-01-01', createdAt, 7, today)).toBe(true);
    expect(isPlanCheckinDate('2026-01-03', createdAt, 7, today)).toBe(true);
    expect(isPlanCheckinDate('2025-12-31', createdAt, 7, today)).toBe(false);
    expect(isPlanCheckinDate('2026-01-04', createdAt, 7, today)).toBe(false);
    expect(isPlanCheckinDate('2026-01-08', createdAt, 7, today)).toBe(false);
  });
});
