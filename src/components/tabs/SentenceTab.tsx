import React, { useEffect, useRef, useState } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, ButtonBase, CircularProgress, Divider, Paper, Stack, TextField, Typography
} from '@mui/material';
import { Bookmark, BookmarkBorder, ContentCut, EditOutlined, ExpandMore, Headphones, Repeat } from '@mui/icons-material';
import { useVideo, useTimeStats } from '../../contexts/AppContext';
import { useListening } from '../../contexts/ListeningContext';
import { useSubtitles } from '../../contexts/SubtitleContext';
import type { SentenceStudy } from '../../hooks/useSentenceStudy';
import type { SentenceClip } from '../../types/sentence';
import dictionaryService, { formatDictionaryResult } from '../../utils/dictionaryService';
import aiService from '../../services/aiService';
import { createHighlight, findCachedExplanation, saveExplanationCache } from '../../services/highlightService';
import { EXPLANATION_PROMPT_VERSION } from '../../types/ai';
import type { ExplanationLookupKind, SaveExplanationCachePayload } from '../../types/ai';
import { ipcClient } from '../../services/ipcClient';
import ListeningControlBar, { formatListeningTime } from '../ListeningControlBar';
import DictationPractice, { type DictationGradedAttempt } from '../DictationPractice';
import type { DictationRecord } from '../../types/dictationRecord';

const fileName = (source: string): string => source.split(/[/\\]/).pop() || source;
const formatRange = (range: { start: number; end: number }): string =>
  `${formatListeningTime(range.start)} – ${formatListeningTime(range.end)}`;

const SentenceAudio: React.FC<{ clip: SentenceClip; paused: boolean; onPlaybackStarted?: () => void }> = ({ clip, paused, onPlaybackStarted }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unregisterRef = useRef<(() => void) | null>(null);
  const { registerMedia } = useTimeStats();
  const { playerRef, isPlaying, isLoaded } = useVideo();
  const { exitAll } = useListening();
  const [repeat, setRepeat] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [audioError, setAudioError] = useState('');
  const hasPlayedRef = useRef(false);
  const practicing = Boolean(onPlaybackStarted);

  const bindAudio = React.useCallback((node: HTMLAudioElement | null) => {
    unregisterRef.current?.();
    if (audioRef.current && audioRef.current !== node) audioRef.current.pause();
    audioRef.current = node;
    unregisterRef.current = node ? registerMedia(node, { mediaType: 'sentence', videoId: clip.videoPath }) : null;
  }, [registerMedia, clip.videoPath]);

  useEffect(() => {
    if (isPlaying || paused) audioRef.current?.pause();
  }, [isPlaying, paused]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed, clip.audioBase64]);

  useEffect(() => setAudioError(''), [clip.audioBase64]);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    hasPlayedRef.current = false;
  }, [practicing, clip.audioBase64]);

  return (
    <Box sx={{ mt: 2 }}>
      <Stack direction="row" alignItems="center" spacing={0.75} sx={{ mb: 0.75 }}>
        <Headphones fontSize="small" color="action" />
        <Typography variant="subtitle2" sx={{ flex: 1 }}>单句原声</Typography>
        <Button size="small" startIcon={<Repeat />} variant={repeat ? 'contained' : 'outlined'}
          aria-pressed={repeat} onClick={() => setRepeat(!repeat)}>
          {repeat ? '循环播放' : '单次播放'}
        </Button>
        <TextField select size="small" value={speed}
          onChange={event => setSpeed(Number(event.target.value))}
          slotProps={{ select: { native: true }, htmlInput: { 'aria-label': '单句播放速度' } }}
          sx={{ '& .MuiOutlinedInput-input': { py: 0.5, fontSize: 12 } }}>
          {[0.6, 0.8, 1, 1.25, 1.5].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </TextField>
      </Stack>
      <audio
        ref={bindAudio}
        aria-label="单句原声播放器"
        controls
        loop={repeat && !onPlaybackStarted}
        preload="metadata"
        src={`data:audio/mpeg;base64,${clip.audioBase64}`}
        onPlay={() => {
          if (paused) {
            audioRef.current?.pause();
            return;
          }
          exitAll();
          if (isLoaded) playerRef.current?.pause();
          if (!hasPlayedRef.current || (audioRef.current?.currentTime ?? 0) < 0.2) onPlaybackStarted?.();
          hasPlayedRef.current = true;
        }}
        onEnded={() => {
          const audio = audioRef.current;
          if (!onPlaybackStarted || !repeat || paused || !audio) return;
          audio.currentTime = 0;
          void audio.play().catch(() => setAudioError('无法继续循环播放，请手动重听。'));
        }}
        onError={() => setAudioError('单句音频无法播放，请重新提取或打开收藏。')}
        style={{ width: '100%', display: 'block', height: 42 }}
      />
      {audioError && <Alert severity="error" sx={{ mt: 1 }}>{audioError}</Alert>}
    </Box>
  );
};

