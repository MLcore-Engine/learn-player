// Run Electron with a production build or packaged app.asar in an isolated profile.
// Usage: electron scripts/smoke-live.js /path/to/repo-or-app.asar
const { app, BrowserWindow, dialog, Menu } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const http = require('node:http');

const source = path.resolve(process.argv[2] || '.');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-live-smoke-'));
app.setPath('appData', profile);
app.setPath('userData', profile);
app.setPath('logs', profile);
process.env.DEV_SERVER_URL = 'live-smoke-test';
// The isolated smoke test uses a local streaming provider and a dummy key.
process.env.AI_API_KEY = 'lep-live-smoke-key';
process.env.AI_MODEL_URL = 'http://127.0.0.1:1/v1/chat/completions';
let aiRequests = 0;
const aiServer = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    aiRequests++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    const delta = content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    res.write(delta('**agree** `/əˈɡri/` v. 同意；赞成。\n\n'));
    setTimeout(() => { res.end(delta('**agree with somebody**\n同意某人的观点。') + 'data: [DONE]\n\n'); }, 200);
  });
});
app.on('browser-window-created', (_event, window) => {
  window.webContents.setBackgroundThrottling(false);
  window.hide();
});
app.once('quit', () => fs.rmSync(profile, { recursive: true, force: true }));
app.once('quit', () => aiServer.close());
let completed = false;
app.on('before-quit', event => {
  if (!completed) {
    event.preventDefault();
    console.error('Live smoke test exited before all checks completed');
    app.exit(1);
  }
});

