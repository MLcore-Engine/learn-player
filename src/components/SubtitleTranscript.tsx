import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type Player from 'video.js/dist/types/player';
import {
  Box, Button, ButtonBase, CircularProgress, IconButton, InputAdornment,
  Stack, TextField, Tooltip, Typography
} from '@mui/material';
import { Clear, Search, SkipNext, SkipPrevious, TranslateOutlined } from '@mui/icons-material';
import { useVideo } from '../contexts/AppContext';
import { useSubtitles } from '../contexts/SubtitleContext';
import SubtitleLookupBubble from './SubtitleLookupBubble';
import type { SubtitleCue } from '../hooks/useSubtitle';
import type { Language } from '../types/highlight';
import {
  findSubtitleIndexAtTime, formatSubtitleTimestamp, getSubtitlePage,
  subtitleMatchesQuery, type SubtitleTextSelection
} from '../utils/subtitleLookup';

const PAGE_SIZE = 80;

interface FilteredCue {
  cue: SubtitleCue;
  index: number;
}

interface TranscriptRowProps {
  entry: FilteredCue;
  active: boolean;
  onSeek: (startTime: number) => void;
  onLookupSelect: (selection: SubtitleTextSelection) => void;
}

const TranscriptRow = React.memo<TranscriptRowProps>(({ entry, active, onSeek, onLookupSelect }) => {
  const { cue, index } = entry;
  const timestamp = formatSubtitleTimestamp(cue.start);

  const selectWord = (word: string, element: HTMLElement): void => {
    const rect = element.getBoundingClientRect();
    onLookupSelect({ text: word, startTime: cue.start, x: rect.left, y: rect.bottom });
  };

  return (
    <Box
      component="li"
      data-transcript-row
      data-cue-index={index}
      data-active={active ? 'true' : 'false'}
      aria-current={active ? 'true' : undefined}
      onClick={() => onSeek(cue.start)}
      sx={{
        px: 1.25, py: 1, mb: 0.75, borderRadius: 1.5,
        border: '1px solid', borderColor: active ? 'primary.main' : 'divider',
        bgcolor: active ? '#e2f2ee' : 'background.paper',
        cursor: 'pointer', minWidth: 0,
        '&:hover': { borderColor: 'primary.main' },
        '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 }
      }}
    >
      <Stack direction="row" spacing={0.75} alignItems="flex-start" sx={{ minWidth: 0 }}>
        <ButtonBase
          component="span"
          role="button"
          tabIndex={0}
          aria-label={`跳转到 ${timestamp}`}
          onClick={(event) => { event.stopPropagation(); onSeek(cue.start); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              onSeek(cue.start);
            }
          }}
          sx={{
            flexShrink: 0, minWidth: 47, px: 0.5, py: 0.25, borderRadius: 0.75,
            bgcolor: active ? 'primary.main' : '#edf2f4', color: active ? '#fff' : 'text.secondary',
            fontSize: '0.72rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums',
            '&:hover': { bgcolor: active ? 'primary.dark' : '#e2e8ec' }
          }}
        >
          {timestamp}
        </ButtonBase>
        <Typography
          component="div"
          lang="en"
          sx={{
            flex: 1, minWidth: 0, fontSize: '0.9rem', lineHeight: 1.75,
            overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', color: 'text.primary'
          }}
        >
          {cue.text.split(/([A-Za-z]+(?:[’'-][A-Za-z]+)*)/g).map((token, tokenIndex) => (
            tokenIndex % 2 === 1 ? (
              <ButtonBase
                key={tokenIndex}
                component="span"
                role="button"
                tabIndex={0}
                aria-label={`查询单词 ${token}`}
                onClick={(event) => {
                  event.stopPropagation();
                  selectWord(token, event.currentTarget);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    selectWord(token, event.currentTarget);
                  }
                }}
                sx={{
                  display: 'inline', p: 0, mx: '1px', borderRadius: 0.5,
                  font: 'inherit', color: 'primary.main', verticalAlign: 'baseline',
                  '&:hover, &:focus-visible': { bgcolor: 'action.hover', textDecoration: 'underline' }
                }}
              >
                {token}
              </ButtonBase>
            ) : <React.Fragment key={tokenIndex}>{token}</React.Fragment>
          ))}
        </Typography>
        <Tooltip title="解释整句">
          <IconButton
            size="small"
            aria-label={`解释整句：${cue.text}`}
            onClick={(event) => {
              event.stopPropagation();
              selectWord(cue.text, event.currentTarget);
            }}
            sx={{ flexShrink: 0, mt: -0.25, mr: -0.5, color: 'text.secondary' }}
          >
            <TranslateOutlined fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Box>
  );
});

