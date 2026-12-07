const $ = (id) => document.getElementById(id);
const CUSTOM = '__custom__';
let detectedLocal = null;
let savedCloudBaseUrl = BT.BASE_URL_PRESETS[0].value;

function setStatus(text, type = '') {
  const el = $('status');
  el.textContent = text;
  el.className = type;
}

function fill(sel, items) {
  sel.innerHTML = '';
  items.forEach((it) => sel.add(new Option(it.label, it.value)));
}

function syncCustom(preset, input) {
  input.hidden = preset.value !== CUSTOM;
}

function currentBaseUrl() {
  return ($('baseUrlPreset').value === CUSTOM ? $('baseUrl').value : $('baseUrlPreset').value).trim();
}

function currentModelId() {
  return ($('modelPreset').value === CUSTOM ? $('model').value : $('modelPreset').value).trim();
}

function formatLocalModelLabel(m) {
  const parts = [];
  if (m.paramSize) parts.push(m.paramSize);
  if (m.sizeText) parts.push(m.sizeText);
  if (m.loaded) parts.push('运行中');
  return parts.length ? `${m.name}（${parts.join(' · ')}）` : m.name;
}

function syncApiKeyUI() {
  const local = BT.isLocalUrl(currentBaseUrl());
  $('apiKey').placeholder = local ? '本地模型无需填写 API Key（可留空）' : 'sk-xxxxxxxxxxxxxxxx';
}

function rebuildModelOptions(preferredModel) {
  const isLocal = BT.isLocalUrl(currentBaseUrl());
  const cur = preferredModel !== undefined ? preferredModel : currentModelId();
  let items;
  if (isLocal && detectedLocal?.running && detectedLocal.models?.length) {
    items = detectedLocal.models.map((m) => ({ value: m.name, label: formatLocalModelLabel(m) }));
  } else if (isLocal) {
    items = [];
  } else {
    items = BT.MODEL_PRESETS;
  }
  fill($('modelPreset'), [...items, { label: '自定义模型 ID…', value: CUSTOM }]);
  const known = items.some((p) => p.value === cur);
  if (known) {
    $('modelPreset').value = cur;
    $('model').value = cur;
  } else if (isLocal && items.length && (!cur || BT.MODEL_PRESETS.some((p) => p.value === cur))) {
    // 从云端切换到本地 Ollama 时，自动选中首个已检测到的本地模型
    $('modelPreset').value = items[0].value;
    $('model').value = items[0].value;
  } else if (!isLocal && !cur) {
    $('modelPreset').value = BT.MODEL_PRESETS[0].value;
    $('model').value = BT.MODEL_PRESETS[0].value;
  } else {
    $('modelPreset').value = CUSTOM;
    $('model').value = cur;
  }
  $('model').placeholder = isLocal ? '输入本地模型名，例如 qwen3:8b、qwen2.5:7b' : '输入模型 ID，例如 deepseek-v4-pro';
  syncCustom($('modelPreset'), $('model'));
  updatePriceHint();
}

function updateOllamaBanner() {
  const bar = $('ollamaBar');
  const text = $('ollamaText');
  const useBtn = $('useOllama');
  const copyBtn = $('copyCorsCmd');
  bar.className = 'ollama-bar';
  useBtn.hidden = true;
  copyBtn.hidden = true;

  if (!detectedLocal) {
    text.textContent = '正在检测本地 Ollama（localhost:11434）…';
    return;
  }
  if (detectedLocal.corsBlocked) {
    bar.classList.add('warn-cors');
    text.textContent = '⚠ 检测到本地 Ollama，但请求被跨域拦截（403）。请设置 OLLAMA_ORIGINS="*" 并重启 Ollama。';
    copyBtn.hidden = false;
    return;
  }
  if (detectedLocal.running) {
    const count = detectedLocal.models?.length || 0;
    const isUsingLocal = BT.isLocalUrl(currentBaseUrl());
    bar.classList.add('ok');
    if (count > 0) {
      const names = detectedLocal.models.slice(0, 3).map((m) => m.name).join('、');
      text.textContent = `✓ 已检测到本地 ${detectedLocal.provider === 'ollama' ? 'Ollama' : '模型服务'}（${count} 个模型：${names}${count > 3 ? '…' : ''}）`;
      useBtn.hidden = isUsingLocal;
    } else {
      text.textContent = '✓ 已检测到本地 Ollama 运行中，但尚未拉取对话模型（可执行 ollama pull qwen3:8b）';
    }
    return;
  }
  text.textContent = '未检测到本地 Ollama（localhost:11434）；如已启动可点击重新检测';
}

