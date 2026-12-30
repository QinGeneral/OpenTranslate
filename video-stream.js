/* 视频同传：本机走扩展专属端口与 PCM 流，云端通过 WebRTC 仅发送选中的音轨。 */
(() => {
  if (!BT.videoSite(location.hostname) || window.top !== window) return;

  function localStream({ video, config, signal, valid, show, fail, translate }) {
    const port = chrome.runtime.connect({ name: 'video-stream' });
    const direct = config.id === 'fast';
    let ready = false, translating = false, pending = null, previous = '';
    const waiting = [];
    const timeout = setTimeout(() => fail('连接本机语音服务超时，请检查服务是否已启动'), 8000);
    signal.addEventListener('abort', () => {
      clearTimeout(timeout);
      port.disconnect();
      waiting.length = 0;
    }, { once: true });

    // 通用文本模型也在说话过程中开始翻译。推理慢时只保留最新修订，不累积旧版本。
    async function updateModel() {
      if (translating) return;
      translating = true;
      try {
        while (valid() && pending) {
          const { text, seq, final } = pending;
          pending = null;
          const [line] = await translate([text]);
          if (!valid()) break;
          if (!pending || pending.seq === seq || final) show(text, line || text, final ? '同传中' : '继续听取');
        }
      } catch (e) {
        fail(e.message);
      } finally {
        translating = false;
      }
    }

    port.onDisconnect.addListener(() => {
      if (!signal.aborted) fail('本机连接中断，请检查服务后重新开启');
    });
    port.onMessage.addListener((data) => {
      if (!valid()) return;
      if (data.error) return fail(data.error);
      if (data.ready) {
        clearTimeout(timeout);
        ready = true;
        show('', '', '本机同传');
        waiting.splice(0).forEach((msg) => port.postMessage(msg));
        return;
      }
      if (!data.text) return;
      if (direct && data.line) {
        show(data.text, data.line, data.final ? '本机同传' : '实时译文');
        return;
      }
      const key = data.seq + '/' + data.text;
      if (previous === key) return;
      previous = key;
      show(data.text, '', '正在翻译');
      if (!direct) {
        pending = data;
        updateModel();
      }
    });
    port.postMessage({ type: 'start', engine: config.id, destination: config.url });
    BT.listenToVideo(video, signal, (audio) => {
      if (!valid()) return;
      const msg = audio ? { type: 'pcm', audio } : { type: 'flush' };
      if (ready) port.postMessage(msg);
      else if (waiting.length < 30) waiting.push(msg);
      else fail('语音服务启动过慢，请等待服务就绪后重试');
    }, fail, true);
  }

  // OpenAI 以连续增量返回原文和译文，百炼按语音消息分别返回。只保留屏幕能显示的尾部。
  function tail(text) {
    const max = /[\u3040-\u9fff\uac00-\ud7af]/.test(text) ? 70 : 142;
    if (text.length <= max) return text;
    return text.slice(-max).replace(/^[^\s。！？.!?]{0,28}[\s。！？.!?]/, '');
  }

  function transcript(show) {
    let source = '', target = '', last = 0;
    const pairs = new Map();
    const links = new Map();
    let turn = 0, rendered = 0, active;
    const remember = (map, id, value) => {
      map.set(id, value);
      if (map.size > 12) map.delete(map.keys().next().value);
    };
    return (event) => {
      const type = event.type;
      if (type === 'session.input_transcript.delta' || type === 'session.output_transcript.delta') {
        const now = performance.now();
        if (now - last > 4500) source = target = '';
        last = now;
        if (type === 'session.input_transcript.delta') source = tail(source + event.delta);
        else target = tail(target + event.delta);
        show(source, target, '实时同传');
        return;
      }
      if (type === 'conversation.item.created') {
        if (event.item?.role === 'assistant') remember(links, event.item.id, event.previous_item_id);
        return;
      }
      const original = type?.startsWith('conversation.item.input_audio_transcription.');
      if (!original && !type?.startsWith('response.text.')) return;
      const key = original ? event.item_id : links.get(event.item_id) || active || event.item_id;
      if (!pairs.has(key)) remember(pairs, key, { source: '', target: '', seq: ++turn });
      const pair = pairs.get(key);
      if (pair.seq < rendered) return;
      if (original) active = key;
      const part = original ? 'source' : 'target';
      if (type.endsWith('.delta')) pair[part] += event.delta || '';
      else pair[part] = event.transcript || (event.text || '') + (event.stash || '') || pair[part];
      if (pair.source || pair.target) {
        rendered = pair.seq;
        show(tail(pair.source), tail(pair.target), '实时同传');
      }
    };
  }

  async function cloudStream({ video, config, signal, valid, show, fail, send }) {
    const pc = new RTCPeerConnection();
    const { sender } = pc.addTransceiver('audio', { direction: config.dash ? 'sendonly' : 'sendrecv' });
    const render = transcript(show);
    let track, configured = false, ready = false;
    const timeout = setTimeout(() => fail('实时同传连接超时，请检查网络或切换语音引擎'), 15000);
    function release() {
      track?.stop();
      track = null;
    }
    signal.addEventListener('abort', () => {
      clearTimeout(timeout);
      release();
      pc.close();
    }, { once: true });
    async function startAudio() {
      if (!valid() || !ready || track || video.seeking || video.paused || video.readyState < 2) return;
      try {
        track = BT.captureVideoAudio(video);
        await sender.replaceTrack(track);
      } catch {
        fail('无法发送当前视频的声音，请检查是否有可读取的音轨');
      }
    }
    video.addEventListener('playing', startAudio, { signal });
    video.addEventListener('pause', release, { signal });
    function bind(channel) {
      channel.onmessage = ({ data }) => {
        if (!valid()) return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (event.type === 'error' || event.type?.endsWith('.failed')) return fail('实时同传出现错误，请检查模型权限或切换语音引擎');
        if (event.type === 'session.created' && config.dash && !configured) {
          configured = true;
          channel.send(JSON.stringify({
            event_id: 'event_' + crypto.randomUUID(),
            type: 'session.update',
            session: {
              output_modalities: ['text'],
              audio: { input: { turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 400 } } },
              translation: { language: config.language },
            },
          }));
          return;
        }
        if (event.type === (config.dash ? 'session.updated' : 'session.created')) {
          clearTimeout(timeout);
          ready = true;
          show('', '', '实时同传');
          startAudio();
        } else render(event);
      };
      channel.onclose = () => { if (valid()) fail('实时同传已断开，请重新开启'); };
    }
    pc.ondatachannel = ({ channel }) => bind(channel);
    bind(pc.createDataChannel('oai-events'));
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') fail('实时同传连接失败，请检查网络或切换语音引擎');
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (!valid()) return;
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(done, 1000);
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done(); };
      });
    }
    if (!valid()) return;
    const answer = await send({
      type: 'speechOffer', destination: config.url, language: config.language, sdp: pc.localDescription.sdp,
    });
    if (!valid()) return;
    if (!answer?.ok) return fail(answer?.error || '无法建立实时同传连接');
    await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
  }

  BT.startVideoStream = async (options) => {
    try {
      if (options.config.id === 'realtime') await cloudStream(options);
      else localStream(options);
    } catch (err) {
      options.fail('流式语音连接失败 · ' + err.message);
    }
  };
})();
