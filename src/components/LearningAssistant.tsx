import React from 'react';
import { Box, Card, Typography, IconButton, Stack, Button } from '@mui/material';
import { ContentCopy, ArrowBack } from '@mui/icons-material';

const clean = (raw: string): string => raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

/** Model output is always text. Only explicit Markdown markers become React nodes. */
const renderInline = (text: string, keyPrefix: string): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[\s\S]+?\*\*|`[^`\n]+`)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${match.index}`;
    if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
};

export interface LearningAssistantProps {
  explanation: string;
  selectedText: string;
  onBackToSubtitles?: () => void;
}

/**
 * 学习助手（解释 Tab）
 * 只展示当前 AI 解释的流式内容 + 复制 + 返回字幕
 */
const LearningAssistant = React.memo<LearningAssistantProps>(
  ({ explanation, selectedText, onBackToSubtitles }) => {
    const handleCopyText = (text: string): void => {
      navigator.clipboard.writeText(text);
    };

    const renderContent = (): React.ReactNode => {
      if (!explanation) {
        return (
          <Typography variant="body2" color="text.secondary" align="center">
            选择字幕文本或输入问题开始对话
          </Typography>
        );
      }

      const parts = clean(explanation).split('\n\n');

      return (
        <Box sx={{ p: 2 }}>
          {parts.map((part, index) => {
            const isTitle = /^\d+\./.test(part);
            const isDictResult = part.includes('/') && part.includes('**');

            return (
              <Box
                key={index}
                sx={{
                  mb: 2,
                  pb: 2,
                  borderBottom: index < parts.length - 1 ? '1px solid rgba(0, 0, 0, 0.12)' : 'none'
                }}
              >
                <Typography
                  variant={isTitle || isDictResult ? 'subtitle1' : 'body2'}
                  component="div"
                  sx={{
                    whiteSpace: 'pre-wrap',
                    fontSize: isTitle || isDictResult ? '1.1rem' : '1rem',
                    lineHeight: 1.6,
                    '& strong': {
                      color: 'primary.main',
                      fontWeight: 600,
                      fontSize: '1.05rem'
                    },
                    '& code': {
                      backgroundColor: 'rgba(0, 0, 0, 0.04)',
                      padding: '2px 4px',
                      borderRadius: 1,
                      fontFamily: 'monospace',
                      fontSize: '0.95rem'
                    }
                  }}
                >
                  {renderInline(part, `part-${index}`)}
                </Typography>
              </Box>
            );
          })}
          <Box sx={{ mt: 1, display: 'flex', justifyContent: 'flex-end' }}>
            <IconButton size="small" onClick={() => handleCopyText(clean(explanation))}>
              <ContentCopy fontSize="small" />
            </IconButton>
          </Box>
        </Box>
      );
    };

    const showBackButton = onBackToSubtitles && (explanation || selectedText);

    return (
      <Card
        sx={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        <Box
          sx={{
            flexGrow: 1,
            overflow: 'auto',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {renderContent()}
        </Box>

        {showBackButton && (
          <Box sx={{ p: 2, borderTop: 1, borderColor: 'divider' }}>
            <Stack direction="row" spacing={2} justifyContent="center">
              <Button
                variant="outlined"
                startIcon={<ArrowBack />}
                onClick={onBackToSubtitles}
                size="small"
              >
                返回字幕
              </Button>
            </Stack>
          </Box>
        )}
      </Card>
    );
  }
);

LearningAssistant.displayName = 'LearningAssistant';

export default LearningAssistant;
