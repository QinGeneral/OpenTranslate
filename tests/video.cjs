// node tests/video.cjs · 仅开发测试依赖 Playwright、Chromium 和 ffmpeg，无外网或 API Key。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const root = process.env.EXTENSION_PATH || path.join(__dirname, '..');

function movie(speech = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-test-'));
  const file = path.join(dir, 'fixture.webm');
  const voice = path.join(dir, 'voice.aiff');
  try {
    if (speech) execFileSync('say', ['-v', 'Samantha', '-o', voice, 'We are working together. Can you hear me clearly?']);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x263548:s=640x360:r=10:d=32',
      ...(speech ? ['-i', voice] : ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=1']),
      '-af', 'apad', '-c:a', 'libopus',
      '-c:v', 'libvpx', '-speed', '8', '-shortest', file]);
    return fs.readFileSync(file);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    if (fs.existsSync(voice)) fs.unlinkSync(voice);
    fs.rmdirSync(dir);
  }
}

async function main() {
  let clip = movie();
  const calls = [], audio = [], errors = [];
  let lateStarted, finishLate;
  const started = new Promise((resolve) => { lateStarted = resolve; });
  const release = new Promise((resolve) => { finishLate = resolve; });
  const api = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/audio/transcriptions') {
      audio.push(body);
      return res.end(JSON.stringify({ text: 'Speech line' }));
    }
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    const { messages } = JSON.parse(body);
    const texts = JSON.parse(messages[1].content);
    calls.push(texts);
    if (texts.includes('Late line')) {
      lateStarted();
      await release;
    }
    const content = JSON.stringify(texts.map((t) => '译 ' + t));
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 8, completion_tokens: 6 } }));
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  let ctx;
  try {
    const baseUrl = 'http://127.0.0.1:' + api.address().port + '/v1';
    ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM_PATH,
      // The loopback peer needs a routable ICE candidate even on VPN hosts.
      // Use Chromium's virtual devices only, with all site resources fulfilled below.
      args: ['--disable-audio-output', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        '--disable-extensions-except=' + root, '--load-extension=' + root, '--autoplay-policy=no-user-gesture-required'],
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const settings = (patch) => worker.evaluate((p) => chrome.storage.sync.set(p), patch);
    await settings({ baseUrl, model: 'test', enableCache: false });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (err) => errors.push(err.message));
    const video = '<video width="640" height="360" preload="auto" muted src="/fixture.webm"></video>';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/fixture.webm') {
        const start = Number(route.request().headers().range?.match(/bytes=(\d+)-/)?.[1] || 0);
        return route.fulfill({
          status: 206, contentType: 'video/webm', body: clip.subarray(start),
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${clip.length - 1}/${clip.length}` },
        });
      }
      if (url.pathname === '/api/timedtext') return route.fulfill({ json: { events: [
        { tStartMs: 0, dDurationMs: 2900, segs: [{ utf8: 'First line' }] },
        { tStartMs: 3500, dDurationMs: 2500, segs: [{ utf8: 'Next line' }] },
      ] } });
      const player = url.hostname === 'x.com'
        ? '<div data-testid="videoPlayer">' + video + '</div>'
        : '<div id="movie_player" class="html5-video-player">' + video +
          '<button aria-pressed="false" class="ytp-subtitles-button">CC</button><div class="ytp-caption-window-container"></div></div>';
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Video</title><p>A regular paragraph for translation.</p>' + player });
    });
    const load = async (url) => {
      await page.goto(url);
      await page.bringToFront();
      await page.waitForFunction(() => document.querySelector('video').readyState >= 2 && document.querySelector('bt-fab'));
    };
    const cmd = (type, extra) => worker.evaluate(async (payload) => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.tabs.sendMessage(tab.id, payload);
    }, { type, ...extra });
    const cue = (expected) => page.waitForFunction((text) => {
      const host = document.querySelector('bt-captions');
      return (host?.style.display === 'block' ? host.shadowRoot.querySelector('.target').textContent : '') === text;
    }, expected).catch(async (e) => {
      console.error({ expected, calls, errors, state: await cmd('getState'),
        playback: await page.evaluate(() => Array.from(document.querySelectorAll('video'),
          (v) => [v.currentTime, v.duration, v.seeking, v.paused, v.readyState])) });
      throw e;
    });
    const seek = (seconds) => page.evaluate((t) => { document.querySelector('video').currentTime = t; }, seconds);
    const cc = page.locator('.ytp-subtitles-button');
    const initCC = () => page.evaluate(() => {
      const btn = document.querySelector('.ytp-subtitles-button');
      btn.onclick = () => {
        btn.ariaPressed = btn.ariaPressed === 'true' ? 'false' : 'true';
        if (location.search === '?v=timed' && btn.ariaPressed === 'true') fetch('/api/timedtext?v=timed&fmt=json3');
      };
    });

    await load('https://www.youtube.com/watch?v=timed');
    await initCC();
    await page.locator('bt-fab #main').hover();
    await page.locator('bt-fab #video').click();
    await cue('译 First line');
    assert.equal(await cc.getAttribute('aria-pressed'), 'true');
    assert.ok(calls[0].includes('Next line'), 'prefetch');
    await seek(4);
    await cue('译 Next line');
    assert.equal(calls.length, 1);
    await settings({ displayMode: 'translation' });
    await page.waitForFunction(() => !document.querySelector('bt-captions').shadowRoot.querySelector('.source').textContent);
    assert.equal((await cmd('getState')).active, false);
    await cmd('toggleMode');
    await page.waitForFunction(() => document.querySelector('bt-captions').shadowRoot.querySelector('.source').textContent === 'Next line');
    assert.equal((await cmd('getState')).active, false);
    await page.evaluate(() => document.querySelector('#movie_player').requestFullscreen());
    await page.waitForFunction(() => document.fullscreenElement?.querySelector('bt-captions'));
    await page.evaluate(() => document.exitFullscreen());
    await cmd('toggleVideo');
    assert.equal(await cc.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('bt-captions').count(), 0);
    console.log('OK YouTube timed captions, prefetch, seek, display, fullscreen and CC restoration');

    await load('https://www.youtube.com/watch?v=live');
    await initCC();
    await cmd('toggleVideo');
    const line = (value) => page.evaluate((text) => {
      const node = document.createElement('span');
      node.className = 'ytp-caption-segment';
      node.textContent = text;
      document.querySelector('.ytp-caption-window-container').replaceChildren(node);
    }, value);
    await line('Late line');
    await Promise.race([started, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('No request for Late line')), 5000).unref();
    })]);
    await line('Updated line');
    await cue('译 Updated line');
    finishLate();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const end = Date.now() + 5000;
      while ((await chrome.tabs.sendMessage(tab.id, { type: 'getState' })).usage.requests < 2) {
        if (Date.now() >= end) throw new Error('Late reply did not arrive');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    await cue('译 Updated line');
    assert.ok(calls.flat().includes('Late line'));
    await cmd('start');
    await page.locator('p bt-trans').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#movie_player bt-trans').count(), 0);
    await cmd('stop');
    assert.equal((await cmd('getState')).video.mode, 'captions');
    await cmd('toggleVideo');
    console.log('OK live subtitle fallback, delayed response isolation and whole-page translation');

    await load('https://x.com/example/status/1');
    await page.evaluate(() => {
      const t = document.querySelector('video').addTextTrack('subtitles', 'English', 'en');
      t.addCue(new VTTCue(0, 2, '<i>Native line</i>'));
      t.addCue(new VTTCue(5, 9, 'Second line'));
      t.mode = 'disabled';
    });
    await cmd('toggleVideo');
    await cue('译 Native line');
    await page.evaluate(() => document.querySelector('video').requestFullscreen());
    await page.waitForFunction(() => document.querySelector('bt-captions:popover-open'));
    await cue('译 Native line');
    await page.evaluate(() => document.exitFullscreen());
    await seek(3);
    await cue('');
    await seek(6);
    await cue('译 Second line');
    await page.evaluate(() => {
      const v = document.querySelector('video');
      v.style.display = 'none';
      const other = v.cloneNode();
      other.style.display = '';
      v.after(other);
      const track = other.addTextTrack('captions');
      track.addCue(new VTTCue(0, 5, 'Other post'));
    });
    await cue('译 Other post');
    assert.equal(await page.evaluate(() => document.querySelector('video').textTracks[0].mode), 'disabled');
    await cmd('toggleVideo');
    assert.equal(audio.length, 0);
    console.log('OK X native tracks, gaps, player switch, restoration and no audio upload');

    await load('https://x.com/example/status/2');
    const popup = await ctx.newPage();
    await page.bringToFront();
    await popup.goto('chrome-extension://' + new URL(worker.url()).hostname + '/popup.html');
    await popup.locator('#captions').click({ timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('bt-fab').shadowRoot.getElementById('video').textContent === '停止视频翻译');
    await page.evaluate(() => document.querySelector('video').play());
    await popup.locator('#videoStatus').filter({ hasText: '未读到字幕' }).waitFor({ timeout: 7500 });
    assert.equal(audio.length, 0);
    await page.evaluate(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 0; });
    await popup.locator('#speech').click();
    await page.bringToFront();
    await page.evaluate(() => document.querySelector('video').play());
    await cue('译 Speech line');
    assert.equal(audio.length, 1);
    const offset = audio[0].indexOf('RIFF');
    assert.ok(offset > 0 && audio[0].readUInt32LE(offset + 24) === 16000);
    assert.equal((await cmd('getState')).usage.requests, 1);
    await seek(9);
    await cue('');
    await page.locator('bt-captions button').click();
    assert.equal((await cmd('getState')).video.mode, '');
    await cmd('toggleVideo', { mode: 'speech', destination: baseUrl + '/audio/transcriptions' });
    await page.evaluate(() => document.querySelector('video').remove());
    await page.waitForFunction(() => !document.querySelector('bt-captions'));
    assert.equal((await cmd('getState')).video.mode, '');
    await popup.close();
    console.log('OK explicit popup opt-in, capture, WAV, transcription, translation, usage and stop on video removal');

    await load('https://x.com/example/status/3');
    await require('./rtc.cjs')(page, root);

    if (process.env.OT_TEST_STREAM) {
      clip = movie(true);
      await load('https://x.com/example/status/4');
      const local = await ctx.newPage();
      await page.bringToFront();
      await local.goto('chrome-extension://' + new URL(worker.url()).hostname + '/popup.html');
      await local.locator('#speechEngine').selectOption('fast');
      await local.locator('#speech').click();
      await page.bringToFront();
      await page.waitForFunction(() => document.querySelector('bt-captions'));
      const count = calls.length;
      const play = () => page.evaluate(async () => {
        window.playStart = performance.now();
        await document.querySelector('video').play();
      });
      const waitForTranslation = () => page.waitForFunction(() => {
        const h = document.querySelector('bt-captions');
        if (h?.style.display === 'block' && /[\u4e00-\u9fff]/.test(h.shadowRoot.querySelector('.target').textContent)) {
          return Math.round(performance.now() - window.playStart);
        }
      });
      await play();
      const ms = await (await waitForTranslation()).jsonValue();
      await page.waitForFunction(() => /hear me/i.test(document.querySelector('bt-captions').shadowRoot.querySelector('.source').textContent));
      await page.evaluate(() => document.querySelector('video').pause());
      await seek(0);
      await cue('');
      await page.waitForFunction(() => !document.querySelector('video').seeking);
      // Hold the pause beyond the 3 s idle disconnect, then verify reconnection.
      await page.waitForFunction(() => {
        window.pauseStart ??= performance.now();
        return performance.now() - window.pauseStart >= 3400;
      });
      await cue('');
      await play();
      const resumed = await (await waitForTranslation()).jsonValue();
      assert.equal(calls.length, count);
      assert.equal(audio.length, 1);
      assert.equal((await cmd('getState')).video.engine, 'fast');
      await cmd('toggleVideo');
      console.log('OK streaming voice, bilingual revisions, seek, idle pause and resume. First Chinese (ms)', ms, resumed);
      await page.evaluate(() => document.querySelector('video').pause());
      await seek(0);
      await page.waitForFunction(() => !document.querySelector('video').seeking);
      await local.locator('#speechEngine').selectOption('whisper');
      await local.locator('#speech').click();
      await page.bringToFront();
      await play();
      await page.waitForFunction(() => {
        const h = document.querySelector('bt-captions');
        return h?.style.display === 'block' && h.shadowRoot.querySelector('.target').textContent.startsWith('译 ');
      });
      assert.equal((await cmd('getState')).video.engine, 'whisper');
      assert.ok(calls.length > count && calls.at(-1)[0].length);
      assert.equal(audio.length, 1);
      await cmd('toggleVideo');
      await local.close();
      console.log('OK multilingual local Whisper with text-only requests to the selected translation service');
    }

    await load('https://youtube.com.example.org/');
    assert.equal((await cmd('getState')).video, undefined);
    assert.deepEqual(errors, []);
    console.log('OK unsupported origin and browser errors');
  } finally {
    finishLate();
    await ctx?.close();
    api.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
