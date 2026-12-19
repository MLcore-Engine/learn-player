import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, LinearProgress, MenuItem, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { Refresh, AutoAwesome, Bolt, CheckCircle, ExpandMore, ArrowForward, CalendarTodayOutlined } from '@mui/icons-material';
import studyPlanService from '../../services/studyPlanService';
import { ipcClient } from '../../services/ipcClient';
import { calcPlanDayIndex, calcPlanProgress, formatLocalDate, isPlanCheckinDate } from '../../utils/learningStats';
import { LearningPage, PanelError, PanelLoading, PanelSection } from '../LearningPanel';
import type { StructuredPlan, PlanSource } from '../../types/plan';

type Phase = 'loading' | 'ready' | 'generating' | 'error';
interface DisplayPlan {
  id?: number;
  plan_data?: string;
  structuredPlan?: StructuredPlan | null;
  days?: number;
  created_at?: string;
  progress?: number;
  completedDates?: string[];
}
const FOCUSES = [{ value: 'comprehensive', label: '综合提升' }, { value: 'listening', label: '听力理解' }, { value: 'vocabulary', label: '词汇积累' }, { value: 'review', label: '复习巩固' }];

function PlanText({ text = '' }: { text?: string }) {
  return <Typography component="div" variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', '& strong': { color: 'primary.dark' } }}>
    {text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => /^\*\*.+\*\*$/.test(part) ? <strong key={index}>{part.slice(2, -2)}</strong> : <React.Fragment key={index}>{part}</React.Fragment>)}
  </Typography>;
}

export interface PlanTabProps {
  onBackToSubtitle?: () => void;
  onOpenReview?: () => void;
}

