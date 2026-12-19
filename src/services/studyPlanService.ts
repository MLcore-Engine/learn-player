/**
 * 学习计划服务（S7 版）
 *
 * 数据源统一到 highlights：用 getHighlightsStats / getDueHighlights / getTodayHighlights
 * 收集学习上下文；支持两种生成方式：
 *   - ai      ：调用 StepFun 大模型生成个性化计划（JSON 输出，失败自动回退模板）
 *   - template：纯本地模板生成（无需 API Key，离线可用）
 * 结果统一保存到 study_plans 表。
 */
import { ipcClient } from './ipcClient';
import { resolveAiConfig } from './aiConfigService';
import type {
  GenerateStudyPlanOptions,
  GenerateStudyPlanResult,
  PlanSource,
  StructuredPlan,
  StudyPlanRow,
  SaveStudyPlanPayload,
  UpdatePlanProgressPayload,
  UpdatePlanProgressResult
} from '../types/plan';
import type { Highlight, HighlightsStats } from '../types/highlight';
import { DEFAULT_CHAT_MODEL } from '../types/story';
import { withReasoningEffort } from './reasoning';

interface ChatCompletionResponse {
  message?: { content?: string };
  choices?: { message?: { content?: string } }[];
}

/** AI 计划的结构化输出（模型返回的 JSON 形态） */
interface AiPlanPayload {
  weekly_goal?: string;
  daily_focus?: string[];
  recommendations?: string[];
  encouragement?: string;
}

const FOCUS_LABEL: Record<string, string> = {
  comprehensive: '综合提升',
  vocabulary: '词汇积累',
  listening: '听力理解',
  review: '复习巩固'
};

const DEFAULT_MODEL = DEFAULT_CHAT_MODEL;

class StudyPlanService {
  /** 服务层代次跨组件挂载保留：新请求或页面卸载都会否决旧请求的后台保存。 */
  private generation = 0;

