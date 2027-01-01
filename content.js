/* 内容脚本：识别网页段落 → 懒加载（进入视口才翻译）→ 批量请求 → 在原文后插入译文 */
(() => {
  if (window.__btLoaded) return;
  window.__btLoaded = true;

  // ---------------- 常量 ----------------
  const EXCLUDE_TAGS = new Set([
    'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option',
    'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'img',
    'picture', 'head', 'link', 'meta', 'bt-trans', 'bt-fab', 'bt-toast', 'bt-captions', 'bt-input',
  ]);
  const CODE_TAGS = new Set(['code', 'kbd', 'samp', 'var', 'tt']);
  const BLOCK_SEL =
    'div,p,ul,ol,li,dl,dt,dd,table,tr,td,th,h1,h2,h3,h4,h5,h6,section,article,aside,header,footer,nav,main,blockquote,pre,form,figure,figcaption,details,summary,hr';
  const SKIP_ANCESTOR_SEL =
    'pre, bt-trans, bt-fab, bt-toast, bt-captions, bt-input, script, style, textarea, svg, [translate="no"], .notranslate' +
    (BT.videoPlayerSelector ? ', ' + BT.videoPlayerSelector : '');
  const TARGET_PATTERNS = {
    'zh-CN': /[\u3400-\u9fff\uf900-\ufaff]/gu,
    'zh-TW': /[\u3400-\u9fff\uf900-\ufaff]/gu,
    ja: /[\u3040-\u30ff]/gu,
    ko: /[\uac00-\ud7af\u1100-\u11ff]/gu,
    en: /[A-Za-z]/g,
  };

  // 注入到同源 iframe / Shadow DOM 内的译文样式（与 content.css 保持一致）
  const EMBED_CSS = `
bt-trans.bt-wrapper{font:inherit;color:inherit;letter-spacing:normal;word-break:break-word;white-space:normal;text-transform:none;text-decoration:none}
bt-trans.bt-block{display:block!important}
bt-trans.bt-inline{display:inline!important}
bt-trans.bt-inline>bt-inner{margin-left:.4em}
bt-trans.bt-block>bt-inner{display:block;margin-top:.3em}
bt-trans bt-inner{font:inherit;color:inherit}
bt-trans[data-theme='none']>bt-inner.bt-inner{text-decoration:none}
bt-trans[data-theme='dashed']:not(.bt-only)>bt-inner.bt-inner{text-decoration:underline dashed rgba(37,99,235,.65);text-decoration-thickness:1px;text-underline-offset:.3em}
bt-trans[data-theme='plain']:not(.bt-only)>bt-inner.bt-inner{opacity:.72}
bt-trans[data-theme='highlight']:not(.bt-only)>bt-inner.bt-inner{background:rgba(250,204,21,.25);border-radius:2px;padding:0 .15em;-webkit-box-decoration-break:clone;box-decoration-break:clone}
bt-trans.bt-block[data-theme='border']:not(.bt-only)>bt-inner.bt-inner{border-left:3px solid rgba(37,99,235,.6);padding-left:.6em}
bt-trans.bt-inline[data-theme='border']:not(.bt-only)>bt-inner.bt-inner{opacity:.8}
bt-trans[data-theme='blur']:not(.bt-only)>bt-inner.bt-inner{filter:blur(5px);transition:filter .2s}
bt-trans[data-theme='blur']:not(.bt-only):hover>bt-inner.bt-inner{filter:none}
bt-trans.bt-only.bt-block>bt-inner{margin-top:0}
bt-trans.bt-only.bt-inline>bt-inner{margin-left:0}
[data-bt-hidden]{display:none!important}
bt-trans bt-inner.bt-spinner{display:inline-block!important;box-sizing:border-box;width:.9em;height:.9em;margin:.25em 0 0 .3em;border:2px solid rgba(37,99,235,.25);border-top-color:rgba(37,99,235,.9);border-radius:50%;vertical-align:middle;animation:bt-spin .8s linear infinite}
@keyframes bt-spin{to{transform:rotate(360deg)}}
bt-trans bt-inner.bt-error{color:#dc2626!important;font-size:.85em;cursor:pointer}
bt-trans bt-inner.bt-error:hover{text-decoration:underline}
`;

  // ---------------- 状态 ----------------
  let settings = null;
  let active = false;
  let gen = 0; // 每次关闭翻译 +1，用于丢弃过期的请求结果
  let unitSeq = 0;
  const units = new Map(); // id -> unit
  const nodeToUnit = new WeakMap(); // 原文节点 -> unit
  const wrapperToUnit = new WeakMap(); // 译文节点 -> unit
  const hiddenText = new WeakMap(); // 「仅译文」模式下被清空的文本节点 -> 原始文本
  const frameStates = new Map(); // iframe -> { iframe, doc, mo, io, styleEl, onLoad, entered, origHeight, origParentHeight, resized }
  const docToFrame = new WeakMap(); // contentDocument -> frameState
  const shadowStyles = new Set(); // 已注入 ShadowRoot 的 <style> 元素
  let queue = [];
  let inFlight = 0;
  let flushTimer = null;
  let io = null;
  let mo = null;
  const dirty = new Set();
  let dirtyTimer = null;
  let lastToastAt = 0;
  const pageUsage = { requests: 0, prompt: 0, completion: 0, cached: 0, cost: 0, cacheHits: 0, unpricedRequests: 0 };
  const video = BT.createVideoTranslator?.({ getSettings: () => settings, send: safeSend, addUsage, notify: notifyState, toast });

  function addUsage(usage) {
    if (!usage) return;
    for (const key of Object.keys(pageUsage)) pageUsage[key] += usage[key] || 0;
  }

  function ensureValidContext(showPrompt = true) {
    if (BT.isContextValid()) return true;
    if (showPrompt) {
      toast('扩展已更新，请刷新当前页面后使用', { text: '刷新页面', fn: () => location.reload() });
    }
    return false;
  }

  function safeSend(msg) {
    if (!ensureValidContext(false)) return Promise.resolve(null);
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  // ---------------- 文本工具 ----------------
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const countMatch = (s, re) => (s.match(re) || []).length;

  function textOf(node, skipCode) {
    if (node.nodeType === Node.TEXT_NODE) {
      return hiddenText.has(node) ? hiddenText.get(node) : node.nodeValue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.localName;
    if (EXCLUDE_TAGS.has(tag) || node.isContentEditable) return '';
    if (tag === 'br') return ' ';
    if (skipCode && CODE_TAGS.has(tag)) return '';
    let s = '';
    for (let c = node.firstChild; c; c = c.nextSibling) s += textOf(c, skipCode);
    return s;
  }

  function shouldTranslate(text, run) {
    if (text.length < 2) return false;
    const letters = countMatch(text, /\p{L}/gu);
    if (letters < 2) return false;
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return false;
    if (/^\S+@\S+\.\S+$/.test(text)) return false;
    // 已经是目标语言则跳过
    const re = TARGET_PATTERNS[settings.targetLang] || TARGET_PATTERNS['zh-CN'];
    if (countMatch(text, re) / letters > 0.5) return false;
    // 只有代码（<code> 等）的片段跳过
    const noCode = norm(run.map((n) => textOf(n, true)).join(''));
    if (countMatch(noCode, /\p{L}/gu) < 2) return false;
    return true;
  }

  const BLOCK_ALWAYS_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote', 'figcaption']);
  const isShort = (text, parent) =>
    text.length <= 24 && text.split(' ').length <= 3 && !(parent && BLOCK_ALWAYS_TAGS.has(parent.localName));

  // ---------------- DOM 分类 ----------------
  function nextSignificantSibling(node) {
    let n = node.nextSibling;
    while (n && ((n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim()) || n.nodeType === Node.COMMENT_NODE)) {
      n = n.nextSibling;
    }
    return n;
  }

  // 返回：inline（并入当前段落）| block（递归扫描）| iframe（同源 iframe 内部扫描）| boundary（分段但不扫描）| ignore（忽略）
  function classify(node) {
    if (node.nodeType === Node.TEXT_NODE) return 'inline';
    if (node.nodeType !== Node.ELEMENT_NODE) return 'ignore';
    const tag = node.localName;
    if (tag === 'bt-trans') return 'boundary';
    if (tag === 'iframe') return 'iframe';
    if (EXCLUDE_TAGS.has(tag)) return 'ignore';
    if (BT.videoPlayerSelector && node.matches(BT.videoPlayerSelector)) return 'boundary';
    if (tag === 'pre') return 'boundary';
    if (tag === 'br') {
      const nx = nextSignificantSibling(node);
      return nx && nx.nodeType === 1 && nx.localName === 'br' ? 'boundary' : 'inline';
    }
    if (node.isContentEditable) return 'boundary';
    const win = node.ownerDocument?.defaultView || window;
    const cs = win.getComputedStyle(node);
    if (cs.display === 'none') return 'ignore';
    if (cs.display.startsWith('inline') && !node.querySelector(BLOCK_SEL)) return 'inline';
    if (node.getAttribute('translate') === 'no' || node.classList.contains('notranslate')) return 'boundary';
    // 等宽字体 + 保留空白，基本是代码块
    if (cs.whiteSpace.startsWith('pre') && /mono|courier|consolas|menlo/i.test(cs.fontFamily)) return 'boundary';
    return 'block';
  }

  function isInSkippedArea(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.closest(SKIP_ANCESTOR_SEL)) return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function injectStyleInto(root, doc) {
    if (!root) return null;
    if (root.querySelector && root.querySelector('style[data-bt-style]')) return null;
    const style = (doc || document).createElement('style');
    style.setAttribute('data-bt-style', '');
    style.textContent = EMBED_CSS;
    root.appendChild(style);
    return style;
  }

  function syncIframeHeight(st) {
    if (!st || !st.iframe?.isConnected || !st.doc?.documentElement) return;
    const iframe = st.iframe;
    const doc = st.doc;
    const parent = iframe.parentElement;
    // 仅对固定像素高度的文档类 iframe（如 epub.js 的 scrolled-continuous）自动适配双语增高
    const isDocFrame =
      iframe.getAttribute('scrolling') === 'no' ||
      Boolean(parent && parent.classList.contains('epub-view'));
    if (!isDocFrame) return;
    const contentH = Math.max(doc.documentElement.scrollHeight || 0, doc.body?.scrollHeight || 0);
    if (contentH <= 0) return;
    if (!st.resized) {
      st.origHeight = iframe.style.height || '';
      st.origAttrHeight = iframe.getAttribute('height');
      st.origParentHeight = parent?.style?.height || '';
      st.resized = true;
    }
    if (contentH > iframe.clientHeight + 8) {
      iframe.style.height = contentH + 'px';
      if (parent && parent.classList.contains('epub-view') && parent.style.height) {
        parent.style.height = contentH + 'px';
      }
    }
  }

  function scanIframeContent(st) {
    if (!active || !st || !st.iframe.isConnected) return;
    let doc;
    try {
      doc = st.iframe.contentDocument;
    } catch {
      return;
    }
    if (!doc || !doc.body) return;
    if (st.doc !== doc) {
      // iframe 内部文档发生重载，重新绑定样式与监听
      st.mo && st.mo.disconnect();
      st.io && st.io.disconnect();
      st.doc = doc;
      docToFrame.set(doc, st);
      st.styleEl = injectStyleInto(doc.head || doc.documentElement, doc);
      const IOWin = doc.defaultView?.IntersectionObserver || IntersectionObserver;
      st.io = new IOWin(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const u = wrapperToUnit.get(e.target);
            st.io.unobserve(e.target);
            if (u) enqueue(u);
          }
        },
        { rootMargin: '600px 0px 600px 0px' }
      );
      const MOWin = doc.defaultView?.MutationObserver || MutationObserver;
      st.mo = new MOWin(onMutations);
      st.mo.observe(doc.body, { childList: true, subtree: true, characterData: true });
    } else if (!doc.querySelector('style[data-bt-style]')) {
      st.styleEl = injectStyleInto(doc.head || doc.documentElement, doc);
    }
    mutate(() => scan(doc.body));
  }

  function attachIframe(iframe) {
    if (!active || !iframe || iframe.nodeType !== 1) return;
    // 验证是否同源可访问（跨域 iframe 会抛 SecurityError，静默跳过）
    let doc;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }
    let st = frameStates.get(iframe);
    if (!st) {
      st = {
        iframe,
        doc: null,
        mo: null,
        io: null,
        styleEl: null,
        entered: false,
        resized: false,
        origHeight: '',
        origAttrHeight: null,
        origParentHeight: '',
        onLoad: () => {
          if (active && st.entered) scanIframeContent(st);
        },
      };
      frameStates.set(iframe, st);
      iframe.addEventListener('load', st.onLoad);
      if (io) io.observe(iframe);
    }
    if (st.entered && doc?.body) scanIframeContent(st);
  }

  function detachAllIframes() {
    for (const st of frameStates.values()) {
      st.iframe.removeEventListener('load', st.onLoad);
      io && io.unobserve(st.iframe);
      st.mo && st.mo.disconnect();
      st.io && st.io.disconnect();
      if (st.styleEl && st.styleEl.isConnected) st.styleEl.remove();
      if (st.resized && st.iframe.isConnected) {
        st.iframe.style.height = st.origHeight;
        if (st.origAttrHeight != null) st.iframe.setAttribute('height', st.origAttrHeight);
        if (st.iframe.parentElement?.classList.contains('epub-view')) {
          st.iframe.parentElement.style.height = st.origParentHeight;
        }
      }
    }
    frameStates.clear();
    for (const s of shadowStyles) s.isConnected && s.remove();
    shadowStyles.clear();
  }

  // 递归扫描：把连续的行内节点归为一个「段落」（支持同源 iframe 与开放 Shadow DOM）
  function scan(el) {
    let run = [];
    const flush = () => {
      if (run.length) handleRun(run);
      run = [];
    };
    for (let child = el.firstChild; child; child = child.nextSibling) {
      const kind = classify(child);
      if (kind === 'inline') run.push(child);
      else if (kind === 'ignore') continue;
      else if (kind === 'iframe') {
        flush();
        attachIframe(child);
      } else {
        flush();
        if (kind === 'block') {
          if (child.shadowRoot && child.localName !== 'bt-fab' && child.localName !== 'bt-toast') {
            const st = injectStyleInto(child.shadowRoot, child.ownerDocument);
            if (st) shadowStyles.add(st);
            scan(child.shadowRoot);
          }
          scan(child);
        }
      }
    }
    flush();
  }

  function handleRun(rawRun) {
    // 去掉首尾的纯空白文本节点，让译文紧贴在内容后面
    let a = 0;
    let b = rawRun.length - 1;
    const blank = (n) => n.nodeType === 3 && !textOf(n).trim();
    while (a <= b && blank(rawRun[a])) a++;
    while (b >= a && blank(rawRun[b])) b--;
    if (a > b) return;
    const run = rawRun.slice(a, b + 1);

    const text = norm(run.map((n) => textOf(n)).join(''));
    const existing = new Set(run.map((n) => nodeToUnit.get(n)).filter(Boolean));
    if (existing.size === 1) {
      const u = [...existing][0];
      if (u.text === text && u.nodes.length === run.length && u.nodes.every((n, i) => n === run[i])) return;
    }
    existing.forEach(removeUnit);
    if (!shouldTranslate(text, run)) return;
    createUnit(run, text);
  }

  // ---------------- 段落单元 ----------------
  function createUnit(nodes, text) {
    const last = nodes[nodes.length - 1];
    const doc = last.ownerDocument || document;
    const wrapper = doc.createElement('bt-trans');
    const inline = isShort(text, last.parentElement);
    wrapper.className = `bt-wrapper ${inline ? 'bt-inline' : 'bt-block'}`;
    wrapper.setAttribute('translate', 'no');
    wrapper.setAttribute('lang', settings.targetLang);
    last.parentNode.insertBefore(wrapper, last.nextSibling);

    const frameSt = doc !== document ? docToFrame.get(doc) : null;
    const observer = frameSt?.io || io;
    const unit = {
      id: ++unitSeq,
      nodes,
      text,
      wrapper,
      doc,
      observer,
      frameSt,
      status: 'idle',
      translation: '',
      hidden: false,
      removed: false,
    };
    units.set(unit.id, unit);
    nodes.forEach((n) => nodeToUnit.set(n, unit));
    wrapperToUnit.set(wrapper, unit);
    wrapper.addEventListener('click', onWrapperClick, true);
    if (observer) observer.observe(wrapper);
    else enqueue(unit);
    return unit;
  }

  function removeUnit(u) {
    if (!u || u.removed) return;
    u.removed = true;
    u.observer && u.observer.unobserve(u.wrapper);
    showOriginal(u);
    u.wrapper.remove();
    u.nodes.forEach((n) => nodeToUnit.get(n) === u && nodeToUnit.delete(n));
    units.delete(u.id);
  }

  function onWrapperClick(e) {
    const u = wrapperToUnit.get(e.currentTarget);
    if (u && u.status === 'error') {
      e.preventDefault();
      e.stopPropagation();
      enqueue(u);
    }
  }

  function renderUnit(u) {
    const w = u.wrapper;
    const doc = u.doc || w.ownerDocument || document;
    w.classList.toggle('bt-only', settings.displayMode === 'translation');
    w.dataset.theme = settings.theme;
    w.dataset.status = u.status;
    if (u.status === 'loading') {
      w.innerHTML = '<bt-inner class="bt-spinner"></bt-inner>';
    } else if (u.status === 'done') {
      const inner = doc.createElement('bt-inner');
      inner.className = 'bt-inner';
      inner.textContent = u.translation;
      w.replaceChildren(inner);
    } else if (u.status === 'error') {
      const inner = doc.createElement('bt-inner');
      inner.className = 'bt-error';
      inner.title = u.error || '';
      inner.textContent = '⚠ 翻译失败，点击重试';
      w.replaceChildren(inner);
    } else {
      w.replaceChildren();
    }
    if (settings.displayMode === 'translation' && u.status === 'done') hideOriginal(u);
    else showOriginal(u);
  }

  // 「仅译文」模式：清空原文文本节点（不改变 DOM 结构，避免与 React/Vue 等框架冲突）
  function hideOriginal(u) {
    if (u.hidden) return;
    u.hidden = true;
    u.nodes.forEach((n) => {
      if (n.nodeType === 3) {
        hiddenText.set(n, n.nodeValue);
        n.nodeValue = '';
      } else if (n.nodeType === 1) {
        n.setAttribute('data-bt-hidden', '');
      }
    });
  }

  function showOriginal(u) {
    if (!u.hidden) return;
    u.hidden = false;
    u.nodes.forEach((n) => {
      if (n.nodeType === 3) {
        if (hiddenText.has(n)) {
          n.nodeValue = hiddenText.get(n);
          hiddenText.delete(n);
        }
      } else if (n.nodeType === 1) {
        n.removeAttribute('data-bt-hidden');
      }
    });
  }

  // 自身的 DOM 改动不应触发 MutationObserver 的重新扫描
  function mutate(fn) {
    const flushMos = () => {
      if (mo) {
        const recs = mo.takeRecords();
        if (recs.length) onMutations(recs);
      }
      for (const st of frameStates.values()) {
        if (st.mo) {
          const recs = st.mo.takeRecords();
          if (recs.length) onMutations(recs);
        }
      }
    };
    flushMos();
    try {
      return fn();
    } finally {
      if (mo) mo.takeRecords();
      for (const st of frameStates.values()) st.mo && st.mo.takeRecords();
    }
  }

  // ---------------- 请求队列 ----------------
  function enqueue(u) {
    if (u.removed || u.status === 'queued' || u.status === 'loading' || u.status === 'done') return;
    u.status = 'queued';
    queue.push(u);
    if (!flushTimer) flushTimer = setTimeout(flushQueue, 50);
  }

  function flushQueue() {
    flushTimer = null;
    if (!active) return;
    const maxBatch = Math.max(1, Number(settings.batchSize) || 12);
    const maxChars = Math.max(200, Number(settings.batchChars) || 2800);
    const maxFlight = Math.max(1, Number(settings.concurrency) || 4);
    while (inFlight < maxFlight && queue.length) {
      const groups = new Map(); // 原文 -> [unit]（同一页面重复的文本只翻译一次）
      let chars = 0;
      while (queue.length && groups.size < maxBatch) {
        const u = queue[0];
        if (u.removed || u.status !== 'queued') {
          queue.shift();
          continue;
        }
        if (groups.size && !groups.has(u.text) && chars + u.text.length > maxChars) break;
        queue.shift();
        if (!groups.has(u.text)) {
          groups.set(u.text, []);
          chars += u.text.length;
        }
        groups.get(u.text).push(u);
      }
      if (!groups.size) break;
      sendBatch(groups);
    }
  }

  async function sendBatch(groups) {
    const myGen = gen;
    inFlight++;
    updateFab();
    const texts = [...groups.keys()];
    mutate(() =>
      groups.forEach((list) =>
        list.forEach((u) => {
          u.status = 'loading';
          renderUnit(u);
        })
      )
    );
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'translate', texts, context: { title: document.title } });
    } catch (e) {
      res = { ok: false, error: /context invalidated/i.test(e.message) ? '扩展已更新，请刷新页面后重试' : e.message };
    }
    inFlight--;
    if (myGen !== gen) {
      updateFab();
      return;
    }
    const touchedFrames = new Set();
    mutate(() => {
      texts.forEach((t, i) => {
        groups.get(t).forEach((u) => {
          if (u.removed) return;
          if (res && res.ok) {
            const tr = (res.translations[i] || '').trim();
            if (!tr || norm(tr) === t) {
              u.status = 'same'; // 译文与原文相同，不显示
            } else {
              u.status = 'done';
              u.translation = tr;
            }
          } else {
            u.status = 'error';
            u.error = res?.error || '未知错误';
          }
          renderUnit(u);
          if (u.frameSt) touchedFrames.add(u.frameSt);
        });
      });
    });
    touchedFrames.forEach(syncIframeHeight);
    if (res?.ok) addUsage(res.usage);
    if (!res || !res.ok) {
      const err = res?.error || '未知错误';
      const invalidated = /context invalidated|扩展已更新/i.test(err);
      const needSetup = /API Key|Base URL|401|403|404/.test(err);
      toast(
        invalidated ? '扩展已更新，请刷新当前页面后使用' : '翻译失败：' + err,
        invalidated
          ? { text: '刷新页面', fn: () => location.reload() }
          : needSetup
            ? { text: '打开设置', fn: () => safeSend({ type: 'openOptions' }) }
            : null
      );
    }
    updateFab();
    flushQueue();
  }

  // ---------------- 动态内容 ----------------
  function markDirty(el) {
    if (!el || el.nodeType !== 1) return;
    dirty.add(el);
    if (!dirtyTimer) dirtyTimer = setTimeout(processDirty, 400);
  }

  function onMutations(records) {
    for (const r of records) {
      if (r.type === 'characterData') {
        const n = r.target;
        if (hiddenText.has(n) && n.nodeValue !== '') hiddenText.delete(n); // 页面自己改写了被隐藏的文本
        markDirty(n.parentElement);
      } else if (r.type === 'childList') {
        const t = r.target;
        if (t.nodeType === 1 && t.closest('bt-trans')) continue;
        const ours = [...r.addedNodes, ...r.removedNodes].every(
          (n) => n.nodeType === 1 && n.matches('bt-trans, bt-fab, bt-toast, bt-input')
        );
        if (!ours) markDirty(t);
      }
    }
  }

  function processDirty() {
    dirtyTimer = null;
    if (!active) return dirty.clear();
    // 清理已经从页面上消失的段落
    for (const u of [...units.values()]) {
      if (!u.wrapper.isConnected || !u.nodes.some((n) => n.isConnected)) mutate(() => removeUnit(u));
    }
    const roots = new Set();
    for (let el of dirty) {
      if (!el.isConnected || isInSkippedArea(el)) continue;
      const body = el.ownerDocument?.body;
      while (el && el !== body && el.parentElement && classify(el) === 'inline') el = el.parentElement;
      if (el) roots.add(el);
    }
    dirty.clear();
    const list = [...roots].filter((el) => ![...roots].some((o) => o !== el && o.contains(el)));
    mutate(() => list.forEach(scan));
  }

  // 检测当前标签页是否为浏览器直接打开的 PDF 文件
  const isPdfDoc =
    document.contentType === 'application/pdf' ||
    Boolean(document.querySelector('body > embed[type="application/pdf"]'));
  const inputTranslator = isPdfDoc ? null : BT.createInputTranslator({
    send: safeSend, addUsage, mountTopLayer,
    toast: (message, action) => toast(message, action, true),
  });
  let pdfOpening = false;

  async function openCurrentPdfInViewer() {
    if (pdfOpening) return;
    if (!ensureValidContext(true)) return;
    pdfOpening = true;
    updateFab();
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length < 5) throw new Error('empty pdf');
      const name = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || 'document.pdf');
      const port = chrome.runtime.connect({ name: 'pdf-upload' });
      port.postMessage({ type: 'meta', url: location.href, name: name.endsWith('.pdf') ? name : name + '.pdf', replaceTab: true });
      const CHUNK = 512 * 1024;
      for (let off = 0; off < bytes.length; off += CHUNK) {
        const slice = bytes.subarray(off, Math.min(off + CHUNK, bytes.length));
        let bin = '';
        for (let i = 0; i < slice.length; i += 8192) {
          bin += String.fromCharCode(...slice.subarray(i, Math.min(i + 8192, slice.length)));
        }
        port.postMessage({ type: 'chunk', b64: btoa(bin) });
      }
      port.postMessage({ type: 'done' });
    } catch {
      // 回退：直接跳转到阅读器由阅读器拉取
      await safeSend({ type: 'openPdfTab', url: location.href, replaceTab: true });
    } finally {
      pdfOpening = false;
      updateFab();
    }
  }

  // ---------------- 开关 ----------------
  async function start() {
    if (isPdfDoc) return openCurrentPdfInViewer();
    if (active) return;
    if (!ensureValidContext(true)) return;
    try {
      settings = await BT.getSettings();
    } catch {
      ensureValidContext(true);
      return;
    }
    if (BT.needsApiKey(settings) && !settings.apiKey) {
      toast(
        BT.isOpenAiUrl(settings.baseUrl)
          ? '请先在设置中填写 OpenAI API Key（或切换本地 Ollama）'
          : '请先在设置中填写 API Key（或切换本地 Ollama）',
        { text: '打开设置', fn: () => safeSend({ type: 'openOptions' }) }
      );
      return;
    }
    active = true;
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const st = frameStates.get(e.target);
          if (st) {
            st.entered = true;
            io.unobserve(e.target);
            scanIframeContent(st);
            continue;
          }
          const u = wrapperToUnit.get(e.target);
          io.unobserve(e.target);
          if (u) enqueue(u);
        }
      },
      { rootMargin: '600px 0px 600px 0px' }
    );
    mutate(() => scan(document.body));
    mo = new MutationObserver(onMutations);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    notifyState();
  }

  function stop() {
    if (!active) return;
    active = false;
    gen++;
    mo && mo.disconnect();
    mo = null;
    for (const u of [...units.values()]) removeUnit(u);
    detachAllIframes();
    io && io.disconnect();
    io = null;
    queue = [];
    inFlight = 0;
    dirty.clear();
    notifyState();
  }

  async function restart() {
    stop();
    await start();
  }

  const toggle = () => (active ? stop() : start());

  async function toggleMode() {
    if (!ensureValidContext(true)) return;
    try {
      const s = settings || (await BT.getSettings());
      await BT.saveSettings({ displayMode: s.displayMode === 'translation' ? 'bilingual' : 'translation' });
      if (!active && !video?.state().mode) start();
    } catch {
      ensureValidContext(true);
    }
  }

  function rerenderAll() {
    mutate(() => units.forEach((u) => u.status !== 'idle' && renderUnit(u)));
    frameStates.forEach(syncIframeHeight);
  }

  function getState() {
    const stats = { total: units.size, done: 0, error: 0, loading: 0 };
    units.forEach((u) => {
      if (u.status === 'done' || u.status === 'same') stats.done++;
      else if (u.status === 'error') stats.error++;
      else if (u.status === 'loading' || u.status === 'queued') stats.loading++;
    });
    return { active, isPdf: isPdfDoc, host: location.hostname, stats, usage: { ...pageUsage }, video: video?.state() };
  }

  function notifyState() {
    updateFab();
    safeSend({ type: 'state', active: active || !!video?.state().mode });
  }

  // ---------------- 悬浮按钮 & 提示 ----------------
  let fabHost = null;
  let fabBtn = null;
  let fabModeBtn = null;
  let fabDismissed = false;
  let topLayerObserver = null;

  function activeModalDialog() {
    const dialogs = document.querySelectorAll('dialog[open]');
    for (let i = dialogs.length - 1; i >= 0; i--) {
      try {
        if (dialogs[i].matches(':modal')) return dialogs[i];
      } catch {}
    }
    return null;
  }

  function mountTopLayer(el) {
    if (!el) return;
    // HTML 规范：dialog.showModal() 会让 dialog 外部所有节点变为 inert（无法点击）；
    // 因此有 :modal dialog 时把悬浮按钮/提示挂载进该 dialog 内部再 showPopover()，关闭后再迁回 html 根节点
    const target = activeModalDialog() || document.documentElement;
    if (el.parentNode !== target) target.appendChild(el);
    if (typeof el.showPopover !== 'function') return;
    try {
      if (el.matches(':popover-open')) el.hidePopover();
      el.showPopover();
    } catch {}
  }

  function watchModalDialogs() {
    if (topLayerObserver || !document.documentElement) return;
    topLayerObserver = new MutationObserver((records) => {
      if (!fabHost) return;
      for (const r of records) {
        if (r.type === 'attributes' && r.target.localName === 'dialog') {
          mountTopLayer(fabHost);
          break;
        }
        if (r.type === 'childList') {
          for (const n of [...r.addedNodes, ...r.removedNodes]) {
            if (n.nodeType === 1 && (n.localName === 'dialog' || n.querySelector?.('dialog'))) {
              mountTopLayer(fabHost);
              return;
            }
          }
        }
      }
    });
    topLayerObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    });
  }

  function updateFab() {
    if (!settings || !settings.showFab || fabDismissed || window.top !== window) {
      fabHost && fabHost.remove();
      fabHost = null;
      fabBtn = null;
      fabModeBtn = null;
      return;
    }
    if (!fabHost) {
      fabHost = document.createElement('bt-fab');
      fabHost.setAttribute('translate', 'no');
      if (typeof fabHost.showPopover === 'function') fabHost.setAttribute('popover', 'manual');
      fabHost.style.cssText =
        'all:initial;position:fixed;inset:auto 0 auto auto;right:0;top:58%;margin:0;padding:0;border:none;background:transparent;overflow:visible;z-index:2147483646;pointer-events:auto;';
      const root = fabHost.attachShadow({ mode: 'open' });
      root.innerHTML = `
        <style>
          .wrap{all:initial;position:relative;display:flex;flex-direction:column;align-items:flex-end;gap:6px;
            font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
          .main{all:initial;position:relative;box-sizing:border-box;display:flex;align-items:center;justify-content:center;
            width:44px;height:44px;padding-left:4px;border-radius:22px 0 0 22px;cursor:pointer;user-select:none;
            background:linear-gradient(135deg,#6366f1,#2563eb);color:#fff;
            font:600 16px/1 system-ui,-apple-system,"PingFang SC",sans-serif;
            box-shadow:-2px 4px 14px rgba(37,99,235,.38);opacity:.92;transition:width .18s ease,opacity .18s ease,background .2s ease}
          .main:hover{width:50px;opacity:1}
          .main.on{background:linear-gradient(135deg,#10b981,#059669);box-shadow:-2px 4px 14px rgba(5,150,105,.38)}
          .main.loading .label{opacity:0}
          .spin{display:none;position:absolute;width:18px;height:18px;border:2.5px solid rgba(255,255,255,.35);
            border-top-color:#fff;border-radius:50%;animation:bt-fab-spin .75s linear infinite}
          .main.loading .spin{display:block}
          @keyframes bt-fab-spin{to{transform:rotate(360deg)}}
          .menu{display:flex;flex-direction:column;align-items:flex-end;gap:6px;margin-right:6px;
            opacity:0;transform:translateX(8px);pointer-events:none;transition:opacity .16s ease,transform .16s ease}
          .wrap:hover .menu,.wrap:focus-within .menu{opacity:1;transform:none;pointer-events:auto}
          .sub{all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;
            height:30px;padding:0 10px;border-radius:15px;cursor:pointer;user-select:none;white-space:nowrap;
            background:rgba(17,24,39,.88);color:#f9fafb;font:500 12px/1 system-ui,-apple-system,"PingFang SC",sans-serif;
            box-shadow:0 2px 10px rgba(0,0,0,.22);transition:background .15s,transform .15s}
          .sub:hover{background:#2563eb;transform:translateX(-2px)}
          .sub.close{width:26px;height:26px;padding:0;border-radius:50%;font-size:14px;background:rgba(17,24,39,.72)}
          .sub.close:hover{background:#dc2626}
        </style>
        <div class="wrap">
          <div class="menu">
            <button class="sub close" id="close" title="本页临时隐藏悬浮按钮">×</button>
            ${video ? '<button class="sub" id="video" title="开启字幕翻译或停止视频翻译（Alt+V）"></button>' : ''}
            <button class="sub" id="mode" title="切换双语对照 / 仅译文（Alt+S）">双语</button>
            <button class="sub" id="opt" title="打开 OpenTranslate 设置">设置</button>
          </div>
          <button class="main" id="main" title="点击翻译此页面（Alt+A），上下拖动可调位置">
            <span class="label">译</span>
            <span class="spin"></span>
          </button>
        </div>`;

      fabBtn = root.getElementById('main');
      fabModeBtn = root.getElementById('mode');
      const labelEl = fabBtn.querySelector('.label');
      fabBtn._label = labelEl;

      let startY = 0;
      let startTop = 0;
      let moved = false;
      let dragging = false;

      fabBtn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        dragging = true;
        startY = e.clientY;
        startTop = fabHost.getBoundingClientRect().top;
        moved = false;
        fabBtn.setPointerCapture(e.pointerId);
      });
      fabBtn.addEventListener('pointermove', (e) => {
        if (!dragging || !fabBtn.hasPointerCapture(e.pointerId)) return;
        const dy = e.clientY - startY;
        if (Math.abs(dy) > 5) moved = true;
        if (moved) {
          const top = Math.min(window.innerHeight - 60, Math.max(12, startTop + dy));
          fabHost.style.top = (top / window.innerHeight) * 100 + '%';
        }
      });
      fabBtn.addEventListener('pointerup', (e) => {
        if (!dragging) return;
        dragging = false;
        if (fabBtn.hasPointerCapture(e.pointerId)) fabBtn.releasePointerCapture(e.pointerId);
        if (moved) {
          if (BT.isContextValid()) {
            try {
              chrome.storage.local.set({ fabTop: fabHost.style.top }).catch(() => {});
            } catch {}
          }
        } else toggle();
      });
      fabBtn.addEventListener('pointercancel', () => {
        dragging = false;
      });

      root.getElementById('video')?.addEventListener('click', (e) => {
        if (e.isTrusted && ensureValidContext(true)) video.toggle();
      });
      fabModeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleMode();
      });
      root.getElementById('opt').addEventListener('click', (e) => {
        e.stopPropagation();
        if (ensureValidContext(true)) safeSend({ type: 'openOptions' });
      });
      root.getElementById('close').addEventListener('click', (e) => {
        e.stopPropagation();
        fabDismissed = true;
        updateFab();
      });

      if (BT.isContextValid()) {
        try {
          chrome.storage.local
            .get({ fabTop: '' })
            .then(({ fabTop }) => {
              if (!fabTop || !fabHost) return;
              const pct = parseFloat(fabTop);
              if (Number.isFinite(pct)) fabHost.style.top = Math.min(88, Math.max(5, pct)) + '%';
            })
            .catch(() => {});
        } catch {}
      }
      // 清除扩展重载前遗留在页面上的旧悬浮按钮
      document.querySelectorAll('bt-fab').forEach((el) => el.remove());
      mountTopLayer(fabHost);
      watchModalDialogs();
    }
    const loading = (active && inFlight > 0) || pdfOpening;
    fabBtn.classList.toggle('on', active);
    fabBtn.classList.toggle('loading', loading);
    fabBtn._label.textContent = active ? '原' : '译';
    fabBtn.title = pdfOpening
      ? '正在进入 PDF 双语翻译…'
      : isPdfDoc
        ? '点击直接翻译当前 PDF（保留原版排版，Alt+A）'
        : loading
          ? '正在翻译…（点击可停止并恢复原文）'
          : active
            ? '显示原文（Alt+A）· 上下拖动可调位置'
            : '点击翻译此页面（Alt+A）· 上下拖动可调位置';
    if (fabModeBtn) {
      fabModeBtn.textContent = settings.displayMode === 'translation' ? '仅译文' : '双语';
    }
    if (video) fabHost.shadowRoot.getElementById('video').textContent = video.state().mode ? '停止视频翻译' : '视频字幕';
  }

  function toast(message, action, immediate = false) {
    const now = Date.now();
    if (!immediate && now - lastToastAt < 4000) return;
    lastToastAt = now;
    const host = document.createElement('bt-toast');
    if (typeof host.showPopover === 'function') host.setAttribute('popover', 'manual');
    host.style.cssText =
      'all:initial;position:fixed;inset:auto 20px 20px auto;right:20px;bottom:20px;margin:0;padding:0;border:none;background:transparent;overflow:visible;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        div{all:initial;display:flex;gap:12px;align-items:center;max-width:min(420px,100vw - 72px);padding:12px 16px;border-radius:10px;
          background:#1f2937;color:#f9fafb;font:14px/1.5 system-ui,-apple-system,"PingFang SC",sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)}
        span{all:initial;color:inherit;font:inherit;overflow-wrap:anywhere;max-height:45vh;overflow:auto;user-select:text}
        button{all:initial;cursor:pointer;color:#93c5fd;font:600 14px system-ui,sans-serif;white-space:nowrap}
      </style><div><span></span></div>`;
    root.querySelector('span').textContent = message;
    if (action) {
      const btn = document.createElement('button');
      btn.textContent = action.text;
      btn.onclick = () => {
        action.fn();
        host.remove();
      };
      root.querySelector('div').appendChild(btn);
    }
    mountTopLayer(host);
    setTimeout(() => host.remove(), 6000);
  }

  // ---------------- 消息 & 设置变化 ----------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      switch (msg.type) {
        case 'ping':
          return { ok: true };
        case 'toggle':
          await toggle();
          break;
        case 'start':
          await start();
          break;
        case 'stop':
          stop();
          break;
        case 'toggleMode':
          await toggleMode();
          break;
        case 'toggleVideo':
          if (video) {
            settings = await BT.getSettings();
            video.toggle(msg.mode, msg.destination, msg.engine);
          }
          break;
      }
      return { ok: true, ...getState() };
    })().then(sendResponse);
    return true;
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (!BT.isContextValid()) return;
    try {
      if (area === 'local' && (changes.apiKey || changes.apiKeys)) {
        settings = await BT.getSettings();
        video?.refresh();
        return;
      }
      if (area !== 'sync') return;
      const prev = settings;
      settings = await BT.getSettings();
      if (!prev) return;
      if (changes.showInputTranslate) inputTranslator?.setEnabled(settings.showInputTranslate);
      if (changes.showFab) {
        fabDismissed = false;
        updateFab();
      }
      if (changes.displayMode) updateFab();
      if (changes.model || changes.baseUrl || changes.targetLang || changes.extraPrompt) video?.refresh();
      if (!active) return;
      if (changes.model || changes.baseUrl || changes.targetLang || changes.extraPrompt) return restart();
      if (changes.displayMode || changes.theme) rerenderAll();
    } catch {}
  });

  // ---------------- 初始化 ----------------
  (async () => {
    if (!BT.isContextValid()) return;
    try {
      settings = await BT.getSettings();
      updateFab();
      if (isPdfDoc) {
        if (settings.autoOpenPdf) openCurrentPdfInViewer();
        return;
      }
      inputTranslator.setEnabled(settings.showInputTranslate);
      const host = location.hostname;
      if (host && settings.autoSites.some((s) => host === s || host.endsWith('.' + s))) start();
    } catch {}
  })();
})();
