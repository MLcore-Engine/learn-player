/** Native menu labels and availability are shared across macOS and Windows/Linux. */
const VIDEO_ACTION_IDS = [
  'toggle-playback', 'seek-backward', 'seek-forward', 'capture-sentence',
  'point-a', 'point-b', 'auto-pause', 'exit-listening'
];

function buildMenuTemplate({
  platform, appName, onCommand, onSettings, onAbout, onUpdate, onHelp, onFeedback,
  onToggleLiveMode, onToggleLiveOutput, onToggleLivePrivacy, onToggleBrowserOutput, onCopyBrowserOutput
}) {
  const isMac = platform === 'darwin';
  const separator = { type: 'separator' };
  const action = (id, label, command, accelerator, enabled = true) => ({
    id, label, enabled, ...(accelerator ? { accelerator } : {}), click: () => onCommand(command)
  });
  const settings = {
    id: 'ai-settings', label: 'AI 服务设置…', accelerator: 'CmdOrCtrl+Shift+A', click: onSettings
  };
  const about = { id: 'about-lep', label: `关于 ${appName}`, click: onAbout };
  const update = { id: 'check-update', label: '检查更新…', click: onUpdate };
  const quit = { role: 'quit', label: `退出 ${appName}` };

  return [
    ...(isMac ? [{
      label: appName,
      submenu: [
        about, settings, separator,
        { role: 'hide', label: `隐藏 ${appName}` },
        { role: 'hideOthers', label: '隐藏其他应用' },
        { role: 'unhide', label: '显示全部应用' },
        separator, quit
      ]
    }] : []),
    {
      label: '文件',
      submenu: [
        action('open-video', '打开视频…', 'openVideo', 'CmdOrCtrl+O'),
        action('load-subtitle', '加载外挂字幕…', 'loadSubtitle', 'CmdOrCtrl+L'),
        separator,
        action('close-video', '关闭视频', 'closeVideo', 'CmdOrCtrl+Shift+W', false),
        ...(!isMac ? [separator, settings, separator, quit] : [])
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        separator,
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '播放',
      submenu: [
        action('toggle-playback', '播放 / 暂停', 'togglePlayback', undefined, false),
        action('seek-backward', '后退 5 秒', 'seekBackward', undefined, false),
        action('seek-forward', '前进 5 秒', 'seekForward', undefined, false),
        separator,
        action('capture-sentence', '提取当前句（S）', 'captureSentence', undefined, false),
        action('point-a', '设置 A 点（A）', 'setAPoint', undefined, false),
        action('point-b', '设置 B 点（B）', 'setBPoint', undefined, false),
        action('auto-pause', '切换逐句暂停（D）', 'toggleAutoPause', undefined, false),
        action('exit-listening', '退出精听模式（Esc）', 'exitListening', undefined, false)
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'zoomIn', label: '放大界面' },
        { role: 'zoomOut', label: '缩小界面' },
        { role: 'resetZoom', label: '恢复默认大小' },
        separator,
        {
          id: 'toggle-live-mode', label: '竖屏直播模式',
          type: 'checkbox', checked: false, accelerator: 'CmdOrCtrl+Shift+L',
          click: () => onToggleLiveMode?.()
        },
        {
          id: 'toggle-live-output', label: '独立直播输出窗口',
          type: 'checkbox', checked: false, accelerator: 'CmdOrCtrl+Shift+O',
          click: () => onToggleLiveOutput?.()
        },
        {
          id: 'toggle-browser-output', label: 'OBS 浏览器直播源', type: 'checkbox',
          click: () => onToggleBrowserOutput?.()
        },
        {
          id: 'copy-browser-output', label: '复制 OBS 浏览器源地址', enabled: false,
          click: () => onCopyBrowserOutput?.()
        },
        {
          id: 'toggle-live-privacy', label: '直播隐私模式',
          type: 'checkbox', checked: false, accelerator: 'CmdOrCtrl+Shift+P',
          click: () => onToggleLivePrivacy?.()
        },
        separator,
        { id: 'toggle-fullscreen', role: 'togglefullscreen', label: '切换全屏' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        isMac ? { id: 'zoom-window', role: 'zoom', label: '缩放窗口' } : {
          id: 'zoom-window',
          label: '最大化 / 还原',
          click: (_item, window) => {
            if (window?.isMaximized()) window.unmaximize();
            else window?.maximize();
          }
        },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      role: 'help', label: '帮助',
      submenu: [
        { id: 'user-guide', label: '使用说明', click: onHelp },
        { id: 'feedback', label: '问题反馈…', click: onFeedback },
        separator, update,
        ...(!isMac ? [separator, about] : [])
      ]
    }
  ];
}

function syncMenuState(menu, {
  hasVideo = false, isLoaded = false, settingsOpen = false, capturing = false,
  liveMode = 'desktop', outputOpen = false, livePrivacy = false, browserOutputOpen = false
} = {}) {
  if (!menu) return;
  const setChecked = (id, checked) => {
    const item = menu.getMenuItemById(id);
    if (item) item.checked = checked;
  };
  setChecked('toggle-live-mode', liveMode === 'portrait');
  setChecked('toggle-live-output', outputOpen === true);
  setChecked('toggle-browser-output', browserOutputOpen === true);
  setChecked('toggle-live-privacy', livePrivacy === true);
  const setEnabled = (id, enabled) => {
    const item = menu.getMenuItemById(id);
    if (item) item.enabled = enabled;
  };
  setEnabled('open-video', !settingsOpen);
  setEnabled('copy-browser-output', browserOutputOpen === true);
  setEnabled('toggle-live-mode', !settingsOpen);
  setEnabled('toggle-fullscreen', liveMode === 'desktop');
  setEnabled('zoom-window', liveMode === 'desktop');
  setEnabled('load-subtitle', !settingsOpen);
  setEnabled('close-video', hasVideo && !settingsOpen);
  for (const id of VIDEO_ACTION_IDS) {
    setEnabled(id, hasVideo && isLoaded && !settingsOpen && (id !== 'capture-sentence' || !capturing));
  }
}

module.exports = { buildMenuTemplate, syncMenuState, VIDEO_ACTION_IDS };
