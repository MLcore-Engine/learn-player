import React from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useVideo } from '../contexts/AppContext';
import { useListening } from '../contexts/ListeningContext';

const IDLE_HINT = 'A/B 设循环点 · S 提取单句 · D 每句暂停 · Esc 退出';

/** 把秒格式化成 `0:12.3` 形式（分钟:秒，保留一位小数） */
export const formatListeningTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = (tenths % 600) / 10;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
};

/** 视频精听控制，集中在右侧单句学习区。快捷键由 App 全局管理。 */
const ListeningControlBar: React.FC = () => {
  const { videoPath, isLoaded } = useVideo();
  const {
    mode, aPoint, bPoint, autoPause, loopCount, loopsDone,
    setAPoint, setBPoint, toggleAutoPause, cycleLoopCount, exitAll
  } = useListening();
  const disabled = !videoPath || !isLoaded;
  const loopProgress = loopCount === 0 ? `已循环 ${loopsDone}` : `已循环 ${loopsDone}/${loopCount}`;

  let statusText = IDLE_HINT;
  if (mode === 'ab') {
    const aText = aPoint !== null ? formatListeningTime(aPoint) : '--';
    const bText = bPoint !== null ? `B ${formatListeningTime(bPoint)}` : 'B 待设置';
    statusText = `A ${aText} → ${bText} · ${loopProgress}`;
  } else if (mode === 'sentence') {
    statusText = `单句循环 · ${loopProgress}`;
  } else if (autoPause) {
    statusText = '每句暂停';
  }

  return (
    <Box role="toolbar" aria-label="视频精听控制">
      <Stack direction="row" flexWrap="wrap" gap={0.75}>
        <Button variant="outlined" size="small" onClick={setAPoint} disabled={disabled}
          title="设置/重设 A 点 (A)"
          aria-label={aPoint !== null ? `重设 A 点，当前 A ${formatListeningTime(aPoint)}` : '设置 A 点'}>
          {aPoint !== null ? `A ${formatListeningTime(aPoint)}` : 'A 点'}
        </Button>
        <Button variant="outlined" size="small" onClick={setBPoint} disabled={disabled || aPoint === null}
          title={aPoint === null ? '请先设置 A 点' : '设置 B 点 (B)'}
          aria-label={bPoint !== null ? `重设 B 点，当前 B ${formatListeningTime(bPoint)}` : '设置 B 点'}>
          {bPoint !== null ? `B ${formatListeningTime(bPoint)}` : 'B 点'}
        </Button>
        <Button variant="outlined" size="small" onClick={cycleLoopCount} disabled={disabled}
          title="切换循环次数（∞ / x3 / x5）">
          {loopCount === 0 ? '循环 ∞' : `循环 x${loopCount}`}
        </Button>
        <Button variant={autoPause ? 'contained' : 'outlined'} size="small" onClick={toggleAutoPause}
          disabled={disabled} aria-pressed={autoPause} title="每句自动暂停 (D)">
          ⏸ 每句暂停
        </Button>
        <Button size="small" onClick={exitAll} disabled={disabled || (mode === 'off' && !autoPause && aPoint === null)}>
          退出循环
        </Button>
      </Stack>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }} data-testid="listening-status">
        {statusText}
      </Typography>
    </Box>
  );
};

export default ListeningControlBar;
