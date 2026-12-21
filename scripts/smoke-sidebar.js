// Run with Electron against a packaged app.asar or a repository with a production build. All writes use a temporary profile.
// Usage: node_modules/.bin/electron scripts/smoke-sidebar.js /path/to/app.asar [database-snapshot]
const { app, BrowserWindow, dialog, Menu } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const archive = path.resolve(process.argv[2] || 'dist/mac-arm64/LEP.app/Contents/Resources/app.asar');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-sidebar-smoke-'));
const snapshot = process.argv[3];
const realVideo = process.env.LEP_SMOKE_BOJACK_VIDEO;
const realDictionary = process.env.LEP_SMOKE_BOJACK_DICTIONARY;
if (snapshot) {
  const dataDirectory = path.join(profile, 'LEP', 'data');
  fs.mkdirSync(dataDirectory, { recursive: true });
  fs.copyFileSync(snapshot, path.join(dataDirectory, 'userdata.db'));
}
app.setPath('appData', profile);
app.setPath('userData', profile);
app.setPath('logs', profile);
process.env.DEV_SERVER_URL = 'smoke-test';

app.on('browser-window-created', (_event, window) => {
  window.webContents.setBackgroundThrottling(false);
  window.hide();
});
app.once('quit', () => fs.rmSync(profile, { recursive: true, force: true }));

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deadline = setTimeout(() => {
  console.error('Sidebar smoke test timed out');
  app.exit(1);
}, realVideo ? 180000 : 90000);

// The standalone Electron executable has a different resourcesPath from LEP.
// Point the test process to the same unpacked binary used by the packaged app.
const ffmpegModule = require.resolve(path.join(archive, 'main/media/ffmpegPath.js'));
const nativeRoot = fs.statSync(archive).isDirectory() ? archive : `${archive}.unpacked`;
const ffmpegPath = path.join(nativeRoot, 'node_modules', `@ffmpeg-installer/${process.platform}-${process.arch}`, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
assert.ok(fs.existsSync(ffmpegPath), 'Packaged FFmpeg is missing');
require.cache[ffmpegModule] = { exports: { ffmpegPath } };
require(path.join(archive, 'main.js'));

async function waitFor(check, description, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(75);
  }
  throw new Error(`Timed out: ${description}`);
}