type DefinitionSource = 'dictionary' | 'ai' | null;

const SentenceText: React.FC<{ clip: SentenceClip; disabled: boolean; isSaved: boolean; onEdit: (text: string) => void }> = ({ clip, disabled, isSaved, onEdit }) => {
  const { videoPath } = useVideo();
  const { subtitles } = useSubtitles();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(clip.text);
  const [selected, setSelected] = useState('');
  const [definition, setDefinition] = useState('');
  const [definitionSource, setDefinitionSource] = useState<DefinitionSource>(null);
  const [lookupError, setLookupError] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [needsDictionary, setNeedsDictionary] = useState(false);
  const [wordSaved, setWordSaved] = useState(false);
  const [wordSaving, setWordSaving] = useState(false);
  const generation = useRef(0);
  const aiPayloadRef = useRef<SaveExplanationCachePayload | null>(null);
  useEffect(() => () => { generation.current++; }, []);

  const lookup = async (text: string, ai = false): Promise<void> => {
    const current = ++generation.current;
    setSelected(text);
    setDefinition('');
    setDefinitionSource(null);
    setLookupError('');
    setNeedsDictionary(false);
    setWordSaved(false);
    setWordSaving(false);
    aiPayloadRef.current = null;
    setLookupLoading(true);
    try {
      if (ai) {
        // Context must belong to the clip's own video, even when reviewing a
        // saved clip while a different movie is open.
        const cues = clip.videoPath === videoPath ? subtitles : [];
        const context = {
          sentence: clip.text,
          before: cues.findLast(cue => cue.end <= clip.start)?.text ?? '',
          after: cues.find(cue => cue.start >= clip.end)?.text ?? ''
        };
        const lookupKind: ExplanationLookupKind = text.trim() === clip.text.trim() ? 'sentence' : 'word';
        let model = aiService.getConfiguredModel();
        try {
          const config = await aiService.getApiConfig({ requireApiKey: false });
          model = config.model || model;
        } catch (error) {
          console.warn('读取 AI 模型配置失败，使用默认缓存模型:', error);
        }
        if (generation.current !== current) return;

        const identity = {
          context,
          language: 'zh' as const,
          model,
          promptVersion: EXPLANATION_PROMPT_VERSION,
          origin: 'ai' as const,
          lookupKind
        };
        let cached: string | null = null;
        try {
          cached = await findCachedExplanation(clip.videoPath, text, identity);
        } catch (error) {
          console.error('讲解缓存查询失败，降级到实时请求:', error);
        }
        if (generation.current !== current) return;

        const result = cached || await aiService.getExplanation(text, {
          language: 'zh', videoPath: clip.videoPath, currentTime: clip.start,
          context, lookupKind, model
        });
        if (generation.current !== current) return;
        setDefinition(result);
        setDefinitionSource('ai');

        // Keep the established explicit Save action in the single-sentence panel.
        const payload: SaveExplanationCachePayload = {
          videoPath: clip.videoPath,
          videoTitle: fileName(clip.videoPath),
          text,
          ...identity,
          explanation: result,
          startTime: clip.start
        };
        aiPayloadRef.current = payload;
        if (!cached) {
          const saved = await saveExplanationCache({ ...payload, recordLearning: false });
          if (saved.error) console.error('缓存 AI 讲解失败:', saved.error);
        }
      } else {
        // Local dictionary results never enter the AI explanation cache.
        const result = await dictionaryService.lookup(text);
        if (generation.current !== current) return;
        if (result) {
          setDefinition(formatDictionaryResult(result));
          setDefinitionSource('dictionary');
        } else {
          const status = await ipcClient.getDictionaryStatus();
          if (generation.current !== current) return;
          setNeedsDictionary(!status.exists);
          setLookupError(status.exists ? `本地字典未找到「${text}」` : '尚未配置本地字典，可选择字典文件或使用 AI 解释。');
        }
      }
    } catch (e) {
      if (generation.current === current) {
        setNeedsDictionary(Boolean((e as { needsDictionary?: boolean }).needsDictionary));
        setLookupError((e as Error).message || '查询失败，请重试');
      }
    } finally {
      if (generation.current === current) setLookupLoading(false);
    }
  };

  const selectDictionary = async (): Promise<void> => {
    const current = generation.current;
    try {
      const result = await ipcClient.selectDictionaryFile();
      if (generation.current !== current || result.canceled) return;
      if (result.error) throw new Error(result.error);
      await lookup(selected);
    } catch (e) {
      if (generation.current === current) setLookupError((e as Error).message || '字典配置失败');
    }
  };

  const saveDefinition = async (): Promise<void> => {
    const current = generation.current;
    setWordSaving(true);
    try {
      if (definitionSource === 'ai') {
        const payload = aiPayloadRef.current;
        if (!payload || wordSaved) {
          if (generation.current === current) setWordSaved(true);
          return;
        }
        const result = await saveExplanationCache(payload);
        if (!result.success) throw new Error(result.error || '保存失败');
      } else {
        const result = await createHighlight({
          video_path: clip.videoPath,
          video_title: fileName(clip.videoPath),
          start_time: clip.start,
          end_time: clip.end,
          original_text: selected,
          explanation: definition,
          language: 'zh',
          status: 'learning'
        });
        if (!result.success) throw new Error(result.error || '保存失败');
      }
      if (generation.current === current) setWordSaved(true);
    } catch (e) {
      if (generation.current === current) setLookupError((e as Error).message || '保存失败');
    } finally {
      if (generation.current === current) setWordSaving(false);
    }
  };

  return (
    <>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mt: 1.5 }}>
        <Typography variant="caption" color="text.secondary">点击单词查词</Typography>
        {!isSaved && <Button size="small" startIcon={<EditOutlined />} disabled={disabled} onClick={() => { setDraft(clip.text); setEditing(true); }}>
          编辑文字
        </Button>}
      </Stack>
      {editing ? (
        <Stack spacing={1}>
          <TextField fullWidth multiline size="small" value={draft} onChange={event => setDraft(event.target.value)} inputProps={{ 'aria-label': '编辑单句文本' }} />
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button size="small" onClick={() => setEditing(false)}>取消</Button>
            <Button size="small" variant="contained" disabled={!draft.trim() || disabled} onClick={() => { onEdit(draft); setEditing(false); }}>完成</Button>
          </Stack>
        </Stack>
      ) : (
        <Typography component="div" sx={{ fontSize: '1.15rem', lineHeight: 1.85, overflowWrap: 'anywhere', fontWeight: 500 }}>
          {clip.text.split(/([A-Za-z]+(?:[’'-][A-Za-z]+)*)/).map((token, index) => index % 2 === 1 ? (
            <ButtonBase key={index} onClick={() => void lookup(token)}
              sx={{ display: 'inline', font: 'inherit', verticalAlign: 'baseline', borderRadius: 0.5, color: 'primary.main', bgcolor: selected === token ? 'action.selected' : 'transparent', '&:hover': { bgcolor: 'action.hover', textDecoration: 'underline' } }}>
              {token}
            </ButtonBase>
          ) : <React.Fragment key={index}>{token}</React.Fragment>)}
        </Typography>
      )}
      <Button size="small" onClick={() => void lookup(clip.text, true)} disabled={lookupLoading} sx={{ mt: 0.5 }}>AI 解释整句</Button>

      {selected && (
        <Box sx={{ mt: 1.5, p: 1.5, bgcolor: '#f3f6fa', borderRadius: 1.5 }}>
          <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1}>
            <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{selected}</Typography>
            <Button size="small" onClick={() => { generation.current++; setSelected(''); setLookupLoading(false); }} sx={{ minWidth: 0 }}>关闭</Button>
          </Stack>
          {lookupLoading && <CircularProgress size={20} sx={{ my: 1 }} />}
          {lookupError && <Typography variant="body2" color="error" sx={{ my: 1 }}>{lookupError}</Typography>}
          {definition && <Typography variant="body2" component="div" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.65, mt: 1, maxHeight: '35vh', overflowY: 'auto' }}>
            {definition.replace(/<think>[\s\S]*?<\/think>/g, '').split(/(\*\*[^*]+\*\*)/).map((part, i) => part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <React.Fragment key={i}>{part}</React.Fragment>)}
          </Typography>}
          <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: 1 }}>
            {needsDictionary && <Button size="small" onClick={() => void selectDictionary()}>选择字典文件</Button>}
            {!lookupLoading && (!definition || selected !== clip.text) && <Button size="small" variant="outlined" onClick={() => void lookup(selected, true)}>AI 解释</Button>}
            {definition && <Button size="small" variant="outlined" disabled={wordSaved || wordSaving || lookupLoading} onClick={() => void saveDefinition()}>{wordSaved ? '已保存' : selected === clip.text ? '保存解释' : '保存生词'}</Button>}
          </Stack>
        </Box>
      )}
    </>
  );
};

