const $ = (id) => document.getElementById(id);
let tab = null;
let settings = null;
let detectedLocal = null;
let pollTimer = null;

function fillSelect(sel, items, value) {
  sel.innerHTML = '';
  items.forEach((it) => sel.add(new Option(it.label, it.value)));
  if (value && !items.some((i) => i.value === value)) sel.add(new Option(`${value}（自定义）`, value));
  sel.value = value;
}

function renderModelSelect() {
  BT.renderQuickModelSelect($('model'), settings, detectedLocal);
}

function updateWarnBanner() {
  const needKey = BT.needsApiKey(settings) && !settings.apiKey;
  $('warn').hidden = !needKey;
  if (!needKey) return;
  const hasOllama = !!(detectedLocal?.running && detectedLocal.models?.length);
  const keyName = BT.isOpenAiUrl(settings.baseUrl)
    ? 'OpenAI API Key'
    : BT.isDashScopeUrl(settings.baseUrl)
    ? '百炼 API Key'
    : 'API Key';
  const fast = !$('videoPanel').hidden && $('speechEngine').value === 'fast';
  $('warnText').textContent = fast ? `网页和字幕翻译需 ${keyName}，`
    : hasOllama ? `未配置 ${keyName}，已检测到本地 Ollama：` : `尚未配置 ${keyName}，`;
  $('useOllamaQuick').hidden = !hasOllama;
  $('warnSep').hidden = !hasOllama;
}

async function tabCommand(payload) {
  if (!tab?.id) return null;
  try {
    return await chrome.runtime.sendMessage({ type: 'tabCommand', tabId: tab.id, payload });
  } catch {
    return null;
  }
}

let isPdfTab = false;

function isPdfUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'chrome-extension:') return false;
    return /\.pdf$/i.test(u.pathname) || /\/pdf\/[^/]+$/i.test(u.pathname);
  } catch {
    return /\.pdf(?:$|\?|#)/i.test(rawUrl);
  }
}

async function openPdfViewer(srcUrl) {
  if (srcUrl && /^https?:\/\//i.test(srcUrl)) {
    try {
      const u = new URL(srcUrl);
      const origins = [`${u.protocol}//${u.hostname}/*`];
      if (!(await chrome.permissions.contains({ origins }))) {
        await chrome.permissions.request({ origins }).catch(() => false);
      }
    } catch {}
  }
  const target = chrome.runtime.getURL('pdf-viewer.html') + (srcUrl ? '?src=' + encodeURIComponent(srcUrl) : '');
  await chrome.tabs.create({ url: target });
}

let contentIsPdf = false;
let preferredEngine = '';

function renderEngine(video) {
  const input = $('speechEngine');
  const engines = BT.speechEngines(settings);
  const selected = video.engine || preferredEngine;
  const config = engines.find((e) => e.id === selected) || engines[0];
  const signature = engines.map((e) => e.label).join(',');
  if (input.dataset.signature !== signature) {
    input.replaceChildren(...engines.map((e) => new Option(e.label, e.id)));
    input.dataset.signature = signature;
  }
  input.value = config.id;
  input.disabled = video.mode === 'speech';
  $('speech').dataset.destination = config.url;
  let host;
  try { host = new URL(config.url).host; } catch {
    $('speechHint').textContent = '请先在设置中检查服务地址。';
    return config;
  }
  $('speechHint').textContent = config.id === 'fast'
    ? '本机识别和翻译，无需密钥。请先启动 tools/start-whisper.command。'
    : config.id === 'whisper'
    ? '音频仅发至本机 Whisper。识别中的文字会分次发给当前翻译模型。'
    : config.id === 'realtime'
    ? `开启后将音轨实时发至 ${host}，由 ${config.model} 同传，费用另计。`
    : config.ollama
    ? '音频分段发至本机 Whisper，使用当前模型翻译。'
    : `音频分段发至 ${host}（${config.model}），识别费用另计。`;
  return config;
}

