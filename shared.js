/* 共享配置：background / content / popup / options 都会加载本文件（经典脚本，非 ES Module） */
(function (global) {
  const OLLAMA_DEFAULT_URL = 'http://localhost:11434/v1';

  const BASE_URL_PRESETS = [
    { label: '中国内地（北京）· 百炼', value: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: '国际（新加坡）· 百炼', value: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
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

  function needsApiKey(settings) {
    return !isLocalUrl(settings?.baseUrl);
  }

  // 模型可用性以你账号在百炼控制台「模型广场」中开通的为准，也可在设置中填写任意自定义模型 ID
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

  // 阿里云百炼官方参考单价（单位：人民币 元 / 百万 tokens，高峰/标准价）
  // 实际结算以百炼控制台账单（含错峰折扣、合同折扣或免费额度）为准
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
  };

  function getModelPrice(model, settings) {
    if (settings) {
      const ci = parseFloat(settings.customPriceInput);
      const co = parseFloat(settings.customPriceOutput);
      if (Number.isFinite(ci) && ci >= 0 && Number.isFinite(co) && co >= 0) {
        return { input: ci, output: co, cache: ci, custom: true };
      }
      if (isLocalUrl(settings.baseUrl)) {
        return { input: 0, output: 0, cache: 0, local: true };
      }
    }
    if (!model) return null;
    const key = model.trim().toLowerCase();
    if (MODEL_PRICES[key]) return MODEL_PRICES[key];
    // 尝试去除厂商前缀（如 siliconflow/、vanchin/）或日期后缀（如 -0813、-2026-01-01）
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
    return (uncached * price.input + cached * cacheRate + completion * price.output) / 1e6;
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
    model: 'deepseek-v4.1-flash',
    targetLang: 'zh-CN',
    displayMode: 'bilingual', // bilingual | translation
    theme: 'none',
    disableThinking: true, // 发送 enable_thinking:false，翻译不需要深度思考，速度快很多
    temperature: 0.3,
    batchSize: 12, // 每次请求最多段落数
    batchChars: 2800, // 每次请求最多字符数
    concurrency: 4, // 同时进行的请求数
    extraPrompt: '', // 追加给模型的翻译要求，如术语表
    showFab: true, // 页面右侧悬浮按钮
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

  async function getSettings() {
    if (!isContextValid()) throw new Error('Extension context invalidated');
    const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    // API Key 只保存在本机（storage.local），不随 Chrome 账号同步
    const local = await chrome.storage.local.get({ apiKey: '' });
    return { ...DEFAULT_SETTINGS, ...stored, apiKey: local.apiKey || '' };
  }

  async function saveSettings(patch) {
    if (!isContextValid()) throw new Error('Extension context invalidated');
    const { apiKey, ...rest } = patch;
    if (apiKey !== undefined) await chrome.storage.local.set({ apiKey });
    if (Object.keys(rest).length) await chrome.storage.sync.set(rest);
  }

  global.BT = {
    OLLAMA_DEFAULT_URL,
    BASE_URL_PRESETS,
    MODEL_PRESETS,
    MODEL_PRICES,
    TARGET_LANGS,
    THEMES,
    DEFAULT_SETTINGS,
    isContextValid,
    isLocalUrl,
    isOllamaUrl,
    needsApiKey,
    langInfo,
    getModelPrice,
    calcCost,
    formatTokens,
    formatCost,
    getSettings,
    saveSettings,
  };
})(typeof self !== 'undefined' ? self : this);
