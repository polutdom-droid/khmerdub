// Vercel serverless function: Khmer text -> MP3 using Microsoft Edge "Read Aloud" voices.
// POST /api/tts  { text, voice, rate }  ->  audio/mpeg
import { WebSocket } from 'ws';
import crypto from 'node:crypto';

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '130.0.2849.68';
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split('.')[0];
const WSS_BASE =
  'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const MAX_CHARS = 3000;
const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2,4}-[A-Za-z]+Neural$/;

function secMsGec() {
  // Windows file-time ticks rounded down to 5 minutes, hashed with the token.
  let seconds = Math.floor(Date.now() / 1000) + 11644473600;
  seconds -= seconds % 300;
  const ticks = BigInt(seconds) * 10000000n;
  return crypto
    .createHash('sha256')
    .update(`${ticks}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
    .digest('hex')
    .toUpperCase();
}

function timestamp() {
  const d = new Date();
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

function escapeXml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function signed(n, unit) {
  const v = Math.round(Number(n) || 0);
  return `${v >= 0 ? '+' : ''}${v}${unit}`;
}

export function synthesize({ text, voice, rate = 0, pitch = 0, volume = 0, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    const connectionId = crypto.randomUUID().replaceAll('-', '');
    const url =
      `${WSS_BASE}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-${CHROMIUM_FULL_VERSION}` +
      `&ConnectionId=${connectionId}`;

    const ws = new WebSocket(url, {
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
        'Accept-Encoding': 'gzip, deflate, br',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    const chunks = [];
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('TTS timeout')), timeoutMs);

    ws.on('open', () => {
      const ts = timestamp();
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                },
              },
            },
          })
      );
      const lang = voice.split('-').slice(0, 2).join('-');
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
        `<voice name='${voice}'><prosody pitch='${signed(pitch, 'Hz')}' rate='${signed(rate, '%')}' volume='${signed(volume, '%')}'>` +
        `${escapeXml(text)}</prosody></voice></speak>`;
      ws.send(
        `X-RequestId:${crypto.randomUUID().replaceAll('-', '')}\r\nContent-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`
      );
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        const header = buf.subarray(2, 2 + headerLen).toString('utf8');
        if (header.includes('Path:audio')) chunks.push(buf.subarray(2 + headerLen));
      } else if (data.toString().includes('Path:turn.end')) {
        const audio = Buffer.concat(chunks);
        audio.length ? finish(null, audio) : finish(new Error('No audio received'));
      }
    });

    ws.on('unexpected-response', (_req, res) => finish(new Error(`TTS handshake failed: HTTP ${res.statusCode}`)));
    ws.on('error', (e) => finish(e));
    ws.on('close', () => finish(new Error('TTS connection closed early')));
  });
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const parts = [];
  for await (const c of req) parts.push(c);
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST' });

  let body;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON' });
  }

  const text = String(body.text || '').trim();
  const voice = String(body.voice || 'km-KH-PisethNeural');
  const rate = Math.max(-50, Math.min(100, Number(body.rate) || 0));
  const pitch = Math.max(-50, Math.min(50, Number(body.pitch) || 0));

  if (!text) return sendJson(res, 400, { error: 'Missing text' });
  if (text.length > MAX_CHARS) return sendJson(res, 400, { error: `Text longer than ${MAX_CHARS} characters` });
  if (!VOICE_RE.test(voice)) return sendJson(res, 400, { error: 'Invalid voice' });

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const audio = await synthesize({ text, voice, rate, pitch });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(audio);
    } catch (e) {
      lastErr = e;
    }
  }
  return sendJson(res, 502, { error: lastErr?.message || 'TTS failed' });
}