function renderVideo(state) {
  const video = state?.video;
  $('videoPanel').hidden = !video || state.isPdf;
  if ($('videoPanel').hidden) return;
  const config = renderEngine(video);
  updateWarnBanner();
  for (const [id, label] of [['captions', '视频字幕翻译'], ['speech', '语音翻译']]) {
    const btn = $(id);
    const running = video.mode === id;
    btn.setAttribute('aria-pressed', String(running));
    btn.textContent = running ? (id === 'speech' ? '停止语音翻译' : '停止字幕翻译') : label;
    btn.disabled = !running && !(id === 'speech' && config.id === 'fast') && BT.needsApiKey(settings) && !settings.apiKey;
  }
  $('videoStatus').textContent = video.status || '';
}

function renderState(state) {
  renderVideo(state);
  const btn = $('toggle');
  contentIsPdf = !!state?.isPdf;
  if ((!state && isPdfTab) || contentIsPdf) {
    btn.disabled = false;
    btn.classList.remove('on');
    btn.textContent = '翻译当前 PDF（保留原排版）';
    $('stats').textContent = '点击直接以原版排版双语翻译当前已打开的 PDF';
    return;
  }
  if (!state) {
    btn.disabled = true;
    btn.textContent = '当前页面不支持翻译';
    $('stats').textContent = 'chrome:// 页面、扩展商店等页面无法注入脚本';
    return;
  }
  btn.disabled = false;
  btn.classList.toggle('on', state.active);
  btn.textContent = state.active ? '显示原文' : '翻译此页面';
  const s = state.stats || {};
  if (state.active) {
    let t = `已翻译 ${s.done}/${s.total} 段`;
    if (s.loading) t += `，翻译中 ${s.loading}`;
    if (s.error) t += `，失败 ${s.error}`;
    $('stats').textContent = t + '（滚动页面自动翻译后续内容）';
  } else {
    $('stats').textContent = '';
  }
}

function renderBucket(tokId, costId, b) {
  const prompt = b?.prompt || 0;
  const completion = b?.completion || 0;
  const total = prompt + completion;
  const tokEl = $(tokId);
  const costEl = $(costId);
  tokEl.textContent = BT.formatTokens(total);
  tokEl.title = `输入 ${prompt.toLocaleString('zh-CN')} / 输出 ${completion.toLocaleString('zh-CN')}${b?.cached ? ` / 服务端缓存 ${b.cached.toLocaleString('zh-CN')}` : ''}${b?.cacheHits ? ` / 本地命中 ${b.cacheHits} 段` : ''}`;
  if (b?.requests > 0 && b.unpricedRequests === b.requests && b.cost === 0) {
    costEl.textContent = '未知单价';
  } else {
    costEl.textContent = BT.formatCost(b?.cost || 0) + (b?.unpricedRequests ? '*' : '');
  }
}

