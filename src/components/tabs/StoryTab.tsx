import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, ButtonBase,
  Button,
  Chip,
  CircularProgress,
  InputAdornment,
  FormControlLabel,
  IconButton,
  MenuItem,
  Stack,
  Switch,
  TextField,
  ToggleButton, ToggleButtonGroup, Tooltip,
  Typography
} from '@mui/material';
import { Add, AutoStoriesOutlined, Delete, Download, ExpandMore, GraphicEq, HeadphonesOutlined, Refresh, Search, Shuffle } from '@mui/icons-material';
import { LearningPage, PanelSection } from '../LearningPanel';
import { useVideo, useTimeStats } from '../../contexts/AppContext';
import { useListening } from '../../contexts/ListeningContext';
import { ipcClient } from '../../services/ipcClient';
import { formatLocalDate } from '../../utils/localDate';
import {
  deleteStory,
  downloadAudio,
  downloadText,
  generateAudio,
  generateStoryText,
  formatStoryCreatedDate,
  listStories,
  loadAudioDataUrl,
  saveStory,
  updateStoryAudio
} from '../../services/storyService';
import type { Highlight, HighlightStatus } from '../../types/highlight';
import type {
  StoryDifficulty,
  StoryLength,
  StoryRow,
  StoryStyle
} from '../../types/story';
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_INSTRUCTION,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_VOICE,
  STEP_CHAT_MODELS,
  STEP_TTS_MODELS,
  STEP_TTS_VOICES
} from '../../types/story';

export interface StoryTabPreselection {
  date: string;
  words: string[];
}

export interface StoryTabProps {
  onBackToSubtitle?: () => void;
  embedded?: boolean;
  /** Local-calendar date whose newly saved records supply the vocabulary pool. */
  selectedDate?: string;
  /** A new object explicitly starts a draft from the daily review's records. */
  preselection?: StoryTabPreselection | null;
  /** False while the summary workspace or one of its subpages is hidden. */
  active?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onLiveStoryChange?: (story: import('../../types/live').LiveStoryCard | null) => void;
}

type Phase = 'idle' | 'generatingText' | 'textReady' | 'generatingAudio' | 'audioReady' | 'error';
type StatusFilter = 'all' | HighlightStatus;

const DEFAULT_WORD_COUNT = 5;
const SENTENCE_THRESHOLD = 50;

const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'learning', label: '学习中' },
  { key: 'reviewed', label: '复习中' },
  { key: 'mastered', label: '已掌握' }
];