const BUSY_LABEL: Record<NonNullable<SentenceStudy['busy']>, string> = {
  recognizing: '正在识别附近的语音…',
  extracting: '正在提取单句原声…',
  opening: '正在读取收藏音频…',
  saving: '正在保存句子和音频…'
};

const SentenceTab: React.FC<{ study: SentenceStudy; onCapture: () => void; onDictationModeChange?: (active: boolean) => void }> = ({ study, onCapture, onDictationModeChange }) => {
  const { videoPath, isLoaded } = useVideo();
  const { clip, busy, saved, isSaved, error, savedError, savedLoading, loadSaved, save, openSaved, editText, adjustClip } = study;
  const extracting = busy === 'recognizing' || busy === 'extracting' || busy === 'opening';
  const updatingSaved = Boolean(clip?.id);
  const clipKey = clip ? JSON.stringify([clip.videoPath, clip.start, clip.end, clip.text]) : '';
  const [practice, setPractice] = useState<{ id: string; clipKey: string; playCount: number } | null>(null);
  const activePractice = practice?.clipKey === clipKey ? practice : null;
  const dictating = Boolean(activePractice);
  const [unsavedAttempts, setUnsavedAttempts] = useState<DictationRecord[]>([]);
  const [savingAttempts, setSavingAttempts] = useState(false);
  const [persistError, setPersistError] = useState('');
  const savingAttemptsRef = useRef(false);

  useEffect(() => {
    if (practice && practice.clipKey !== clipKey) setPractice(null);
  }, [practice, clipKey]);
  useEffect(() => {
    onDictationModeChange?.(dictating);
    return () => onDictationModeChange?.(false);
  }, [dictating, onDictationModeChange]);

  const startPractice = (): void => {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPractice({ id, clipKey, playCount: 0 });
  };
  const onPlaybackStarted = React.useCallback(() => {
    setPractice(previous => previous && { ...previous, playCount: previous.playCount + 1 });
  }, []);

  const persistAttempts = async (records: DictationRecord[]): Promise<void> => {
    if (savingAttemptsRef.current) return;
    savingAttemptsRef.current = true;
    setSavingAttempts(true);
    setPersistError('');
    let remaining = records;
    try {
      for (const record of records) {
        const result = await ipcClient.saveDictationAttempt(record);
        if (!result.success) throw new Error(result.error || '保存失败');
        remaining = remaining.slice(1);
      }
    } catch (error) {
      setPersistError((error as Error).message || '听写记录保存失败');
    } finally {
      setUnsavedAttempts(remaining);
      savingAttemptsRef.current = false;
      setSavingAttempts(false);
    }
  };

  const onGradedAttempt = (attempt: DictationGradedAttempt): void => {
    if (!clip || !activePractice) return;
    const record: DictationRecord = {
      practiceId: activePractice.id, attemptNumber: attempt.attemptNumber, attemptKind: attempt.attemptKind,
      clipId: clip.id, videoPath: clip.videoPath, start: clip.start, end: clip.end,
      referenceText: attempt.referenceText, answerText: attempt.answerText,
      correctCount: attempt.correctCount, referenceCount: attempt.referenceCount,
      accuracy: attempt.accuracy, replayCount: attempt.replayCount, elapsedMs: attempt.elapsedMs
    };
    void persistAttempts([...unsavedAttempts, record]);
  };

  useEffect(() => { void loadSaved(); }, [loadSaved]);

  return (
    <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1.5, bgcolor: '#f4f6f8' }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
        <Typography variant="subtitle1" fontWeight={700}>单句精听</Typography>
        <Button variant="contained" size="small" startIcon={<ContentCut />} onClick={onCapture} disabled={dictating || !videoPath || !isLoaded || Boolean(busy)}>
          提取当前句 · S
        </Button>
      </Stack>
      {busy && <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}><CircularProgress size={17} /><Typography variant="body2">{BUSY_LABEL[busy]}</Typography></Stack>}
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
      {persistError && <Alert severity="error" sx={{ mb: 1.5 }} action={<Button size="small" disabled={savingAttempts} onClick={() => void persistAttempts(unsavedAttempts)}>重试保存</Button>}>听写记录未保存：{persistError}</Alert>}
      {clip ? (
        <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
          <Typography variant="caption" color="text.secondary" display="block" noWrap title={clip.videoPath}>{fileName(clip.videoPath)}</Typography>
          <Typography variant="caption" color="text.secondary">{formatRange(clip)} · {(clip.end - clip.start).toFixed(1)} 秒</Typography>
          <SentenceAudio clip={clip} paused={extracting} onPlaybackStarted={dictating ? onPlaybackStarted : undefined} />
          <Stack direction="row" sx={{ mt: 1.25 }}>
            <Button variant={dictating ? 'outlined' : 'contained'} size="small" fullWidth disabled={Boolean(busy) || savingAttempts}
              onClick={() => dictating ? setPractice(null) : startPractice()}>
              {dictating ? '退出听写' : '开始盲听 / 听写'}
            </Button>
          </Stack>
          {activePractice ? <Box sx={{ mt: 1.5 }}><DictationPractice
            key={activePractice.id} referenceText={clip.text}
            replayCount={Math.max(0, activePractice.playCount - 1)} onGradedAttempt={onGradedAttempt}
            disabled={Boolean(busy) || savingAttempts}
          /></Box> : <>
          <Stack direction="row" flexWrap="wrap" alignItems="center" gap={0.5} sx={{ mt: 1 }}>
            <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>音频微调</Typography>
            <Button size="small" variant="outlined" disabled={Boolean(busy) || clip.start === 0}
              onClick={() => void adjustClip(-0.3, 0)}>补开头 0.3s</Button>
            <Button size="small" disabled={Boolean(busy) || clip.end - clip.start <= 0.5}
              onClick={() => void adjustClip(0.3, 0)}>减开头 0.3s</Button>
            <Button size="small" variant="outlined" disabled={Boolean(busy)}
              onClick={() => void adjustClip(0, 0.5)}>补尾音 0.5s</Button>
            <Button size="small" disabled={Boolean(busy) || clip.end - clip.start <= 0.7}
              onClick={() => void adjustClip(0, -0.5)}>减尾音 0.5s</Button>
          </Stack>
          <SentenceText key={`${clip.videoPath}:${clip.text}`} clip={clip} disabled={Boolean(busy)} isSaved={isSaved || Boolean(clip.id)} onEdit={editText} />
          </>}
          <Divider sx={{ my: 1.5 }} />
          <Button variant={isSaved ? 'outlined' : 'contained'} fullWidth size="medium" startIcon={isSaved ? <Bookmark /> : <BookmarkBorder />}
            disabled={Boolean(busy) || isSaved} onClick={() => void save()}>
            {isSaved ? '已收藏句子' : updatingSaved ? '更新收藏原声' : '收藏句子与原声'}
          </Button>
        </Paper>
      ) : !busy && (
        <Paper variant="outlined" sx={{ p: 2.5, textAlign: 'center', borderRadius: 2 }}>
          <Headphones color="action" sx={{ fontSize: 32, mb: 1 }} />
          <Typography variant="body2" color="text.secondary">播放到想学习的句子时，点击「提取当前句」或按 S。音频和文字将固定在这里，方便循环精听和查词。</Typography>
        </Paper>
      )}

      {!dictating && <>
      <Accordion disableGutters elevation={0} sx={{ mt: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: '8px !important', '&:before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMore />} aria-controls="video-listening-controls" id="video-listening-heading">
          <Typography variant="subtitle2">视频精听控制 · A/B</Typography>
        </AccordionSummary>
        <AccordionDetails sx={{ pt: 0 }}>
          <ListeningControlBar />
        </AccordionDetails>
      </Accordion>

      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 2.5, mb: 1 }}>
        <Typography variant="subtitle1" fontWeight={700}>我的句子 <Typography component="span" variant="caption" color="text.secondary">{saved.length}</Typography></Typography>
        {savedLoading && <CircularProgress size={16} />}
      </Stack>
      {savedError && <Alert severity="error" action={<Button size="small" onClick={() => void loadSaved()}>重试</Button>}>{savedError}</Alert>}
      {!savedLoading && !savedError && saved.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>收藏后的句子可随时在这里打开。</Typography>}
      <Stack spacing={0.75}>
        {saved.map(sentence => (
          <ButtonBase key={sentence.id} disabled={Boolean(busy)} onClick={() => void openSaved(sentence)}
            sx={{ display: 'block', width: '100%', textAlign: 'left', bgcolor: '#fff', border: '1px solid', borderColor: 'divider', borderRadius: 1.5, p: 1.25, '&:hover': { borderColor: 'primary.main' } }}>
            <Stack direction="row" spacing={1} alignItems="flex-start">
              <Headphones fontSize="small" color="primary" sx={{ mt: 0.25 }} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" fontWeight={500} sx={{ overflowWrap: 'anywhere' }}>{sentence.text}</Typography>
                <Typography variant="caption" color="text.secondary" display="block" noWrap>{fileName(sentence.videoPath)} · {formatRange(sentence)}</Typography>
              </Box>
            </Stack>
          </ButtonBase>
        ))}
      </Stack>
      </>}
    </Box>
  );
};

export default SentenceTab;