async function runDetectOllama(silent = true) {
  if (!silent) $('ollamaText').textContent = '正在检测本地 Ollama…';
  const res = await chrome.runtime.sendMessage({ type: 'detectOllama', baseUrl: currentBaseUrl() }).catch(() => null);
  detectedLocal = res?.ok ? res : { running: false, models: [] };
  updateOllamaBanner();
  if (BT.isLocalUrl(currentBaseUrl())) rebuildModelOptions();
  if (!silent) {
    if (detectedLocal.corsBlocked) setStatus('⚠ 检测到 Ollama 但被跨域拦截（403）', 'err');
    else if (detectedLocal.running) setStatus(`✓ 检测到 ${detectedLocal.models.length} 个本地模型`, 'ok');
    else setStatus('未检测到运行中的本地 Ollama', '');
  }
}

function updatePriceHint() {
  const m = currentModelId();
  const baseUrl = currentBaseUrl();
  const ci = $('customPriceInput').value.trim();
  const co = $('customPriceOutput').value.trim();
  const price = BT.getModelPrice(m, { baseUrl, customPriceInput: ci, customPriceOutput: co });
  const el = $('modelPriceHint');
  if (price?.custom) {
    el.textContent = `当前计费单价（自定义）：输入 ¥${price.input} / 输出 ¥${price.output}（每百万 tokens）`;
  } else if (price?.local) {
    el.textContent = '本地模型免费（计费 ¥0.00，仍正常统计 Token 消耗；本地运行建议将并发数设为 1~2）';
  } else if (price) {
    const cacheText = price.cache != null ? ` / 缓存命中 ¥${price.cache}` : '';
    const note = price.note ? ` · ${price.note}` : '';
    el.textContent = `百炼参考单价：输入 ¥${price.input} / 输出 ¥${price.output}${cacheText}（每百万 tokens${note}）`;
  } else {
    el.textContent = '未内置该模型的参考单价，可在下方填写自定义输入/输出单价以统计费用。';
  }
}

function formatBucketDetail(b) {
  const prompt = (b.prompt || 0).toLocaleString('zh-CN');
  const comp = (b.completion || 0).toLocaleString('zh-CN');
  const cached = b.cached ? `（含服务端缓存 ${b.cached.toLocaleString('zh-CN')}）` : '';
  return `输入 ${prompt}${cached} · 输出 ${comp} · 请求 ${b.requests || 0} 次 · 本地缓存命中 ${b.cacheHits || 0} 段`;
}

function formatBucketCost(b) {
  if (b.requests > 0 && b.unpricedRequests === b.requests && b.cost === 0) return '未知单价';
  return BT.formatCost(b.cost || 0) + (b.unpricedRequests ? '*' : '');
}