const nativeRoot = source.endsWith('.asar') ? `${source}.unpacked` : source;
const ffmpegPath = path.join(nativeRoot, 'node_modules', `@ffmpeg-installer/${process.platform}-${process.arch}`, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const ffmpegModule = require.resolve(path.join(source, 'main/media/ffmpegPath.js'));
require.cache[ffmpegModule] = { exports: { ffmpegPath } };
require(path.join(source, 'main.js'));

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (check, description, timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${description}`);
};
const ratioMatches = window => {
  const { width, height } = window.getContentBounds();
  return Math.abs(width / height - 9 / 16) < 0.015;
};

async function run() {
  await new Promise((resolve, reject) => {
    aiServer.once('error', reject);
    aiServer.listen(0, '127.0.0.1', resolve);
  });
  process.env.AI_MODEL_URL = `http://127.0.0.1:${aiServer.address().port}/v1/chat/completions`;
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows().length === 1, 'host window');
  const host = BrowserWindow.getAllWindows()[0];
  const query = (window, expression) => window.webContents.executeJavaScript(expression);
  const evaluate = expression => query(host, expression);
  const clickButton = async (label, selector = 'button') => {
    const expression = `(() => { const button = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node => node.getClientRects().length && !node.disabled && node.textContent.trim().includes(${JSON.stringify(label)})); if (!button) return false; button.click(); return true; })()`;
    try {
      await waitFor(() => evaluate(expression), `click ${label}`);
    } catch (error) {
      const state = await evaluate(`(() => ({
        buttons: Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(node => node.getClientRects().length).map(node => ({ text: node.textContent.trim(), disabled: node.disabled })),
        panel: document.querySelector('[data-side-panel]')?.innerText || ''
      }))()`);
      console.error(`Smoke click failed for "${label}":`, JSON.stringify(state));
      throw error;
    }
  };
  await waitFor(() => evaluate('Boolean(window.electronAPI && document.querySelector("[data-side-panel]"))'), 'desktop UI', 20000);
  const invoke = (channel, ...args) => evaluate(`window.electronAPI.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`);
  const initialBounds = host.getBounds();
  assert.equal((await invoke('getLiveState')).state.mode, 'desktop');
  const menu = Menu.getApplicationMenu();

  const video = path.join(profile, 'live-fixture.mp4');
  const subtitle = path.join(profile, 'live-fixture.srt');
  const fixture = spawnSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=' + (process.env.LEP_LIVE_FIXTURE_SIZE || '1920x1080') + ':r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '18', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-movflags', 'faststart', video]);
  assert.equal(fixture.status, 0, fixture.stderr?.toString());
  fs.writeFileSync(subtitle, '1\n00:00:01,000 --> 00:00:07,000\n{\\fs16\\an2\\b0}I could not agree more.\n\n2\n00:00:01,000 --> 00:00:07,000\n我完全同意。\n\n3\n00:00:01,000 --> 00:00:07,000\nI could not agree more.\n\n4\n00:00:07,000 --> 00:00:15,000\n继续学习。\nKeep learning.\n');
  const originalOpen = dialog.showOpenDialog;
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [video] });
    const open = menu.getMenuItemById('open-video');
    assert.ok(open?.enabled);
    open.click(open, host, {});
    await waitFor(() => evaluate('document.querySelector("video")?.readyState >= 1'), 'video loaded', 20000);
    await evaluate(`(() => { const video = document.querySelector('video'); video.pause(); video.currentTime = 3; window.__smokeLiveVideo = video; })()`);
    await waitFor(() => evaluate('!document.querySelector("video").seeking'), 'host seek');
  } finally { dialog.showOpenDialog = originalOpen; }

  assert.equal((await invoke('setLiveMode', 'portrait')).success, true);
  await waitFor(() => ratioMatches(host), '9:16 host content');
  await waitFor(() => evaluate(`document.body.innerText.includes('I could not agree more.') && document.body.innerText.includes('我完全同意。')`), 'independent bilingual subtitle');
  assert.equal(await evaluate('window.__smokeLiveVideo === document.querySelector("video")'), true, 'player must survive layout change');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("video")).visibility === "visible"'), true, 'portrait video must be visible');
  assert.equal(await evaluate('document.querySelector(".live-stage__english").innerText'), 'I could not agree more.');
  assert.equal(await evaluate('document.querySelector(".live-stage__translation").innerText'), '我完全同意。');
  assert.equal(await evaluate('document.querySelector("[data-side-panel]").getClientRects().length === 0'), true, 'desktop sidebar hidden in portrait');
  await waitFor(() => menu.getMenuItemById('open-video').enabled && menu.getMenuItemById('toggle-live-mode').enabled, 'native controls available in portrait');
  await evaluate('document.querySelector("[aria-label=\\"竖屏直播选项\\"]").click()');
  assert.equal(await evaluate(`(() => { const rect = document.querySelector('.live-controls__popover').getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth; })()`), true, 'options must fit in portrait window');
  await evaluate('document.querySelector("[aria-label=\\"竖屏直播选项\\"]").click()');
  console.log('PASS portrait ratio, persistent video element, bilingual display');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.LEP_LIVE_SCREENSHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'portrait.png'), (await host.webContents.capturePage()).toPNG());
  }

  assert.equal((await invoke('setLiveOutputOpen', true)).success, true);
  await waitFor(() => BrowserWindow.getAllWindows().length === 2, 'independent output window');
  const output = BrowserWindow.getAllWindows().find(window => window !== host);
  await waitFor(() => query(output, 'Boolean(document.querySelector("[data-live-output]") && document.querySelector("video")?.readyState >= 1)'), 'output mirror loaded', 20000);
  assert.equal(ratioMatches(output), true, 'output content aspect ratio');
  assert.equal(await query(output, 'Boolean(window.electronAPI)'), false, 'output cannot access host IPC');
  assert.equal(await query(output, 'document.querySelector("video").muted'), true, 'output is silent');
  await waitFor(() => query(output, 'Math.abs(document.querySelector("video").currentTime - 3) < 0.5'), 'output initial position');
  await waitFor(() => query(output, 'document.querySelector(".live-feature-panel__nav")?.children.length === 8'), 'all learning features visible to audience');
  assert.equal(await query(output, 'document.querySelectorAll("button").length'), 0, 'audience card is read-only');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) {
    fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'overview.png'), (await output.webContents.capturePage()).toPNG());
  }
  await clickButton('双语文稿', '.live-feature-panel__nav button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="transcript"]')?.innerText.includes('Keep learning.')`), 'live transcript');
  await clickButton('Keep learning.', 'button.live-feature-panel__cue');
  await waitFor(() => query(output, 'Math.abs(document.querySelector("video").currentTime - 7) < 0.5'), 'transcript seek');
  await evaluate('document.querySelector("video").currentTime = 3');
  await waitFor(() => evaluate('Boolean(document.querySelector("[aria-label=\\"查询单词 agree\\"]"))'), 'return to first subtitle');
  await evaluate('document.querySelector("[aria-label=\\"查询单词 agree\\"]").click()');
  await waitFor(() => query(output, `Boolean(document.querySelector('.live-stage__explanation-body')?.innerText.includes('同意某人的观点'))`), 'AI explanation from the existing streaming pipeline', 15000);
  assert.equal(aiRequests, 1);
  await waitFor(() => query(output, `document.querySelector('.live-stage__stats').innerText.includes('1 条')`), 'learning record updated');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) {
    fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'explanation.png'), (await output.webContents.capturePage()).toPNG());
  }
  console.log('PASS existing AI stream, public explanation card and learning record');
  await clickButton('单句精听', '.live-feature-panel__nav button');
  await clickButton('捕获当前句', '.live-feature-panel__body button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="sentence"]')?.innerText.includes('I could not agree more.')`), 'captured real sentence', 20000);
  await clickButton('保存句子', '.live-feature-panel__body button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="sentence"]')?.innerText.includes('已收藏单句原声')`), 'saved real sentence');
  await clickButton('生词复习', '.live-feature-panel__nav button');
  await clickButton('打开完整学习面板');
  await waitFor(() => query(output, `document.querySelector('[data-feature="review"]')?.innerText.includes('间隔复习 · 问题')`), 'actual review question');
  await clickButton('翻面查看', '[data-side-panel] button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="review"]')?.innerText.includes('答案 · 掌握程度评分')`), 'actual review flip');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) {
    fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'review.png'), (await output.webContents.capturePage()).toPNG());
  }
  await clickButton('返回直播画面', '[data-side-panel] button');
  await clickButton('学习计划', '.live-feature-panel__nav button');
  await clickButton('打开完整学习面板');
  await clickButton('快速模板', '[data-side-panel] button');
  await clickButton('生成 7 天计划', '[data-side-panel] button');
  await clickButton('标记今天已完成', '[data-side-panel] button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="plan"]')?.innerText.includes('14%')`), 'actual study plan progress', 15000);
  await clickButton('返回直播画面', '[data-side-panel] button');
  await clickButton('总结·故事', '.live-feature-panel__nav button');
  await waitFor(() => query(output, `document.querySelector('[data-feature="summary"]')?.innerText.includes('agree')`), 'real daily learning summary', 15000);
  assert.equal((await invoke('saveStory', { title: 'Live practice story', bodyEn: 'We agree to keep learning English every day.', bodyZh: '我们同意每天继续学习英语。', vocabWords: ['agree'] })).success, true);
  await clickButton('打开完整学习面板');
  await clickButton('故事练习', '[data-side-panel] button');
  await clickButton('历史故事', '[data-side-panel] button');
  await waitFor(() => evaluate(`(() => { const story = [...document.querySelectorAll('[data-side-panel] p')].find(node => node.textContent === 'Live practice story'); if (!story) return false; story.click(); return true; })()`), 'open a saved story');
  await waitFor(() => query(output, `document.querySelector('[data-feature="summary"]')?.innerText.includes('We agree to keep learning English every day.')`), 'actual story content shown in audience');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'story.png'), (await output.webContents.capturePage()).toPNG());
  await clickButton('返回直播画面', '[data-side-panel] button');
  await clickButton('AI讲解', '.live-feature-panel__nav button');
  console.log('PASS public overview, transcript seek, sentence capture/save, actual flashcard flip, plan check-in, daily summary and story');
  const originalOutputSize = output.getContentBounds();
  for (const [width, height] of [[360, 640], [270, 480]]) {
    output.setContentSize(width, height);
    await delay(200);
    assert.equal(await query(output, `(() => { const nav = document.querySelector('.live-feature-panel__nav').getBoundingClientRect(); const body = document.querySelector('.live-feature-panel__body').getBoundingClientRect(); return nav.top >= 0 && nav.bottom <= innerHeight && nav.right <= innerWidth && body.height > 0; })()`), true, `feature panel fits ${width}x${height}`);
  }
  output.setContentSize(originalOutputSize.width, originalOutputSize.height);
  await evaluate(`(() => { const video = document.querySelector('video'); video.currentTime = 8; })()`);
  await waitFor(() => query(output, 'Math.abs(document.querySelector("video").currentTime - 8) < 0.5'), 'output follows seek');
  await waitFor(() => query(output, `document.body.innerText.includes('Keep learning.')`), 'output subtitle updates');
  await evaluate(`document.querySelector('video').play()`);
  await waitFor(() => query(output, '!document.querySelector("video").paused'), 'output follows play');
  await delay(1000);
  const hostTime = await evaluate('document.querySelector("video").currentTime');
  const outputTime = await query(output, 'document.querySelector("video").currentTime');
  assert.ok(Math.abs(hostTime - outputTime) < 0.75, `mirror drift ${Math.abs(hostTime - outputTime)}s`);
  await evaluate('document.querySelector("video").pause()');
  await waitFor(() => query(output, 'document.querySelector("video").paused'), 'output follows pause');
  console.log('PASS output restricted bridge, muted video, seek/play/pause synchronization');

  const privacyMenu = menu.getMenuItemById('toggle-live-privacy');
  privacyMenu.click(privacyMenu, host, {});
  await waitFor(() => query(output, `!document.body.innerText.includes('Keep learning.')`), 'output privacy');
  assert.equal(await query(output, `document.body.innerText.includes('同意某人的观点')`), false, 'privacy hides the AI answer');
  assert.equal((await invoke('setLiveSettings', { privacy: false, showTranslation: false, reserveCamera: true })).success, true);
  await waitFor(() => query(output, `document.body.innerText.includes('Keep learning.') && !document.body.innerText.includes('继续学习。')`), 'layout options');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) {
    fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'output.png'), (await output.webContents.capturePage()).toPNG());
  }
  assert.equal((await invoke('setLiveMode', 'desktop')).success, true);
  await waitFor(() => evaluate('document.querySelector("[data-side-panel]").getClientRects().length > 0'), 'return desktop');
  assert.equal(await evaluate('window.__smokeLiveVideo === document.querySelector("video")'), true);
  assert.ok(Math.abs(host.getBounds().width - initialBounds.width) < 20, 'desktop width restored');
  assert.equal((await invoke('getLiveState')).state.outputOpen, true, 'independent output remains open');
  const enduranceSeconds = Math.max(0, Number(process.env.LEP_LIVE_ENDURANCE_SECONDS) || 0);
  if (enduranceSeconds) {
    const until = Date.now() + enduranceSeconds * 1000;
    let cycles = 0;
    let maxDrift = 0;
    while (Date.now() < until) {
      await evaluate(`(() => { const video = document.querySelector('video'); video.currentTime = 2; return video.play(); })()`);
      await delay(4500);
      const hostTime = await evaluate('document.querySelector("video").currentTime');
      const outputTime = await query(output, 'document.querySelector("video").currentTime');
      maxDrift = Math.max(maxDrift, Math.abs(hostTime - outputTime));
      assert.ok(Math.abs(hostTime - outputTime) < 0.75, 'endurance mirror drift');
      await evaluate('document.querySelector("video").pause()');
      await waitFor(() => query(output, 'document.querySelector("video").paused'), 'endurance pause');
      cycles++;
    }
    console.log(`PASS ${enduranceSeconds}s endurance, ${cycles} cycles, max sampled drift ${maxDrift.toFixed(3)}s`);
  }
  assert.equal((await invoke('setLiveOutputOpen', false)).success, true);
  await waitFor(() => BrowserWindow.getAllWindows().length === 1, 'output closed');
  console.log('PASS privacy, layout settings, desktop restore, independent output lifetime');

  const browserMenu = menu.getMenuItemById('toggle-browser-output');
  await browserMenu.click(browserMenu, host, {});
  await waitFor(async () => (await invoke('getLiveState')).state.browserOutputOpen, 'browser source enabled');
  const token = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8')).liveBrowserToken;
  const browserUrl = 'http://127.0.0.1:8765/live/' + token + '/';
  const browser = new BrowserWindow({ width: 1080, height: 1920, show: false, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'lep-browser-smoke' } });
  await browser.loadURL(browserUrl);
  await waitFor(() => query(browser, 'Boolean(document.querySelector("[data-live-output]") && document.querySelector("video")?.readyState >= 1)'), 'browser media loaded', 20000);
  assert.equal(await query(browser, 'Boolean(window.electronAPI || window.lepLiveOutput)'), false);
  assert.equal(await query(browser, 'document.querySelector("video").muted'), true);
  await evaluate('document.querySelector("video").currentTime = 3');
  await waitFor(() => query(browser, 'Math.abs(document.querySelector("video").currentTime - 3) < 0.6'), 'browser seek');
  await waitFor(() => query(browser, 'document.body.innerText.includes("I could not agree more.")'), 'browser subtitle');
  assert.equal(await query(browser, 'Boolean(document.querySelector("[data-product-stage]"))'), true, 'browser uses product showcase');
  // Check proportional typography and layout on the full source and phone-size canvas.
  for (const [width, height] of [[1080, 1920], [360, 640]]) {
    browser.setContentSize(width, height);
    await delay(150);
    const layout = await query(browser, `(() => {
      const frame = document.querySelector('.product-stage__frame').getBoundingClientRect();
      const footer = document.querySelector('.product-stage__footer').getBoundingClientRect();
      const caption = document.querySelector('.product-stage__english');
      const feature = document.querySelector('.product-stage__feature').getBoundingClientRect();
      return { ratio: frame.width / frame.height, fontRatio: parseFloat(getComputedStyle(caption).fontSize) / frame.width,
        footerInside: footer.bottom <= frame.bottom && footer.right <= frame.right,
        featureVisible: feature.height > 0 && feature.bottom <= footer.top };
    })()`);
    assert.ok(Math.abs(layout.ratio - 9 / 16) < 0.015, 'product artboard ratio');
    assert.ok(layout.fontRatio >= 0.045, 'readable proportional English caption');
    assert.ok(layout.footerInside && layout.featureVisible, 'product content and footer fit');
  }
  browser.setContentSize(1080, 1920);
  assert.equal((await invoke('setLiveSettings', { privacy: true })).success, true);
  await waitFor(() => query(browser, '!document.querySelector("video").getAttribute("src") && !document.body.innerText.includes("I could not agree more.")'), 'browser privacy');
  assert.equal((await invoke('setLiveSettings', { privacy: false, showTranslation: true })).success, true);
  await waitFor(() => query(browser, 'document.body.innerText.includes("I could not agree more.") && document.body.innerText.includes("我完全同意。")'), 'browser resume');
  // Exercise continuous playback at the actual browser-source resolution.
  // Paused seek tests alone cannot detect a decoder repeatedly flushing its buffer.
  await waitFor(() => query(browser, 'document.querySelector("video")?.readyState >= 3'), 'browser buffered after privacy');
  const metrics = () => query(browser, 'JSON.parse(document.querySelector("[data-live-output]").dataset.liveDiagnostics || "{}")');
  await waitFor(async () => (await metrics()).decodedWidth > 0, 'browser diagnostics available');
  const baselineMetrics = await metrics();
  await evaluate('document.querySelector("video").play()');
  await waitFor(() => query(browser, '!document.querySelector("video").paused'), 'browser follows play');
  const browserDrifts = [];
  for (let i = 0; i < 12; i++) {
    await delay(500);
    const hostTime = await evaluate('document.querySelector("video").currentTime');
    const outputTime = await query(browser, 'document.querySelector("video").currentTime');
    browserDrifts.push(Math.abs(hostTime - outputTime));
  }
  const endMetrics = await metrics();
  await evaluate('document.querySelector("video").pause()');
  await waitFor(() => query(browser, 'document.querySelector("video").paused'), 'browser follows pause');
  const maxDrift = Math.max(...browserDrifts);
  assert.ok(maxDrift < 0.85, 'browser continuous playback drift ' + maxDrift);
  assert.ok(endMetrics.hardSeeks - baselineMetrics.hardSeeks <= 2, 'browser should not repeatedly seek during continuous playback');
  assert.ok(endMetrics.decodedWidth > 0 && endMetrics.decodedHeight > 0);
  console.log('PASS OBS browser playback diagnostics: ' + JSON.stringify({
    maxDriftSeconds: Number(maxDrift.toFixed(3)), ...endMetrics,
    playbackHardSeeks: endMetrics.hardSeeks - baselineMetrics.hardSeeks
  }));
  console.log('PASS OBS browser source media, subtitle, seek, privacy and no host IPC');
  if (process.env.LEP_LIVE_SCREENSHOT_DIR) fs.writeFileSync(path.join(process.env.LEP_LIVE_SCREENSHOT_DIR, 'browser.png'), (await browser.webContents.capturePage()).toPNG());
  if (Number(process.env.LEP_OBS_PREVIEW_SECONDS) > 0) {
    console.log('OBS_PREVIEW_URL=' + browserUrl);
    await delay(Number(process.env.LEP_OBS_PREVIEW_SECONDS) * 1000);
  }
  browser.close();
  await browserMenu.click(browserMenu, host, {});
  await waitFor(async () => !(await invoke('getLiveState')).state.browserOutputOpen, 'browser source closed');

}

const deadline = setTimeout(() => { console.error('Live smoke test timed out'); app.exit(1); }, 120000 + ((Number(process.env.LEP_LIVE_ENDURANCE_SECONDS) || 0) + (Number(process.env.LEP_OBS_PREVIEW_SECONDS) || 0)) * 1000);
run().then(() => { completed = true; clearTimeout(deadline); app.quit(); }).catch(error => {
  clearTimeout(deadline);
  console.error(error);
  app.exit(1);
});
