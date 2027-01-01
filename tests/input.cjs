// node tests/input.cjs · 临时 Chromium 配置，默认仅使用模拟网页和本地测试接口。
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const root = process.env.EXTENSION_PATH || path.join(__dirname, '..');
const draft = '明天下午三点方便开个会吗？';
const english = 'Are you available for a meeting tomorrow at 3 PM?';
const fixture = `<!doctype html><meta charset="utf-8"><title>写消息</title>
  <style>
    body{margin:0;padding:0 24px;background:#f6f8fb;color:#182137;font:16px/1.6 system-ui}
    form{max-width:540px;margin:48px auto;padding:24px;border:1px solid #e3e7ef;border-radius:16px;background:white}
    label{display:block;font-weight:600;margin:0 0 12px}
    textarea,input,[contenteditable=true]{display:block;box-sizing:border-box;width:100%;padding:12px;border:1px solid #b8c0ce;
      border-radius:9px;font:inherit;color:inherit;resize:none}
    :focus{outline:2px solid #6489f2;outline-offset:-1px}
    footer{display:flex;justify-content:flex-end;margin-top:14px}
    button{font:inherit;padding:5px 22px;color:white;background:#2656c9;border:0;border-radius:7px}
    section{max-width:540px;margin:480px auto 80px;display:grid;gap:48px}
  </style>
  <form><label for="draft">写消息</label><textarea id="draft" rows="4"></textarea>
  <footer><button>发送</button></footer></form>
  <section><input id="single"><input type="search" id="search"><div id="editor" role="textbox" contenteditable="true"></div>
    <input id="secret" type="password"><input id="otp" autocomplete="one-time-code">
    <input id="readonly" readonly value="只读"><input id="short" maxlength="4">
    <dialog><textarea></textarea></dialog><div id="shadow"></div>
  </section>
  <script>
    window.submits = 0;
    document.querySelector('form').onsubmit = e => { e.preventDefault(); window.submits++; };
    document.addEventListener('input', e => window.lastInput = e.target.value ?? e.target.innerText);
    document.querySelector('#shadow').attachShadow({ mode: 'open' }).innerHTML = '<input type="text">';
  </script>`;

