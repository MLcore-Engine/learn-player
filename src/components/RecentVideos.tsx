import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import { FolderOpen, PlayArrow, Replay } from '@mui/icons-material';
import { ipcClient } from '../services/ipcClient';
import { useVideo } from '../contexts/AppContext';
import type { RecentVideo } from '../types/ipc';
import { formatListeningTime } from './ListeningControlBar';

const filename = (source: string): string => source.split(/[/\\]/).pop() || source;

const RecentVideos: React.FC = () => {
  const { setVideoPath } = useVideo();
  const [videos, setVideos] = useState<RecentVideo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    if (ipcClient.isAvailable()) {
      ipcClient.getRecentVideos().then(result => { if (active) setVideos(result); })
        .catch(() => { if (active) setError('最近视频加载失败'); });
    }
    return () => { active = false; };
  }, []);

  const open = async (video: RecentVideo, restart = false): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      let videoPath = video.path;
      if (!await ipcClient.checkFileExists(videoPath)) {
        const result = await ipcClient.selectVideo();
        if (!result.success || !result.path) return;
        const relocated = await ipcClient.relocateVideoProgress(videoPath, result.path);
        if (!relocated.success) throw new Error(relocated.error);
        videoPath = result.path;
      }
      if (restart) {
        const now = Date.now();
        const result = await ipcClient.recordPlayback([{
          id: `restart-${now}-${Math.random()}`, mediaType: 'video', videoId: videoPath,
          startedAt: now, endedAt: now, currentPosition: 0
        }]);
        if (!result.success) throw new Error(result.error);
      }
      setVideoPath(videoPath);
    } catch (e) {
      setError((e as Error).message || '打开最近视频失败');
    } finally {
      setBusy(false);
    }
  };

  if (!videos.length && !error) return null;
  return (
    <Box sx={{ width: 'min(520px, 92%)', mt: 3, maxHeight: '50vh', overflowY: 'auto' }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1, color: '#ddd' }}>最近播放</Typography>
      {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
      <Stack spacing={0.75}>
        {videos.map(video => (
          <Paper key={video.path} variant="outlined" sx={{ p: 1.2, bgcolor: '#181818', color: '#eee', borderColor: '#333', borderRadius: 1.5 }}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" noWrap title={video.path}>{filename(video.path)}</Typography>
                <Typography variant="caption" sx={{ color: '#aaa' }}>{video.exists ? `上次播放 ${formatListeningTime(video.lastPosition ?? 0)}` : '源文件已移动'}</Typography>
              </Box>
              <Button size="small" disabled={busy} startIcon={video.exists ? <PlayArrow /> : <FolderOpen />} onClick={() => void open(video)}>
                {video.exists ? '继续' : '重新定位'}
              </Button>
              {video.exists && <Button size="small" disabled={busy} startIcon={<Replay />} onClick={() => void open(video, true)}>从头</Button>}
            </Stack>
          </Paper>
        ))}
      </Stack>
    </Box>
  );
};

export default RecentVideos;