async function renderUsage() {
  const res = await chrome.runtime.sendMessage({ type: 'getUsage' }).catch(() => null);
  if (!res?.ok || !res.usage) return;
  const u = res.usage;
  $('usageDate').textContent = u.todayDate || '—';
  $('todayCost').textContent = formatBucketCost(u.today);
  $('todayTok').textContent = `${BT.formatTokens((u.today.prompt || 0) + (u.today.completion || 0))} tokens`;
  $('todayDetail').textContent = formatBucketDetail(u.today);

  $('totalCost').textContent = formatBucketCost(u.total);
  $('totalTok').textContent = `${BT.formatTokens((u.total.prompt || 0) + (u.total.completion || 0))} tokens`;
  $('totalDetail').textContent = formatBucketDetail(u.total);

  const models = Object.entries(u.byModel || {}).sort(
    (a, b) => (b[1].prompt + b[1].completion) - (a[1].prompt + a[1].completion)
  );
  const tbody = $('usageRows');
  tbody.innerHTML = '';
  if (models.length) {
    $('usageTable').hidden = false;
    $('usageEmpty').hidden = true;
    for (const [model, b] of models) {
      const tr = document.createElement('tr');
      const cells = [
        model,
        String(b.requests || 0),
        (b.prompt || 0).toLocaleString('zh-CN'),
        (b.completion || 0).toLocaleString('zh-CN'),
        (b.cached || 0).toLocaleString('zh-CN'),
        formatBucketCost(b),
      ];
      cells.forEach((txt) => {
        const td = document.createElement('td');
        td.textContent = txt;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
  } else {
    $('usageTable').hidden = true;
    $('usageEmpty').hidden = false;
  }
}

async function load() {
  const s = await BT.getSettings();
  savedCloudBaseUrl = s.cloudBaseUrl || BT.BASE_URL_PRESETS[0].value;

  fill($('baseUrlPreset'), [...BT.BASE_URL_PRESETS, { label: '自定义…', value: CUSTOM }]);
  const urlKnown = BT.BASE_URL_PRESETS.some((p) => p.value === s.baseUrl);
  $('baseUrlPreset').value = urlKnown ? s.baseUrl : CUSTOM;
  $('baseUrl').value = s.baseUrl;
  syncCustom($('baseUrlPreset'), $('baseUrl'));
  syncApiKeyUI();

  fill($('targetLang'), BT.TARGET_LANGS);
  fill($('theme'), BT.THEMES);

  $('apiKey').value = s.apiKey;
  $('targetLang').value = s.targetLang;
  $('theme').value = s.theme;
  $('displayMode').value = s.displayMode;
  $('disableThinking').checked = s.disableThinking;
  $('temperature').value = s.temperature;
  $('extraPrompt').value = s.extraPrompt;
  $('showFab').checked = s.showFab;
  $('autoOpenPdf').checked = !!s.autoOpenPdf;
  $('autoSites').value = s.autoSites.join('\n');
  $('batchSize').value = s.batchSize;
  $('batchChars').value = s.batchChars;
  $('concurrency').value = s.concurrency;
  $('enableCache').checked = s.enableCache;
  $('customPriceInput').value = s.customPriceInput ?? '';
  $('customPriceOutput').value = s.customPriceOutput ?? '';

  rebuildModelOptions(s.model);
  await Promise.all([renderUsage(), runDetectOllama(true)]);
}

function collect() {
  const num = (id, min, max, def) => {
    const v = Number($(id).value);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
  };
  const baseUrl = currentBaseUrl().replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '');
  const model = currentModelId();
  if (!BT.isLocalUrl(baseUrl) && baseUrl) savedCloudBaseUrl = baseUrl;
  return {
    apiKey: $('apiKey').value.trim(),
    baseUrl,
    cloudBaseUrl: savedCloudBaseUrl,
    model,
    targetLang: $('targetLang').value,
    theme: $('theme').value,
    displayMode: $('displayMode').value,
    disableThinking: $('disableThinking').checked,
    temperature: num('temperature', 0, 2, 0.3),
    extraPrompt: $('extraPrompt').value.trim(),
    showFab: $('showFab').checked,
    autoOpenPdf: $('autoOpenPdf').checked,
    autoSites: [
      ...new Set(
        $('autoSites')
          .value.split(/[\n,，\s]+/)
          .map((x) => x.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
          .filter(Boolean)
      ),
    ],
    batchSize: num('batchSize', 1, 50, 12),
    batchChars: num('batchChars', 200, 20000, 2800),
    concurrency: num('concurrency', 1, 16, 4),
    enableCache: $('enableCache').checked,
    customPriceInput: $('customPriceInput').value.trim(),
    customPriceOutput: $('customPriceOutput').value.trim(),
  };
}

// 自定义的非阿里云域名需要额外申请访问权限（必须在用户点击事件中调用）
async function ensureHostPermission(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('接口地址格式不正确');
  }
  if (/\.aliyuncs\.com$/.test(url.hostname) && url.protocol === 'https:') return;
  if ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.protocol === 'http:') return;
  const origins = [`${url.protocol}//${url.hostname}/*`];
  if (await chrome.permissions.contains({ origins })) return;
  const granted = await chrome.permissions.request({ origins });
  if (!granted) throw new Error('未授予访问该接口地址的权限');
}

async function save() {
  const s = collect();
  if (!s.model) throw new Error('请填写模型 ID');
  if (!s.baseUrl) throw new Error('请填写接口地址');
  await ensureHostPermission(s.baseUrl);
  await BT.saveSettings(s);
  return s;
}

$('baseUrlPreset').onchange = () => {
  syncCustom($('baseUrlPreset'), $('baseUrl'));
  syncApiKeyUI();
  updateOllamaBanner();
  rebuildModelOptions();
};
$('baseUrl').oninput = () => {
  syncApiKeyUI();
  updateOllamaBanner();
  updatePriceHint();
};
$('modelPreset').onchange = () => {
  syncCustom($('modelPreset'), $('model'));
  updatePriceHint();
};
$('model').oninput = updatePriceHint;
$('customPriceInput').oninput = updatePriceHint;
$('customPriceOutput').oninput = updatePriceHint;
$('detectOllama').onclick = () => runDetectOllama(false);
$('useOllama').onclick = async () => {
  if (!detectedLocal?.running) return;
  const url = detectedLocal.baseUrl || BT.OLLAMA_DEFAULT_URL;
  const presetMatch = BT.BASE_URL_PRESETS.some((p) => p.value === url);
  $('baseUrlPreset').value = presetMatch ? url : CUSTOM;
  $('baseUrl').value = url;
  syncCustom($('baseUrlPreset'), $('baseUrl'));
  syncApiKeyUI();
  if (Number($('concurrency').value) > 2) $('concurrency').value = 2;
  const firstModel = detectedLocal.models?.[0]?.name || '';
  rebuildModelOptions(firstModel);
  updateOllamaBanner();
  try {
    const s = await save();
    setStatus(`✓ 已切换至本地 Ollama（${s.model}）`, 'ok');
  } catch (e) {
    setStatus('✗ ' + e.message, 'err');
  }
};
$('copyCorsCmd').onclick = async () => {
  try {
    await navigator.clipboard.writeText('launchctl setenv OLLAMA_ORIGINS "*"');
    setStatus('✓ 已复制命令，请在终端执行并重启 Ollama 后点击重新检测', 'ok');
  } catch {
    setStatus('请手动执行：launchctl setenv OLLAMA_ORIGINS "*"', '');
  }
};
$('showKey').onclick = () => {
  const show = $('apiKey').type === 'password';
  $('apiKey').type = show ? 'text' : 'password';
  $('showKey').textContent = show ? '隐藏' : '显示';
};

$('save').onclick = async () => {
  try {
    await save();
    setStatus('✓ 已保存', 'ok');
  } catch (e) {
    setStatus('✗ ' + e.message, 'err');
  }
};

$('test').onclick = async () => {
  try {
    const s = await save();
    if (BT.needsApiKey(s) && !s.apiKey) throw new Error('请先填写 API Key（或切换至本地 Ollama）');
    setStatus('正在测试…');
    const t0 = performance.now();
    const res = await chrome.runtime.sendMessage({ type: 'test' });
    if (!res.ok) throw new Error(res.error);
    const ms = Math.round(performance.now() - t0);
    setStatus(`✓ 连接成功（${ms} ms）：${res.translations[0]}`, 'ok');
    renderUsage();
  } catch (e) {
    setStatus('✗ ' + e.message, 'err');
  }
};

$('clearCache').onclick = async () => {
  const res = await chrome.runtime.sendMessage({ type: 'clearCache' });
  setStatus(res.ok ? `✓ 已清空 ${res.count} 条缓存` : '✗ ' + res.error, res.ok ? 'ok' : 'err');
};

$('refreshUsage').onclick = async () => {
  await renderUsage();
  setStatus('✓ 已刷新统计', 'ok');
};

$('resetUsage').onclick = async () => {
  const res = await chrome.runtime.sendMessage({ type: 'resetUsage' });
  if (res?.ok) {
    await renderUsage();
    setStatus('✓ 已重置用量统计', 'ok');
  }
};

load();
