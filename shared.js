/* 共享配置：background / content / popup / options 都会加载本文件（经典脚本，非 ES Module） */
(function (global) {
  const OPENAI_DEFAULT_URL = 'https://api.openai.com/v1';
  const OLLAMA_DEFAULT_URL = 'http://localhost:11434/v1';
  const USD_TO_CNY = 7.2; // OpenAI 美元定价折算人民币的参考汇率（仅用于估算显示）

  const BASE_URL_PRESETS = [
    { label: '中国内地（北京）· 百炼', value: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: '国际（新加坡）· 百炼', value: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
    { label: 'OpenAI 官方（api.openai.com）', value: OPENAI_DEFAULT_URL },
    { label: 'Ollama（本地模型，免费）', value: OLLAMA_DEFAULT_URL },
  ];

  function isLocalUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const h = new URL(rawUrl).hostname.toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local');
    } catch {
      return false;
    }
  }

  function isOllamaUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const u = new URL(rawUrl);
      return isLocalUrl(rawUrl) && (u.port === '11434' || /ollama/i.test(u.hostname));
    } catch {
      return false;
    }
  }

  function isOpenAiUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const h = new URL(rawUrl).hostname.toLowerCase();
      return h === 'api.openai.com' || h.endsWith('.api.openai.com');
    } catch {
      return false;
    }
  }

  function isDashScopeUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const h = new URL(rawUrl).hostname.toLowerCase();
      return h.endsWith('.aliyuncs.com');
    } catch {
      return false;
    }
  }

  function getProvider(rawUrl) {
    if (isLocalUrl(rawUrl)) return 'local';
    if (isOpenAiUrl(rawUrl)) return 'openai';
    if (isDashScopeUrl(rawUrl)) return 'bailian';
    return 'custom';
  }

  function normalizeBaseUrl(rawUrl) {
    let s = String(rawUrl || '')
      .trim()
      .replace(/\/chat\/completions\/?$/i, '')
      .replace(/\/+$/, '');
    if (!s) return '';
    try {
      const u = new URL(s);
      if (isOpenAiUrl(s) && (!u.pathname || u.pathname === '/')) {
        return `${u.origin}/v1`;
      }
    } catch {}
    return s;
  }

  function apiKeyBucket(rawUrl) {
    if (!rawUrl || isLocalUrl(rawUrl)) return '';
    try {
      return new URL(rawUrl).origin.toLowerCase();
    } catch {
      return '';
    }
  }

  function needsApiKey(settings) {
    return !isLocalUrl(settings?.baseUrl);
  }

  function videoSite(host) {
    if (/(^|\.)youtube(-nocookie)?\.com$/i.test(host)) return 'youtube';
    if (/(^|\.)(x|twitter)\.com$/i.test(host)) return 'x';
    return '';
  }

  // 弹窗说明和后台请求使用同一份配置。Ollama 的聊天接口不负责转写音频。
  function speechConfig(baseUrl) {
    const base = normalizeBaseUrl(baseUrl);
    const ollama = isOllamaUrl(base);
    const asr = ollama ? 'http://127.0.0.1:8178/v1' : base;
    const dash = isDashScopeUrl(asr);
    return {
      url: asr + (dash ? '/chat/completions' : '/audio/transcriptions'),
      model: dash ? 'qwen3-asr-flash' : isOpenAiUrl(asr) ? 'gpt-4o-mini-transcribe' : 'whisper-1',
      dash,
      ollama,
    };
  }

  // 共享弹窗、内容脚本与后台允许的服务列表。显式选择，不在连接失败时改投别的服务。
  function speechEngines(settings) {
    const base = normalizeBaseUrl(settings.baseUrl);
    const options = [];
    const target = settings.targetLang || 'zh-CN';
    const language = target.split('-')[0];
    const local = 'ws://127.0.0.1:8178/v1/audio/stream';
    const compatible = speechConfig(base);
    if (base === OPENAI_DEFAULT_URL && target !== 'zh-TW') {
      options.push({ id: 'realtime', label: 'OpenAI 实时同传', model: 'gpt-realtime-translate',
        url: base + '/realtime/translations/calls', language });
    }
    if (/^https:\/\/(?:dashscope(?:-intl)?|[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1)\.maas)\.aliyuncs\.com\/compatible-mode\/v1$/i.test(base)
        && target !== 'zh-TW') {
      const model = 'qwen3.8-livetranslate-flash-realtime';
      options.push({ id: 'realtime', label: '百炼实时同传', model, dash: true, language,
        url: new URL(base).origin + '/api/v1/webrtc/realtime?model=' + model });
    }
    if (!options.length && !compatible.ollama) options.push({ id: 'compat', label: '兼容接口 · 短句', ...compatible });
    if (target === 'zh-CN') {
      const fast = { id: 'fast', label: '本机极速 · 英语 → 简中', url: local + '?mode=fast' };
      if (needsApiKey(settings) && !settings.apiKey) options.unshift(fast);
      else options.push(fast);
    }
    options.push({ id: 'whisper', label: '本机 Whisper + 当前模型', url: local + '?mode=whisper' });
    if (!options.some((o) => o.id === 'compat')) options.push({ id: 'compat', label: '兼容接口 · 短句', ...compatible });
    return options;
  }

  // OpenAI 模型参数特征：区分支持 reasoning_effort 的推理模型与经典对话模型，避免 400 参数冲突
  function openAiModelProfile(model) {
    let bare = String(model || '')
      .trim()
      .toLowerCase()
      .replace(/^[^/]+\//, '');
    if (bare.startsWith('ft:')) {
      bare = bare.slice(3).split(':')[0] || '';
    }
    if (!bare || /^gpt-oss(?:$|[-:])/.test(bare)) {
      return { isOpenAi: false };
    }
    if (/^gpt-5(?:\.\d+)?-chat(?:-|$)/.test(bare)) {
      return { isOpenAi: true, reasoning: 'none_unsupported', supportsTemperature: true };
    }
    if (/^gpt-5(?:\.\d+)?-pro(?:-|$)/.test(bare)) {
      return { isOpenAi: true, reasoning: 'none_unsupported', supportsTemperature: false };
    }
    if (/^gpt-5\.\d+/.test(bare)) {
      return { isOpenAi: true, reasoning: 'supports_none', supportsTemperature: true };
    }
    if (/^gpt-5(?:-|$)/.test(bare)) {
      return { isOpenAi: true, reasoning: 'supports_minimal', supportsTemperature: false };
    }
    if (/^o[34](?:-|$)/.test(bare)) {
      return { isOpenAi: true, reasoning: 'supports_low', supportsTemperature: false };
    }
    if (/^o1(?:-|$)/.test(bare)) {
      const isMiniOrPreview = /^o1-(?:mini|preview)/.test(bare);
      return {
        isOpenAi: true,
        reasoning: isMiniOrPreview ? 'none_unsupported' : 'supports_low',
        supportsTemperature: false,
      };
    }
    if (/^(?:gpt-|chatgpt-)/.test(bare)) {
      return { isOpenAi: true, reasoning: 'none_unsupported', supportsTemperature: true };
    }
    return { isOpenAi: false };
  }

  // 阿里云百炼预设模型（可用性以百炼控制台「模型广场」开通为准，也可填任意自定义模型 ID）
  const MODEL_PRESETS = [
    { value: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash（推荐：快、便宜）' },
    { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro（效果更好，较慢）' },
    { value: 'qwen-mt-flash', label: 'Qwen-MT Flash（专用翻译模型，轻量）' },
    { value: 'qwen-mt-plus', label: 'Qwen-MT Plus（专用翻译模型，旗舰）' },
    { value: 'qwen3.8-flash', label: 'Qwen3.8 Flash' },
    { value: 'qwen3.7-plus', label: 'Qwen3.7 Plus' },
    { value: 'glm-5.2', label: 'GLM-5.2' },
    { value: 'kimi/kimi-k2.6', label: 'Kimi K2.6' },
  ];

  // OpenAI 官方预设模型（也可在设置页点击「拉取模型」或填写任意自定义模型 ID）
  const OPENAI_MODEL_PRESETS = [
    { value: 'gpt-5.4-nano', label: 'GPT-5.4 nano（推荐：快、高性价比）' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 mini（质量更好、均衡）' },
    { value: 'gpt-5.4', label: 'GPT-5.4（旗舰模型）' },
    { value: 'gpt-4.1-mini', label: 'GPT-4.1 mini（经典均衡）' },
    { value: 'gpt-4.1-nano', label: 'GPT-4.1 nano（经典超轻量）' },
    { value: 'gpt-4.1', label: 'GPT-4.1' },
    { value: 'gpt-4o-mini', label: 'GPT-4o mini（经典低价）' },
    { value: 'gpt-4o', label: 'GPT-4o' },
  ];

  // name：写进提示词的语言名；mt：Qwen-MT translation_options 使用的语言名
  const TARGET_LANGS = [
    { value: 'zh-CN', label: '简体中文', name: 'Simplified Chinese (简体中文)', mt: 'Chinese' },
    { value: 'zh-TW', label: '繁體中文', name: 'Traditional Chinese (繁體中文)', mt: 'Traditional Chinese' },
    { value: 'ja', label: '日本語', name: 'Japanese', mt: 'Japanese' },
    { value: 'ko', label: '한국어', name: 'Korean', mt: 'Korean' },
    { value: 'en', label: 'English', name: 'English', mt: 'English' },
  ];

  const THEMES = [
    { value: 'none', label: '与原文一致（无下划线）' },
    { value: 'plain', label: '纯文本（浅灰）' },
    { value: 'dashed', label: '虚线下划线' },
    { value: 'highlight', label: '浅色高亮背景' },
    { value: 'border', label: '左侧竖线（引用块）' },
    { value: 'blur', label: '模糊（悬停显示，适合背单词）' },
  ];

  // 官方参考单价（百炼单位：人民币 元 / 百万 tokens；OpenAI 单位：美元 USD / 百万 tokens）
  // 实际结算以对应服务商控制台账单为准
  const MODEL_PRICES = {
    'deepseek-v4.1-flash': { input: 2, output: 8, cache: 0.04, note: '标准/高峰价（错峰半价）' },
    'deepseek-v4.1-flash-1017': { input: 2, output: 8, cache: 0.04, note: '标准/高峰价（错峰半价）' },
    'deepseek-v4-pro': { input: 12, output: 24, cache: 1 },
    'deepseek-v4-pro-0813': { input: 9, output: 27, cache: 0.9, note: '标准/高峰价（错峰半价）' },
    'deepseek-v3.2': { input: 2, output: 3 },
    'deepseek-v3.1-terminus': { input: 4, output: 12 },
    'qwen-mt-flash': { input: 0.7, output: 1.95 },
    'qwen-mt-plus': { input: 1.8, output: 5.4 },
    'qwen3.8-flash': { input: 0.8, output: 2.7, cache: 0.1 },
    'qwen3.7-plus': { input: 2, output: 8, cache: 0.4 },
    'glm-5.2': { input: 8, output: 28, cache: 2 },
    'glm-5.3': { input: 8, output: 28, cache: 2 },
    'glm-5.1': { input: 6, output: 24, cache: 1.2 },
    'kimi/kimi-k2.6': { input: 6.5, output: 27, cache: 1.1 },
    'kimi/kimi-k3': { input: 20, output: 100, cache: 2 },
    'kimi/kimi-k3.1-pro': { input: 13, output: 68, cache: 1.3 },
    // OpenAI 官方标准档位单价（美元 / 百万 tokens）
    'gpt-5.4-nano': { input: 0.2, output: 1.25, cache: 0.02, currency: 'USD', provider: 'openai' },
    'gpt-5.4-mini': { input: 0.75, output: 4.5, cache: 0.075, currency: 'USD', provider: 'openai' },
    'gpt-5.4': { input: 2.5, output: 15, cache: 0.25, currency: 'USD', provider: 'openai' },
    'gpt-5.2': { input: 1.75, output: 14, cache: 0.175, currency: 'USD', provider: 'openai' },
    'gpt-5.1': { input: 1.25, output: 10, cache: 0.125, currency: 'USD', provider: 'openai' },
    'gpt-5-nano': { input: 0.05, output: 0.4, cache: 0.005, currency: 'USD', provider: 'openai' },
    'gpt-5-mini': { input: 0.25, output: 2, cache: 0.025, currency: 'USD', provider: 'openai' },
    'gpt-5': { input: 1.25, output: 10, cache: 0.125, currency: 'USD', provider: 'openai' },
    'gpt-4.1-nano': { input: 0.1, output: 0.4, cache: 0.025, currency: 'USD', provider: 'openai' },
    'gpt-4.1-mini': { input: 0.4, output: 1.6, cache: 0.1, currency: 'USD', provider: 'openai' },
    'gpt-4.1': { input: 2, output: 8, cache: 0.5, currency: 'USD', provider: 'openai' },
    'gpt-4o-mini': { input: 0.15, output: 0.6, cache: 0.075, currency: 'USD', provider: 'openai' },
    'gpt-4o': { input: 2.5, output: 10, cache: 1.25, currency: 'USD', provider: 'openai' },
    'o4-mini': { input: 1.1, output: 4.4, cache: 0.275, currency: 'USD', provider: 'openai' },
    'o3-mini': { input: 1.1, output: 4.4, cache: 0.55, currency: 'USD', provider: 'openai' },
    o3: { input: 2, output: 8, cache: 0.5, currency: 'USD', provider: 'openai' },
  };

  function getModelPrice(model, settings) {
    if (settings) {
      const ci = parseFloat(settings.customPriceInput);
      const co = parseFloat(settings.customPriceOutput);
      if (Number.isFinite(ci) && ci >= 0 && Number.isFinite(co) && co >= 0) {
        return { input: ci, output: co, cache: ci, custom: true, currency: 'CNY' };
      }
      if (isLocalUrl(settings.baseUrl)) {
        return { input: 0, output: 0, cache: 0, local: true, currency: 'CNY' };
      }
    }
    if (!model) return null;
    const key = model.trim().toLowerCase();
    if (MODEL_PRICES[key]) return MODEL_PRICES[key];
    // 尝试去除厂商前缀（如 openai/、siliconflow/、vanchin/）或日期后缀（如 -0813、-2026-01-01）
    const bare = key.replace(/^[^/]+\//, '');
    if (MODEL_PRICES[bare]) return MODEL_PRICES[bare];
    const noDate = bare.replace(/-(?:\d{4}|\d{4}-\d{2}-\d{2}|\d{8})$/, '');
    if (MODEL_PRICES[noDate]) return MODEL_PRICES[noDate];
    return null;
  }

  function calcCost(model, usage, settings) {
    const price = getModelPrice(model, settings);
    if (!price) return null;
    const prompt = Number(usage?.prompt) || 0;
    const completion = Number(usage?.completion) || 0;
    const cached = Math.min(prompt, Number(usage?.cached) || 0);
    const uncached = Math.max(0, prompt - cached);
    const cacheRate = price.cache != null ? price.cache : price.input;
    const raw = (uncached * price.input + cached * cacheRate + completion * price.output) / 1e6;
    return price.currency === 'USD' ? raw * USD_TO_CNY : raw;
  }

  function formatTokens(n) {
    n = Math.round(Number(n) || 0);
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(1) + 'K';
    return n.toLocaleString('zh-CN');
  }

  function formatCost(cny) {
    if (cny == null || !Number.isFinite(cny)) return '—';
    if (cny === 0) return '¥0.00';
    if (cny < 0.0001) return '<¥0.0001';
    if (cny < 0.01) return '¥' + cny.toFixed(4);
    if (cny < 1) return '¥' + cny.toFixed(3);
    return '¥' + cny.toFixed(2);
  }

  const DEFAULT_SETTINGS = {
    apiKey: '',
    baseUrl: BASE_URL_PRESETS[0].value,
    cloudBaseUrl: BASE_URL_PRESETS[0].value, // 切换本地/云端模型时记住上次使用的云端地址
    bailianBaseUrl: BASE_URL_PRESETS[0].value, // 记住上次使用的百炼地域地址（北京/新加坡）
    openaiBaseUrl: OPENAI_DEFAULT_URL, // 记住上次使用的 OpenAI 地址
    customModel: '', // 记住自定义接口的模型名
    model: 'deepseek-v4.1-flash',
    targetLang: 'zh-CN',
    displayMode: 'bilingual', // bilingual | translation
    theme: 'none',
    disableThinking: true, // 关闭深度思考，翻译速度快很多
    temperature: 0.3,
    batchSize: 12, // 每次请求最多段落数
    batchChars: 2800, // 每次请求最多字符数
    concurrency: 4, // 同时进行的请求数
    extraPrompt: '', // 追加给模型的翻译要求，如术语表
    showFab: true, // 页面右侧悬浮按钮
    showInputTranslate: true, // 在含中文的输入框旁显示「译成英文」
    autoOpenPdf: false, // 打开 PDF 时自动用双语阅读器接管
    autoSites: [], // 自动翻译的域名
    enableCache: true,
    customPriceInput: '', // 可选：覆盖输入单价（元/百万 tokens）
    customPriceOutput: '', // 可选：覆盖输出单价（元/百万 tokens）
  };

  function langInfo(code) {
    return TARGET_LANGS.find((l) => l.value === code) || TARGET_LANGS[0];
  }

  function isContextValid() {
    try {
      return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  // API Key 按接口域名独立保存在 storage.local.apiKeys，兼容旧版单 apiKey 字段自动迁移
  function resolveApiKeyMap(local, stored) {
    if (local?.apiKeys && typeof local.apiKeys === 'object') {
      return { ...local.apiKeys };
    }
    const map = {};
    if (local?.apiKey) {
      const legacyUrl = !isLocalUrl(stored?.baseUrl) ? stored?.baseUrl : stored?.cloudBaseUrl;
      const bucket = apiKeyBucket(legacyUrl || BASE_URL_PRESETS[0].value);
      if (bucket) map[bucket] = local.apiKey;
    }
    return map;
  }

  async function getSettings() {
    if (!isContextValid()) throw new Error('Extension context invalidated');
    const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    // API Key 只保存在本机（storage.local），不随 Chrome 账号同步
    const local = await chrome.storage.local.get({ apiKey: '', apiKeys: null });
    const merged = { ...DEFAULT_SETTINGS, ...stored };
    const apiKeys = resolveApiKeyMap(local, merged);
    const bucket = apiKeyBucket(merged.baseUrl);
    const apiKey = bucket ? apiKeys[bucket] || '' : '';
    return { ...merged, apiKey, apiKeys };
  }

  async function saveSettings(patch) {
    if (!isContextValid()) throw new Error('Extension context invalidated');
    const { apiKey, apiKeys: _ignoredApiKeys, ...rest } = patch;
    const prevSync = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const nextBaseUrl = rest.baseUrl !== undefined ? rest.baseUrl : prevSync.baseUrl;

    if (rest.baseUrl !== undefined) {
      if (isDashScopeUrl(rest.baseUrl) && rest.bailianBaseUrl === undefined) {
        rest.bailianBaseUrl = rest.baseUrl;
      } else if (isOpenAiUrl(rest.baseUrl) && rest.openaiBaseUrl === undefined) {
        rest.openaiBaseUrl = rest.baseUrl;
      }
    }

    if (apiKey !== undefined || rest.baseUrl !== undefined) {
      const local = await chrome.storage.local.get({ apiKey: '', apiKeys: null });
      const map = resolveApiKeyMap(local, prevSync);
      const bucket = apiKeyBucket(nextBaseUrl);
      if (apiKey !== undefined && bucket) {
        const trimmed = String(apiKey).trim();
        if (trimmed) map[bucket] = trimmed;
        else delete map[bucket];
      }
      const activeKey = bucket ? map[bucket] || '' : '';
      // 先写 local 再写 sync，确保 content.js 监听到 baseUrl 变更时能立刻读到对应的新 Key
      await chrome.storage.local.set({ apiKey: activeKey, apiKeys: map });
    }
    if (Object.keys(rest).length) await chrome.storage.sync.set(rest);
  }

  // popup 与 pdf-viewer 共用的快捷模型下拉渲染（支持本地 Ollama / 自定义接口 / OpenAI / 阿里云百炼一键切换）
  function renderQuickModelSelect(sel, settings, detectedLocal) {
    sel.innerHTML = '';
    const provider = getProvider(settings.baseUrl);
    const currentVal = `${provider}::${settings.model}`;

    if (detectedLocal?.running && detectedLocal.models?.length) {
      const grp = document.createElement('optgroup');
      grp.label = detectedLocal.provider === 'ollama' ? '本地 Ollama（已检测，免费）' : '本地模型服务（免费）';
      detectedLocal.models.forEach((m) => {
        const tag = m.loaded ? ' · 运行中' : m.paramSize ? ` · ${m.paramSize}` : '';
        grp.appendChild(new Option(`${m.name}${tag}`, 'local::' + m.name));
      });
      if (provider === 'local' && !detectedLocal.models.some((m) => m.name === settings.model)) {
        grp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
      }
      sel.appendChild(grp);
    } else if (provider === 'local') {
      const grp = document.createElement('optgroup');
      grp.label = '本地模型';
      grp.appendChild(new Option(`${settings.model}（本地）`, currentVal));
      sel.appendChild(grp);
    }

    const customUrl =
      provider === 'custom'
        ? settings.baseUrl
        : getProvider(settings.cloudBaseUrl) === 'custom'
        ? settings.cloudBaseUrl
        : '';
    if (customUrl) {
      let host = customUrl;
      try {
        host = new URL(customUrl).hostname;
      } catch {}
      const grp = document.createElement('optgroup');
      grp.label = `自定义接口（${host}）`;
      const customModel = provider === 'custom' ? settings.model : settings.customModel || settings.model;
      if (customModel) {
        grp.appendChild(new Option(`${customModel}（自定义）`, 'custom::' + customModel));
      }
      sel.appendChild(grp);
    }

    const openaiUrl = isOpenAiUrl(settings.openaiBaseUrl) ? settings.openaiBaseUrl : OPENAI_DEFAULT_URL;
    const bailianUrl = isDashScopeUrl(settings.bailianBaseUrl) ? settings.bailianBaseUrl : BASE_URL_PRESETS[0].value;
    const hasOpenAiKey = !!settings.apiKeys?.[apiKeyBucket(openaiUrl)];
    const hasBailianKey = !!settings.apiKeys?.[apiKeyBucket(bailianUrl)];

    const makeOpenAiGrp = () => {
      const grp = document.createElement('optgroup');
      grp.label = hasOpenAiKey ? 'OpenAI（已配置 Key）' : 'OpenAI（云端）';
      OPENAI_MODEL_PRESETS.forEach((p) => grp.appendChild(new Option(p.label, 'openai::' + p.value)));
      if (provider === 'openai' && !OPENAI_MODEL_PRESETS.some((p) => p.value === settings.model)) {
        grp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
      }
      return grp;
    };

    const makeBailianGrp = () => {
      const grp = document.createElement('optgroup');
      grp.label = hasBailianKey ? '阿里云百炼（已配置 Key）' : '阿里云百炼（云端）';
      MODEL_PRESETS.forEach((p) => grp.appendChild(new Option(p.label, 'bailian::' + p.value)));
      if (provider === 'bailian' && !MODEL_PRESETS.some((p) => p.value === settings.model)) {
        grp.appendChild(new Option(`${settings.model}（自定义）`, currentVal));
      }
      return grp;
    };

    const preferOpenAi =
      provider === 'openai' ||
      (provider === 'local' && isOpenAiUrl(settings.cloudBaseUrl)) ||
      (!hasBailianKey && hasOpenAiKey);

    if (preferOpenAi) {
      sel.appendChild(makeOpenAiGrp());
      sel.appendChild(makeBailianGrp());
    } else {
      sel.appendChild(makeBailianGrp());
      sel.appendChild(makeOpenAiGrp());
    }

    sel.value = currentVal;
  }

  function resolveQuickModelPatch(val, settings, detectedLocal) {
    const idx = val.indexOf('::');
    const kind = idx !== -1 ? val.slice(0, idx) : 'bailian';
    const model = idx !== -1 ? val.slice(idx + 2) : val;
    const patch = { model };
    const curProvider = getProvider(settings.baseUrl);
    if (curProvider === 'custom' && settings.model) {
      patch.customModel = settings.model;
    }
    if (kind === 'local') {
      if (!isLocalUrl(settings.baseUrl)) patch.cloudBaseUrl = settings.baseUrl;
      patch.baseUrl = detectedLocal?.baseUrl || OLLAMA_DEFAULT_URL;
    } else if (kind === 'openai') {
      const url = isOpenAiUrl(settings.openaiBaseUrl)
        ? settings.openaiBaseUrl
        : isOpenAiUrl(settings.cloudBaseUrl)
        ? settings.cloudBaseUrl
        : OPENAI_DEFAULT_URL;
      patch.baseUrl = url;
      patch.cloudBaseUrl = url;
    } else if (kind === 'bailian') {
      const url = isDashScopeUrl(settings.bailianBaseUrl)
        ? settings.bailianBaseUrl
        : isDashScopeUrl(settings.cloudBaseUrl)
        ? settings.cloudBaseUrl
        : BASE_URL_PRESETS[0].value;
      patch.baseUrl = url;
      patch.cloudBaseUrl = url;
    } else if (kind === 'custom') {
      const url =
        curProvider === 'custom'
          ? settings.baseUrl
          : getProvider(settings.cloudBaseUrl) === 'custom'
          ? settings.cloudBaseUrl
          : settings.baseUrl;
      patch.baseUrl = url;
      patch.cloudBaseUrl = url;
    }
    return patch;
  }

  global.BT = {
    OPENAI_DEFAULT_URL,
    OLLAMA_DEFAULT_URL,
    USD_TO_CNY,
    BASE_URL_PRESETS,
    MODEL_PRESETS,
    OPENAI_MODEL_PRESETS,
    MODEL_PRICES,
    TARGET_LANGS,
    THEMES,
    DEFAULT_SETTINGS,
    isContextValid,
    isLocalUrl,
    isOllamaUrl,
    isOpenAiUrl,
    isDashScopeUrl,
    getProvider,
    normalizeBaseUrl,
    apiKeyBucket,
    needsApiKey,
    videoSite,
    speechConfig,
    speechEngines,
    openAiModelProfile,
    langInfo,
    getModelPrice,
    calcCost,
    formatTokens,
    formatCost,
    resolveApiKeyMap,
    getSettings,
    saveSettings,
    renderQuickModelSelect,
    resolveQuickModelPatch,
  };
})(typeof self !== 'undefined' ? self : this);
