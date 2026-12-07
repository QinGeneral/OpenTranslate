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
  const sel = $('model');
  sel.innerHTML = '';
  const isLocal = BT.isLocalUrl(settings.baseUrl);
  const currentVal = (isLocal ? 'local::' : 'cloud::') + settings.model;

  if (detectedLocal?.running && detectedLocal.models?.length) {
    const grp = document.createElement('optgroup');
    grp.label = detectedLocal.provider === 'ollama' ? '本地 Ollama（已检测，免费）' : '本地模型服务（免费）';
    detectedLocal.models.forEach((m) => {
      const tag = m.loaded ? ' · 运行中' : m.paramSize ? ` · ${m.paramSize}` : '';
      grp.appendChild(new Option(`${m.name}${tag}`, 'local::' + m.name));
    });
    if (isLocal && !detectedLocal.models.some((m) => m.name === settings.model)) {
      grp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
    }
    sel.appendChild(grp);
  } else if (isLocal) {
    const grp = document.createElement('optgroup');
    grp.label = '本地模型';
    grp.appendChild(new Option(`${settings.model}（本地）`, currentVal));
    sel.appendChild(grp);
  }

  const cloudGrp = document.createElement('optgroup');
  cloudGrp.label = '阿里云百炼（云端）';
  BT.MODEL_PRESETS.forEach((p) => cloudGrp.appendChild(new Option(p.label, 'cloud::' + p.value)));
  if (!isLocal && !BT.MODEL_PRESETS.some((p) => p.value === settings.model)) {
    cloudGrp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
  }
  sel.appendChild(cloudGrp);
  sel.value = currentVal;
}

function updateWarnBanner() {
  const needKey = BT.needsApiKey(settings) && !settings.apiKey;
  $('warn').hidden = !needKey;
  if (!needKey) return;
  const hasOllama = !!(detectedLocal?.running && detectedLocal.models?.length);
  $('warnText').textContent = hasOllama ? '未配置 API Key，已检测到本地 Ollama：' : '尚未配置 API Key，';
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

function renderState(state) {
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
  $('model').onchange = async (e) => {
    const val = e.target.value;
    const isLocalPick = val.startsWith('local::');
    const model = val.replace(/^(local|cloud)::/, '');
    const patch = { model };
    if (isLocalPick) {
      if (!BT.isLocalUrl(settings.baseUrl)) patch.cloudBaseUrl = settings.baseUrl;
      patch.baseUrl = detectedLocal?.baseUrl || BT.OLLAMA_DEFAULT_URL;
    } else {
      patch.baseUrl = settings.cloudBaseUrl || BT.BASE_URL_PRESETS[0].value;
    }
    await BT.saveSettings(patch);
    settings = await BT.getSettings();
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
  $('targetLang').onchange = (e) => BT.saveSettings({ targetLang: e.target.value });
  $('theme').onchange = (e) => BT.saveSettings({ theme: e.target.value });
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
