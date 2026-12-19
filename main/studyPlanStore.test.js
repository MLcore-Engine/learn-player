/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initializeDatabase } = require('./database');
const { saveStudyPlan, getCurrentStudyPlan, updatePlanProgress } = require('./studyPlanStore');
const { formatLocalDate } = require('./studyPlanProgress');

function nativeBindingAvailable() {
  try {
    const Database = require('better-sqlite3');
    const probe = new Database(':memory:');
    probe.close();
    return true;
  } catch (error) {
    console.warn('[studyPlanStore.test] better-sqlite3 原生绑定不可用，跳过测试：' + error.message);
    return false;
  }
}

const d = nativeBindingAvailable() ? describe : describe.skip;

d('学习计划保存 guard 与逐日打卡', () => {
  let dir;
  let db;

  beforeEach(() => {
    const Database = require('better-sqlite3');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-plan-store-'));
    db = new Database(path.join(dir, 'plans.db'));
    initializeDatabase(db);
  });

  afterEach(() => {
    try { db.close(); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const payload = (name, createdAt = new Date().toISOString(), basePlanId = null) => ({
    planData: name,
    structuredPlan: { days: 7, source: 'template' },
    days: 7,
    createdAt,
    basePlanId
  });

  it('保存携带基线；旧基线不能覆盖新计划', () => {
    const first = saveStudyPlan(db, payload('A'));
    expect(first).toMatchObject({ success: true, planId: 1 });
    expect(getCurrentStudyPlan(db)).toMatchObject({ id: 1, plan_data: 'A', progress: 0, completedDates: [] });

    expect(() => saveStudyPlan(db, payload('旧 A', new Date().toISOString(), null))).toThrow('学习计划已更新');
    expect(getCurrentStudyPlan(db).plan_data).toBe('A');

    const second = saveStudyPlan(db, payload('B', new Date().toISOString(), first.planId));
    expect(second.planId).toBe(2);
    expect(getCurrentStudyPlan(db)).toMatchObject({ id: 2, plan_data: 'B', progress: 0, completedDates: [] });
    expect(db.prepare('SELECT status FROM study_plans WHERE id = 1').get().status).toBe('completed');
  });

  it('兼容没有 basePlanId 的旧保存调用方', () => {
    const legacy = payload('legacy');
    delete legacy.basePlanId;
    expect(saveStudyPlan(db, legacy).success).toBe(true);
    expect(getCurrentStudyPlan(db).plan_data).toBe('legacy');
  });

  it('第三天只记录今天，重复打卡幂等且跳过日期不算完成', () => {
    const created = new Date();
    created.setDate(created.getDate() - 2);
    const plan = saveStudyPlan(db, payload('三日计划', created.toISOString()));
    const today = formatLocalDate();

    const first = updatePlanProgress(db, { date: today, planId: plan.planId });
    expect(first).toMatchObject({ success: true, progress: 14, completedDates: [today] });
    const updatedAt = db.prepare('SELECT updated_at FROM study_plans WHERE id = ?').get(plan.planId).updated_at;
    const second = updatePlanProgress(db, { date: today, planId: plan.planId });
    expect(second).toEqual(first);
    expect(db.prepare('SELECT updated_at FROM study_plans WHERE id = ?').get(plan.planId).updated_at).toBe(updatedAt);
    expect(db.prepare('SELECT COUNT(*) AS count FROM study_plan_checkins').get().count).toBe(1);
    expect(db.prepare('SELECT source FROM study_plan_checkins').get().source).toBe('checkin');
  });

  it('拒绝未来、计划前和计划周期外的日期', () => {
    const created = new Date();
    created.setDate(created.getDate() - 2);
    const plan = saveStudyPlan(db, payload('日期边界', created.toISOString()));
    const future = new Date();
    future.setDate(future.getDate() + 1);
    const before = new Date(created);
    before.setDate(before.getDate() - 1);
    const after = new Date(created);
    after.setDate(after.getDate() + 7);

    for (const date of [formatLocalDate(future), formatLocalDate(before), formatLocalDate(after), '2026-02-30']) {
      expect(() => updatePlanProgress(db, { date, planId: plan.planId })).toThrow('只能记录计划周期内');
    }
    expect(db.prepare('SELECT COUNT(*) AS count FROM study_plan_checkins').get().count).toBe(0);
  });

  it('计划 ID 不符时拒绝写入，避免旧页面打卡到新计划', () => {
    const first = saveStudyPlan(db, payload('A'));
    const second = saveStudyPlan(db, payload('B', new Date().toISOString(), first.planId));
    expect(() => updatePlanProgress(db, { date: formatLocalDate(), planId: first.planId })).toThrow('学习计划已更新');
    expect(getCurrentStudyPlan(db).id).toBe(second.planId);
    expect(getCurrentStudyPlan(db).completedDates).toEqual([]);
  });

  it('保留旧 progress 接口，但新客户端逐日记录优先', () => {
    const plan = saveStudyPlan(db, payload('旧接口'));
    expect(updatePlanProgress(db, { progress: 57, planId: plan.planId })).toMatchObject({ success: true, progress: 57 });
    expect(getCurrentStudyPlan(db).progress).toBe(57);
    const today = formatLocalDate();
    expect(updatePlanProgress(db, { date: today, planId: plan.planId })).toMatchObject({ success: true, progress: 14, completedDates: [today] });
  });

  it('schema 5 旧进度迁移为兼容记录，重复初始化不会补出漏打卡日期', () => {
    const created = new Date();
    created.setDate(created.getDate() - 3);
    db.pragma('user_version = 5');
    db.prepare(`
      INSERT INTO study_plans (id, plan_data, structured_plan, days, status, progress, created_at, updated_at)
      VALUES (1, '旧计划', ?, 7, 'active', 57, ?, ?)
    `).run(JSON.stringify({ days: 7, source: 'ai' }), created.toISOString(), created.toISOString());

    initializeDatabase(db);
    const migrated = getCurrentStudyPlan(db);
    expect(migrated.progress).toBe(57);
    expect(migrated.completedDates).toHaveLength(4);
    expect(db.prepare('SELECT DISTINCT source FROM study_plan_checkins').all()).toEqual([{ source: 'legacy_progress' }]);

    initializeDatabase(db);
    expect(getCurrentStudyPlan(db).completedDates).toEqual(migrated.completedDates);

    // 新计划只打卡第 3 天，再次启动不能根据 progress=14 推断第 1 天也完成。
    const fresh = saveStudyPlan(db, payload('新计划', created.toISOString(), 1));
    const thirdDay = formatLocalDate(new Date(created.getFullYear(), created.getMonth(), created.getDate() + 2));
    updatePlanProgress(db, { date: thirdDay, planId: fresh.planId });
    initializeDatabase(db);
    expect(getCurrentStudyPlan(db).completedDates).toEqual([thirdDay]);
  });
});
