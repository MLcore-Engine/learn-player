import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Box, Typography, Button, CircularProgress, Paper, Stack, List, ListItem, ListItemText, IconButton
} from '@mui/material';
import { ArrowBack, Refresh, AutoStories, PictureAsPdf, ContentCopy } from '@mui/icons-material';
import { ipcClient } from '../../services/ipcClient';
import aiService from '../../services/aiService';
import { buildLearningRecordsHtml } from '../../utils/learningExport';
import { formatLocalDate } from '../../utils/localDate';
import type { Highlight } from '../../types/highlight';

const renderStoryHtml = (raw: string): string => {
  const cleaned = (raw || '').replace(/<\/?shengcheng>/g, '');
  return cleaned
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br/>');
};

export interface SummaryTabProps {
  onBackToSubtitle?: () => void;
}

const SummaryTab: React.FC<SummaryTabProps> = ({ onBackToSubtitle }) => {
  const [selectedDate, setSelectedDate] = useState<string>(() => formatLocalDate());
  const [records, setRecords] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [story, setStory] = useState<string>('');
  const [storyBusy, setStoryBusy] = useState<boolean>(false);
  const [exportBusy, setExportBusy] = useState<boolean>(false);
  const loadIdRef = useRef<number>(0);
  const today = formatLocalDate();
  const isToday = selectedDate === today;

  const load = useCallback(async (): Promise<void> => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setError('');
    setStory('');
    try {
      const result = await ipcClient.getHighlightsByDate(selectedDate);
      if (loadId !== loadIdRef.current) return;
      if (result && 'error' in result && result.error) throw new Error(result.error);
      setRecords(Array.isArray(result) ? result : []);
    } catch (e) {
      if (loadId !== loadIdRef.current) return;
      console.error('SummaryTab 加载失败:', e);
      setError((e as Error).message || '加载失败');
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    load();
    return () => { loadIdRef.current++; };
  }, [load]);

  const handleGenerateStory = async (): Promise<void> => {
    if (records.length === 0) {
      alert('这一天还没有新增单词');
      return;
    }
    setStoryBusy(true);
    setStory('');
    try {
      const result = await aiService.generateVocabularyStory(records.map(h => h.original_text));
      setStory(result || '');
    } catch (e) {
      console.error('生成故事失败:', e);
      alert('生成故事失败：' + ((e as Error).message || e));
    } finally {
      setStoryBusy(false);
    }
  };

  const handleExportPdf = async (): Promise<void> => {
    if (records.length === 0) {
      alert('这一天还没有新增单词，无内容可导出');
      return;
    }
    setExportBusy(true);
    try {
      const html = buildLearningRecordsHtml(records, selectedDate);
      const result = await ipcClient.exportLearningTodayPdf({
        html,
        title: `学习记录 ${selectedDate}`,
        suggestedName: `learning-${selectedDate}.pdf`
      });
      if (result && result.success) {
        alert('已保存到: ' + result.filePath);
      } else if (result && result.canceled) {
        // user cancelled
      } else {
        alert('导出失败: ' + (result?.error || '未知错误'));
      }
    } catch (e) {
      console.error('导出 PDF 失败:', e);
      alert('导出 PDF 失败：' + ((e as Error)?.message || e));
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyStory = (): void => {
    if (!story) return;
    navigator.clipboard.writeText(story.replace(/<\/?shengcheng>/g, ''));
  };

  return (
    <Box sx={{ p: 2, height: '100%', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="h6">总结</Typography>
        <Button size="small" startIcon={<Refresh />} onClick={load}>刷新</Button>
      </Stack>

      <Paper variant="outlined" sx={{ p: 1.5, mb: 1 }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <Typography variant="body2" fontWeight={500}>学习日期</Typography>
          <input
            aria-label="学习日期"
            type="date"
            value={selectedDate}
            max={today}
            onChange={(event) => setSelectedDate(event.target.value)}
            style={{ minWidth: 0, padding: '4px 6px', borderRadius: 6, border: '1px solid #bbb' }}
          />
          {isToday && <Typography variant="caption" color="text.secondary">今天</Typography>}
        </Stack>
      </Paper>

      <Box sx={{ flex: 1, overflow: 'auto', pr: 1 }}>
        <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            当日新增（{records.length}）
          </Typography>
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} />
            </Box>
          ) : error ? (
            <Typography color="error" variant="body2">{error}</Typography>
          ) : records.length === 0 ? (
            <Typography variant="body2" color="text.secondary">这一天还没有新增单词</Typography>
          ) : (
            <List dense disablePadding sx={{ maxHeight: 200, overflow: 'auto' }}>
              {records.map((h) => (
                <ListItem key={h.id} disablePadding sx={{ py: 0.5 }}>
                  <ListItemText
                    primary={h.original_text}
                    secondary={
                      (h.explanation || '').slice(0, 60) +
                      (h.explanation && h.explanation.length > 60 ? '...' : '')
                    }
                    primaryTypographyProps={{ variant: 'body2', fontWeight: 500 }}
                    secondaryTypographyProps={{ variant: 'caption' }}
                  />
                </ListItem>
              ))}
            </List>
          )}
        </Paper>

        <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
          <Button
            variant="contained"
            size="small"
            startIcon={storyBusy ? <CircularProgress size={14} color="inherit" /> : <AutoStories />}
            onClick={handleGenerateStory}
            disabled={storyBusy || loading || records.length === 0}
          >
            {storyBusy ? '生成中...' : '生成当日故事'}
          </Button>
          <Button
            variant="outlined"
            size="small"
            startIcon={exportBusy ? <CircularProgress size={14} /> : <PictureAsPdf />}
            onClick={handleExportPdf}
            disabled={exportBusy || loading || records.length === 0}
          >
            {exportBusy ? '导出中...' : '导出 PDF'}
          </Button>
        </Stack>

        {story && (
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
              <Typography variant="subtitle1">{selectedDate} 的故事</Typography>
              <IconButton size="small" onClick={handleCopyStory}>
                <ContentCopy fontSize="small" />
              </IconButton>
            </Stack>
            <Box
              sx={{
                whiteSpace: 'pre-wrap',
                lineHeight: 1.7,
                fontSize: '0.95rem',
                '& strong': { color: 'primary.main' },
                '& code': {
                  backgroundColor: 'rgba(0,0,0,0.04)',
                  padding: '2px 4px',
                  borderRadius: 1,
                  fontFamily: 'monospace'
                }
              }}
              dangerouslySetInnerHTML={{ __html: renderStoryHtml(story) }}
            />
          </Paper>
        )}
      </Box>

      {onBackToSubtitle && (
        <Box sx={{ mt: 1 }}>
          <Button size="small" variant="outlined" startIcon={<ArrowBack />} onClick={onBackToSubtitle}>
            返回字幕
          </Button>
        </Box>
      )}
    </Box>
  );
};

export default SummaryTab;