async function main() {
  const calls = [], errors = [];
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const api = http.createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push(body);
    const mt = !!body.translation_options;
    const text = mt ? body.messages[0].content : JSON.parse(body.messages[1].content)[0];
    if (text === '等待') await delayed;
    if (text === '失败') return res.writeHead(400).end('error');
    const output = text === '多行\n文本' ? 'Two lines\nof text' : english;
    const content = text === '格式异常' ? '[{"error":"bad"}]' : mt ? output : JSON.stringify([output]);
    const choice = { message: { content }, finish_reason: text === '截断' ? 'length' : 'stop' };
    res.end(JSON.stringify({ choices: [choice], usage: { prompt_tokens: 8, completion_tokens: 6 } }));
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  let ctx;
  try {
    const baseUrl = 'http://127.0.0.1:' + api.address().port + '/v1';
    ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM_PATH,
      viewport: { width: 800, height: 400 },
      args: ['--disable-extensions-except=' + root, '--load-extension=' + root],
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const settings = patch => worker.evaluate(p => chrome.storage.sync.set(p), patch);
    const model = process.env.OT_INPUT_OLLAMA;
    const port = Number(process.env.OT_OLLAMA_PORT || 11434);
    await settings({ baseUrl: model ? 'http://127.0.0.1:' + port + '/v1' : baseUrl,
      model: model || 'test', targetLang: 'zh-CN', enableCache: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (['error', 'warning'].includes(msg.type())) errors.push(msg.text()); });
    const url = 'https://compose.test/';
    await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: fixture }));
    await page.goto(url);
    await page.bringToFront();
    assert.equal(page.url(), url);
    assert.equal(await page.title(), '写消息');
    await page.locator('bt-fab').waitFor({ state: 'attached' });
    assert.equal(await page.locator('vite-error-overlay,nextjs-portal,webpack-dev-server-client-overlay').count(), 0);
    const translate = page.getByRole('button', { name: '译成英文', exact: true });
    const restore = page.getByRole('button', { name: '还原中文', exact: true });
    const field = page.locator('#draft');
    const shot = async name => {
      if (!process.env.OT_SHOTS) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(process.env.OT_SHOTS, name + '.png') });
    };
    await field.fill(draft);
    await translate.waitFor();
    await translate.evaluate(el => el.click());
    assert.equal(calls.length, 0);
    await shot('input-before');
    await translate.click();
    await restore.or(page.locator('bt-toast')).first().waitFor({ timeout: model ? 185000 : 6000 });
    if (!await restore.isVisible()) throw new Error(await page.locator('bt-toast').ariaSnapshot());
    const result = await field.inputValue();
    if (model) assert.match(result, /tomorrow/i);
    else assert.equal(result, english);
    assert.equal(await page.evaluate(() => window.lastInput), result);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'draft');
    assert.equal(await page.evaluate(() => window.submits), 0);
    await shot('input-after');
    await restore.click();
    assert.equal(await field.inputValue(), draft);
    assert.equal(await page.evaluate(() => window.lastInput), draft);
    assert.equal(await worker.evaluate(async () => (await chrome.storage.sync.get('targetLang')).targetLang), 'zh-CN');
    assert.equal(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).some(k => k.startsWith('tc:'))), false);
    console.log('OK', await worker.evaluate(() => chrome.runtime.getManifest().version), model || 'mock', draft, '→', result, '→ restored');
    assert.deepEqual(errors, []);
    if (model) return;
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].messages[1].content), [draft]);
    assert.match(calls[0].messages[0].content, /into English/);
    assert.doesNotMatch(calls[0].messages[0].content, /写消息/);

    const state = type => worker.evaluate(async type => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.tabs.sendMessage(tab.id, { type });
    }, type || 'getState');
    const hidden = () => page.locator('bt-input').waitFor({ state: 'detached' });
    const translateField = async (el, text, expected) => {
      await el.scrollIntoViewIfNeeded();
      await el.fill(text);
      await translate.click();
      await restore.waitFor();
      assert.equal(await el.evaluate(e => e.value ?? e.innerText), expected);
      await restore.click();
      assert.equal(await el.evaluate(e => e.value ?? e.innerText), text);
    };
    assert.equal((await state()).usage.requests, 1);
    await field.fill('English only');
    await hidden();
    for (const selector of ['#secret', '#otp', '#readonly']) {
      const el = page.locator(selector);
      await el.focus();
      if (selector !== '#readonly') await el.fill('不应发送');
      await hidden();
    }
    await field.fill('输入中');
    await field.dispatchEvent('compositionstart');
    await hidden();
    await field.dispatchEvent('compositionend');
    await translate.waitFor();
    assert.equal(calls.length, 1);
    console.log('OK no automatic requests, no button for passwords, OTP, readonly, English or composition');

    await page.setViewportSize({ width: 390, height: 640 });
    await field.fill(draft);
    await page.evaluate(() => window.scrollTo(0, 0));
    await translate.waitFor();
    await shot('input-mobile');
    const box = await translate.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= (await field.boundingBox()).y);
    await translateField(field, '  多行\n文本  ', '  Two lines\nof text  ');
    await page.setViewportSize({ width: 1000, height: 720 });
    for (const selector of ['#single', '#search', '#editor', '#shadow input']) {
      await translateField(page.locator(selector), draft, english);
    }
    await page.locator('dialog').evaluate(el => el.showModal());
    await translateField(page.locator('dialog textarea'), draft, english);
    await page.locator('dialog').evaluate(el => el.close());
    assert.equal(calls.length, 7, 'repeated drafts must bypass cache');
    console.log('OK narrow layout, line breaks, input, search, contenteditable, open shadow DOM, modal dialog');

    await field.fill('等待');
    await translate.click();
    const busy = page.getByRole('button', { name: '翻译中…' });
    await busy.waitFor();
    assert.ok(await busy.isDisabled());
    await field.fill('正在继续输入');
    await translate.waitFor();
    const next = page.locator('#single');
    await next.fill('等待');
    await translate.click();
    await busy.waitFor();
    await field.focus();
    release();
    const deadline = Date.now() + 6000;
    while ((await state()).usage.requests < 9) {
      if (Date.now() > deadline) throw new Error('Late responses not received');
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(await field.inputValue(), '正在继续输入');
    assert.equal(await next.inputValue(), '等待');
    console.log('OK late responses cannot overwrite edits or a different field');

    const extensionURL = 'chrome-extension://' + new URL(worker.url()).hostname + '/';
    const popup = await ctx.newPage();
    await page.bringToFront();
    await popup.goto(extensionURL + 'popup.html');
    await popup.locator('#showInputTranslate:checked').uncheck();
    await hidden();
    await popup.close();
    const options = await ctx.newPage();
    await options.goto(extensionURL + 'options.html');
    await options.locator('#showFab:checked').waitFor();
    assert.equal(await options.locator('#showInputTranslate').isChecked(), false);
    await options.locator('#showInputTranslate').check();
    await options.locator('#showFab').uncheck();
    await options.locator('#save').click();
    await options.locator('#status').filter({ hasText: '已保存' }).waitFor();
    await options.close();
    await page.bringToFront();
    await field.focus();
    await translate.waitFor();
    await page.locator('bt-fab').waitFor({ state: 'detached' });
    await settings({ model: 'qwen-mt-flash' });
    await translateField(field, draft, english);
    assert.deepEqual(calls.at(-1).translation_options, { source_lang: 'auto', target_lang: 'English' });
    assert.deepEqual(calls.at(-1).messages, [{ role: 'user', content: draft }]);
    await page.evaluate(() => {
      document.querySelector('#editor').innerText = 'Secret draft 草稿';
      document.querySelector('form').insertAdjacentHTML('afterend', '<p>A regular paragraph.</p>');
    });
    await state('start');
    await page.locator('p bt-trans').getByText(english).waitFor();
    assert.equal(await page.locator('bt-input bt-trans, #editor bt-trans, textarea bt-trans').count(), 0);
    await state('stop');
    assert.deepEqual(calls.slice(10).map(call => call.messages[0].content), ['A regular paragraph.']);
    assert.equal(calls.at(-1).translation_options.target_lang, 'Chinese');
    console.log('OK independent setting, Qwen-MT English, page translation isolation');

    const short = page.locator('#short');
    await short.fill('太长');
    await translate.click();
    await page.locator('bt-toast').waitFor();
    assert.equal(await short.inputValue(), '太长');
    await settings({ model: 'test' });
    for (const text of ['失败', '截断', '格式异常']) {
      await page.reload();
      await field.fill(text);
      await translate.click();
      await page.locator('bt-toast').waitFor();
      assert.equal(await field.inputValue(), text);
      await translate.waitFor();
    }
    await page.reload();
    const editor = page.locator('#editor');
    await editor.evaluate(el => { el.innerHTML = '<p>你好 <span contenteditable="false">@Alex</span></p>'; });
    await editor.click();
    const original = await editor.innerHTML();
    await translate.click();
    await page.locator('bt-toast').waitFor();
    assert.equal(await editor.innerHTML(), original);
    assert.deepEqual(errors, []);
    console.log('OK maxlength, failed, truncated or malformed response and embedded mentions keep the original. Console clean');
  } finally {
    release();
    if (ctx) await ctx.close();
    api.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
