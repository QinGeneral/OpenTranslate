"""Local video speech service. Streams 16 kHz mono PCM, never saves audio."""
import argparse
import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import io
import re
import sys
import wave
from pathlib import Path

import numpy as np
import torch
import whisper
from aiohttp import web, WSMsgType

ROOT = Path(__file__).resolve().parent.parent / ".ot-speech"
MODEL = ROOT / "translate-en_zh-1_9"
RATE = 16000
FRAME = RATE // 10
MAX_FRAMES = 50


class EnglishChinese:
    """OPUS-MT English to Simplified Chinese. Installed separately from Whisper."""
    def __init__(self):
        sys.path.insert(0, str(ROOT / "lib"))
        import ctranslate2
        import sentencepiece

        self.tokens = sentencepiece.SentencePieceProcessor(model_file=str(MODEL / "sentencepiece.model"))
        self.translator = ctranslate2.Translator(str(MODEL / "model"), device="cpu", intra_threads=2)

    def translate(self, text):
        pieces = self.tokens.encode(text, out_type=str)
        result = self.translator.translate_batch([pieces], beam_size=2, max_decoding_length=128)
        return self.tokens.decode(result[0].hypotheses[0]).replace("▁", " ").strip()


class Utterances:
    """Feed 100 ms frames. Re-decode the growing phrase before the speaker stops."""
    def __init__(self, publish):
        self.publish = publish
        self.sequence = 0
        self.frames = []
        self.quiet = 0
        self.tail = None

    def push(self, samples):
        voiced = np.sqrt(np.mean(samples ** 2)) > 0.003
        if not self.frames:
            if not voiced:
                self.tail = samples
                return
            self.sequence += 1
            if self.tail is not None:
                self.frames.append(self.tail)
                self.tail = None
        self.frames.append(samples)
        self.quiet = 0 if voiced else self.quiet + 1
        n = len(self.frames)
        if self.quiet >= 3 or n >= MAX_FRAMES or (self.quiet and n >= 32):
            self.flush()
        elif n >= 9 and (n - 9) % 6 == 0:
            self.publish(self.sequence, np.concatenate(self.frames), False)

    def flush(self):
        if self.frames:
            audio = np.concatenate(self.frames)
            if audio.size >= RATE // 4:
                self.publish(self.sequence, audio, True)
        self.frames.clear()
        self.quiet = 0
        self.tail = None


class Service:
    def __init__(self, model, language, fast):
        self.model = model
        self.language = language
        self.fast = fast
        # A seek can cancel the awaiting coroutine but not an in-progress CPU decode.
        self.inference = ThreadPoolExecutor(max_workers=1)

    async def transcribe(self, samples, english):
        recognize = partial(
            self.model.transcribe, samples, language="en" if english else self.language,
            fp16=False, temperature=0, verbose=None, without_timestamps=True,
            condition_on_previous_text=False,
        )
        result = await asyncio.get_running_loop().run_in_executor(self.inference, recognize)
        # Background noise and truncated words can produce fluent guesses. Wait for
        # the next prefix if the decoder is uncertain, especially on short inputs.
        return "".join(s["text"] for s in result["segments"]
                       if s["avg_logprob"] > -1.0 and s["no_speech_prob"] < 0.8).strip()

    async def stream(self, request):
        fast = request.query.get("mode") == "fast"
        ws = web.WebSocketResponse(max_msg_size=4096, compress=False)
        await ws.prepare(request)
        if fast and not self.fast:
            await ws.send_json({"error": "缺少本机英译中模型，请运行 tools/setup-fast.py 或选择 Whisper + 当前模型"})
            await ws.close()
            return ws

        # For a slow model replace obsolete hypotheses, never queue unbounded audio.
        pending = {}
        changed = asyncio.Event()

        def publish(seq, samples, final):
            pending[seq] = (samples, final)
            if len(pending) > 2:
                pending.pop(next(iter(pending)))
            changed.set()

        async def decode():
            previous = None
            line = None
            while not ws.closed:
                await changed.wait()
                seq = next(iter(pending))
                samples, final = pending.pop(seq)
                if not pending:
                    changed.clear()
                text = await self.transcribe(samples, fast)
                if ws.closed or not text:
                    continue
                if previous == (seq, text):
                    if final:
                        await ws.send_json({"seq": seq, "text": text, "line": line, "final": True})
                    continue
                previous = seq, text
                await ws.send_json({"seq": seq, "text": text, "final": final})
                if fast:
                    line = await asyncio.to_thread(self.fast.translate, text)
                    await ws.send_json({"seq": seq, "text": text, "line": line, "final": final})

        audio = Utterances(publish)
        await ws.send_json({"ready": True})
        worker = asyncio.create_task(decode())

        async def receive():
            async for msg in ws:
                if msg.type == WSMsgType.BINARY and 0 < len(msg.data) <= FRAME * 2 and len(msg.data) % 2 == 0:
                    audio.push(np.frombuffer(msg.data, dtype="<i2").astype(np.float32) / 32768)
                elif msg.type == WSMsgType.TEXT and msg.data == "flush":
                    audio.flush()
                else:
                    await ws.close(code=1003)
                    break

        reader = asyncio.create_task(receive())
        try:
            done, _ = await asyncio.wait([worker, reader], return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except Exception:
            if not ws.closed:
                await ws.send_json({"error": "本机识别失败，请检查语音服务"})
        finally:
            worker.cancel()
            reader.cancel()
            await asyncio.gather(worker, reader, return_exceptions=True)
            await ws.close()
        return ws

    async def upload(self, request):
        # Existing clients and compatible short-utterance mode.
        try:
            if not request.content_length or request.content_length > 200000:
                raise web.HTTPRequestEntityTooLarge(max_size=200000, actual_size=request.content_length or 0)
            parts = await request.multipart()
            body = None
            async for field in parts:
                if field.name == "file":
                    body = await field.read()
                    break
            with wave.open(io.BytesIO(body or b""), "rb") as wav:
                if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, RATE):
                    raise ValueError()
                if not 0 < wav.getnframes() <= RATE * 5:
                    raise ValueError()
                audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
        except (KeyError, ValueError, TypeError, AttributeError, EOFError, wave.Error):
            raise web.HTTPBadRequest()
        return web.json_response({"text": await self.transcribe(audio, False)})


@web.middleware
async def extension_only(request, handler):
    if not re.fullmatch(r"chrome-extension://[a-p]{32}", request.headers.get("Origin", "")):
        raise web.HTTPForbidden()
    return await handler(request)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=whisper.available_models(), default="base")
    parser.add_argument("--language", help="Optional source language code for multilingual mode")
    args = parser.parse_args()
    torch.set_num_threads(3)
    model = whisper.load_model(args.model)
    fast = None
    if MODEL.is_dir():
        try:
            fast = EnglishChinese()
        except (ImportError, RuntimeError, OSError) as error:
            print(f"English-Chinese model unavailable: {error}", file=sys.stderr)
    service = Service(model, args.language, fast)
    app = web.Application(client_max_size=200000, middlewares=[extension_only])
    app.router.add_get("/v1/audio/stream", service.stream)
    app.router.add_post("/v1/audio/transcriptions", service.upload)
    print(f"Whisper {args.model} · English-Chinese {'ready' if fast else 'not installed'}", flush=True)
    web.run_app(app, host="127.0.0.1", port=8178, access_log=None)