async function refresh() {
  const [state, usageRes] = await Promise.all([
    tabCommand({ type: 'getState' }),
    chrome.runtime.sendMessage({ type: 'getUsage' }).catch(() => null),
  ]);
  renderState(state);
  renderBucket('uPageTok', 'uPageCost', state?.usage);
  if (usageRes?.ok && usageRes.usage) {
    renderBucket('uTodayTok', 'uTodayCost', usageRes.usage.today);
    renderBucket('uTotalTok', 'uTotalCost', usageRes.usage.total);
  }
}

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  isPdfTab = isPdfUrl(tab?.url);
  settings = await BT.getSettings();
  preferredEngine = (await chrome.storage.local.get('speechEngine')).speechEngine || '';
  $('speechEngine').onchange = (e) => {
    preferredEngine = e.target.value;
    chrome.storage.local.set({ speechEngine: preferredEngine });
    renderEngine({});
    refresh();
  };

  updateWarnBanner();
  renderModelSelect();
  fillSelect($('targetLang'), BT.TARGET_LANGS, settings.targetLang);
  fillSelect($('theme'), BT.THEMES, settings.theme);
  document.querySelectorAll('#displayMode button').forEach((b) => {
    b.classList.toggle('active', b.dataset.v === settings.displayMode);
    b.onclick = async () => {
      document.querySelectorAll('#displayMode button').forEach((x) => x.classList.toggle('active', x === b));
      await BT.saveSettings({ displayMode: b.dataset.v });
    };
  });

  let host = '';
  try {
    host = new URL(tab.url).hostname;
  } catch {}
  if (host) {
    $('autoSiteLabel').textContent = `总是翻译 ${host}`;
    $('autoSite').checked = settings.autoSites.includes(host);
    $('autoSite').onchange = async (e) => {
      const s = await BT.getSettings();
      const set = new Set(s.autoSites);
      e.target.checked ? set.add(host) : set.delete(host);
      await BT.saveSettings({ autoSites: [...set] });
      if (e.target.checked) renderState(await tabCommand({ type: 'start' }));
    };
  } else {
    $('autoSite').parentElement.hidden = true;
  }

  $('showFab').checked = settings.showFab;
  $('showFab').onchange = (e) => BT.saveSettings({ showFab: e.target.checked });
  $('showInputTranslate').checked = settings.showInputTranslate;
  $('showInputTranslate').onchange = (e) => BT.saveSettings({ showInputTranslate: e.target.checked });
  $('model').onchange = async (e) => {
    const patch = BT.resolveQuickModelPatch(e.target.value, settings, detectedLocal);
    await BT.saveSettings(patch);
    settings = await BT.getSettings();
    renderModelSelect();
    updateWarnBanner();
  };
  $('useOllamaQuick').onclick = async (e) => {
    e.preventDefault();
    if (!detectedLocal?.models?.length) return;
    const patch = {
      baseUrl: detectedLocal.baseUrl || BT.OLLAMA_DEFAULT_URL,
      model: detectedLocal.models[0].name,
      concurrency: Math.min(Number(settings.concurrency) || 2, 2),
    };
    if (!BT.isLocalUrl(settings.baseUrl)) patch.cloudBaseUrl = settings.baseUrl;
    await BT.saveSettings(patch);
    settings = await BT.getSettings();
    renderModelSelect();
    updateWarnBanner();
  };
  $('targetLang').onchange = async (e) => {
    settings.targetLang = e.target.value;
    await BT.saveSettings({ targetLang: settings.targetLang });
    refresh();
  };
  $('theme').onchange = (e) => BT.saveSettings({ theme: e.target.value });
  for (const mode of ['captions', 'speech']) {
    $(mode).onclick = async () => {
      $(mode).disabled = true;
      const destination = $(mode).dataset.destination;
      renderState(await tabCommand({ type: 'toggleVideo', mode, destination, engine: $('speechEngine').value }));
    };
  }
  $('toggle').onclick = async () => {
    if (contentIsPdf) {
      await tabCommand({ type: 'start' });
      window.close();
      return;
    }
    if (isPdfTab && !(await tabCommand({ type: 'ping' }))) {
      return openPdfViewer(tab.url);
    }
    renderState(await tabCommand({ type: 'toggle' }));
  };
  $('openPdf').onclick = (e) => {
    e.preventDefault();
    openPdfViewer(isPdfTab ? tab.url : '');
  };
  const openOpt = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
  $('openOptions').onclick = openOpt;
  $('goSetup').onclick = openOpt;
  $('openUsage').onclick = (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html#usage') });
  };

  await refresh();
  chrome.runtime
    .sendMessage({ type: 'detectOllama', baseUrl: settings.baseUrl })
    .then((res) => {
      if (!res?.ok) return;
      detectedLocal = res;
      renderModelSelect();
      updateWarnBanner();
    })
    .catch(() => {});
  pollTimer = setInterval(refresh, 1000);
}

init();
