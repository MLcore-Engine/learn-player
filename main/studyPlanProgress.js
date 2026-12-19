/** 学习计划的本地自然日与真实打卡计算（主进程版，与渲染端规则一致）。 */
const MS_PER_DAY = 86400000;

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 返回跨夏令时稳定的日序号；非法日期返回 null。 */
function parseLocalDate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

function addLocalDays(value, amount) {
  const key = parseLocalDate(value);
  if (key === null) return null;
  const date = new Date(key * MS_PER_DAY);
  return formatLocalDate(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + amount));
}

function calcPlanDayIndex(createdAt, days, today = new Date()) {
  const safeDays = Math.max(1, Math.floor(days) || 1);
  if (!createdAt) return 1;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return 1;
  const start = parseLocalDate(formatLocalDate(created));
  const current = parseLocalDate(formatLocalDate(today));
  if (start === null || current === null) return 1;
  return Math.min(Math.max(current - start + 1, 1), safeDays);
}

function calcPlanProgress(completedDates, days) {
  const safeDays = Math.max(1, Math.floor(days) || 1);
  const validDates = Array.isArray(completedDates)
    ? completedDates.filter(date => parseLocalDate(date) !== null)
    : [];
  const completed = new Set(validDates).size;
  return Math.round((Math.min(completed, safeDays) / safeDays) * 100);
}

function isPlanCheckinDate(value, createdAt, days, today = new Date()) {
  const target = parseLocalDate(value);
  const current = parseLocalDate(formatLocalDate(today));
  if (target === null || current === null || !createdAt) return false;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  const start = parseLocalDate(formatLocalDate(created));
  const safeDays = Math.max(1, Math.floor(days) || 1);
  return start !== null && target >= start && target <= current && target < start + safeDays;
}

module.exports = { formatLocalDate, parseLocalDate, addLocalDays, calcPlanDayIndex, calcPlanProgress, isPlanCheckinDate };