const PlanTab: React.FC<PlanTabProps> = ({ onBackToSubtitle, onOpenReview }) => {
  const [phase, setPhase] = useState<Phase>('loading');
  const [plan, setPlan] = useState<DisplayPlan | null>(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<PlanSource>('ai');
  const [days, setDays] = useState(7);
  const [focus, setFocus] = useState('comprehensive');
  const [notice, setNotice] = useState('');
  const [planSource, setPlanSource] = useState<PlanSource | null>(null);
  const [progress, setProgress] = useState(0);
  const [completedDates, setCompletedDates] = useState<string[]>([]);
  const [savingProgress, setSavingProgress] = useState(false);
  const [dueCount, setDueCount] = useState<number | null>(null);
  const mountedRef = useRef(false);
  const requestRef = useRef(0);

  const applyPlanSchedule = useCallback((p: DisplayPlan | null) => {
    // 新后端返回真实日期；旧后端/测试数据缺省时仍兼容原 progress。
    const dates = [...new Set(p?.completedDates ?? [])];
    setCompletedDates(dates);
    setProgress(dates.length > 0
      ? calcPlanProgress(dates, p?.days ?? 7)
      : Math.min(Math.max(p?.progress ?? 0, 0), 100));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      // 不只阻止 setState：同时否决服务层旧代次在后台调用 saveStudyPlan。
      studyPlanService.cancelStudyPlanGeneration();
    };
  }, []);

  const loadCurrent = useCallback(async () => {
    const request = ++requestRef.current;
    setPhase('loading');
    setError('');
    try {
      const [result, stats] = await Promise.all([studyPlanService.getCurrentStudyPlan(), ipcClient.getHighlightsStats().catch(() => null)]);
      if (!mountedRef.current || request !== requestRef.current) return;
      setDueCount(stats && !stats.error ? stats.dueHighlights ?? null : null);
      setPlan(result);
      setPlanSource(result?.structuredPlan?.source ?? null);
      applyPlanSchedule(result);
      if (result?.days && [7, 14, 30].includes(result.days)) setDays(result.days);
      if (result?.structuredPlan?.focus) setFocus(result.structuredPlan.focus);
      if (result?.structuredPlan?.source) setMode(result.structuredPlan.source);
      setPhase('ready');
    } catch (e) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setError((e as Error).message || '加载失败');
      setPhase('error');
    }
  }, [applyPlanSchedule]);
  useEffect(() => { void loadCurrent(); }, [loadCurrent]);

  const handleGenerate = async () => {
    const request = ++requestRef.current;
    setPhase('generating');
    setError('');
    setNotice('');
    try {
      const result = await studyPlanService.generateStudyPlan({ days, focus, source: mode });
      if (!mountedRef.current || request !== requestRef.current) return;
      const next = { id: result.planId, plan_data: result.planText, structuredPlan: result.plan, days: result.days, created_at: result.createdAt, progress: 0, completedDates: [] };
      setPlan(next);
      setPlanSource(result.source);
      setDueCount(result.plan.dueCount ?? dueCount);
      applyPlanSchedule(next);
      if (result.source === 'template' && mode === 'ai' && result.fallbackReason) setNotice(`AI 生成失败，已回退到模板计划：${result.fallbackReason}`);
      setPhase('ready');
    } catch (e) {
      if (!mountedRef.current || request !== requestRef.current) return;
      if ((e as Error).name === 'AbortError') {
        setPhase(plan ? 'ready' : 'error');
        return;
      }
      setError((e as Error).message || '生成失败');
      setPhase(plan ? 'ready' : 'error');
    }
  };

  const today = formatLocalDate();
  const dayIndex = calcPlanDayIndex(plan?.created_at, plan?.days ?? 7);
  const checkedToday = completedDates.includes(today);
  const canCheckinToday = Boolean(plan && isPlanCheckinDate(today, plan.created_at, plan.days ?? 7));
  const handleMarkTodayDone = async () => {
    if (!plan || savingProgress || checkedToday || !canCheckinToday) return;
    const request = requestRef.current;
    setSavingProgress(true);
    setError('');
    try {
      const result = await studyPlanService.updatePlanProgress({ date: today, planId: plan.id });
      if (!mountedRef.current || request !== requestRef.current) return;
      if (!result?.success) throw new Error(result?.error || '保存进度失败');
      const dates = [...new Set(result.completedDates ?? [...completedDates, today])];
      setCompletedDates(dates);
      setProgress(result.progress ?? calcPlanProgress(dates, plan.days ?? 7));
      setNotice(`已记录第 ${dayIndex} 天完成（${today}），继续保持！`);
    } catch (e) {
      if (!mountedRef.current || request !== requestRef.current) return;
      setError((e as Error).message || '更新进度失败');
    } finally {
      if (mountedRef.current && request === requestRef.current) setSavingProgress(false);
    }
  };

  const structured = plan?.structuredPlan;
  const hasStructured = Boolean(structured?.weeklyGoal || structured?.dailyFocus?.length);
  const settings = <PanelSection title={plan ? '调整学习计划' : '还没有学习计划'}>
    <Stack spacing={1.5}>
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ mb: 0.75, display: 'block' }}>学习周期</Typography>
        <ToggleButtonGroup size="small" exclusive fullWidth value={days} onChange={(_, value: number | null) => value && setDays(value)} aria-label="学习周期">
          {[7,14,30].map(value => <ToggleButton value={value} key={value}>{value} 天</ToggleButton>)}
        </ToggleButtonGroup>
      </Box>
      <TextField select size="small" fullWidth label="学习重点" value={focus} onChange={event => setFocus(event.target.value)}>
        {FOCUSES.map(item => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
      </TextField>
      <ToggleButtonGroup size="small" exclusive fullWidth value={mode} onChange={(_, value: PlanSource | null) => value && setMode(value)} aria-label="生成方式">
        <ToggleButton value="ai"><AutoAwesome fontSize="small" sx={{ mr: 0.5 }} />AI 生成</ToggleButton>
        <ToggleButton value="template"><Bolt fontSize="small" sx={{ mr: 0.5 }} />快速模板</ToggleButton>
      </ToggleButtonGroup>
      <Button variant="contained" fullWidth startIcon={<AutoAwesome />} disabled={phase === 'generating' || savingProgress} onClick={handleGenerate}>{plan ? '重新生成' : `生成 ${days} 天计划`}</Button>
    </Stack>
  </PanelSection>;

  return <LearningPage title="学习计划" description="设置周期和重点，按日记录进度" onBack={onBackToSubtitle}
    action={<Button size="small" startIcon={<Refresh />} onClick={loadCurrent} disabled={phase === 'generating' || savingProgress}>刷新</Button>}>
    {phase === 'loading' ? <PanelLoading /> : phase === 'generating' ? <PanelLoading label="正在生成并保存计划…" /> : phase === 'error' ? <>
      <PanelError message={error} onRetry={loadCurrent} />{settings}
    </> : <>
      {notice && <Alert severity={notice.startsWith('AI') ? 'warning' : 'success'} onClose={() => setNotice('')}>{notice}</Alert>}
      {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {dueCount !== null && <PanelSection>
        <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
          <Box><Typography variant="caption" color="text.secondary">复习任务</Typography><Typography variant="subtitle1">当前待复习 {dueCount} 条</Typography></Box>
          {onOpenReview && <Button size="small" endIcon={<ArrowForward />} onClick={onOpenReview}>去复习</Button>}
        </Stack>
      </PanelSection>}
      {plan && <>
        <Box sx={{ p: 2, borderRadius: '14px', bgcolor: '#163b39', color: '#fff' }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
            <Typography variant="subtitle2">当前计划（{plan.days || 7} 天）</Typography>
            {planSource && <Chip size="small" data-testid="plan-source-chip" label={planSource === 'ai' ? 'AI 生成' : '模板生成'} sx={{ bgcolor: 'rgba(255,255,255,0.13)', color: '#fff' }} />}
          </Stack>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-end" sx={{ my: 1.25 }}>
            <Box><Typography variant="caption" sx={{ color: '#b9e1da' }}>计划进度</Typography><Typography sx={{ fontSize: 32, lineHeight: 1.2, fontWeight: 650, letterSpacing: '-0.045em' }}>{progress}%</Typography></Box>
            <Box sx={{ textAlign: 'right' }}><Typography variant="subtitle2">第 {dayIndex} / {plan.days || 7} 天</Typography><Typography variant="caption" sx={{ color: '#b9e1da' }}>已打卡 {completedDates.length} / {plan.days || 7} 天</Typography><Typography variant="caption" sx={{ color: '#b9e1da', display: 'block' }}>{plan.created_at ? new Date(plan.created_at).toLocaleDateString() : ''}</Typography></Box>
          </Stack>
          <LinearProgress variant="determinate" value={progress} sx={{ backgroundColor: '#456761', '& .MuiLinearProgress-bar': { bgcolor: '#8ee0ce' } }} aria-label="计划进度" />
        </Box>
        <PanelSection title="今日任务">
          <Stack spacing={1.5}>
            {structured?.weeklyGoal && <Typography variant="body2" color="text.secondary">{structured.weeklyGoal}</Typography>}
            <Stack direction="row" alignItems="flex-start" gap={1}>
              <Box sx={{ bgcolor: '#e2f2ee', color: 'primary.main', borderRadius: 2, display: 'grid', placeItems: 'center', height: 38, width: 38, flexShrink: 0 }}><CalendarTodayOutlined fontSize="small" /></Box>
              <Box sx={{ minWidth: 0, flex: 1 }}><Typography variant="subtitle2">第 {dayIndex} 天学习重点</Typography>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{structured?.dailyFocus?.[dayIndex - 1] || '完成本日计划安排后记录进度'}</Typography>
              </Box>
            </Stack>
            <Button fullWidth variant={checkedToday ? 'outlined' : 'contained'} startIcon={<CheckCircle />} disabled={savingProgress || checkedToday || progress >= 100 || !canCheckinToday} onClick={handleMarkTodayDone}>
              {savingProgress ? '保存中...' : progress >= 100 ? '计划已完成' : !canCheckinToday ? '计划已结束' : checkedToday ? '今日已完成' : '标记今天已完成'}
            </Button>
          </Stack>
        </PanelSection>
        {hasStructured ? <Accordion disableGutters variant="outlined" sx={{ borderRadius: '12px !important', '&:before': { display: 'none' } }}>
          <AccordionSummary expandIcon={<ExpandMore />}><Typography variant="subtitle2">完整计划与每日安排</Typography></AccordionSummary>
          <AccordionDetails><PlanText text={plan.plan_data} />{Boolean(structured?.dailyFocus?.length) && <Stack spacing={0.75} sx={{ mt: 1.5 }}>
            {structured?.dailyFocus?.map((task, index) => <Stack key={index} direction="row" gap={1} sx={{ bgcolor: index === dayIndex - 1 ? '#e7f3ef' : 'background.default', p: 1, borderRadius: 1.5 }}>
              <Typography variant="caption" color="primary.dark" sx={{ flexShrink: 0, fontWeight: 700 }}>第 {index + 1} 天</Typography><Typography variant="body2">{task}</Typography>
            </Stack>)}
          </Stack>}</AccordionDetails>
        </Accordion> : <PanelSection title="完整计划"><PlanText text={plan.plan_data} /></PanelSection>}
      </>}
      {settings}
    </>}
  </LearningPage>;
};

export default PlanTab;
