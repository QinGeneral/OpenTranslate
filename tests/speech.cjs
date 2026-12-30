// node --test tests/speech.cjs · 只检查服务协议，不发起网络请求。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function service(baseUrl) {
  const event = { addListener() {} };
  const requests = [];
  const load = (name) => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), context);
  const context = vm.createContext({
    URL, FormData, Blob, AbortSignal, atob, importScripts: load,
    chrome: {
      runtime: { onInstalled: event, onMessage: event, onMessageExternal: event, onConnect: event },
      commands: { onCommand: event }, contextMenus: { onClicked: event },
    },
    async fetch(url, init) {
      requests.push({ url, ...init });
      if (url.endsWith('/client_secrets')) return Response.json({ value: 'temporary' });
      if (init.headers['Content-Type'] === 'application/sdp') return new Response('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n');
      return Response.json({ text: 'OpenAI', choices: [{ message: { content: 'Qwen' } }] });
    },
  });
  load('background.js');
  context.BT.getSettings = async () => ({ baseUrl, apiKey: 'example' });
  const msg = { destination: context.BT.speechConfig(baseUrl).url, wav: btoa('RIFF...WAVE') };
  const sender = { tab: { id: 1 }, frameId: 0, url: 'https://x.com/i/status/123' };
  const run = (patch, from) => context.transcribeVideo({ ...msg, ...patch }, { ...sender, ...from });
  const engines = (patch) => context.BT.speechEngines({ baseUrl, apiKey: 'example', ...patch });
  const config = engines().find((e) => e.id === 'realtime');
  const offer = (patch, from) => context.speechOffer({
    destination: config?.url, language: config?.language, sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n', ...patch,
  }, { ...sender, ...from });
  return { run, requests, engines, offer };
}

test('无密钥和 Ollama 英译中优先本机，目标语言变化后不误用英译中', () => {
  const { engines } = service('https://api.openai.com/v1');
  assert.equal(engines({ apiKey: '' })[0].url, 'ws://127.0.0.1:8178/v1/audio/stream?mode=fast');
  assert.equal(service('http://localhost:11434/v1').engines()[0].id, 'fast');
  assert.equal(engines({ targetLang: 'ja' }).some((e) => e.id === 'fast'), false);
  assert.equal(engines({ targetLang: 'zh-TW' }).some((e) => e.id === 'realtime'), false);
});

test('OpenAI 同传先申请临时凭据，内容脚本仅收到 SDP', async () => {
  const { offer, requests } = service('https://api.openai.com');
  const answer = await offer();
  assert.deepEqual(Object.keys(answer), ['ok', 'sdp']);
  assert.equal(requests.length, 2);
  const [create, call] = requests;
  assert.equal(create.url, 'https://api.openai.com/v1/realtime/translations/client_secrets');
  assert.equal(create.headers.Authorization, 'Bearer example');
  const { session } = JSON.parse(create.body);
  assert.equal(session.audio.output.language, 'zh');
  assert.equal(session.model, 'gpt-realtime-translate');
  assert.equal(call.url, 'https://api.openai.com/v1/realtime/translations/calls');
  assert.equal(call.headers.Authorization, 'Bearer temporary');
  assert.equal(call.redirect, 'error');
  assert.match(call.body, /m=audio/);
});

test('百炼只向原工作空间协商音频，拒绝任意地址、跨帧和视频', async () => {
  const origin = 'https://example.cn-beijing.maas.aliyuncs.com';
  const { offer, requests } = service(origin + '/compatible-mode/v1');
  await assert.rejects(offer({ destination: 'https://example.org' }), /已更改/);
  await assert.rejects(offer({ language: 'es' }), /已更改/);
  await assert.rejects(offer({ sdp: 'v=0\r\nm=audio 9\r\nm=video 9' }), /音频会话/);
  await assert.rejects(offer({}, { frameId: 1 }), /仅支持/);
  await assert.rejects(service('https://example.org/v1').offer(), /已更改/);
  assert.equal(requests.length, 0);
  assert.ok((await offer()).ok);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, origin + '/api/v1/webrtc/realtime?model=qwen3.8-livetranslate-flash-realtime');
  assert.equal(requests[0].headers.Authorization, 'Bearer example');
});

test('百炼仅向配置的同域接口发送 WAV，返回识别文本', async () => {
  const { run, requests } = service('https://dashscope.aliyuncs.com/compatible-mode/v1/');
  assert.equal((await run()).text, 'Qwen');
  const [req] = requests;
  assert.equal(req.url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(req.headers.Authorization, 'Bearer example');
  assert.equal(req.redirect, 'error');
  const body = JSON.parse(req.body);
  assert.equal(body.model, 'qwen3-asr-flash');
  assert.equal(body.messages[0].content[0].input_audio.data, 'data:audio/wav;base64,' + btoa('RIFF...WAVE'));
});

test('OpenAI 与兼容接口按服务选择转写模型，Ollama 不发送密钥', async () => {
  for (const [base, url, model] of [
    ['https://api.openai.com', 'https://api.openai.com/v1', 'gpt-4o-mini-transcribe'],
    ['https://example.org/v1', 'https://example.org/v1', 'whisper-1'],
    ['http://localhost:11434/v1', 'http://127.0.0.1:8178/v1', 'whisper-1'],
  ]) {
    const { run, requests } = service(base);
    assert.equal((await run({}, { url: 'https://www.youtube.com/watch?v=sample' })).text, 'OpenAI');
    const [req] = requests;
    assert.equal(req.url, url + '/audio/transcriptions');
    assert.equal(req.body.get('model'), model);
    assert.equal(req.headers.Authorization, base.startsWith('https') ? 'Bearer example' : undefined);
    assert.equal(req.body.get('file').type, 'audio/wav');
    assert.equal(req.credentials, 'omit');
  }
});

test('拒绝非支持站点、子框架、超长片段、已变更的目标和非本机 HTTP', async () => {
  const { run, requests } = service('https://api.openai.com/v1');
  await assert.rejects(run({}, { url: 'https://youtube.com.example.org/' }), /仅支持/);
  await assert.rejects(run({}, { frameId: 1 }), /仅支持/);
  await assert.rejects(run({ wav: 'UklG' + 'x'.repeat(300000) }), /无法读取/);
  await assert.rejects(run({ destination: 'https://example.com/' }), /已更改/);
  assert.equal(requests.length, 0);
  const remote = service('http://example.org/v1');
  await assert.rejects(remote.run(), /HTTPS/);
  assert.equal(remote.requests.length, 0);
});
