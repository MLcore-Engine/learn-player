import React from 'react';
import { Box, Tab, Tabs } from '@mui/material';
import { HeadphonesOutlined, TranslateOutlined, StyleOutlined, BarChartOutlined, CalendarTodayOutlined, EventNoteOutlined, ArticleOutlined } from '@mui/icons-material';

export const SENTENCE_TAB = 6;
export const TRANSCRIPT_TAB = 5;
const TABS = [
  { value: SENTENCE_TAB, label: '单句', icon: HeadphonesOutlined }, { value: 0, label: '解释', icon: TranslateOutlined },
  { value: TRANSCRIPT_TAB, label: '文稿', icon: ArticleOutlined },
  { value: 1, label: '复习', icon: StyleOutlined }, { value: 2, label: '统计', icon: BarChartOutlined },
  { value: 3, label: '计划', icon: CalendarTodayOutlined }, { value: 4, label: '总结', icon: EventNoteOutlined }
];

export interface SidePanelTabsProps {
  panelTab: number;
  onChange: (event: React.SyntheticEvent, value: number) => void;
}

const SidePanelTabs: React.FC<SidePanelTabsProps> = ({ panelTab, onChange }) => (
  <Box
    sx={{
      borderBottom: 1,
      borderColor: 'divider',
      backgroundColor: 'background.paper',
      flexShrink: 0, px: 0.75, py: 0.75
    }}
  >
    <Tabs
      value={panelTab}
      onChange={onChange}
      aria-label="侧边栏标签页"
      sx={{ minHeight: 'auto', '& .MuiTabs-indicator': { display: 'none' }, '& .MuiTabs-list': { gap: '2px' } }}
      variant="scrollable"
      scrollButtons="auto"
      allowScrollButtonsMobile
    >
      {TABS.map(({ label, value, icon: Icon }) => (
        <Tab
          key={label}
          value={value}
          label={label}
          icon={<Icon sx={{ fontSize: 18 }} />}
          disableRipple
          sx={{ fontSize: '0.73rem', lineHeight: 1.2, minHeight: 48, minWidth: 44, px: 0.25, py: 0.5, borderRadius: '8px', textTransform: 'none',
            color: 'text.secondary', '& .MuiTab-icon': { mb: '3px' }, '&.Mui-selected': { color: 'primary.dark', bgcolor: '#e2f2ee', fontWeight: 700 }, '&:hover': { bgcolor: '#eff4f4' } }}
        />
      ))}
    </Tabs>
  </Box>
);

export default SidePanelTabs;