TranscriptRow.displayName = 'TranscriptRow';

export interface SubtitleTranscriptProps {
  onExplain: (lang: Language, text: string, startTime?: number | null) => void;
}

/** Searchable, windowed transcript. Playback updates state only on cue changes. */
const SubtitleTranscript: React.FC<SubtitleTranscriptProps> = ({ onExplain }) => {
  const { videoPath, playerRef, videoRef, jumpToTime, isLoaded } = useVideo();
  const { subtitles, loading, error, selectAndLoadSubtitle } = useSubtitles();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [follow, setFollow] = useState(true);
  const [lookup, setLookup] = useState<SubtitleTextSelection | null>(null);
  const [playback, setPlayback] = useState<{ cues: SubtitleCue[]; index: number }>(() => ({
    cues: subtitles, index: -1
  }));
  const listRef = useRef<HTMLUListElement | null>(null);
  const activeIndexRef = useRef(-2);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const suppressRowClickRef = useRef(false);

  const readPlayerTime = useCallback((): number => {
    const playerTime = (playerRef.current as unknown as { currentTime?: () => number } | null)?.currentTime?.();
    if (typeof playerTime === 'number' && Number.isFinite(playerTime)) return playerTime;
    const nativeTime = videoRef.current?.currentTime ?? Number.NaN;
    return Number.isFinite(nativeTime) ? nativeTime : Number.NaN;
  }, [playerRef, videoRef]);

  // A new video or subtitle file invalidates all query/selection/scroll state.
  useEffect(() => {
    setSearch('');
    setPage(0);
    setFollow(true);
    setLookup(null);
    activeIndexRef.current = -2;
    const list = listRef.current;
    if (list) {
      programmaticScrollTargetRef.current = 0;
      list.scrollTop = 0;
    }
  }, [videoPath, subtitles]);

  useEffect(() => {
    const syncActiveCue = (): void => {
      const index = findSubtitleIndexAtTime(subtitles, readPlayerTime());
      if (index === activeIndexRef.current) return;
      activeIndexRef.current = index;
      setPlayback({ cues: subtitles, index });
    };
    syncActiveCue();
    const player = playerRef.current as Player | null;
    const nativeVideo = player ? null : videoRef.current;
    player?.on('timeupdate', syncActiveCue);
    player?.on('seeked', syncActiveCue);
    nativeVideo?.addEventListener('timeupdate', syncActiveCue);
    nativeVideo?.addEventListener('seeked', syncActiveCue);
    return () => {
      player?.off('timeupdate', syncActiveCue);
      player?.off('seeked', syncActiveCue);
      nativeVideo?.removeEventListener('timeupdate', syncActiveCue);
      nativeVideo?.removeEventListener('seeked', syncActiveCue);
    };
  }, [subtitles, videoPath, isLoaded, playerRef, videoRef, readPlayerTime]);

  const activeIndex = playback.cues === subtitles ? playback.index : -1;
  const activeCue = activeIndex >= 0 ? subtitles[activeIndex] : null;
  const filtered = useMemo<FilteredCue[]>(() => {
    const query = search.trim();
    if (!query) return subtitles.map((cue, index) => ({ cue, index }));
    return subtitles
      .map((cue, index) => ({ cue, index }))
      .filter(({ cue }) => subtitleMatchesQuery(cue, query));
  }, [subtitles, search]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageStart = safePage * PAGE_SIZE;
  const visibleRows = filtered.slice(pageStart, pageStart + PAGE_SIZE);
  const activeFilteredIndex = useMemo(
    () => filtered.findIndex(({ index }) => index === activeIndex),
    [filtered, activeIndex]
  );
  const { previousIndex, nextIndex } = useMemo(() => {
    if (activeFilteredIndex >= 0) {
      return {
        previousIndex: activeFilteredIndex - 1,
        nextIndex: activeFilteredIndex < filtered.length - 1 ? activeFilteredIndex + 1 : -1
      };
    }
    const currentTime = activeCue?.start ?? readPlayerTime();
    let previous = -1;
    let next = -1;
    filtered.forEach(({ cue }, index) => {
      if (cue.start < currentTime) previous = index;
      if (next < 0 && cue.start > currentTime) next = index;
    });
    return { previousIndex: previous, nextIndex: next };
  }, [activeCue, activeFilteredIndex, filtered, readPlayerTime]);

  const scrollListTo = useCallback((top: number): void => {
    const list = listRef.current;
    if (!list) return;
    const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
    const target = Math.max(0, Math.min(top, maxTop));
    programmaticScrollTargetRef.current = target;
    list.scrollTop = target;
  }, []);

  useLayoutEffect(() => {
    if (!follow || activeFilteredIndex < 0) return;
    const targetPage = getSubtitlePage(activeFilteredIndex, PAGE_SIZE);
    if (safePage !== targetPage) {
      setPage(targetPage);
      return;
    }
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-cue-index="${activeIndex}"]`);
    if (!list || !row) return;
    scrollListTo(row.offsetTop - list.clientHeight / 2 + row.clientHeight / 2);
  }, [activeFilteredIndex, activeIndex, follow, safePage, scrollListTo, subtitles]);

  const handleSeek = useCallback((startTime: number): void => {
    // Seeking deliberately does not pause or toggle playback.
    jumpToTime(startTime);
    setLookup(null);
  }, [jumpToTime]);

  const handleLookupSelect = useCallback((selection: SubtitleTextSelection): void => {
    const resumePlayback = playerRef.current?.paused?.() === false;
    playerRef.current?.pause();
    setLookup({ ...selection, resumePlayback });
  }, [playerRef]);

  const handleLookup = useCallback((lang: Language, text: string, startTime?: number | null): void => {
    setLookup(null);
    onExplain(lang, text, startTime);
  }, [onExplain]);

  const returnToCurrent = useCallback((): void => {
    setSearch('');
    setLookup(null);
    setFollow(true);
    setPage(activeFilteredIndex >= 0 ? getSubtitlePage(activeFilteredIndex, PAGE_SIZE) : 0);
    if (listRef.current) {
      programmaticScrollTargetRef.current = 0;
      listRef.current.scrollTop = 0;
    }
  }, [activeFilteredIndex]);

  const handleSearchChange = (value: string): void => {
    setSearch(value);
    setPage(0);
    setFollow(false);
    setLookup(null);
    if (listRef.current) {
      programmaticScrollTargetRef.current = 0;
      listRef.current.scrollTop = 0;
    }
  };

  const handleManualScroll = (): void => {
    const list = listRef.current;
    if (!list) return;
    const programmaticTarget = programmaticScrollTargetRef.current;
    if (programmaticTarget !== null && Math.abs(list.scrollTop - programmaticTarget) <= 2) {
      programmaticScrollTargetRef.current = null;
      return;
    }
    programmaticScrollTargetRef.current = null;
    setFollow(false);
  };

  const handlePhraseMouseUp = (event: React.MouseEvent<HTMLUListElement>): void => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-transcript-row]');
    const selection = window.getSelection();
    if (!row || !listRef.current?.contains(row) || !selection || selection.rangeCount === 0) return;
    const text = selection.toString().trim();
    if (!text) return;
    const index = Number(row.dataset.cueIndex);
    const cue = subtitles[index];
    if (!cue) return;
    const range = selection.getRangeAt(0);
    if (!row.contains(range.commonAncestorContainer)) return;
    const rect = range.getBoundingClientRect();
    suppressRowClickRef.current = true;
    window.setTimeout(() => { suppressRowClickRef.current = false; }, 0);
    handleLookupSelect({ text: text.slice(0, 1000), startTime: cue.start, x: rect.left, y: rect.bottom });
  };

  const goToAdjacent = (direction: -1 | 1): void => {
    const target = filtered[direction === -1 ? previousIndex : nextIndex];
    if (!target) return;
    setLookup(null);
    jumpToTime(target.cue.start);
  };

  const changePage = (nextPage: number): void => {
    setFollow(false);
    setLookup(null);
    setPage(Math.max(0, Math.min(nextPage, pageCount - 1)));
    if (listRef.current) {
      programmaticScrollTargetRef.current = 0;
      listRef.current.scrollTop = 0;
    }
  };

  const renderEmptyState = (): React.ReactNode => {
    if (!videoPath) {
      return <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>请先打开视频，再加载或查看字幕。</Typography>;
    }
    if (loading) {
      return <Stack direction="row" role="status" alignItems="center" justifyContent="center" spacing={1} sx={{ p: 3 }}><CircularProgress size={18} /><Typography variant="body2" color="text.secondary">字幕加载中…</Typography></Stack>;
    }
    if (error) {
      return (
        <Stack spacing={1.5} alignItems="center" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="error" role="alert">{error}</Typography>
          <Button size="small" variant="outlined" onClick={() => void selectAndLoadSubtitle()}>重新加载字幕</Button>
        </Stack>
      );
    }
    if (subtitles.length === 0) {
      return (
        <Stack spacing={1.5} alignItems="center" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">暂无字幕。可加载 SRT / VTT 文件，或使用上方「AI 转写字幕」。</Typography>
          <Button size="small" variant="outlined" onClick={() => void selectAndLoadSubtitle()}>加载字幕</Button>
        </Stack>
      );
    }
    if (filtered.length === 0) {
      return (
        <Stack spacing={1} alignItems="center" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">没有匹配的字幕。</Typography>
          <Button size="small" onClick={() => handleSearchChange('')}>清除搜索</Button>
        </Stack>
      );
    }
    return null;
  };

  const emptyState = renderEmptyState();

  return (
    <Box sx={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Box sx={{ px: 1.5, py: 1.25, flexShrink: 0, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
          <Typography variant="subtitle1" fontWeight={700}>字幕文稿</Typography>
          <Typography variant="caption" color="text.secondary">{subtitles.length} 条</Typography>
        </Stack>
        <TextField
          fullWidth
          size="small"
          value={search}
          onChange={(event) => handleSearchChange(event.target.value)}
          placeholder="搜索文本或时间，如 01:23"
          sx={{ mt: 1 }}
          slotProps={{
            htmlInput: { 'aria-label': '搜索字幕' },
            input: {
              startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment>,
              endAdornment: search ? (
                <InputAdornment position="end">
                  <IconButton size="small" aria-label="清除字幕搜索" onClick={() => handleSearchChange('')}><Clear fontSize="small" /></IconButton>
                </InputAdornment>
              ) : undefined
            }
          }}
        />
        <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
          <IconButton size="small" aria-label="上一条字幕" onClick={() => goToAdjacent(-1)} disabled={previousIndex < 0}>
            <SkipPrevious fontSize="small" />
          </IconButton>
          <IconButton size="small" aria-label="下一条字幕" onClick={() => goToAdjacent(1)} disabled={nextIndex < 0}>
            <SkipNext fontSize="small" />
          </IconButton>
          <Tooltip describeChild title={follow ? '播放时自动滚动到当前字幕；手动滚动可暂停' : '清除搜索并回到当前播放的字幕'}>
            <Button size="small" variant={follow ? 'outlined' : 'contained'} aria-pressed={follow} onClick={() => follow ? setFollow(false) : returnToCurrent()} sx={{ ml: 0.25 }}>
              {follow ? '跟随中' : '返回当前字幕'}
            </Button>
          </Tooltip>
          <Typography variant="caption" color="text.secondary" role="status" sx={{ ml: 'auto', maxWidth: '100%' }}>
            {activeCue ? `当前 ${formatSubtitleTimestamp(activeCue.start)} – ${formatSubtitleTimestamp(activeCue.end)}` : '当前时间没有字幕'}
          </Typography>
        </Stack>
      </Box>

      {emptyState ? emptyState : (
        <Box
          component="ul"
          ref={listRef}
          data-testid="subtitle-transcript-list"
          aria-label="字幕列表"
          onScroll={handleManualScroll}
          onMouseUp={handlePhraseMouseUp}
          onClickCapture={(event) => {
            if (!suppressRowClickRef.current) return;
            suppressRowClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
          sx={{
            flex: 1, minHeight: 0, m: 0, p: 1, listStyle: 'none',
            overflowY: 'auto', overflowX: 'hidden', position: 'relative', scrollbarWidth: 'thin'
          }}
        >
          {visibleRows.map((entry) => (
            <TranscriptRow
              key={`${entry.index}:${entry.cue.start}:${entry.cue.end}`}
              entry={entry}
              active={entry.index === activeIndex}
              onSeek={handleSeek}
              onLookupSelect={handleLookupSelect}
            />
          ))}
        </Box>
      )}

      {!emptyState && pageCount > 1 && (
        <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{ px: 1.5, py: 0.75, borderTop: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
          <Button size="small" disabled={safePage === 0} onClick={() => changePage(safePage - 1)}>上一页</Button>
          <Typography variant="caption" color="text.secondary">{safePage + 1} / {pageCount} · {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filtered.length)}</Typography>
          <Button size="small" disabled={safePage >= pageCount - 1} onClick={() => changePage(safePage + 1)}>下一页</Button>
        </Stack>
      )}

      {lookup && (
        <SubtitleLookupBubble
          key={`${lookup.startTime}:${lookup.text}`}
          text={lookup.text}
          position={{ x: lookup.x, y: lookup.y }}
          startTime={lookup.startTime}
          loading={false}
          onExplain={(text) => handleLookup('zh', text, lookup.startTime)}
          onExplainEn={(text) => handleLookup('en', text, lookup.startTime)}
          onClose={() => {
            setLookup(null);
            if (lookup.resumePlayback) void playerRef.current?.play()?.catch(() => {});
          }}
        />
      )}
    </Box>
  );
};

export default SubtitleTranscript;
