import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Box, Button, ButtonBase, Chip, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { ArrowForward, BoltOutlined, Refresh, TimerOutlined } from '@mui/icons-material';
import { ipcClient } from '../../services/ipcClient';
import { useTimeStats } from '../../contexts/AppContext';
import { buildMasteryDistribution, calcMasteryRate, formatDuration } from '../../utils/learningStats';
import { formatLocalDate } from '../../utils/localDate';
import { LearningPage, PanelSection, PanelLoading, PanelError } from '../LearningPanel';
import type { DailyLearningStat, HighlightsStats } from '../../types/highlight';

type Phase = 'loading' | 'ready' | 'error';
type Metric = 'count' | 'reviewed' | 'seconds';
const LEVEL_COLOR = { learning: '#d99c47', reviewed: '#7696bc', mastered: '#168f7c', archived: '#c6ced6' };
const METRIC_LABEL: Record<Metric, string> = { count: '新增记录', reviewed: '复习次数', seconds: '学习时长' };
const formatMetric = (metric: Metric, value: number) => metric === 'seconds' ? formatDuration(value) : String(value);

function StatCard({ label, value }: { label: string; value: React.ReactNode }) {
  return <Box sx={{ bgcolor: '#f4f7f8', borderRadius: 2, p: 1.25, minWidth: 0 }}>
    <Typography variant="caption" color="text.secondary">{label}</Typography>
    <Typography sx={{ fontSize: 23, fontWeight: 700, letterSpacing: '-0.035em', lineHeight: 1.4, fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>
  </Box>;
}

function ActivityChart({ data, days, onDaysChange }: { data: DailyLearningStat[]; days: number; onDaysChange: (value: number) => void }) {
  const [metric, setMetric] = useState<Metric>('count');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const selected = data.find(day => day.date === selectedDate) ?? data[data.length - 1];
  const maxValue = Math.max(1, ...data.map(day => day[metric]));
  const total = data.reduce((sum, day) => sum + day[metric], 0);
  const label = METRIC_LABEL[metric];
  return <PanelSection title={`最近 ${days} 天${label}`} action={
    <ToggleButtonGroup size="small" exclusive value={days} onChange={(_, value: number | null) => value && onDaysChange(value)} aria-label="统计周期"
      sx={{ '& .MuiToggleButton-root': { px: 0.7, py: 0.3, fontSize: 11 } }}>
      {[7, 14, 30].map(value => <ToggleButton key={value} value={value} aria-label={`最近 ${value} 天`}>{value}天</ToggleButton>)}
    </ToggleButtonGroup>
  }>
    <ToggleButtonGroup size="small" fullWidth exclusive value={metric} onChange={(_, value: Metric | null) => value && setMetric(value)} aria-label="趋势指标"
      sx={{ mb: 1.5, '& .MuiToggleButton-root': { px: 0.5, py: 0.5, fontSize: 12 } }}>
      {(Object.keys(METRIC_LABEL) as Metric[]).map(key => <ToggleButton value={key} key={key}>{METRIC_LABEL[key]}</ToggleButton>)}
    </ToggleButtonGroup>
    <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
      <Box><Typography variant="caption" color="text.secondary">期间合计</Typography><Typography variant="h6">{formatMetric(metric, total)}</Typography></Box>
      {selected && <Box sx={{ textAlign: 'right' }}><Typography variant="caption" color="text.secondary">{selected.date.slice(5)}</Typography><Typography variant="subtitle1" color="primary.main">{formatMetric(metric, selected[metric])}</Typography></Box>}
    </Stack>
    <Box role="group" aria-label={`${label}每日柱状图`} sx={{ display: 'flex', gap: days > 14 ? '2px' : '5px', height: 126, mt: 1, pb: 0.25 }}>
      {data.map((day, index) => {
        const active = selected?.date === day.date;
        const showLabel = days <= 7 || index === 0 || index === data.length - 1 || index % (days === 14 ? 3 : 7) === 0;
        return <ButtonBase key={day.date} aria-label={`${day.date} ${label} ${formatMetric(metric, day[metric])}`} aria-pressed={active} title={`${day.date} · ${formatMetric(metric, day[metric])}`}
          onClick={() => setSelectedDate(day.date)} sx={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', borderRadius: 1, gap: 0.5, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
          <Box sx={{ flex: 1, width: '100%', display: 'flex', alignItems: 'flex-end', borderBottom: '1px solid #e2e8ec' }}>
            <Box sx={{ width: '100%', height: `${Math.max(3, day[metric] / maxValue * 100)}%`, bgcolor: active ? '#087f73' : day[metric] ? '#9dcec6' : '#e5e9ec', borderRadius: '4px 4px 0 0', transition: 'height 150ms' }} />
          </Box>
          <Box sx={{ height: 21, width: '100%', position: 'relative' }}>
            {showLabel && <Typography variant="caption" sx={{ fontSize: 9, whiteSpace: 'nowrap', position: 'absolute', left: '50%', transform: 'translateX(-50%)', color: active ? 'primary.main' : 'text.secondary' }}>{day.date.slice(5).replace('-', '/')}</Typography>}
          </Box>
        </ButtonBase>;
      })}
    </Box>
    {selected && <Stack direction="row" justifyContent="space-between" flexWrap="wrap" gap={0.75} sx={{ p: 1, mt: 0.5, bgcolor: 'background.default', borderRadius: 2 }}>
      <Typography variant="caption" color="text.secondary">新增 {selected.count}</Typography>
      <Typography variant="caption" color="text.secondary">复习 {selected.reviewed}</Typography>
      <Typography variant="caption" color="text.secondary">原声 {selected.clips}</Typography>
      <Typography variant="caption" color="text.secondary">{formatDuration(selected.seconds)}</Typography>
    </Stack>}
  </PanelSection>;
}

function MasteryBar({ stats }: { stats: HighlightsStats | null }) {
  const { total, segments } = buildMasteryDistribution(stats);
  const rate = calcMasteryRate(stats);
  if (!total) return <Typography variant="body2" color="text.secondary">还没有学习数据，收藏词句后会展示掌握情况。</Typography>;
  return <Stack spacing={1.5}>
    <Typography variant="h6">掌握率 {rate}%</Typography>
    <Stack direction="row" sx={{ height: 11, borderRadius: 5, overflow: 'hidden', gap: '2px' }}>
      {segments.filter(segment => segment.count > 0).map(segment => <Box key={segment.level} title={`${segment.label} ${segment.count}`} sx={{ flex: segment.count, bgcolor: LEVEL_COLOR[segment.level] }} />)}
    </Stack>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1 }}>
      {segments.map(segment => <Stack direction="row" gap={0.6} alignItems="center" key={segment.level}>
        <Box sx={{ width: 8, height: 8, flexShrink: 0, borderRadius: '50%', bgcolor: LEVEL_COLOR[segment.level] }} />
        <Typography variant="caption" color="text.secondary">{segment.label} {segment.count}（{segment.percent}%）</Typography>
      </Stack>)}
    </Box>
  </Stack>;
}

export interface StatsTabProps {
  onBackToSubtitle?: () => void;
  onOpenReview?: () => void;
}

const StatsTab: React.FC<StatsTabProps> = ({ onBackToSubtitle, onOpenReview }) => {
  const { totalTime, sessionTime } = useTimeStats();
  const [phase, setPhase] = useState<Phase>('loading');
  const [stats, setStats] = useState<HighlightsStats | null>(null);
  const [trend, setTrend] = useState<DailyLearningStat[]>([]);
  const [days, setDays] = useState(7);
  const [error, setError] = useState('');
  const requestRef = useRef(0);
  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setPhase('loading');
    setError('');
    try {
      const [statsResult, trendResult] = await Promise.all([ipcClient.getHighlightsStats(), ipcClient.getDailyLearningStats({ days })]);
      if (request !== requestRef.current) return;
      if (statsResult?.error) throw new Error(statsResult.error);
      if (!Array.isArray(trendResult)) throw new Error(trendResult.error || '学习趋势加载失败');
      setStats(statsResult);
      setTrend(trendResult);
      setPhase('ready');
    } catch (e) {
      if (request !== requestRef.current) return;
      setError((e as Error).message || '加载失败');
      setPhase('error');
    }
  }, [days]);
  useEffect(() => { void load(); return () => { requestRef.current++; }; }, [load]);

  const liveTrend = trend.map(day => day.date === formatLocalDate() ? { ...day, seconds: Math.max(day.seconds, sessionTime) } : day);
  const todayNew = trend[trend.length - 1]?.count ?? 0;
  const activeDays = liveTrend.filter(day => day.count || day.reviewed || day.seconds || day.clips).length;
  return <LearningPage title="学习统计" description="学习投入、复习及记忆掌握情况" onBack={onBackToSubtitle} action={<Button startIcon={<Refresh />} size="small" onClick={load}>刷新</Button>}>
    {phase === 'loading' ? <PanelLoading /> : phase === 'error' ? <PanelError message={error} onRetry={load} /> : <>
      <Box sx={{ bgcolor: '#163b39', color: '#fff', p: 2, borderRadius: '14px' }}>
        <Stack direction="row" alignItems="center" gap={0.75} sx={{ color: '#b9e1da' }}><TimerOutlined fontSize="small" /><Typography variant="caption">学习时长</Typography></Stack>
        <Typography sx={{ fontSize: 30, lineHeight: 1.3, fontWeight: 650, letterSpacing: '-0.045em', overflowWrap: 'anywhere', my: 0.75 }}>{formatDuration(totalTime)}</Typography>
        <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={0.75}>
          <Typography variant="body2" sx={{ color: '#d9ece9' }}>今日 {<Box component="span" sx={{ fontWeight: 700, color: '#fff' }}>{formatDuration(sessionTime)}</Box>}</Typography>
          <Chip size="small" icon={<BoltOutlined sx={{ color: '#b9e1da !important' }} />} label={`近 ${days} 天学习 ${activeDays} 天`} sx={{ bgcolor: 'rgba(255,255,255,0.13)', color: '#fff' }} />
        </Stack>
      </Box>
      <PanelSection title="今日与累计">
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1 }}>
          <StatCard label="今日新增" value={todayNew} /><StatCard label="今日复习" value={stats?.todayReviewed ?? 0} />
          <StatCard label="待复习" value={stats?.dueHighlights ?? 0} /><StatCard label="学习记录" value={stats?.totalHighlights ?? 0} />
          <StatCard label="已掌握" value={stats?.masteredHighlights ?? 0} /><StatCard label="连续天数" value={stats?.streakDays ?? 0} />
        </Box>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 1.25 }}>
          <Typography variant="caption" color="text.secondary">视频数 <Box component="span" fontWeight={700}>{stats?.totalVideos ?? 0}</Box></Typography>
          {onOpenReview && <Button size="small" endIcon={<ArrowForward />} onClick={onOpenReview}>前往复习</Button>}
        </Stack>
      </PanelSection>
      <ActivityChart data={liveTrend} days={days} onDaysChange={setDays} />
      <PanelSection title="掌握度分布"><MasteryBar stats={stats} /></PanelSection>
    </>}
  </LearningPage>;
};
export default StatsTab;
