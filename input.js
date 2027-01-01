/* 输入框中译英。只在用户点击时发送当前草稿，独立于整页翻译。 */
(() => {
  const hasChinese = (text) => /\p{Script=Han}/u.test(text);
  const isControl = (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const read = (el) => isControl(el) ? el.value : el.innerText;

  function focusedEditor() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (!el || !el.isConnected || el.matches(':disabled, [readonly], [aria-readonly="true"], [aria-disabled="true"]')) return null;
    if (isControl(el)) {
      if (el.type !== 'text' && el.type !== 'search' && el.type !== 'textarea') return null;
      if (/(?:^|\s)(?:\S*password|one-time-code|username|cc-\S+)(?:\s|$)/i.test(el.autocomplete)) return null;
    } else if (!el.isContentEditable || !el.hasAttribute('contenteditable')) return null;
    const mask = getComputedStyle(el).webkitTextSecurity;
    if (mask && mask !== 'none') return null;
    return el;
  }

  // 走浏览器的文本编辑路径，保留原生撤销记录，也让受控输入框收到 input 事件。
  // 只插入纯文本，绝不将模型输出当作 HTML 或模拟回车。
  function replaceText(el, text) {
    if (isControl(el)) {
      if (el.maxLength >= 0 && text.length > el.maxLength) return false;
      el.setSelectionRange(0, el.value.length);
    } else {
      // 不用纯文本覆盖提及、附件和链接等富文本节点。
      if (el.querySelector('[contenteditable="false"], :not(div, p, span, br)')) return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const previous = read(el);
    return document.execCommand('insertText', false, text) && read(el) !== previous;
  }

  BT.createInputTranslator = ({ send, addUsage, mountTopLayer, toast }) => {
    let listeners, host, button, field, pending, undo;
    let composing = false;
    let frame = 0;
    const resize = new ResizeObserver(schedulePosition);

    function hide() {
      cancelAnimationFrame(frame);
      frame = 0;
      resize.disconnect();
      host?.remove();
    }

    function reset() {
      field = pending = undo = null;
      composing = false;
      hide();
    }

    function schedulePosition() {
      if (host?.isConnected && !frame) frame = requestAnimationFrame(position);
    }

    function position() {
      frame = 0;
      if (!field?.isConnected) return reset();
      const r = field.getBoundingClientRect();
      const visible = r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      host.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) return;
      const gap = 6;
      const w = host.offsetWidth, h = host.offsetHeight;
      const x = Math.max(gap, Math.min(r.right - w, innerWidth - w - gap));
      const y = r.top >= h + gap * 2 ? r.top - h - gap : Math.min(r.bottom + gap, innerHeight - h - gap);
      host.style.left = Math.round(x) + 'px';
      host.style.top = Math.round(y) + 'px';
    }

    function createButton() {
      host = document.createElement('bt-input');
      host.setAttribute('translate', 'no');
      host.setAttribute('popover', 'manual');
      host.style.cssText = 'all:initial;position:fixed;inset:auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;z-index:2147483647;';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `
        <style>
          button{all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:5px;
            padding:0 11px;height:30px;border-radius:15px;cursor:pointer;user-select:none;white-space:nowrap;
            font:600 13px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
            color:white;background:linear-gradient(115deg,#5552d9,#2563eb);box-shadow:0 2px 8px #1e3a8a38,0 0 0 1px #ffffffa6}
          button:hover{filter:brightness(1.1)}
          button:focus-visible{outline:2px solid #2563eb;outline-offset:3px}
          button.undo{background:#334155}
          button:disabled{cursor:progress}
          svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
          button:not(.undo) .back,.undo .lang,button:disabled svg{display:none}
          button:disabled::before{content:"";width:11px;height:11px;border-radius:50%;border:2px solid #ffffff65;
            border-top-color:white;animation:spin .8s linear infinite}
          @keyframes spin{to{transform:rotate(360deg)}}
          @media(prefers-reduced-motion:reduce){button:disabled::before{animation:none}}
        </style>
        <button type="button">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path class="lang" d="M2 5h12M8 2v3m3.5 0C10 11 7 14 3 16m2-8c1 2.5 3 5 6 6.5M12 22l5-12 5 12m-8-4h6"/>
            <path class="back" d="M9 4 3 10l6 6M3 10h11a7 7 0 0 1 7 7v2"/>
          </svg>
          <span aria-live="polite"></span>
        </button>`;
      button = root.querySelector('button');
      button.onmousedown = (event) => event.preventDefault(); // 点击时保持原编辑器焦点
      button.onclick = onClick;
    }

    function refresh() {
      const current = focusedEditor();
      if (current !== field) {
        reset();
        field = current;
      }
      if (!field || composing) return hide();
      const text = read(field);
      if (undo && text !== undo.after) undo = null;
      if (!undo && !hasChinese(text)) return hide();
      if (!host) createButton();
      button.disabled = !!pending;
      button.classList.toggle('undo', !!undo);
      const label = button.querySelector('span');
      const title = pending ? '翻译中…' : undo ? '还原中文' : '译成英文';
      if (label.textContent !== title) label.textContent = title;
      button.title = pending ? '继续编辑可取消回填' : undo ? '还原翻译前的内容' : '使用当前模型将输入框全文译成英文';
      if (!host.isConnected) {
        mountTopLayer(host);
        resize.observe(field);
      }
      schedulePosition();
    }

    async function onClick(event) {
      if (!event.isTrusted || pending || composing || !field) return;
      const el = field;
      if (document.activeElement === host) el.focus({ preventScroll: true });
      if (el !== focusedEditor()) return reset();
      const before = read(el);
      if (undo) {
        if (before === undo.after && !replaceText(el, undo.before)) toast('无法直接还原，请使用浏览器撤销');
        undo = null;
        return refresh();
      }
      if (!hasChinese(before)) return refresh();
      const job = {};
      pending = job;
      refresh();
      const result = await send({ type: 'translateInput', text: before.trim() });
      if (result?.ok) addUsage(result.usage);
      // 输入事件、失焦、关闭功能都会作废请求。再次读取以防网站静默更新了 value。
      if (pending !== job) return;
      pending = null;
      if (el !== focusedEditor() || read(el) !== before) return refresh();
      const translated = result?.translation?.trim();
      if (!result?.ok) {
        const error = result?.error || '扩展已更新，请刷新页面后重试';
        toast('翻译失败：' + error, /API Key|Base URL|401|403|404/.test(error)
          ? { text: '打开设置', fn: () => send({ type: 'openOptions' }) } : null);
      } else if (!translated || translated === before.trim()) {
        toast('未获得英文译文，已保留原文');
      } else {
        const text = el instanceof HTMLInputElement ? translated.replace(/[\r\n]+/g, ' ') : translated;
        const after = before.replace(before.trim(), () => text);
        if (replaceText(el, after)) {
          undo = { before, after: read(el) };
        } else {
          toast('输入框有长度或格式限制，无法直接替换', {
            text: '复制英文',
            async fn() {
              try {
                await navigator.clipboard.writeText(translated);
                toast('已复制英文');
              } catch {
                toast('请手动复制译文：' + translated);
              }
            },
          });
        }
      }
      refresh();
    }

    function edited(event) {
      if (field && event.composedPath()[0] !== field) return;
      pending = undo = null;
      composing = event.type === 'compositionstart' || event.isComposing;
      refresh();
    }

    function setEnabled(enabled) {
      listeners?.abort();
      reset();
      if (!enabled) return;
      listeners = new AbortController();
      const opts = { capture: true, signal: listeners.signal };
      document.addEventListener('focusin', (e) => { if (e.target !== host) refresh(); }, opts);
      document.addEventListener('focusout', (e) => { if (e.relatedTarget !== host && e.target !== host) reset(); }, opts);
      for (const name of ['input', 'compositionstart', 'compositionend']) document.addEventListener(name, edited, opts);
      window.addEventListener('resize', schedulePosition, opts);
      window.addEventListener('scroll', schedulePosition, opts);
      refresh();
    }

    return { setEnabled };
  };
})();