const renderInlineBold = (text: string): React.ReactNode => {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    const m = part.match(/^\*\*(.+)\*\*$/);
    if (m) {
      return (
        <Box key={i} component="strong" sx={{ color: 'primary.main', fontWeight: 700 }}>
          {m[1]}
        </Box>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
};

const StoryTab: React.FC<StoryTabProps> = ({
  onBackToSubtitle,
  embedded = false,
  selectedDate = formatLocalDate(),
  preselection = null,
  active = true,
  onBusyChange,
  onLiveStoryChange
}) => {
  const [vocabPool, setVocabPool] = useState<Highlight[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [includeSentences, setIncludeSentences] = useState<boolean>(false);
  const [selectedWords, setSelectedWords] = useState<Set<string>>(new Set());
  const [customInput, setCustomInput] = useState<string>('');
  const [style, setStyle] = useState<StoryStyle>('short_story');
  const [difficulty, setDifficulty] = useState<StoryDifficulty>('B1');
  const [length, setLength] = useState<StoryLength>('medium');
  const [bilingual, setBilingual] = useState<boolean>(true);
  const [voice, setVoice] = useState<string>(DEFAULT_TTS_VOICE);
  const [chatModel, setChatModel] = useState<string>(DEFAULT_CHAT_MODEL);
  const [ttsModel, setTtsModel] = useState<string>(DEFAULT_TTS_MODEL);
  const [instruction, setInstruction] = useState<string>(DEFAULT_INSTRUCTION);
  const [speed, setSpeed] = useState<number>(1.0);

  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string>('');
  const [storyId, setStoryId] = useState<number | null>(null);
  const [title, setTitle] = useState<string>('');
  const [bodyEn, setBodyEn] = useState<string>('');
  const [bodyZh, setBodyZh] = useState<string>('');
  const [storyVocabWords, setStoryVocabWords] = useState<string[]>([]);
  const [audioPath, setAudioPath] = useState<string>('');
  const [audioDataUrl, setAudioDataUrl] = useState<string>('');

  const [history, setHistory] = useState<StoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<string>('');
  const [view, setView] = useState<'create' | 'library'>('create');
  const [vocabSearch, setVocabSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [vocabError, setVocabError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [vocabLoading, setVocabLoading] = useState(false);
  const [showTranslation, setShowTranslation] = useState(true);
  const [blind, setBlind] = useState(false);
  useEffect(() => {
    onLiveStoryChange?.(active && bodyEn ? {
      title: blind ? '' : title, english: blind ? '' : bodyEn,
      translation: blind || !showTranslation ? '' : bodyZh, blind
    } : null);
    return () => onLiveStoryChange?.(null);
  }, [onLiveStoryChange, active, title, bodyEn, bodyZh, blind, showTranslation]);
  const [repeatAudio, setRepeatAudio] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unregisterAudio = useRef<(() => void) | null>(null);
  const historyRequest = useRef(0);
  const historyLoadRequest = useRef(0);
  const vocabRequest = useRef(0);
  const generationRequest = useRef(0);
  const textGeneratingRef = useRef(false);
  const audioGeneratingRef = useRef(false);
  const appliedPreselection = useRef<StoryTabPreselection | null>(null);
  const previousDate = useRef(selectedDate);
  const { registerMedia } = useTimeStats();
  const { playerRef, isLoaded, isPlaying } = useVideo();
  const { exitAll } = useListening();
  const bindAudio = useCallback((node: HTMLAudioElement | null) => {
    unregisterAudio.current?.();
    if (audioRef.current && audioRef.current !== node) audioRef.current.pause();
    audioRef.current = node;
    unregisterAudio.current = node ? registerMedia(node, { mediaType: 'story' }) : null;
  }, [registerMedia]);
  useEffect(() => { if (isPlaying) audioRef.current?.pause(); }, [isPlaying]);
  useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = replaySpeed; }, [audioDataUrl, replaySpeed, view]);


  const loadVocab = useCallback(async (): Promise<void> => {
    const request = ++vocabRequest.current;
    setVocabLoading(true);
    setVocabError('');
    try {
      const result = await ipcClient.getHighlightsByDate(selectedDate);
      if (request !== vocabRequest.current) return;
      if (!Array.isArray(result)) throw new Error(result.error || '生词加载失败');
      setVocabPool(result);
    } catch (e) {
      if (request !== vocabRequest.current) return;
      setVocabError((e as Error).message || '加载生词失败');
    } finally {
      if (request === vocabRequest.current) setVocabLoading(false);
    }
  }, [selectedDate]);

  const loadHistory = useCallback(async (): Promise<void> => {
    const request = ++historyLoadRequest.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const list = await listStories(50);
      if (request !== historyLoadRequest.current) return;
      setHistory(list);
    } catch (e) {
      if (request !== historyLoadRequest.current) return;
      setHistoryError((e as Error).message || '加载故事历史失败');
    } finally {
      if (request === historyLoadRequest.current) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (previousDate.current !== selectedDate) {
      previousDate.current = selectedDate;
      setSelectedWords(new Set());
      setCustomInput('');
    }
  }, [selectedDate]);

  useEffect(() => {
    if (!preselection || appliedPreselection.current === preselection) return;
    appliedPreselection.current = preselection;
    if (preselection.date !== selectedDate || textGeneratingRef.current || audioGeneratingRef.current) return;
    setSelectedWords(new Set(preselection.words.filter(Boolean)));
    setStatusFilter('all');
    setVocabSearch('');
    setIncludeSentences(true);
    setView('create');
    setError('');
    setProgress('');
  }, [preselection, selectedDate]);

  useEffect(() => {
    if (!active) {
      audioRef.current?.pause();
      return;
    }
    void loadVocab();
    void loadHistory();
  }, [active, loadVocab, loadHistory]);

  useEffect(() => {
    onBusyChange?.(phase === 'generatingText' || phase === 'generatingAudio');
  }, [phase, onBusyChange]);

  useEffect(() => () => {
    generationRequest.current++;
    historyRequest.current++;
    historyLoadRequest.current++;
    vocabRequest.current++;
  }, []);

  const wordList = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const h of vocabPool) {
      if (statusFilter !== 'all' && h.status !== statusFilter) continue;
      const t = (h.original_text || '').trim();
      if (!t || (vocabSearch.trim() && !t.toLowerCase().includes(vocabSearch.trim().toLowerCase()))) continue;
      if (!includeSentences && t.length > SENTENCE_THRESHOLD) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
    return out;
  }, [vocabPool, statusFilter, includeSentences, vocabSearch]);

  const totalWordCount = useMemo(
    () => new Set(vocabPool.map((h) => (h.original_text || '').trim()).filter(Boolean)).size,
    [vocabPool]
  );

  const toggleWord = (w: string): void => {
    setSelectedWords((prev) => {
      const next = new Set(prev);
      if (next.has(w)) next.delete(w);
      else next.add(w);
      return next;
    });
  };

  const pickRandom = (): void => {
    const pool = [...wordList];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    setSelectedWords(new Set(pool.slice(0, Math.min(DEFAULT_WORD_COUNT, pool.length))));
  };

  const clearSelected = (): void => setSelectedWords(new Set());

  const addCustomWords = (): void => {
    const tokens = customInput
      .split(/[,，;；\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 80);
    if (!tokens.length) return;
    setSelectedWords((prev) => {
      const next = new Set(prev);
      for (const t of tokens) next.add(t);
      return next;
    });
    setCustomInput('');
  };

  const handleGenerateText = async (): Promise<void> => {
    if (textGeneratingRef.current || audioGeneratingRef.current) return;
    if (selectedWords.size === 0) {
      setError('请至少选择一个生词');
      setPhase('error');
      return;
    }
    const request = ++generationRequest.current;
    textGeneratingRef.current = true;
    ++historyRequest.current;
    setError('');
    setPhase('generatingText');
    setBlind(false);
    setProgress('');
    // Keep the currently saved story (body, ID and audio) untouched until the
    // replacement has both generated and saved successfully.
    const words = Array.from(selectedWords);
    const requestedStyle = style;
    const requestedDifficulty = difficulty;
    const requestedModel = chatModel;
    try {
      const result = await generateStoryText({
        words,
        style: requestedStyle,
        difficulty: requestedDifficulty,
        length,
        bilingual,
        model: requestedModel,
        onProgress: (acc) => {
          if (request === generationRequest.current) setProgress(acc);
        }
      });
      if (request !== generationRequest.current) return;
      const id = await saveStory({
        title: result.title,
        bodyEn: result.bodyEn,
        bodyZh: result.bodyZh,
        vocabWords: words,
        style: requestedStyle,
        difficulty: requestedDifficulty,
        chatModel: requestedModel
      });
      if (request !== generationRequest.current) return;
      setStoryId(id);
      setTitle(result.title);
      setBodyEn(result.bodyEn);
      setBodyZh(result.bodyZh);
      setStoryVocabWords(words);
      setAudioPath('');
      setAudioDataUrl('');
      setPhase('textReady');
      setView('library');
      setProgress('');
      void loadHistory();
    } catch (e) {
      if (request !== generationRequest.current) return;
      console.error(e);
      setError((e as Error).message || '生成失败');
      setPhase('error');
    } finally {
      if (request === generationRequest.current) textGeneratingRef.current = false;
    }
  };

  const handleGenerateAudio = async (): Promise<void> => {
    if (!bodyEn || textGeneratingRef.current || audioGeneratingRef.current) return;
    const request = ++generationRequest.current;
    audioGeneratingRef.current = true;
    ++historyRequest.current;
    const targetStoryId = storyId;
    const text = bodyEn.replace(/\*\*/g, '');
    const requestedVoice = voice;
    const requestedModel = ttsModel;
    setPhase('generatingAudio');
    setError('');
    try {
      const supportsInstruction = STEP_TTS_MODELS.find((m) => m.id === requestedModel)?.supportsInstruction;
      const r = await generateAudio({
        text,
        voice: requestedVoice,
        speed,
        model: requestedModel,
        instruction: supportsInstruction ? instruction : undefined
      });
      if (request !== generationRequest.current) return;
      if (!r.success || !r.filePath) throw new Error(r.error || 'TTS 失败');
      const dataUrl = await loadAudioDataUrl(r.filePath);
      if (request !== generationRequest.current) return;
      setAudioPath(r.filePath);
      setAudioDataUrl(dataUrl);
      if (targetStoryId !== null) {
        await updateStoryAudio(targetStoryId, r.filePath, r.size || 0, requestedVoice, requestedModel);
      }
      if (request !== generationRequest.current) return;
      setPhase('audioReady');
      void loadHistory();
    } catch (e) {
      if (request !== generationRequest.current) return;
      console.error(e);
      setError((e as Error).message || '语音生成失败');
      setPhase('error');
    } finally {
      if (request === generationRequest.current) audioGeneratingRef.current = false;
    }
  };

  const handleDownloadAudio = async (): Promise<void> => {
    if (!audioPath) return;
    try {
      const safe = (title || 'story').replace(/[^\w一-龥-]+/g, '_').slice(0, 40);
      await downloadAudio(audioPath, `${safe || 'story'}.mp3`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleDownloadText = async (): Promise<void> => {
    if (!bodyEn) return;
    const md =
      `# ${title || 'Story'}\n\n` +
      `> 生词：${storyVocabWords.join(', ')}\n\n` +
      `## English\n\n${bodyEn}\n\n` +
      (bodyZh ? `## 中文\n\n${bodyZh}\n` : '');
    try {
      const safe = (title || 'story').replace(/[^\w一-龥-]+/g, '_').slice(0, 40);
      await downloadText(md, `${safe || 'story'}.md`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const openHistory = async (row: StoryRow): Promise<void> => {
    const request = ++historyRequest.current;
    setError('');
    setBlind(false);
    setView('library');
    setStoryId(row.id);
    setTitle(row.title || '');
    setBodyEn(row.body_en || '');
    setBodyZh(row.body_zh || '');
    setStoryVocabWords(Array.isArray(row.vocab_words) ? row.vocab_words : []);
    setSelectedWords(new Set(Array.isArray(row.vocab_words) ? row.vocab_words : []));
    if (row.style) setStyle(row.style as StoryStyle);
    if (row.difficulty) setDifficulty(row.difficulty as StoryDifficulty);
    if (row.voice) setVoice(row.voice);
    if (row.model) setTtsModel(row.model);
    if (row.chat_model) setChatModel(row.chat_model);
    setAudioPath(row.audio_path || '');
    setAudioDataUrl('');
    if (row.audio_path) {
      try {
        const url = await loadAudioDataUrl(row.audio_path);
        if (request !== historyRequest.current) return;
        setAudioDataUrl(url);
        setPhase('audioReady');
      } catch (e) {
        if (request !== historyRequest.current) return;
        setError('原有配音不可用，可重新生成语音');
        setPhase('textReady');
      }
    } else {
      setPhase('textReady');
    }
  };

  const handleDeleteHistory = async (id: number): Promise<void> => {
    if (!window.confirm('删除这篇历史故事及其配音？')) return;
    try {
      await deleteStory(id);
      if (storyId === id) {
        ++historyRequest.current;
        setStoryId(null);
        setTitle('');
        setBodyEn('');
        setBodyZh('');
        setStoryVocabWords([]);
        setSelectedWords(new Set());
        setAudioPath('');
        setAudioDataUrl('');
        setPhase('idle');
      }
      loadHistory();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const isBusy = phase === 'generatingText' || phase === 'generatingAudio';
  const filteredHistory = history.filter(row => {
    const query = historySearch.trim().toLowerCase();
    return !query || [row.title, row.body_en, ...(row.vocab_words || [])].some(value => value?.toLowerCase().includes(query));
  });

  const advanced = (audio: boolean) => <Accordion disableGutters variant="outlined" sx={{ borderRadius: '10px !important', '&:before': { display: 'none' } }}>
    <AccordionSummary expandIcon={<ExpandMore />}><Typography variant="subtitle2">{audio ? '配音设置' : '模型设置'}</Typography></AccordionSummary>
    <AccordionDetails>
      <Stack spacing={1.5}>
        {!audio ? <TextField select label="对话模型" size="small" fullWidth value={chatModel} onChange={event => setChatModel(event.target.value)}>
          {STEP_CHAT_MODELS.map(model => <MenuItem key={model.id} value={model.id}><Box sx={{ minWidth: 0 }}><Typography variant="body2">{model.label}</Typography>{model.hint && <Typography variant="caption" color="text.secondary" noWrap>{model.hint}</Typography>}</Box></MenuItem>)}
        </TextField> : <>
          <TextField select size="small" fullWidth label="TTS 模型" value={ttsModel} onChange={event => setTtsModel(event.target.value)}>
            {STEP_TTS_MODELS.map(model => <MenuItem key={model.id} value={model.id}>{model.label}</MenuItem>)}
          </TextField>
          <TextField select size="small" fullWidth label="语音" value={voice} onChange={event => setVoice(event.target.value)}>
            {STEP_TTS_VOICES.map(item => <MenuItem key={item.id} value={item.id}><Stack direction="row" alignItems="center" gap={1}><Typography variant="body2">{item.label}</Typography>{item.englishFitness === 'best' && <Chip size="small" label="英文优" color="success" variant="outlined" />}</Stack></MenuItem>)}
          </TextField>
          <TextField size="small" type="number" label="生成语速" fullWidth value={speed} onChange={event => setSpeed(Math.max(0.5, Math.min(2, Number(event.target.value) || 1)))} slotProps={{ htmlInput: { step: 0.1, min: 0.5, max: 2 } }} />
          {STEP_TTS_MODELS.find(model => model.id === ttsModel)?.supportsInstruction && <TextField size="small" fullWidth label="配音风格" value={instruction} onChange={event => setInstruction(event.target.value.slice(0, 200))} multiline minRows={2} helperText={`${instruction.length}/200 · 口音、音色和节奏`} />}
        </>}
      </Stack>
    </AccordionDetails>
  </Accordion>;

  const content = <>
    <ToggleButtonGroup fullWidth exclusive size="small" value={view} onChange={(_, value: 'create' | 'library' | null) => value && setView(value)} disabled={isBusy} aria-label="故事工作区">
      <ToggleButton value="create" aria-label="新建故事"><AutoStoriesOutlined fontSize="small" sx={{ mr: 0.5 }} />新建故事</ToggleButton>
      <ToggleButton value="library" aria-label="历史故事">历史故事 <Box component="span" sx={{ ml: 0.75, color: 'text.secondary', fontSize: 11 }}>{history.length}</Box></ToggleButton>
    </ToggleButtonGroup>
    {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
    {view === 'create' ? <>
      <PanelSection title="选择学习词句" action={<Button size="small" startIcon={<Refresh />} onClick={loadVocab}>刷新生词</Button>}>
        <Stack spacing={1.25}>
          <Typography variant="caption" color="text.secondary">所选日期：{selectedDate} · 仅使用当天新增记录</Typography>
          <TextField fullWidth size="small" placeholder="搜索最近收藏的词句" value={vocabSearch} onChange={event => setVocabSearch(event.target.value)}
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { 'aria-label': '搜索生词' } }} />
          <Stack direction="row" gap={0.5} flexWrap="wrap">
            {STATUS_FILTERS.map(item => <Chip key={item.key} label={item.label} size="small" color={statusFilter === item.key ? 'primary' : 'default'} variant={statusFilter === item.key ? 'filled' : 'outlined'} onClick={() => setStatusFilter(item.key)} />)}
          </Stack>
          <Stack direction="row" justifyContent="space-between" alignItems="center" gap={0.5} flexWrap="wrap">
            <FormControlLabel sx={{ m: 0 }} control={<Switch size="small" checked={includeSentences} onChange={event => setIncludeSentences(event.target.checked)} />} label={<Typography variant="caption">包含整句</Typography>} />
            <Button startIcon={<Shuffle />} size="small" onClick={pickRandom} disabled={!wordList.length}>随机 {DEFAULT_WORD_COUNT} 个</Button>
          </Stack>
          <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, p: 1, minHeight: 65, maxHeight: 172, overflowY: 'auto', bgcolor: 'background.default', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start', gap: 0.75 }}>
            {vocabLoading ? <CircularProgress size={17} /> : vocabError ? <Alert severity="error" sx={{ width: '100%' }}>{vocabError}</Alert> : wordList.length === 0 ? <Typography variant="body2" color="text.secondary">{totalWordCount === 0 ? '这一天还没有新增生词，可以在下方手动添加。' : '当前筛选没有可选词句'}</Typography> : wordList.map(word => (
              <Tooltip key={word} title={word}><Chip label={word.length > 30 ? `${word.slice(0,28)}…` : word} size="small" color={selectedWords.has(word) ? 'primary' : 'default'} variant={selectedWords.has(word) ? 'filled' : 'outlined'} onClick={() => toggleWord(word)} sx={{ maxWidth: '100%', bgcolor: selectedWords.has(word) ? undefined : '#fff' }} /></Tooltip>
            ))}
          </Box>
          <Stack direction="row" gap={0.75}>
            <TextField size="small" fullWidth placeholder="词或短语，用逗号分隔" value={customInput} onChange={event => setCustomInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addCustomWords(); } }} slotProps={{ htmlInput: { 'aria-label': '添加词句' } }} />
            <Button variant="outlined" size="small" startIcon={<Add />} disabled={!customInput.trim()} onClick={addCustomWords}>添加</Button>
          </Stack>
          <Stack direction="row" justifyContent="space-between" alignItems="center"><Typography variant="subtitle2">已选 {selectedWords.size} 项</Typography><Button size="small" disabled={!selectedWords.size} onClick={clearSelected}>清空</Button></Stack>
          {selectedWords.size > 0 && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {Array.from(selectedWords).map(word => <Tooltip title={word} key={word}><Chip label={word} size="small" onDelete={() => toggleWord(word)} color="primary" variant="outlined" sx={{ maxWidth: '100%' }} /></Tooltip>)}
          </Box>}
        </Stack>
      </PanelSection>
      <PanelSection title="故事偏好">
        <Stack spacing={1.5}>
          <TextField size="small" select fullWidth label="体裁" value={style} onChange={event => setStyle(event.target.value as StoryStyle)}>
            <MenuItem value="short_story">日常短故事</MenuItem><MenuItem value="scene">情景描写</MenuItem><MenuItem value="dialogue">双人对话</MenuItem>
          </TextField>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
            <TextField size="small" select fullWidth label="难度" value={difficulty} onChange={event => setDifficulty(event.target.value as StoryDifficulty)}>
              {['A2', 'B1', 'B2'].map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </TextField>
            <TextField size="small" select fullWidth label="长度" value={length} onChange={event => setLength(event.target.value as StoryLength)}>
              <MenuItem value="short">短</MenuItem><MenuItem value="medium">中</MenuItem><MenuItem value="long">长</MenuItem>
            </TextField>
          </Box>
          <FormControlLabel control={<Switch size="small" checked={bilingual} onChange={event => setBilingual(event.target.checked)} />} label="生成中文翻译" />
          <Button fullWidth variant="contained" startIcon={phase === 'generatingText' ? <CircularProgress size={16} /> : <AutoStoriesOutlined />} disabled={isBusy || selectedWords.size === 0} onClick={handleGenerateText}>{phase === 'generatingText' ? '正在生成故事…' : '生成故事文本'}</Button>
          {phase === 'generatingText' && progress && <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', maxHeight: 100, overflow: 'auto', overflowWrap: 'anywhere' }}>{progress.slice(-350)}</Typography>}
        </Stack>
      </PanelSection>
      {advanced(false)}
    </> : <>
      {bodyEn && <PanelSection title="故事阅读">
        <Stack spacing={1.5}>
          <Typography component="h3" sx={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.035em', lineHeight: 1.25, overflowWrap: 'anywhere' }}>{title || 'Story'}</Typography>
          <Stack direction="row" gap={0.75} flexWrap="wrap">
            <Chip size="small" label={difficulty} variant="outlined" />
            <Chip size="small" label={`${bodyEn.trim().split(/\s+/).length} 词`} variant="outlined" />
            {audioDataUrl && <Chip size="small" icon={<HeadphonesOutlined />} label="已有配音" color="primary" />}
          </Stack>
          {audioDataUrl && <Box sx={{ bgcolor: '#edf6f3', borderRadius: 2, p: 1.25 }}>
            <audio ref={bindAudio} aria-label="故事音频" controls loop={repeatAudio} src={audioDataUrl} onPlay={() => { exitAll(); if (isLoaded) playerRef.current?.pause(); }} style={{ width: '100%', display: 'block' }} />
            <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={0.75} sx={{ mt: 1 }}>
              <FormControlLabel sx={{ m: 0 }} control={<Switch size="small" checked={repeatAudio} onChange={event => setRepeatAudio(event.target.checked)} />} label={<Typography variant="caption">循环</Typography>} />
              <Button size="small" variant={blind ? 'contained' : 'outlined'} onClick={() => setBlind(!blind)}>{blind ? '显示原文' : '盲听'}</Button>
              <TextField select size="small" value={replaySpeed} onChange={event => setReplaySpeed(Number(event.target.value))} slotProps={{ select: { native: true }, htmlInput: { 'aria-label': '回放速度' } }}>
                {[0.75,1,1.25,1.5].map(value => <option value={value} key={value}>{value}×</option>)}
              </TextField>
            </Stack>
          </Box>}
          {!blind && <>
            <Typography lang="en" component="div" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '1rem', lineHeight: 1.9 }}>{renderInlineBold(bodyEn)}</Typography>
            {bodyZh && <Box sx={{ borderTop: '1px solid', borderColor: 'divider', pt: 1 }}>
              <Button size="small" onClick={() => setShowTranslation(!showTranslation)}>{showTranslation ? '隐藏中文' : '显示中文'}</Button>
              {showTranslation && <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.8 }}>{bodyZh}</Typography>}
            </Box>}
          </>}
          <Button variant="contained" fullWidth disabled={isBusy} startIcon={phase === 'generatingAudio' ? <CircularProgress size={15} /> : <GraphicEq />} onClick={handleGenerateAudio}>{phase === 'generatingAudio' ? '配音生成中…' : audioDataUrl ? '重新生成语音' : '生成语音'}</Button>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
            <Button size="small" variant="outlined" startIcon={<Download />} disabled={!audioPath} onClick={handleDownloadAudio}>下载 MP3</Button>
            <Button size="small" variant="outlined" startIcon={<Download />} onClick={handleDownloadText}>下载文本</Button>
          </Box>
        </Stack>
      </PanelSection>}
      {bodyEn && advanced(true)}
      <PanelSection title="历史故事" action={<Button size="small" startIcon={<Refresh />} onClick={loadHistory}>刷新</Button>}>
        <Stack spacing={1}>
          <TextField fullWidth size="small" placeholder="搜索故事、词汇" value={historySearch} onChange={event => setHistorySearch(event.target.value)} slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { 'aria-label': '搜索历史故事' } }} />
          {historyLoading ? <CircularProgress size={18} /> : historyError ? <Alert severity="error">{historyError}</Alert> : history.length === 0 ? <Box sx={{ textAlign: 'center', py: 3 }}><AutoStoriesOutlined sx={{ color: 'text.secondary', fontSize: 34, mb: 1 }} /><Typography variant="body2" color="text.secondary">还没有生成过。</Typography><Button sx={{ mt: 1 }} onClick={() => setView('create')}>新建故事</Button></Box> : <>
            {filteredHistory.map(row => <Stack key={row.id} direction="row" alignItems="center" gap={0.25} sx={{ border: '1px solid', borderColor: storyId === row.id ? 'primary.main' : 'divider', bgcolor: storyId === row.id ? '#edf6f3' : '#fff', borderRadius: 2 }}>
              <ButtonBase disabled={isBusy} onClick={() => void openHistory(row)} sx={{ minWidth: 0, flex: 1, textAlign: 'left', p: 1.25, justifyContent: 'flex-start' }}>
                <Stack direction="row" alignItems="center" gap={1} sx={{ minWidth: 0, width: '100%' }}>
                  <Box sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', flexShrink: 0, bgcolor: '#e3f2ef', color: 'primary.main', borderRadius: 2 }}>{row.audio_path ? <HeadphonesOutlined fontSize="small" /> : <AutoStoriesOutlined fontSize="small" />}</Box>
                  <Box sx={{ minWidth: 0, flex: 1 }}><Typography variant="body2" fontWeight={650} noWrap>{row.title || row.body_en.slice(0,40)}</Typography>
                    <Typography variant="caption" color="text.secondary" display="block" noWrap>{formatStoryCreatedDate(row.created_at)} · {row.difficulty || '英语'} · {row.vocab_words?.length || 0} 词</Typography></Box>
                </Stack>
              </ButtonBase>
              <Tooltip title="删除故事"><IconButton aria-label="删除故事" size="small" disabled={isBusy} onClick={() => void handleDeleteHistory(row.id)} sx={{ mr: 0.5 }}><Delete fontSize="small" /></IconButton></Tooltip>
            </Stack>)}
            {filteredHistory.length === 0 && <Typography variant="body2" color="text.secondary">没有匹配的故事</Typography>}
          </>}
        </Stack>
      </PanelSection>
    </>}
  </>;
  return embedded ? content : <LearningPage title="故事练习" description="用自己的生词生成可阅读、可听的故事" onBack={onBackToSubtitle}>{content}</LearningPage>;
};
export default StoryTab;