  cancelStudyPlanGeneration(): void {
    this.generation += 1;
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation) {
      const error = new Error('学习计划生成已取消');
      error.name = 'AbortError';
      throw error;
    }
  }

  /** 收集生成计划所需的学习上下文 */
  private async collectContext(): Promise<{
    stats: Partial<HighlightsStats>;
    dueCount: number;
    recentWords: string[];
  }> {
    const stats: Partial<HighlightsStats> = {};
    let recentWords: string[] = [];

    try {
      const result = await ipcClient.getHighlightsStats();
      if (result && !result.error) Object.assign(stats, result);
    } catch {
      /* ignore */
    }

    const dueCount = stats.dueHighlights ?? 0;

    try {
      const today = await ipcClient.getTodayHighlights();
      if (Array.isArray(today)) {
        recentWords = (today as Highlight[])
          .map((h) => (h.original_text || '').trim())
          .filter((w) => w.length > 0 && w.length <= 40)
          .slice(0, 30);
      }
    } catch {
      /* ignore */
    }

    return { stats, dueCount, recentWords };
  }

  /** 纯本地模板生成（无 AI 调用，离线可用） */
  private buildTemplatePlan(
    days: number,
    focus: string,
    stats: Partial<HighlightsStats>,
    dueCount: number,
    recentWords: string[] = []
  ): { planText: string; structuredPlan: StructuredPlan } {
    const total = stats.totalHighlights ?? 0;
    const reviewed = stats.reviewedHighlights ?? 0;
    const mastered = stats.masteredHighlights ?? 0;
    const todayReviewed = stats.todayReviewed ?? 0;
    const streak = stats.streakDays ?? 0;
    const learning = stats.learningHighlights ?? Math.max(total - reviewed - mastered - (stats.archivedHighlights ?? 0), 0);
    const activities: Record<string, { goal: string; daily: string }> = {
      comprehensive: { goal: '复习到期卡片并积累新词句', daily: '完成到期复习 · 精听一个难句 · 新增 5–10 条学习记录' },
      vocabulary: { goal: '积累常用词汇与语境用法', daily: '复习到期卡片 · 摘取 5 个新词 · 用新词造句' },
      listening: { goal: '提升脱离字幕听懂原声的能力', daily: '复习到期卡片 · 精听 3 个难句 · 脱离字幕复述' },
      review: { goal: '巩固现有学习记录并减少到期积压', daily: '优先完成到期复习 · 重听不熟悉的原声 · 核对错词' }
    };
    const activity = activities[focus] ?? activities.comprehensive;

    const lines = [
      `**学习周期**: ${days} 天`,
      `**学习重点**: ${FOCUS_LABEL[focus] ?? focus}`,
      `**学习记录数**: ${total}`,
      `**已复习**: ${reviewed}`,
      `**已掌握**: ${mastered}`,
      `**学习中**: ${learning}`,
      `**生成时到期**: ${dueCount}`,
      `**今日已复习**: ${todayReviewed}`,
      `**连续天数**: ${streak}`,
      '',
      '**建议行动**',
      `- 每天先完成「复习」Tab 中到期的单词（当前约 ${dueCount} 个）`,
      `- ${activity.daily}`,
      '- 保持连续复习以提升记忆曲线'
    ];

    const structuredPlan: StructuredPlan = {
      days,
      focus,
      stats,
      source: 'template',
      dueCount,
      recentWords,
      weeklyGoal: `在 ${days} 天内${activity.goal}`,
      dailyFocus: Array.from({ length: days }, () => activity.daily),
      recommendations: [
        '优先复习「快要忘记」的单词，而不是新词',
        '把反复查询的单词加入重点关注',
        '用「故事」Tab 把生词编成故事加深记忆'
      ]
    };

    return { planText: lines.join('\n'), structuredPlan };
  }

  /** 提取所有完整 JSON 对象候选，跳过前置说明或无效对象。 */
  private extractJsonCandidates(text: string): string[] {
    const cleaned = text.replace(/^\uFEFF/, '').trim();
    const candidates: string[] = [cleaned];
    let searchFrom = 0;
    while (searchFrom < cleaned.length && candidates.length < 64) {
      const start = cleaned.indexOf('{', searchFrom);
      if (start < 0) break;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              candidates.push(cleaned.slice(start, i + 1));
              break;
            }
          }
        }
      }
      searchFrom = start + 1;
    }
    return candidates;
  }

  /** 容错模型常见的尾逗号和字符串内裸换行，不改动字符串内容。 */
  private repairJsonSyntax(text: string): string {
    let result = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) {
          result += ch;
          esc = false;
        } else if (ch === '\\') {
          result += ch;
          esc = true;
        } else if (ch === '"') {
          result += ch;
          inStr = false;
        } else if (ch === '\n') {
          result += '\\n';
        } else if (ch === '\r') {
          result += '\\r';
        } else if (ch === '\t') {
          result += '\\t';
        } else {
          result += ch;
        }
      } else if (ch === '"') {
        result += ch;
        inStr = true;
      } else if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) {
        continue;
      } else {
        result += ch;
      }
    }
    return result;
  }

  private parseAiPlan(text: string): AiPlanPayload {
    let lastError: unknown;
    for (const candidate of this.extractJsonCandidates(text)) {
      for (const variant of [candidate, this.repairJsonSyntax(candidate)]) {
        try {
          const parsed = JSON.parse(variant) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as AiPlanPayload;
          }
        } catch (error) {
          lastError = error;
        }
      }
    }
    throw new Error(`解析模型 JSON 失败: ${(lastError as Error)?.message || '未找到有效 JSON 对象'}`);
  }

  private buildAiPrompt(
    days: number,
    focus: string,
    stats: Partial<HighlightsStats>,
    dueCount: number,
    recentWords: string[]
  ): { system: string; user: string } {
    const system = [
      '你是一位资深的英语学习规划师，擅长根据学习数据制定可执行的个性化学习计划。',
      '你的建议必须具体、可量化、可执行，避免空话。',
      'CRITICAL: 只输出一个合法的 JSON 对象，不要输出任何其他文字、markdown 代码块或注释。',
      'JSON 结构：{"weekly_goal": string, "daily_focus": string[], "recommendations": string[], "encouragement": string}',
      `daily_focus 必须是长度恰好为 ${days} 的数组，每一项是某一天的具体学习重点（一句话）。`,
      'recommendations 是 2-4 条针对该用户薄弱环节的专项建议。',
      '全部使用简体中文。'
    ].join('\n');

    const statsLine = [
      `学习记录数: ${stats.totalHighlights ?? 0}`,
      `已复习: ${stats.reviewedHighlights ?? 0}`,
      `已掌握: ${stats.masteredHighlights ?? 0}`,
      `学习中: ${stats.learningHighlights ?? 0}`,
      `当前到期待复习: ${dueCount}`,
      `今日已复习: ${stats.todayReviewed ?? 0}`,
      `连续学习天数: ${stats.streakDays ?? 0}`,
      `涉及视频数: ${stats.totalVideos ?? 0}`
    ].join('；');

    const user = [
      `请为我制定一个 ${days} 天的英语学习计划，学习重点是「${FOCUS_LABEL[focus] ?? focus}」。`,
      '',
      '我的学习数据：',
      statsLine,
      recentWords.length ? `\n最近学过的单词（样本）：${recentWords.join(', ')}` : '',
      '',
      '请根据数据给出：周期总目标、每日重点、专项建议和一句鼓励。'
    ]
      .filter(Boolean)
      .join('\n');

    return { system, user };
  }

  /** 调用大模型生成计划；任何一步失败都抛错，由调用方决定回退 */
  private async generatePlanWithAI(
    days: number,
    focus: string,
    stats: Partial<HighlightsStats>,
    dueCount: number,
    recentWords: string[],
    modelOverride?: string
  ): Promise<{ planText: string; structuredPlan: StructuredPlan; model: string }> {
    if (!ipcClient.isAvailable()) {
      throw new Error('Electron API 不可用');
    }

    const { apiUrl } = await resolveAiConfig({ requireApiKey: true });
    const model = modelOverride || DEFAULT_MODEL;
    const { system, user } = this.buildAiPrompt(days, focus, stats, dueCount, recentWords);

    const requestData = withReasoningEffort(
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        temperature: 0.6,
        // Reasoning tokens share this budget with the final JSON. Measured need
        // for step-5 at effort=low is ~290 tokens; 4096 keeps a safe margin.
        max_tokens: 4096,
        stream: false
      },
      model,
      apiUrl
    );

    const result = await ipcClient.performAIRequest(requestData, apiUrl);
    if (!result.success) {
      throw new Error(result.error || '主进程 AI 请求失败');
    }

    const data = result.data as ChatCompletionResponse | undefined;
    const raw =
      data?.message?.content ??
      data?.choices?.[0]?.message?.content ??
      '';
    if (!raw.trim()) {
      throw new Error('模型返回为空');
    }

    const parsed = this.parseAiPlan(raw);

    const dailyFocus = Array.isArray(parsed.daily_focus)
      ? parsed.daily_focus.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const recommendations = Array.isArray(parsed.recommendations)
      ? parsed.recommendations.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const weeklyGoal = typeof parsed.weekly_goal === 'string' ? parsed.weekly_goal.trim() : '';
    const encouragement = typeof parsed.encouragement === 'string' ? parsed.encouragement.trim() : '';

    if (!weeklyGoal && dailyFocus.length === 0) {
      throw new Error('模型未返回有效计划内容');
    }

    // 渲染成 markdown，复用 PlanTab 现有的 **bold** 渲染逻辑
    const lines: string[] = [
      `**学习周期**: ${days} 天`,
      `**学习重点**: ${FOCUS_LABEL[focus] ?? focus}`,
      `**生成方式**: AI 智能生成（${model}）`,
      ''
    ];
    if (weeklyGoal) lines.push(`**周期目标**`, weeklyGoal, '');
    if (dailyFocus.length) {
      lines.push('**每日重点**');
      dailyFocus.slice(0, days).forEach((item, idx) => {
        lines.push(`- Day ${idx + 1}: ${item}`);
      });
      lines.push('');
    }
    if (recommendations.length) {
      lines.push('**专项建议**');
      recommendations.forEach((r) => lines.push(`- ${r}`));
      lines.push('');
    }
    lines.push(
      '**学习数据**',
      `- 总生词 ${stats.totalHighlights ?? 0} / 已掌握 ${stats.masteredHighlights ?? 0} / 当前到期 ${dueCount}`
    );
    if (encouragement) lines.push('', `> ${encouragement}`);

    const structuredPlan: StructuredPlan = {
      days,
      focus,
      stats,
      source: 'ai',
      model,
      dueCount,
      recentWords,
      weeklyGoal,
      dailyFocus: dailyFocus.slice(0, days),
      recommendations
    };

    return { planText: lines.join('\n'), structuredPlan, model };
  }

  /**
   * 生成学习计划。
   * 默认行为：请求 AI，失败时自动回退到本地模板（结果中通过 source / fallbackReason 体现）。
   */
  async generateStudyPlan(options: GenerateStudyPlanOptions = {}): Promise<GenerateStudyPlanResult> {
    const generation = ++this.generation;
    const days = Math.min(Math.max(options.days ?? 7, 1), 90);
    const focus = options.focus ?? 'comprehensive';

    // 保存 guard 的基线必须在本次生成开始前取得；旧请求不能拿旧基线覆盖新计划。
    const current = await this.getCurrentStudyPlan();
    this.assertGeneration(generation);
    const basePlanId = current?.id ?? null;

    const { stats, dueCount, recentWords } = await this.collectContext();
    this.assertGeneration(generation);

    let planText: string;
    let structuredPlan: StructuredPlan;
    let source: PlanSource = 'template';
    let fallbackReason: string | undefined;

    if (options.source === 'template') {
      const tpl = this.buildTemplatePlan(days, focus, stats, dueCount, recentWords);
      planText = tpl.planText;
      structuredPlan = tpl.structuredPlan;
    } else {
      try {
        const ai = await this.generatePlanWithAI(days, focus, stats, dueCount, recentWords, options.model);
        planText = ai.planText;
        structuredPlan = ai.structuredPlan;
        source = 'ai';
      } catch (e) {
        // 已取消/被新代次取代时不要回退模板，更不能继续落库。
        this.assertGeneration(generation);
        const tpl = this.buildTemplatePlan(days, focus, stats, dueCount, recentWords);
        planText = tpl.planText;
        structuredPlan = tpl.structuredPlan;
        source = 'template';
        fallbackReason = (e as Error).message || 'AI 生成失败';
        console.warn('AI 生成学习计划失败，已回退模板:', fallbackReason);
      }
    }

    this.assertGeneration(generation);
    const createdAt = new Date().toISOString();
    const payload: SaveStudyPlanPayload = { planData: planText, structuredPlan, days, createdAt, basePlanId };
    const saved = await ipcClient.saveStudyPlan(payload);
    this.assertGeneration(generation);
    if (!saved?.success) throw new Error(saved?.error || '学习计划保存失败');

    return { planText, plan: structuredPlan, days, createdAt, source, fallbackReason, planId: saved.planId };
  }

  async getCurrentStudyPlan(): Promise<StudyPlanRow | null> {
    if (!ipcClient.isAvailable()) throw new Error('Electron API 不可用');
    try {
      const result = await ipcClient.getCurrentStudyPlan();
      if (result && 'error' in result && result.error) throw new Error(String(result.error));
      return result;
    } catch (error) {
      console.error('getCurrentStudyPlan 失败:', error);
      throw error;
    }
  }

  async updatePlanProgress(progress: UpdatePlanProgressPayload): Promise<UpdatePlanProgressResult> {
    if (!ipcClient.isAvailable()) throw new Error('Electron API 不可用');
    try {
      return await ipcClient.updatePlanProgress(progress);
    } catch (error) {
      console.error('updatePlanProgress 失败:', error);
      throw error;
    }
  }
}

const studyPlanService = new StudyPlanService();
export default studyPlanService;

