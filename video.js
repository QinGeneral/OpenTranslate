/* 独立于整页翻译。每个播放源拥有自己的字幕、翻译队列和清理信号。 */
(() => {
  const site = BT.videoSite(location.hostname);
  if (!site || window.top !== window) return;
  const youtube = site === 'youtube';
  const playerSelector = youtube
    ? '.html5-video-player, #movie_player, ytd-player, ytm-player'
    : '[data-testid="videoPlayer"], [data-testid="videoComponent"], .video-js';
  const domSelector = youtube
    ? '.ytp-caption-window-container .caption-visual-line'
    : '.vjs-text-track-cue, .vjs-text-track-display [data-vtt-cue], [data-testid="videoCaption"], [data-testid="videoCaptions"]';
  const clean = (s) => (s || '').replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 700);
  const playerFor = (v) => v.closest(playerSelector) || v.parentElement;
  const videoId = () => youtube ? new URLSearchParams(location.search).get('v') || location.pathname.split('/')[2] : '';
  const isAd = (player) => youtube && player.matches('.ad-showing, .ad-interrupting');
  BT.videoPlayerSelector = playerSelector;

  function visibleVideo() {
    const root = document.fullscreenElement || document.querySelector('dialog:modal') || document;
    const videos = root.localName === 'video' ? [root] : root.querySelectorAll('video');
    let best = null, score = 0;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const w = Math.min(innerWidth, r.right) - Math.max(0, r.left);
      const h = Math.min(innerHeight, r.bottom) - Math.max(0, r.top);
      if (w < 100 || h < 60 || v.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
      const rank = w * h * (v.paused || v.ended ? 1 : 12) * (v.muted ? 1 : 2);
      if (rank > score) {
        best = v;
        score = rank;
      }
    }
    return best;
  }

  // YouTube 已为当前视频加载过的带时间戳字幕。没有可用响应时仍可读屏幕上的滚动字幕。
  function watchTimedText(session) {
    const id = session.id;
    if (!id || !window.PerformanceObserver) return;
    const seen = new Set();
    let lastUrl = '';
    const observer = new PerformanceObserver((list) => {
      const entry = list.getEntries().reverse().find((e) => {
        if (!e.name.startsWith(location.origin + '/api/timedtext?')) return false;
        const p = new URL(e.name).searchParams;
        return p.get('v') === id && p.get('fmt') === 'json3';
      });
      if (!entry || seen.has(entry.name)) return;
      const url = lastUrl = entry.name;
      seen.add(url);
      session.timeline = null;
      fetch(url, { signal: session.controller.signal, mode: 'same-origin', redirect: 'error' })
        .then((res) => res.ok && res.json())
        .then((data) => {
          if (!data?.events || url !== lastUrl || session.controller.signal.aborted) return;
          const cues = [];
          for (const e of data.events) {
            const text = clean(e.segs?.map((s) => s.utf8).join(''));
            const startTime = e.tStartMs / 1000;
            if (!text || !Number.isFinite(startTime)) continue;
            const prev = cues[cues.length - 1];
            if (prev) prev.endTime = Math.min(prev.endTime, startTime);
            cues.push({ startTime, endTime: startTime + (e.dDurationMs || 4000) / 1000, text });
          }
          if (cues.length) session.timeline = cues;
        })
        .catch(() => {}); // 空响应、直播或播放器格式变动时使用下方 DOM 来源
    });
    observer.observe({ type: 'resource', buffered: true });
    session.controller.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  function restoreTrack(s) {
    if (s.track?.mode === 'hidden') s.track.mode = s.originalMode;
    s.track = null;
  }

  function captionCues(s) {
    const tracks = Array.from(s.video.textTracks).filter((t) => ['subtitles', 'captions'].includes(t.kind));
    const track = tracks.find((t) => t.mode === 'showing') || tracks.find((t) => t.mode === 'hidden') || tracks[0] || null;
    if (track !== s.track) {
      restoreTrack(s);
      if (track) {
        s.track = track;
        s.originalMode = track.mode;
        track.mode = 'hidden'; // 也让禁用的 WebVTT 轨道开始加载
      }
    }
    if (track?.mode === 'showing') {
      s.originalMode = 'showing';
      track.mode = 'hidden';
    }
    if (track?.cues?.length) return track.cues;
    if (youtube) {
      const cc = s.player.querySelector('.ytp-subtitles-button');
      if (!s.clicked && cc?.getAttribute('aria-pressed') === 'false' && !cc.disabled &&
          cc.getAttribute('aria-disabled') !== 'true' && s.video.readyState >= 1) {
        s.clicked = cc;
        cc.click();
      }
      if (cc?.getAttribute('aria-pressed') === 'false') return null;
    }
    return s.timeline;
  }

  function cueText(cue) {
    return clean(cue.getCueAsHTML ? cue.getCueAsHTML().textContent : cue.text);
  }

  // 二分定位进度条，仅读取当前及即将出现的几句。跳播时不遍历整段视频。
  function timedLines(cues, time) {
    let left = 0, right = cues.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (cues[mid].startTime <= time) left = mid + 1;
      else right = mid;
    }
    const current = [], next = [];
    for (let i = Math.max(0, left - 5); i < cues.length && next.length < 8; i++) {
      const cue = cues[i];
      if (cue.startTime > time + 22) break;
      if (cue.endTime <= time) continue;
      const line = cueText(cue);
      if (line) (cue.startTime <= time ? current : next).push(line);
    }
    return { current, next };
  }

  function domLines(player) {
    let nodes = player.querySelectorAll(domSelector);
    if (!nodes.length) nodes = player.querySelectorAll(youtube ? '.ytp-caption-segment' : '.vjs-text-track-display');
    return [...new Set(Array.from(nodes, (n) => clean(n.textContent)).filter(Boolean))].slice(-3);
  }

  function makeOverlay(stop) {
    const host = document.createElement('bt-captions');
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial;display:none;position:fixed;inset:auto;margin:0;border:0;padding:0;background:transparent;pointer-events:none;z-index:2147483646;overflow:hidden;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      .lines{position:absolute;inset:5% 4% var(--bottom);display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:3px;
        font:600 var(--size)/1.32 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
        color:white;text-align:center;text-wrap:balance;text-shadow:0 1px 3px #000;overflow-wrap:anywhere}
      span{box-sizing:border-box;max-width:100%;padding:.13em .46em .19em;border-radius:.24em;
        background:rgba(9,12,18,.85);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
      .source{font-size:.8em;font-weight:500;color:#e2e8f0}
      span:empty{display:none}
      button{position:absolute;top:10px;left:10px;display:flex;gap:7px;align-items:center;pointer-events:auto;
        padding:6px 10px;border:1px solid #fff3;border-radius:18px;color:#fff;background:#0b1224db;
        font:500 12px/1.3 system-ui,"PingFang SC",sans-serif;cursor:pointer}
      button::before{content:"";width:6px;height:6px;border-radius:50%;background:#5eead4}
      button::after{content:"×";font-size:15px;line-height:1}
      button:hover{background:#1e40af}
      button[hidden]{display:none}
    </style><button type="button" hidden></button>
    <div class="lines"><span class="source" dir="auto"></span><span class="target" dir="auto"></span></div>`;
    const source = root.querySelector('.source'), target = root.querySelector('.target');
    const button = root.querySelector('button');
    button.title = '停止视频翻译（Alt+V）';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.isTrusted) stop();
    });
    function place(video) {
      const r = video.getBoundingClientRect();
      const size = Math.max(14, Math.min(42, r.width / 33, r.height / 13));
      const bottom = Math.min(r.height * 0.23, Math.max(56, r.height * 0.115));
      const style = host.style;
      style.setProperty('--size', size + 'px');
      style.setProperty('--bottom', bottom + 'px');
      style.width = r.width + 'px';
      style.height = r.height + 'px';
      style.left = r.left + 'px';
      style.top = r.top + 'px';
    }
    function draw(s, original, translated, label = '', hideCC = !!(original || translated)) {
      s.player.toggleAttribute('data-bt-captions', hideCC);
      if (!original && !translated && !label) {
        host.style.display = 'none';
        return;
      }
      // <video> 自身全屏时它不会渲染子节点，利用浏览器顶层显示字幕。
      const directFullscreen = document.fullscreenElement === s.video;
      const parent = directFullscreen ? document.documentElement :
        document.fullscreenElement || s.video.closest('dialog:modal') || document.documentElement;
      if (host.parentElement !== parent) parent.appendChild(host);
      if (directFullscreen && host.showPopover && !host.matches(':popover-open')) {
        host.popover = 'manual';
        host.showPopover();
      } else if (!directFullscreen && host.popover) host.removeAttribute('popover');
      place(s.video);
      if (button.textContent !== label) {
        button.textContent = label;
        button.hidden = !label;
        button.setAttribute('aria-label', label + '，点击停止视频翻译');
      }
      if (source.textContent !== original) source.textContent = original;
      if (target.textContent !== translated) target.textContent = translated;
      host.style.display = 'block';
    }
    return { draw, place, remove: () => host.remove() };
  }

  BT.createVideoTranslator = ({ getSettings, send, addUsage, notify, toast }) => {
    const overlay = makeOverlay(stop);
    let mode = '', status = '', session = null, timer = null, engine = null;
    const current = (s) => session === s && s.video.isConnected && s.src === (s.video.currentSrc || s.video.srcObject)
      && s.id === videoId() && s.player === playerFor(s.video) && !isAd(s.player);
    function detach() {
      const s = session;
      if (!s) return;
      session = null;
      s.controller.abort();
      restoreTrack(s);
      s.player.removeAttribute('data-bt-captions');
      if (s.clicked?.isConnected && s.clicked.getAttribute('aria-pressed') === 'true' && s.id === videoId()) s.clicked.click();
      overlay.remove();
    }

    function stop(reason = '') {
      clearInterval(timer);
      timer = null;
      detach();
      mode = '';
      engine = null;
      status = reason;
      notify();
      if (reason) toast(reason);
    }

    function attach(video) {
      const controller = new AbortController();
      const { signal } = controller;
      const s = session = {
        video, controller, player: playerFor(video), id: videoId(), src: video.currentSrc || video.srcObject,
        translations: new Map(), pending: new Set(), inFlight: 0, started: performance.now(),
        lastLine: '', lineChanged: 0, lastRequest: 0, track: null, timeline: null,
        seq: 0, lastResult: 0, speechLine: null, processing: new Map(),
      };
      const reposition = () => overlay.place(video);
      window.addEventListener('scroll', reposition, { capture: true, passive: true, signal });
      window.addEventListener('resize', reposition, { signal });
      document.addEventListener('fullscreenchange', tick, { signal });
      window.addEventListener('pagehide', () => stop(), { signal });
      video.addEventListener('seeking', () => {
        overlay.draw(s, '', '');
        if (mode === 'speech') {
          s.audio?.abort();
          s.speechLine = s.queued = null;
          s.processing.clear();
        }
      }, { signal });
      video.addEventListener('seeked', () => {
        if (mode === 'speech' && current(s)) startSpeech(s);
        tick();
      }, { signal });
      if (mode === 'captions' && youtube) watchTimedText(s);
      if (mode === 'speech') {
        document.addEventListener('visibilitychange', tick, { signal });
        video.addEventListener('emptied', () => stop('视频源已变更，语音翻译已停止'), { signal });
        video.addEventListener('playing', () => {
          if (!video.seeking && s.audio?.signal.aborted && current(s)) startSpeech(s);
        }, { signal });
        video.addEventListener('pause', () => { s.idleSince = performance.now(); }, { signal });
        signal.addEventListener('abort', () => s.audio?.abort(), { once: true });
        startSpeech(s);
      }
      return s;
    }

    async function translate(texts) {
      const res = await send({ type: 'translate', texts, context: { video: true } });
      if (!res?.ok) throw new Error(res?.error || '扩展连接已断开，请刷新页面');
      addUsage(res.usage);
      return res.translations;
    }

    async function requestLines(s, texts) {
      texts.forEach((t) => s.pending.add(t));
      s.inFlight++;
      s.lastRequest = performance.now();
      try {
        const lines = await translate(texts);
        if (!current(s)) return;
        texts.forEach((t, i) => s.translations.set(t, clean(lines[i]) || t));
        if (s.translations.size > 600) {
          for (let i = 0; i < 100; i++) s.translations.delete(s.translations.keys().next().value);
        }
      } catch (e) {
        if (current(s)) stop('字幕翻译失败 · ' + e.message);
      } finally {
        texts.forEach((t) => s.pending.delete(t));
        s.inFlight--;
      }
    }

    function drawCaptions(s) {
      const now = performance.now();
      const cues = captionCues(s);
      const { current: lines, next } = cues
        ? timedLines(cues, s.video.currentTime)
        : { current: domLines(s.player), next: [] };
      const original = lines.join(' ');
      if (s.lastLine !== original) {
        s.lastLine = original;
        s.lineChanged = now;
      }
      const settings = getSettings();
      const missing = (t) => !s.translations.has(t) && !s.pending.has(t);
      const needNow = lines.some(missing);
      const stable = cues || now - s.lineChanged >= 180 || now - s.lastRequest > 1100;
      if (stable && s.inFlight < 2 && (needNow || (!s.inFlight && next.some(missing) && now - s.lastRequest > 1800))) {
        const texts = [];
        let chars = 0;
        for (const t of new Set([...lines, ...next])) {
          if (!missing(t)) continue;
          if (texts.length && (texts.length >= settings.batchSize || chars + t.length > settings.batchChars)) break;
          chars += t.length;
          texts.push(t);
        }
        if (texts.length) requestLines(s, texts);
      }
      const translated = lines.map((t) => s.translations.get(t)).filter(Boolean).join(' ');
      const showSource = settings.displayMode === 'bilingual' && original !== translated;
      const label = !original && !s.found && now - s.started < 4000 ? '等待视频字幕' : '';
      overlay.draw(s, showSource ? original : '', translated, label, !!original);
      if (original || cues) {
        s.found = true;
        status = s.inFlight ? '正在翻译视频字幕…' : '字幕翻译已开启';
      } else if (!s.found && now - s.started > 4000) {
        status = '未读到字幕，请开启播放器 CC 或在扩展弹窗选「语音翻译」';
        if (!s.hinted) toast(status);
        s.hinted = true;
      } else status = '等待下一句字幕…';
    }

    function startSpeech(s) {
      s.audio?.abort();
      s.lastTime = null;
      s.idleSince = performance.now();
      const audio = s.audio = new AbortController();
      const valid = () => !audio.signal.aborted && !document.hidden && current(s);
      if (engine.id !== 'compat') {
        s.streamLabel = '连接同传服务…';
        return BT.startVideoStream({
          video: s.video, config: engine, signal: audio.signal, valid, translate, send,
          fail(message) { if (valid()) stop(message); },
          show(text, line, label) {
            if (!valid()) return;
            s.streamLabel = label;
            // 修订已经显示的句子时保留上一对完整字幕，避免译文反复消失。
            if (line || !s.speechLine?.line || s.speechLine.until < performance.now()) {
              s.speechLine = { text: clean(text), line: clean(line), until: performance.now() + 4600 };
            }
            drawSpeech(s);
          },
        });
      }
      async function recognize(wav) {
        if (!valid()) return;
        // 慢接口最多保留两条进行中的请求和一个待处理片段，避免把整部影片积压在内存。
        if (s.processing.size >= 2) {
          s.queued = wav;
          return;
        }
        const seq = ++s.seq;
        s.processing.set(seq, '');
        try {
          const res = await send({ type: 'transcribeVideo', wav, destination: engine.url });
          if (!valid() || seq < s.lastResult) return;
          if (!res?.ok) throw new Error(res?.error || '扩展连接已断开，请刷新页面');
          const text = clean(res.text);
          if (!text) return;
          s.processing.set(seq, text);
          const [line] = await translate([text]);
          if (!valid() || seq < s.lastResult) return;
          s.lastResult = seq;
          s.speechLine = { text, line: clean(line) || text, until: performance.now() + 5800 };
        } catch (e) {
          if (valid()) stop(e.message);
        } finally {
          if (valid()) {
            s.processing.delete(seq);
            if (s.queued) {
              const next = s.queued;
              s.queued = null;
              recognize(next);
            }
          }
        }
      }
      BT.listenToVideo(s.video, audio.signal, recognize, (error) => { if (valid()) stop(error); });
    }

    function drawSpeech(s) {
      const { video, processing } = s;
      const now = performance.now();
      if (video.paused) {
        // 允许句末结果返回，长时间暂停则关闭连接，播放时自动重建。
        if (engine.id !== 'compat' && now - s.idleSince > 3000) s.audio.abort();
        s.lastTime = null;
      } else if (video.seeking || video.readyState < 3 || !video.playbackRate || s.lastTime !== video.currentTime) {
        s.lastTime = video.currentTime;
        s.movedAt = now;
      } else if (now - s.movedAt > 3000) {
        return stop('读取音轨时播放停滞，已停止采集。请检查声音输出或使用字幕翻译');
      }
      // 只预览最早未完成的一句，下一句的识别结果不会抢在当前译文之前出现。
      const first = processing.entries().next().value;
      const preview = first && first[0] > s.lastResult ? first[1] : '';
      const label = s.streamLabel ? (video.paused ? '同传已暂停' : s.streamLabel) :
        s.queued ? '翻译较慢，可暂停等待' : processing.size ? (preview ? '正在翻译' : '语音识别中') :
        video.paused ? '语音翻译已暂停' : '语音翻译中';
      status = label;
      const bilingual = getSettings().displayMode === 'bilingual';
      if (!video.paused && s.speechLine?.until < performance.now()) s.speechLine = null;
      if (s.speechLine) {
        const { text, line } = s.speechLine;
        overlay.draw(s, bilingual && text !== line ? text : '', line, label);
      } else {
        overlay.draw(s, bilingual ? preview : '', '', label);
      }
    }

    function tick() {
      if (!mode) return;
      if (!BT.isContextValid()) return stop();
      const v = visibleVideo();
      if (session && (session.video !== v || !current(session) || (mode === 'speech' && document.hidden))) {
        if (mode === 'speech') return stop('视频已切换或离开视野，语音翻译已停止');
        detach();
      }
      if (!v || isAd(playerFor(v))) {
        status = v ? '等待广告结束…' : '等待可见的视频…';
        return;
      }
      const s = session || attach(v);
      if (!mode || v.seeking) return;
      if (mode === 'captions') drawCaptions(s);
      else drawSpeech(s);
    }

    function toggle(requested, url, engineId = 'compat') {
      const target = requested || (mode ? '' : 'captions');
      if (!target || target === mode) return stop();
      if (mode) stop();
      const settings = getSettings();
      const config = target === 'speech' && settings && BT.speechEngines(settings).find((e) => e.id === engineId);
      if (!settings || (config?.id !== 'fast' && BT.needsApiKey(settings) && !settings.apiKey)) {
        return stop('请先设置翻译模型和 API Key，或选择本地模型');
      }
      if (target === 'speech') {
        const v = visibleVideo();
        if (document.hidden || !v || (!v.currentSrc && !v.srcObject) || isAd(playerFor(v))) return stop('请先播放要翻译的视频');
        if (!config || config.url !== url) return stop('语音服务已更改，请重新打开弹窗');
        engine = config;
      }
      mode = target;
      timer = setInterval(tick, 140);
      tick();
      notify();
    }

    return {
      toggle,
      state: () => ({ mode, status, engine: engine?.id }),
      refresh() {
        if (mode === 'speech') stop('模型设置已更改，请重新开启语音翻译');
        else if (mode) { detach(); tick(); }
      },
    };
  };
})();
