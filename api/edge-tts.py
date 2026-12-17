# Vercel Python function: free Khmer TTS via Microsoft Edge "Read Aloud" voices (edge-tts package).
# POST /api/edge-tts  { text, voice, rate, pitch }  ->  audio/mpeg
# If Microsoft changes its service, bump the edge-tts version in requirements.txt and redeploy.
import asyncio
import json
import re
import time
from http.server import BaseHTTPRequestHandler

import edge_tts

MAX_CHARS = 3000
# Microsoft sometimes leaves a request hanging for ~13 s and then drops it, while a healthy one takes 1-2 s.
# So when a request is slow, send another one alongside it and use whichever finishes first.
HEDGE_AFTER = 2.5  # seconds
MAX_REQUESTS = 5
TIME_LIMIT = 40  # seconds for everything; the Vercel limit is 60
VOICE_RE = re.compile(r"^[a-z]{2,3}-[A-Z]{2,4}-[A-Za-z]+Neural$")


def _clamp(v, lo, hi):
    try:
        v = float(v)
    except (TypeError, ValueError):
        v = 0
    return int(round(max(lo, min(hi, v))))


async def _synth(text, voice, rate, pitch_hz):
    comm = edge_tts.Communicate(
        text,
        voice,
        rate=f"{rate:+d}%",
        pitch=f"{pitch_hz:+d}Hz",
    )
    audio = bytearray()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio":
            audio.extend(chunk["data"])
    if not audio:
        raise RuntimeError("No audio received")
    return bytes(audio)


async def _synth_fast(*args):
    deadline = time.monotonic() + TIME_LIMIT
    running, sent, last = set(), 0, None
    try:
        while time.monotonic() < deadline:
            if sent < MAX_REQUESTS:
                running.add(asyncio.create_task(_synth(*args)))
                sent += 1
            elif not running:
                break
            wait = HEDGE_AFTER if sent < MAX_REQUESTS else max(0.01, deadline - time.monotonic())
            done, running = await asyncio.wait(running, timeout=wait, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                if task.exception() is None:
                    return task.result()
                last = task.exception()
            if done:
                await asyncio.sleep(0.3)
        raise last or TimeoutError("The voice service did not answer")
    finally:
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)


class handler(BaseHTTPRequestHandler):
    def _json(self, status, obj):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._json(405, {"error": "Use POST"})

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            return self._json(400, {"error": "Invalid JSON"})

        text = str(body.get("text") or "").strip()
        voice = str(body.get("voice") or "km-KH-PisethNeural")
        rate = _clamp(body.get("rate"), -50, 100)
        # The app sends pitch as a percentage; edge-tts wants Hz.
        pitch_hz = _clamp(_clamp(body.get("pitch"), -50, 50) * 1.5, -75, 75)

        if not text:
            return self._json(400, {"error": "Missing text"})
        if len(text) > MAX_CHARS:
            return self._json(400, {"error": f"Text longer than {MAX_CHARS} characters"})
        if not VOICE_RE.match(voice):
            return self._json(400, {"error": "Invalid voice"})

        try:
            audio = asyncio.run(_synth_fast(text, voice, rate, pitch_hz))
        except Exception as e:  # network trouble or service change
            return self._json(502, {"error": f"Edge TTS: {type(e).__name__}: {e}"[:300]})
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Content-Length", str(len(audio)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(audio)