async function run() {
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows().length > 0, 'main window', 10000);
  const window = BrowserWindow.getAllWindows()[0];
  const evaluate = async expression => {
    try { return await window.webContents.executeJavaScript(expression); }
    catch (error) {
      console.error('Failed renderer check:', expression.slice(0, 400));
      throw error;
    }
  };
  window.webContents.on('console-message', (_event, details) => {
    if (!snapshot && details.level === 'error') console.error('Renderer:', details.message);
  });
  await waitFor(() => evaluate(`document.querySelectorAll('[role=tab]').length === 7`), 'sidebar tabs', 15000);

  const menu = Menu.getApplicationMenu();
  assert.deepEqual(menu.items.map(item => item.label), [
    ...(process.platform === 'darwin' ? ['LEP'] : []), '文件', '编辑', '播放', '视图', '窗口', '帮助'
  ]);
  const menuItem = id => menu.getMenuItemById(id);
  const clickMenuItem = id => {
    const item = menuItem(id);
    assert.ok(item?.enabled, `Missing or disabled native menu item ${id}`);
    item.click(item, window, {});
  };
  assert.equal(menuItem('capture-sentence').enabled, false);
  assert.equal(menuItem('close-video').enabled, false);

  const selectTab = label => evaluate(`(() => {
    const tab = [...document.querySelectorAll('[role=tab]')].find(node => node.textContent.trim() === ${JSON.stringify(label)});
    if (!tab) throw new Error('Missing tab');
    tab.click();
  })()`);
  const expectText = async text => {
    try {
      await waitFor(() => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`), text);
    } catch (error) {
      if (!snapshot) console.error('Current screen:', await evaluate('document.body.innerText'));
      throw error;
    }
  };
  const clickButton = text => evaluate(`(() => {
    const button = [...document.querySelectorAll('button, [role=button]')].find(node => node.getClientRects().length && (node.getAttribute('aria-label') === ${JSON.stringify(text)} || node.textContent.trim() === ${JSON.stringify(text)}));
    if (!button || button.disabled) throw new Error('Missing or disabled button');
    button.click();
  })()`);
  const invoke = (channel, ...args) => evaluate(`window.electronAPI.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`);

  // Optional regression using the user's original BoJack SRT and MDX. Paths
  // are supplied by the test runner and never embedded in the project.
  if (realVideo) {
    assert.ok(realDictionary && fs.existsSync(realDictionary), 'Supply a real MDX dictionary');
    const originalOpen = dialog.showOpenDialog;
    try {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [realVideo] });
      clickMenuItem('open-video');
      await waitFor(() => evaluate(`document.querySelector('video')?.readyState >= 1 && document.querySelector('video').duration > 240`), 'BoJack loaded', 120000);
      await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === '提取字幕' && !button.disabled)`), 'matching bilingual subtitles');
      const seek = async seconds => {
        await evaluate(`(() => { const video = document.querySelector('video'); video.pause(); video.currentTime = ${seconds}; })()`);
        await waitFor(() => evaluate(`Math.abs(document.querySelector('video').currentTime - ${seconds}) < 0.25 && !document.querySelector('video').seeking`), `seek ${seconds}`);
      };
      await seek(28);
      await waitFor(() => evaluate(`document.querySelector('.vjs-text-track-display')?.textContent.includes('is forced to reevaluate his priorities')`), 'subtitle at 28s');
      const englishCue = await evaluate(String.raw`(() => {
        const trackText = document.querySelector('.vjs-text-track-display')?.textContent ?? '';
        return {
          hasChinese: /[\u4e00-\u9fff]/.test(trackText),
          cueCount: document.querySelectorAll('.vjs-text-track-cue').length,
          hasFormatCode: /\{\\[a-z]/i.test(trackText)
        };
      })()`);
      assert.equal(englishCue.hasChinese, false, 'English-only mode must hide Chinese subtitle lines');
      assert.equal(englishCue.cueCount, 1, 'One active English cue at 28s');
      assert.equal(englishCue.hasFormatCode, false, 'No ASS code at 28s');
      console.log('PASS actual BoJack subtitle at 28s: one clean English cue');

      await seek(237);
      await waitFor(() => evaluate(`document.querySelectorAll('.vjs-text-track-cue').length === 0`), 'Chinese-only cue hidden at 237s');
      const chineseCue = await evaluate(String.raw`(() => {
        return {
          hasChinese: /[\u4e00-\u9fff]/.test(document.querySelector('.vjs-text-track-display')?.textContent ?? ''),
          cueCount: document.querySelectorAll('.vjs-text-track-cue').length
        };
      })()`);
      assert.equal(chineseCue.hasChinese, false, 'Chinese-only cue must stay hidden');
      assert.equal(chineseCue.cueCount, 0, 'No active cue for a Chinese-only subtitle');
      console.log('PASS actual BoJack Chinese-only cue at 237s: hidden in English-only mode');
      await seek(29.5);
      await clickButton('提取字幕');
      await expectText('字幕时间 00:29');
      const clickWord = word => evaluate(`(() => {
        const token = [...document.querySelectorAll('.ocr-result-modal span')].find(node => node.textContent.trim() === ${JSON.stringify(word)});
        if (!token) throw new Error('Missing selected word');
        token.click();
      })()`);
      await clickWord('raise');
      await clickButton('📖 字典');
      await expectText('字典文件不存在');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [realDictionary] });
      await clickButton('选择 .mdx 字典文件');
      await waitFor(() => evaluate(`document.querySelector('[data-testid="ocr-dict-result"]')?.innerText.includes('抬起')`), 'raise definition');
      await clickWord('human');
      await clickButton('📖 字典');
      await waitFor(() => evaluate(`document.querySelector('[data-testid="ocr-dict-result"]')?.innerText.includes('人的，人类的')`), 'human definition');
      const uppercase = await invoke('lookupWord', 'Raise');
      assert.equal(uppercase.success, true);
      console.log('PASS actual MDX: missing configuration explained, raise, human and Raise resolved');
      await clickButton('关闭字幕结果');
      clickMenuItem('capture-sentence');
      await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === '开始盲听 / 听写' && !button.disabled)`), 'actual sentence audio extracted', 30000);
      const sentence = await evaluate(`document.querySelector('[data-side-panel]').innerText`);
      assert.match(sentence, /raise\s+three\s+human\s+children/);
      assert.doesNotMatch(sentence, /\{\\[a-z]/i);
      console.log('PASS actual sentence extraction without format codes');
      clickMenuItem('close-video');
      return;
    } finally { dialog.showOpenDialog = originalOpen; }
  }

  async function visitAll(cases) {
    const failures = [];
    for (const [label, expected] of cases) {
      try {
        // The packaged preload applies a per-channel limit of five calls per
        // second. Space navigation so this test checks the UI, not the guard.
        await delay(1100);
        await selectTab(label === '故事' ? '总结' : label);
        if (label === '故事') {
          await clickButton('故事练习');
          await expectText('故事练习');
          await clickButton('历史故事');
        } else if (label === '总结') {
          await clickButton('每日回顾');
        }
        await expectText(expected);
        await waitFor(() => evaluate(`![...document.querySelectorAll('.MuiCircularProgress-root')].some(node => node.getClientRects().length)`), `${label} finished loading`);
        const fits = await evaluate(`(() => { const page = [...document.querySelectorAll('[data-learning-page]')].find(node => node.getClientRects().length); return !page || (page.scrollWidth <= page.clientWidth + 2 && [...page.children].filter(node => node.getClientRects().length).every(node => node.scrollWidth <= node.clientWidth + 2)); })()`);
        assert.ok(fits, `${label} horizontal overflow`);
        if (process.env.LEP_SMOKE_SCREENSHOTS && !snapshot) {
          const rect = await evaluate(`(() => { const r = document.querySelector('[data-side-panel]').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
          const png = await window.webContents.capturePage(rect);
          fs.mkdirSync(process.env.LEP_SMOKE_SCREENSHOTS, { recursive: true });
          fs.writeFileSync(path.join(process.env.LEP_SMOKE_SCREENSHOTS, `${label}.png`), png.toPNG());
        }
        console.log(`PASS ${label}: ${expected}`);
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
        console.error(`FAIL ${failures[failures.length - 1]}`);
      }
    }
    assert.equal(failures.length, 0, failures.join('\n'));
  }

  if (snapshot) {
    const stats = await invoke('getHighlightsStats');
    const plan = await invoke('getCurrentStudyPlan');
    const stories = await invoke('getStories', { limit: 50 });
    assert.ok(!stats.error && !plan?.error && !stories?.error, 'Database queries failed');
    await visitAll([
      ['复习', stats.dueHighlights > 0 ? '第 1 /' : '今日没有需要复习的卡片'],
      ['统计', '掌握度分布'],
      ['计划', plan ? '当前计划' : '还没有学习计划'],
      ['总结', '当日新增'],
      ['故事', '历史故事']
    ]);
    console.log('All sidebar checks passed with the existing database snapshot.');
    return;
  }

  // Exercise the settings dialog from the native menu event using only the
  // isolated profile. Updating the endpoint must not modify credential state.
  const originalConfig = await invoke('getApiKey');
  clickMenuItem('ai-settings');
  await expectText('AI 服务设置');
  await waitFor(() => evaluate(`document.querySelector('#api-settings-url') && !document.querySelector('#api-settings-url').disabled`), 'settings loaded');
  if (process.env.LEP_SETTINGS_SCREENSHOT) {
    await waitFor(() => evaluate(`Number(getComputedStyle(document.querySelector('.MuiDialog-container')).opacity) >= 0.99`), 'settings opening animation');
    await delay(150);
    const screenshot = await window.webContents.capturePage();
    fs.writeFileSync(process.env.LEP_SETTINGS_SCREENSHOT, screenshot.toPNG());
  }
  const testEndpoint = 'https://example.test/v1/chat/completions';
  await evaluate(`(() => { const input = document.querySelector('#api-settings-url'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(testEndpoint)}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await clickButton('保存设置');
  await expectText('设置已保存。');
  await delay(1100);
  const updatedConfig = await invoke('getApiKey');
  assert.equal(updatedConfig.modelUrl, testEndpoint);
  assert.equal(updatedConfig.hasApiKey, originalConfig.hasApiKey);
  await clickButton('恢复默认');
  await clickButton('保存设置');
  await expectText('设置已保存。');
  await clickButton('关闭设置');
  await waitFor(() => evaluate(`!document.querySelector('[role=dialog]')`), 'settings closed');
  await waitFor(() => menuItem('open-video').enabled, 'file menu re-enabled');
  console.log('PASS API settings dialog, URL-only save, and credential preservation');

  await visitAll([
    ['复习', '今日没有需要复习的卡片'],
    ['统计', '掌握度分布'],
    ['计划', '还没有学习计划'],
    ['总结', '这一天还没有新增单词'],
    ['故事', '还没有生成过。']
  ]);

  const word = 'smoketest';
  assert.equal((await invoke('createHighlight', { original_text: word, explanation: 'Test definition' })).success, true);
  assert.equal((await invoke('saveStudyPlan', { planData: 'Smoke test plan', days: 7 })).success, true);
  assert.equal((await invoke('saveStory', { title: 'Smoke test story', bodyEn: 'A test story.', vocabWords: [word] })).success, true);

  await visitAll([
    ['复习', word],
    ['统计', '最近 7 天新增记录'],
    ['计划', 'Smoke test plan'],
    ['总结', word],
    ['故事', 'Smoke test story']
  ]);
  await selectTab('复习');
  await expectText(word);
  await clickButton('翻面查看答案');
  await expectText('Test definition');
  const stats = await invoke('getHighlightsStats');
  assert.equal(stats.dueHighlights, 1);
  await selectTab('单句');
  await selectTab('解释');
  await visitAll([
    ['故事', 'Smoke test story'],
    ['总结', word],
    ['计划', 'Smoke test plan'],
    ['统计', '掌握度分布'],
    ['复习', word]
  ]);
  await clickButton('翻面查看答案');
  await expectText('Test definition');
  await clickButton('良好');
  await expectText('今日复习完成');
  assert.equal((await invoke('getHighlightsStats')).dueHighlights, 0);

  await selectTab('计划');
  await expectText('Smoke test plan');
  await clickButton('快速模板');
  await clickButton('重新生成');
  await expectText('模板生成');
  await clickButton('标记今天已完成');
  await expectText('已记录第 1 天完成');
  assert.equal((await invoke('getCurrentStudyPlan')).progress, 14);
  await selectTab('总结');
  await clickButton('每日回顾');
  await expectText(word);
  await clickButton('用当日词句创作故事');
  await expectText('已选 1 项');
  await selectTab('解释');
  await selectTab('总结');
  await expectText('已选 1 项');
  await clickButton('故事练习');
  await expectText('故事练习');
  await clickButton('历史故事');
  await expectText('Smoke test story');
  await evaluate(`Array.from(document.querySelectorAll('p')).find(node => node.textContent === 'Smoke test story').click()`);
  await expectText('A test story.');

  // Check the production IPC and HTTP server using a disposable local clip.
  const clipPath = path.join(profile, 'smoke-clip.mp4');
  const generated = spawnSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '12', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-movflags', 'faststart', clipPath]);
  assert.equal(generated.status, 0, generated.stderr?.toString());
  const port = await invoke('getVideoServerPort');
  assert.ok(port, 'video server port');
  const untrustedUrl = `http://127.0.0.1:${port}/video?path=${encodeURIComponent(clipPath)}`;
  assert.equal((await fetch(untrustedUrl)).status, 403);
  await assert.rejects(() => invoke('getVideoHttpUrl', clipPath));
  const originalOpen = dialog.showOpenDialog;
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [clipPath] });
    clickMenuItem('open-video');
    await waitFor(() => evaluate(`Array.from(document.querySelectorAll('video')).some(video => video.readyState >= 1 && video.duration > 0)`), 'selected media loaded', 15000);
    await waitFor(() => menuItem('toggle-playback').enabled, 'playback menu enabled');
    const subtitlePath = path.join(profile, 'manual-menu.srt');
    fs.writeFileSync(subtitlePath, '1\n00:00:01,000 --> 00:00:05,000\nMenu smoke subtitle.\n\n2\n00:00:05,000 --> 00:00:09,000\nI should have told you about it.\n\n3\n00:00:09,000 --> 00:00:11,000\nThird subtitle.\n');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [subtitlePath] });
    clickMenuItem('load-subtitle');
    await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === '提取字幕')`), 'subtitle loaded from native menu');
    await evaluate(`document.querySelector('video').currentTime = 2`);
    await waitFor(() => evaluate(`document.querySelector('.vjs-text-track-display')?.textContent.includes('Menu smoke subtitle.')`), 'DOM-rendered subtitle');
  } finally {
    dialog.showOpenDialog = originalOpen;
  }
  const url = await invoke('getVideoHttpUrl', clipPath);
  assert.ok(new URL(url).searchParams.has('token'));
  const range = await fetch(url, { headers: { Range: 'bytes=0-7' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 8);
  console.log('PASS media selection, token authorization, and HTTP Range');
  await clickButton('提取字幕');
  await expectText('字幕时间 00:01');
  await clickButton('关闭字幕结果');
  console.log('PASS direct extraction of loaded subtitle without OCR');
  await evaluate(`(() => {
    const cue = document.querySelector('.vjs-text-track-cue');
    const walker = document.createTreeWalker(cue, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const index = node.textContent.indexOf('Menu');
      if (index < 0) continue;
      const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 4);
      const rect = range.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const target = document.elementFromPoint(x, y);
      if (!target) throw new Error('Subtitle text not hit-testable');
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
      return;
    }
    throw new Error('No rendered subtitle word');
  })()`);
  await expectText('中文解释');
  console.log('PASS on-video subtitle word click');
  await evaluate(`document.querySelector('[data-side-panel]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await selectTab('文稿');
  await expectText('字幕文稿');
  await clickButton('跳转到 00:05');
  await waitFor(() => evaluate(`Math.abs(document.querySelector('video').currentTime - 5) < 0.3`), 'transcript seek');
  await expectText('当前 00:05');
  clickMenuItem('capture-sentence');
  await waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === '开始盲听 / 听写' && !button.disabled)`), 'captured sentence ready', 15000);
  await clickButton('开始盲听 / 听写');
  await expectText('正在进行盲听练习');
  assert.equal(await evaluate(`document.body.innerText.includes('I should have told you about it.')`), false);
  await evaluate(`(() => { const input = document.querySelector('[aria-label="听写答案"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'I should told you about it.'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await clickButton('提交判分');
  await expectText('85.7%');
  const Database = require(path.join(archive, 'node_modules/better-sqlite3'));
  const dictationDb = new Database(path.join(profile, 'LEP', 'data', 'userdata.db'), { readonly: true });
  try {
    await waitFor(() => Boolean(dictationDb.prepare('SELECT accuracy FROM dictation_attempts WHERE answer_text = ? AND accuracy = 85.7').get('I should told you about it.')), 'persisted dictation attempt');
  } finally { dictationDb.close(); }
  await clickButton('退出听写');
  console.log('PASS direct subtitle extraction, transcript seek and offline dictation');
  await evaluate(`(() => { const video = document.querySelector('video'); video.pause(); video.currentTime = 2; })()`);
  clickMenuItem('toggle-playback');
  await waitFor(() => evaluate(`!document.querySelector('video').paused`), 'native menu playback');
  clickMenuItem('toggle-playback');
  await waitFor(() => evaluate(`document.querySelector('video').paused`), 'native menu pause');
  clickMenuItem('seek-forward');
  await waitFor(() => evaluate(`document.querySelector('video').currentTime > 6`), 'native menu seek forward');
  clickMenuItem('seek-backward');
  await waitFor(() => evaluate(`document.querySelector('video').currentTime < 4`), 'native menu seek backward');
  console.log('PASS localized native menu actions, playback and subtitles');

  const remuxPath = path.join(profile, 'smoke-remux.mkv');
  const audioPath = path.join(profile, 'smoke-audio-only.mkv');
  const transcodePath = path.join(profile, 'smoke-transcode.avi');
  for (const args of [
    ['-i', clipPath, '-c', 'copy', remuxPath],
    ['-i', clipPath, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'pcm_s16le', '-shortest', audioPath],
    ['-i', clipPath, '-c:v', 'mpeg4', transcodePath]
  ]) {
    const fixture = spawnSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', ...args]);
    assert.equal(fixture.status, 0, fixture.stderr?.toString());
  }
  try {
    for (const [source, expected] of [[remuxPath, 'remux'], [audioPath, 'audio-only'], [transcodePath, 'transcode']]) {
      await delay(1100);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
      const selected = await invoke('selectVideo');
      assert.equal(selected.success, true);
      const prepared = await invoke('prepareVideo', source);
      assert.equal(prepared.success, true, prepared.error);
      assert.equal(prepared.strategy, expected);
      assert.equal(prepared.mimeType, 'video/mp4');
      if (expected === 'transcode') assert.equal(prepared.encoder, 'libx264');
      const preparedUrl = await invoke('getVideoHttpUrl', prepared.path);
      const playable = await evaluate(`new Promise(resolve => {
        const video = document.createElement('video');
        const timer = setTimeout(() => finish(false), 10000);
        const finish = result => { clearTimeout(timer); video.removeAttribute('src'); video.load(); resolve(result); };
        video.preload = 'metadata';
        video.onloadedmetadata = () => finish(video.duration > 0 && video.videoWidth > 0);
        video.onerror = () => finish(false);
        video.src = ${JSON.stringify(preparedUrl)};
      })`);
      assert.equal(playable, true, `${expected} output must load in Chromium`);
      const cached = await invoke('prepareVideo', source);
      assert.equal(cached.strategy, 'cached');
      assert.equal(cached.path, prepared.path);
      await invoke('releaseVideoCache', prepared.cacheLeaseId);
      await invoke('releaseVideoCache', cached.cacheLeaseId);
      console.log(`PASS ${expected} playback and cache hit`);
    }
  } finally {
    dialog.showOpenDialog = originalOpen;
  }
  clickMenuItem('close-video');
  await expectText('选择视频文件');
  await waitFor(() => !menuItem('toggle-playback').enabled && !menuItem('close-video').enabled, 'playback and close disabled after closing video');
  console.log('All sidebar navigation smoke checks passed.');
}

run().then(() => {
  clearTimeout(deadline);
  app.quit();
}).catch(error => {
  clearTimeout(deadline);
  console.error(error);
  app.exit(1);
});
