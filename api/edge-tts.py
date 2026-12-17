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

        last = None
        for attempt in range(3):
            if attempt:
                time.sleep(attempt)
            try:
                audio = asyncio.run(_synth(text, voice, rate, pitch_hz))
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(len(audio)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(audio)
                return
            except Exception as e:  # network hiccup or service change
                last = e
        return self._json(502, {"error": f"Edge TTS: {type(last).__name__}: {last}"[:300]})
