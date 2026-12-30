/* 只读取当前 <video> 的音轨。无麦克风、标签页录音或持久化音频权限。 */
(() => {
  if (!BT.videoSite(location.hostname) || window.top !== window) return;
  const RATE = 16000;
  const PACKET = RATE / 10;

  function base64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  function wavBase64(samples) {
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const tag = (offset, text) => bytes.set(new TextEncoder().encode(text), offset);
    tag(0, 'RIFF');
    view.setUint32(4, bytes.length - 8, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, RATE, true);
    view.setUint32(28, RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, bytes.length - 44, true);
    samples.forEach((s, i) => view.setInt16(44 + 2 * i, s, true));
    return base64(bytes);
  }

  // 流式路径每 100 ms 发送单声道 PCM。仅兼容接口仍需带 WAV 头的独立短句。
  function segmenter(emit, streaming) {
    const pcm = new Int16Array(streaming ? PACKET : RATE * 1.8);
    let size = 0, lastVoice = 0, phase = 0, sum = 0, count = 0;
    function sendPacket() {
      if (streaming && size) emit(base64(new Uint8Array(pcm.buffer, 0, size * 2)));
      if (!streaming && lastVoice && size >= RATE * 0.25) emit(wavBase64(pcm.subarray(0, size)));
      size = lastVoice = 0;
    }
    function flush() {
      sendPacket();
      if (streaming) emit(null);
      phase = sum = count = 0;
    }
    function add(frame) {
      const channels = [];
      for (let i = 0; i < frame.numberOfChannels; i++) {
        const plane = new Float32Array(frame.numberOfFrames);
        frame.copyTo(plane, { planeIndex: i, format: 'f32-planar' });
        channels.push(plane);
      }
      for (let i = 0; i < frame.numberOfFrames; i++) {
        for (const channel of channels) sum += channel[i];
        count += channels.length;
        phase += RATE;
        if (phase < frame.sampleRate) continue;
        const sample = Math.min(1, Math.max(-1, sum / count));
        sum = count = 0;
        while (phase >= frame.sampleRate) {
          phase -= frame.sampleRate;
          pcm[size++] = sample * 32767;
          if (Math.abs(sample) > 0.012) lastVoice = size;
          if (size === pcm.length || (!streaming && size >= RATE * 0.7 && size - lastVoice > RATE * 0.25)) sendPacket();
        }
      }
    }
    return { add, flush };
  }

  BT.captureVideoAudio = (video) => {
    if (!video.captureStream) throw new Error('当前浏览器不支持视频音轨读取');
    const stream = video.captureStream();
    stream.getVideoTracks().forEach((t) => t.stop());
    const [track, ...unused] = stream.getAudioTracks();
    unused.forEach((t) => t.stop());
    if (!track) throw new Error('未找到可读取的音轨，请确认视频有声音');
    return track;
  };

  BT.listenToVideo = (video, signal, emit, fail, streaming = false) => {
    let stream, reader;
    const audio = segmenter(emit, streaming);
    function release() {
      reader?.cancel().catch(() => {});
      reader = null;
      stream?.stop();
      stream = null;
    }
    async function read() {
      if (stream || video.paused || video.seeking || video.readyState < 2 || signal.aborted) return;
      if (!video.captureStream || !window.MediaStreamTrackProcessor) {
        return fail('此浏览器不支持视频音轨读取，请使用新版桌面 Chrome');
      }
      try {
        stream = BT.captureVideoAudio(video);
        const processor = new MediaStreamTrackProcessor({ track: stream });
        const current = reader = processor.readable.getReader();
        while (!signal.aborted && current === reader) {
          const { value, done } = await current.read();
          if (done) break;
          try {
            if (current === reader && !video.paused && !video.seeking) audio.add(value);
          } finally {
            value.close();
          }
        }
        if (current === reader) {
          release();
          audio.flush();
          if (!video.ended && !video.paused) fail('视频音轨已中断，请重新开启语音翻译');
        }
      } catch (e) {
        if (!signal.aborted) fail(e.name === 'SecurityError'
          ? '浏览器限制读取该视频的音轨，请改用字幕翻译'
          : '无法读取视频音轨，请改用字幕翻译或重试');
      }
    }
    signal.addEventListener('abort', release, { once: true });
    video.addEventListener('playing', read, { signal });
    video.addEventListener('pause', () => {
      release();
      if (!video.seeking) audio.flush();
    }, { signal });
    read();
  };
})();
