const { calcPlanProgress, isPlanCheckinDate } = require('./studyPlanProgress');

const ACTIVE_PLAN_SQL = `
  SELECT * FROM study_plans
  WHERE status = 'active'
  ORDER BY created_at DESC, id DESC
  LIMIT 1
`;

const PLAN_CONFLICT_MESSAGE = '学习计划已更新，请刷新后重试';

function hasOwn(value, key) {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

function getCompletedDates(db, planId) {
  return db.prepare(`
    SELECT checkin_date FROM study_plan_checkins
    WHERE plan_id = ? ORDER BY checkin_date
  `).all(planId).map(row => row.checkin_date);
}

/** 原子保存：只有当前计划仍与生成开始时一致，才能替换它。 */
function saveStudyPlan(db, payload) {
  const planData = payload?.planData || payload?.planText || JSON.stringify(payload?.plan || payload?.structuredPlan || {}, null, 2);
  const structuredPlan = payload?.structuredPlan || payload?.plan || {};
  const days = payload?.days || structuredPlan?.days || 7;
  const createdAt = payload?.createdAt || new Date().toISOString();
  if (!planData) throw new Error('学习计划内容不能为空');

  // 缺省 basePlanId 保留给旧版调用方；新渲染进程始终携带生成开始时的基线。
  const guarded = hasOwn(payload, 'basePlanId');
  const basePlanId = guarded ? payload.basePlanId : undefined;
  if (guarded && basePlanId !== null && (!Number.isInteger(basePlanId) || basePlanId <= 0)) {
    throw new Error('学习计划保存基线无效');
  }

  return db.transaction(() => {
    const active = db.prepare(ACTIVE_PLAN_SQL).get();
    if (guarded && (active?.id ?? null) !== basePlanId) throw new Error(PLAN_CONFLICT_MESSAGE);

    const now = new Date().toISOString();
    db.prepare('UPDATE study_plans SET status = ? WHERE status = ?').run('completed', 'active');
    const inserted = db.prepare(`
      INSERT INTO study_plans (plan_data, structured_plan, days, status, progress, created_at, updated_at)
      VALUES (?, ?, ?, 'active', 0, ?, ?)
    `).run(planData, JSON.stringify(structuredPlan), days, createdAt, now);
    return { success: true, planId: Number(inserted.lastInsertRowid) };
  })();
}

function getCurrentStudyPlan(db) {
  const plan = db.prepare(ACTIVE_PLAN_SQL).get();
  if (!plan) return null;
  const completedDates = getCompletedDates(db, plan.id);
  return {
    ...plan,
    // 没有任何日期记录时兼容旧 progress；一旦有真实打卡就只按日期计算。
    progress: completedDates.length > 0
      ? calcPlanProgress(completedDates, plan.days)
      : Math.min(Math.max(plan.progress ?? 0, 0), 100),
    completedDates,
    structuredPlan: plan.structured_plan ? JSON.parse(plan.structured_plan) : null
  };
}

/**
 * date 模式按本地日期幂等打卡；progress 模式仅兼容旧客户端。
 * 计划 ID 检查与写入在同一事务内，避免保存期间计划被替换。
 */
function updatePlanProgress(db, payload) {
  if (!payload || typeof payload !== 'object') throw new Error('计划进度参数无效');
  const requestedPlanId = payload.planId;
  if (requestedPlanId !== undefined && requestedPlanId !== null
    && (!Number.isInteger(requestedPlanId) || requestedPlanId <= 0)) {
    throw new Error('学习计划 ID 无效');
  }

  return db.transaction(() => {
    const plan = db.prepare(ACTIVE_PLAN_SQL).get();
    if (!plan) throw new Error('没有正在执行的学习计划');
    if (requestedPlanId !== undefined && requestedPlanId !== null && plan.id !== requestedPlanId) {
      throw new Error(PLAN_CONFLICT_MESSAGE);
    }

    if (!hasOwn(payload, 'date')) {
      if (!Number.isFinite(payload.progress) || payload.progress < 0 || payload.progress > 100) {
        throw new Error('计划进度必须在 0–100 之间');
      }
      db.prepare('UPDATE study_plans SET progress = ?, updated_at = ? WHERE id = ?')
        .run(payload.progress, new Date().toISOString(), plan.id);
      return { success: true, progress: payload.progress, completedDates: getCompletedDates(db, plan.id) };
    }

    if (!isPlanCheckinDate(payload.date, plan.created_at, plan.days)) {
      throw new Error('只能记录计划周期内且不晚于今天的日期');
    }
    const now = new Date().toISOString();
    const inserted = db.prepare(`
      INSERT OR IGNORE INTO study_plan_checkins (plan_id, checkin_date, source, created_at)
      VALUES (?, ?, 'checkin', ?)
    `).run(plan.id, payload.date, now);
    const completedDates = getCompletedDates(db, plan.id);
    const progress = calcPlanProgress(completedDates, plan.days);
    // 同一天重复打卡不新增记录；进度异常时才校正，避免无意义更新时间。
    if (inserted.changes || plan.progress !== progress) {
      db.prepare('UPDATE study_plans SET progress = ?, updated_at = ? WHERE id = ? AND status = ?')
        .run(progress, now, plan.id, 'active');
    }
    return { success: true, progress, completedDates };
  })();
}

module.exports = { saveStudyPlan, getCurrentStudyPlan, updatePlanProgress, PLAN_CONFLICT_MESSAGE };
