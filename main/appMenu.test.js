const { buildMenuTemplate, syncMenuState, VIDEO_ACTION_IDS } = require('./appMenu');

function buildTemplate(platform = 'darwin') {
  const onCommand = jest.fn();
  const onSettings = jest.fn();
  const template = buildMenuTemplate({
    platform, appName: 'LEP', onCommand, onSettings,
    onAbout: jest.fn(), onUpdate: jest.fn(), onHelp: jest.fn(), onFeedback: jest.fn()
  });
  const items = template.flatMap(menu => menu.submenu);
  const menu = { getMenuItemById: id => items.find(item => item.id === id) };
  return { template, items, menu, onCommand, onSettings };
}

it('uses localized menus and removes reload and developer tools', () => {
  const { template, items } = buildTemplate();
  expect(template.map(menu => menu.label)).toEqual(['LEP', '文件', '编辑', '播放', '视图', '窗口', '帮助']);
  expect(items.filter(item => item.type !== 'separator').every(item => typeof item.label === 'string')).toBe(true);
  for (const role of ['reload', 'forceReload', 'toggleDevTools', 'services']) {
    expect(items.some(item => item.role?.toLowerCase() === role.toLowerCase())).toBe(false);
  }
  expect(template[0].submenu.some(item => item.label === 'AI 服务设置…')).toBe(true);
  expect(template.find(item => item.label === '文件').submenu.some(item => item.id === 'ai-settings')).toBe(false);
});

it('keeps Windows settings, About, and maximize available without the Mac application menu', () => {
  const { template, menu } = buildTemplate('win32');
  expect(template.map(item => item.label)).toEqual(['文件', '编辑', '播放', '视图', '窗口', '帮助']);
  expect(template[0].submenu).toContain(menu.getMenuItemById('ai-settings'));
  expect(template.find(item => item.label === '帮助').submenu).toContain(menu.getMenuItemById('about-lep'));
  const maximize = template.find(item => item.label === '窗口').submenu.find(item => item.label === '最大化 / 还原');
  const window = { isMaximized: () => false, maximize: jest.fn(), unmaximize: jest.fn() };
  maximize.click(null, window);
  expect(window.maximize).toHaveBeenCalled();
});

it('routes menu commands and synchronizes availability with selected and loaded video state', () => {
  const { menu, onCommand, onSettings } = buildTemplate();
  menu.getMenuItemById('open-video').click();
  expect(onCommand).toHaveBeenLastCalledWith('openVideo');
  menu.getMenuItemById('load-subtitle').click();
  expect(onCommand).toHaveBeenLastCalledWith('loadSubtitle');
  menu.getMenuItemById('ai-settings').click();
  expect(onSettings).toHaveBeenCalled();
  expect(VIDEO_ACTION_IDS.every(id => !menu.getMenuItemById(id).enabled)).toBe(true);
  syncMenuState(menu, { hasVideo: true, isLoaded: false });
  expect(menu.getMenuItemById('close-video').enabled).toBe(true);
  expect(VIDEO_ACTION_IDS.every(id => !menu.getMenuItemById(id).enabled)).toBe(true);
  syncMenuState(menu, { hasVideo: true, isLoaded: true });
  expect(VIDEO_ACTION_IDS.every(id => menu.getMenuItemById(id).enabled)).toBe(true);
  menu.getMenuItemById('capture-sentence').click();
  expect(onCommand).toHaveBeenLastCalledWith('captureSentence');
  syncMenuState(menu, { hasVideo: true, isLoaded: true, capturing: true });
  expect(menu.getMenuItemById('capture-sentence').enabled).toBe(false);
  syncMenuState(menu, { hasVideo: true, isLoaded: true, settingsOpen: true });
  expect(VIDEO_ACTION_IDS.every(id => !menu.getMenuItemById(id).enabled)).toBe(true);
  expect(menu.getMenuItemById('close-video').enabled).toBe(false);
  expect(menu.getMenuItemById('open-video').enabled).toBe(false);
});
