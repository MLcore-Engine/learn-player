import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, InputAdornment, Stack, TextField, Tooltip, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { Refresh, PictureAsPdf, ChevronLeft, ChevronRight, Search, Today, AutoStories } from '@mui/icons-material';
import { ipcClient } from '../../services/ipcClient';
import { buildLearningRecordsHtml } from '../../utils/learningExport';
import { formatLocalDate, isValidDateKey } from '../../utils/localDate';
import { formatDuration } from '../../utils/learningStats';
import { LearningPage, PanelSection, PanelLoading, PanelError } from '../LearningPanel';
import StoryTab, { type StoryTabPreselection } from './StoryTab';
import type { DailyLearningStat, Highlight } from '../../types/highlight';
import type { LiveStoryCard } from '../../types/live';

const changeDate = (value: string, offset: number) => {
  const [year, month, day] = value.split('-').map(Number);
  return formatLocalDate(new Date(year, month - 1, day + offset));
};

export interface SummaryTabProps {
  onBackToSubtitle?: () => void;
  /** False while another top-level sidebar tab is visible. */
  active?: boolean;
  onLiveStoryChange?: (story: LiveStoryCard | null) => void;
}

const SummaryTab: React.FC<SummaryTabProps> = ({ onBackToSubtitle, active = true, onLiveStoryChange }) => {
  const [selectedDate, setSelectedDate] = useState(() => formatLocalDate());
  const [records, setRecords] = useState<Highlight[]>([]);
  const [daily, setDaily] = useState<DailyLearningStat | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [query, setQuery] = useState('');
  const [section, setSection] = useState<'daily' | 'story'>('daily');
  const [storyEntry, setStoryEntry] = useState<StoryTabPreselection | null>(null);
  const [storyBusy, setStoryBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const loadIdRef = useRef(0);
  const today = formatLocalDate();
  const isToday = selectedDate === today;

  const load = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setError('');
    setNotice('');
    setActionError('');
    setQuery('');
    try {
      const [result, history] = await Promise.all([
        ipcClient.getHighlightsByDate(selectedDate),
        ipcClient.getDailyLearningStats({ days: 1, endDate: selectedDate })
      ]);
      if (loadId !== loadIdRef.current) return;
      if (!Array.isArray(result)) throw new Error(result?.error || '学习记录加载失败');
      if (!Array.isArray(history)) throw new Error(history.error || '学习概览加载失败');
      setRecords(result);
      setDaily(history[0] ?? null);
    } catch (e) {
      if (loadId !== loadIdRef.current) return;
      setError((e as Error).message || '加载失败');
      setRecords([]);
      setDaily(null);
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [selectedDate]);
  useEffect(() => {
    if (!active) return undefined;
    void load();
    return () => { loadIdRef.current++; };
  }, [active, load]);

  const selectDate = (value: string) => {
    if (isValidDateKey(value) && value <= today) setSelectedDate(value);
  };
  const openStoryFromDate = (): void => {
    const words = Array.from(new Set(
      records.map(record => (record.original_text || '').trim()).filter(Boolean)
    ));
    if (!words.length) return;
    setStoryEntry({ date: selectedDate, words });
    setSection('story');
  };
  const handleExportPdf = async () => {
    setExportBusy(true);
    setActionError('');
    setNotice('');
    try {
      const html = buildLearningRecordsHtml(records, selectedDate, daily);
      const result = await ipcClient.exportLearningTodayPdf({ html, title: `学习记录 ${selectedDate}`, suggestedName: `learning-${selectedDate}.pdf` });
      if (result.success) setNotice('PDF 已保存');
      else if (!result.canceled) setActionError(result.error || '导出失败');
    } catch (e) {
      setActionError('导出失败：' + ((e as Error).message || e));
    } finally {
      setExportBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return text ? records.filter(record => [record.original_text, record.explanation, record.user_note, record.video_title].some(value => value?.toLowerCase().includes(text))) : records;
  }, [records, query]);
  const hasActivity = Boolean(records.length || daily?.seconds || daily?.reviewed || daily?.clips);

  return <LearningPage title="学习总结" description="回顾每日学习，并用已学词句创作故事" onBack={onBackToSubtitle}
    action={<Button startIcon={<Refresh />} size="small" onClick={load}>刷新</Button>}>
    <ToggleButtonGroup fullWidth exclusive size="small" value={section} onChange={(_, value: 'daily' | 'story' | null) => value && setSection(value)} aria-label="学习总结内容">
      <ToggleButton value="daily" aria-label="每日回顾"><Today fontSize="small" sx={{ mr: 0.5 }} />每日回顾</ToggleButton>
      <ToggleButton value="story" aria-label="故事练习"><AutoStories fontSize="small" sx={{ mr: 0.5 }} />故事练习</ToggleButton>
    </ToggleButtonGroup>
    <Box data-summary-story aria-hidden={section !== 'story'} sx={{ display: section === 'story' ? 'contents' : 'none', '& > *': { flexShrink: 0 } }}>
      <StoryTab
        embedded
        selectedDate={selectedDate}
        preselection={storyEntry}
        active={active && section === 'story'}
        onBusyChange={setStoryBusy}
        onLiveStoryChange={onLiveStoryChange}
      />
    </Box>
    {section === 'daily' && <>
    <PanelSection>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={0.75}>
        <Tooltip title="前一天"><IconButton aria-label="前一天" size="small" onClick={() => selectDate(changeDate(selectedDate, -1))}><ChevronLeft /></IconButton></Tooltip>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <TextField type="date" size="small" fullWidth value={selectedDate} onChange={event => selectDate(event.target.value)} slotProps={{ htmlInput: { 'aria-label': '学习日期', max: today } }} />
        </Box>
        <Tooltip title="后一天"><span><IconButton aria-label="后一天" size="small" disabled={isToday} onClick={() => selectDate(changeDate(selectedDate, 1))}><ChevronRight /></IconButton></span></Tooltip>
        <Button size="small" onClick={() => selectDate(today)} disabled={isToday} sx={{ minWidth: 40, px: 0.5 }}>今天</Button>
      </Stack>
    </PanelSection>
    {loading ? <PanelLoading /> : error ? <PanelError message={error} onRetry={load} /> : <>
      <Box sx={{ p: 2, color: '#fff', bgcolor: '#163b39', borderRadius: '14px' }}>
        <Typography variant="caption" sx={{ color: '#b9e1da' }}>当日学习时长</Typography>
        <Typography sx={{ fontSize: 30, lineHeight: 1.3, fontWeight: 650, letterSpacing: '-0.045em', mt: 0.5 }}>{formatDuration(daily?.seconds ?? 0)}</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', mt: 1.5, pt: 1.25, borderTop: '1px solid rgba(255,255,255,0.16)', gap: 1 }}>
          {[['新增记录', daily?.count ?? 0], ['复习次数', daily?.reviewed ?? 0], ['新增原声', daily?.clips ?? 0]].map(([label, value]) => <Box key={label}>
            <Typography variant="h6">{value}</Typography><Typography variant="caption" sx={{ color: '#b9e1da' }}>{label}</Typography>
          </Box>)}
        </Box>
      </Box>
      <PanelSection title={`当日新增（${records.length}）`}>
        {records.length > 0 ? <>
          <TextField size="small" fullWidth placeholder="搜索词句、释义或视频" value={query} onChange={event => setQuery(event.target.value)} slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { 'aria-label': '搜索当日记录' } }} sx={{ mb: 1 }} />
          <Stack divider={<Box sx={{ borderBottom: '1px solid', borderColor: 'divider' }} />} spacing={0.5}>
            {filtered.map(record => <Box key={record.id} component="details" sx={{ py: 0.85, overflowWrap: 'anywhere' }}>
              <Box component="summary" sx={{ cursor: 'pointer', '&::marker': { color: 'primary.main' } }}>
                <Typography component="span" fontWeight={650} variant="body2">{record.original_text}</Typography>
                {record.video_title && <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>{record.video_title}</Typography>}
              </Box>
              {(record.explanation || record.user_note) ? <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', mt: 0.75, pl: 1.25 }}>{record.explanation || record.user_note}</Typography> : <Typography variant="caption" color="text.secondary" sx={{ pl: 1.25 }}>已收藏学习记录</Typography>}
            </Box>)}
          </Stack>
          {!filtered.length && <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>没有匹配的记录</Typography>}
        </> : <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>这一天还没有新增单词</Typography>}
      </PanelSection>
      <PanelSection title="复盘与导出">
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1 }}>
          <Button variant="outlined" disabled={exportBusy || !hasActivity} startIcon={exportBusy ? <CircularProgress size={14} /> : <PictureAsPdf />} onClick={handleExportPdf}>{exportBusy ? '导出中…' : '导出 PDF'}</Button>
          <Button variant="contained" disabled={loading || Boolean(error) || !records.length || storyBusy} startIcon={<AutoStories />} onClick={openStoryFromDate}>用当日词句创作故事</Button>
        </Box>
      </PanelSection>
      {actionError && <Alert severity="error">{actionError}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
    </>}
    </>}
  </LearningPage>;
};

export default SummaryTab;
