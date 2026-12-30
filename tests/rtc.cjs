// Exercise the actual WebRTC tracks and data channel with a local peer in a test page.
// The peer simulates provider events. No API key, public server or microphone is used.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function testRTC(page, root) {
  for (const file of ['shared.js', 'video-audio.js', 'video-stream.js']) {
    await page.addScriptTag({ path: path.join(root, file) });
  }
  for (const dash of [false, true]) {
    await page.evaluate(async (dash) => {
      const video = document.querySelector('video');
      await video.play();
      const peer = new RTCPeerConnection();
      const controller = new AbortController();
      const state = window.rtc = { peer, controller, lines: [], errors: [] };
      peer.ondatachannel = ({ channel }) => {
        const publish = (event) => channel.send(JSON.stringify(event));
        channel.onopen = () => {
          publish({ type: 'session.created' });
          if (dash) return;
          publish({ type: 'session.input_transcript.delta', delta: 'Good ' });
          publish({ type: 'session.input_transcript.delta', delta: 'morning' });
          publish({ type: 'session.output_transcript.delta', delta: '早' });
          publish({ type: 'session.output_transcript.delta', delta: '安' });
        };
        channel.onmessage = ({ data }) => {
          const update = JSON.parse(data);
          state.update = update.session;
          publish({ type: 'session.updated' });
          publish({ type: 'conversation.item.input_audio_transcription.text', item_id: 'one', text: 'Good ', stash: 'morning' });
          publish({ type: 'conversation.item.created', previous_item_id: 'one', item: { role: 'assistant', id: 'reply' } });
          publish({ type: 'response.text.delta', item_id: 'reply', delta: '早' });
          publish({ type: 'response.text.done', item_id: 'reply', text: '早安' });
        };
      };
      await BT.startVideoStream({
        video, config: { id: 'realtime', dash, language: 'zh' }, signal: controller.signal,
        valid: () => !controller.signal.aborted,
        fail: (error) => state.errors.push(error),
        show: (text, line) => state.lines.push([text, line]),
        async send({ sdp }) {
          if (/^m=video /m.test(sdp)) throw new Error('Unexpected video track');
          await peer.setRemoteDescription({ type: 'offer', sdp });
          await peer.setLocalDescription(await peer.createAnswer());
          if (peer.iceGatheringState !== 'complete') {
            await new Promise((resolve) => {
              peer.onicegatheringstatechange = () => {
                if (peer.iceGatheringState === 'complete') resolve();
              };
            });
          }
          return { ok: true, sdp: peer.localDescription.sdp };
        },
      });
    }, dash);
    await page.waitForFunction(() => {
      if (rtc.errors.length) throw new Error(rtc.errors.join());
      return rtc.lines.at(-1)?.[1] === '早安';
    });
    const observed = await page.evaluate(async () => {
      const deadline = performance.now() + 4000;
      while (true) {
        const stats = await rtc.peer.getStats();
        if ([...stats.values()].some((s) => s.type === 'inbound-rtp' && s.kind === 'audio' && s.bytesReceived > 0)) break;
        if (performance.now() > deadline) throw new Error('No audio received by loopback peer');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      rtc.controller.abort();
      rtc.peer.close();
      document.querySelector('video').pause();
      return { lines: rtc.lines, update: rtc.update };
    });
    if (dash) {
      assert.equal(observed.update.translation.language, 'zh');
      assert.deepEqual(observed.update.output_modalities, ['text']);
    }
    assert.deepEqual(observed.lines.slice(-2), [['Good morning', '早'], ['Good morning', '早安']]);
  }
  console.log('OK WebRTC audio to local peer, simulated OpenAI and Bailian translation events');
};
