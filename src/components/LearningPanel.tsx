import React, { type ReactNode } from 'react';
import { Box, Button, CircularProgress, IconButton, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { createTheme } from '@mui/material/styles';
import { ArrowBack, Refresh } from '@mui/icons-material';

export const learningTheme = createTheme({
  palette: {
    primary: { main: '#087f73', dark: '#086559', contrastText: '#fff' },
    secondary: { main: '#536b93' },
    background: { default: '#f4f6f8', paper: '#fff' },
    text: { primary: '#16232e', secondary: '#647381' },
    divider: '#e2e8ec',
    success: { main: '#16805c' },
    warning: { main: '#a56a14' },
    error: { main: '#b84745' }
  },
  typography: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
    fontSize: 13,
    h6: { fontWeight: 700, fontSize: '1.18rem', letterSpacing: '-0.02em' },
    subtitle1: { fontWeight: 650, fontSize: '1rem' },
    subtitle2: { fontWeight: 650, fontSize: '0.88rem' },
    body2: { fontSize: '0.84rem', lineHeight: 1.65 },
    caption: { fontSize: '0.73rem', lineHeight: 1.5 }
  },
  shape: { borderRadius: 10 },
  components: {
    MuiButton: { styleOverrides: { root: { textTransform: 'none', fontWeight: 600, boxShadow: 'none', minHeight: 32, borderRadius: 8 }, contained: { '&:hover': { boxShadow: 'none' } } } },
    MuiPaper: { defaultProps: { elevation: 0 }, styleOverrides: { outlined: { borderColor: '#e2e8ec' } } },
    MuiChip: { styleOverrides: { root: { fontWeight: 500, borderRadius: 7 }, label: { paddingLeft: 9, paddingRight: 9 } } },
    MuiToggleButton: { styleOverrides: { root: { textTransform: 'none', fontWeight: 600 } } },
    MuiLinearProgress: { styleOverrides: { root: { height: 6, borderRadius: 6, backgroundColor: '#e2eae8' }, bar: { borderRadius: 6 } } },
    MuiOutlinedInput: { styleOverrides: { root: { backgroundColor: '#fff', minWidth: 0 } } }
  }
});

export const panelSurface = { p: 1.75, borderRadius: '12px', minWidth: 0, boxShadow: '0 1px 2px rgba(21, 42, 55, 0.035)' } as const;

export function LearningPage({ title, description, action, onBack, children, footer }: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Box data-learning-page={title} sx={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" gap={1} sx={{ px: 2, pt: 2, pb: 1.5, flexShrink: 0 }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h2" variant="h6">{title}</Typography>
          {description && <Typography component="div" variant="caption" color="text.secondary" sx={{ mt: 0.3 }}>{description}</Typography>}
        </Box>
        <Stack direction="row" alignItems="center" gap={0.5} sx={{ flexShrink: 0 }}>
          {action}
          {onBack && <Tooltip title="返回字幕"><IconButton aria-label="返回字幕" size="small" onClick={onBack}><ArrowBack fontSize="small" /></IconButton></Tooltip>}
        </Stack>
      </Stack>
      <Stack spacing={1.5} sx={{ px: 1.75, pb: 2, flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'thin', '& > *': { flexShrink: 0 } }}>
        {children}
      </Stack>
      {footer && <Box sx={{ px: 1.75, py: 1.25, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }}>{footer}</Box>}
    </Box>
  );
}

export function PanelSection({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" sx={panelSurface}>
      {title && <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} sx={{ mb: 1.25 }}>
        <Typography component="h3" variant="subtitle2">{title}</Typography>{action}
      </Stack>}
      {children}
    </Paper>
  );
}

export function PanelLoading({ label = '正在加载…' }: { label?: string }) {
  return <Stack direction="row" role="status" alignItems="center" justifyContent="center" gap={1.25} sx={{ py: 5, color: 'text.secondary' }}><CircularProgress size={18} /><Typography variant="body2">{label}</Typography></Stack>;
}

export function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <PanelSection><Stack alignItems="center" spacing={1.5} sx={{ py: 2, textAlign: 'center' }}><Typography variant="body2" color="error" role="alert">{message}</Typography><Button variant="outlined" startIcon={<Refresh />} onClick={onRetry}>重试</Button></Stack></PanelSection>;
}
