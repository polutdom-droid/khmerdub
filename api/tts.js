// Vercel serverless function: Khmer text -> MP3 with Microsoft Azure Speech (official API).
// POST /api/tts  { text, voice, rate, pitch, azureKey?, azureRegion? }  ->  audio/mpeg
//
// Set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in Vercel (Settings → Environment Variables)
// so users don't need their own key. If they are not set, the key typed in the app is used.

const MAX_CHARS = 3000;
const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2,4}-[A-Za-z]+Neural$/;
const REGION_RE = /^[a-z0-9]{3,30}$/;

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

export async function synthesize({ text, voice, rate = 0, pitch = 0, key, region }) {
  const lang = voice.split('-').slice(0, 2).join('-');
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
    `<voice name='${voice}'><prosody rate='${signed(rate, '%')}' pitch='${signed(pitch, '%')}'>` +
    `${escapeXml(text)}</prosody></voice></speak>`;

  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'khmerdub',
    },
    body: ssml,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    const hint =
      res.status === 401 ? 'Azure key ឬ region មិនត្រឹមត្រូវ' :
      res.status === 429 ? 'ប្រើលើសកំណត់ free tier សូមរង់ចាំបន្តិច' : '';
    const err = new Error(`Azure HTTP ${res.status}${hint ? ` (${hint})` : ''}${detail ? `: ${detail}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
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
  const key = process.env.AZURE_SPEECH_KEY || String(body.azureKey || '').trim();
  const region = (process.env.AZURE_SPEECH_REGION || String(body.azureRegion || '')).trim().toLowerCase();

  if (!text) return sendJson(res, 400, { error: 'Missing text' });
  if (text.length > MAX_CHARS) return sendJson(res, 400, { error: `Text longer than ${MAX_CHARS} characters` });
  if (!VOICE_RE.test(voice)) return sendJson(res, 400, { error: 'Invalid voice' });
  if (!key || !REGION_RE.test(region)) {
    return sendJson(res, 400, { error: 'សូមបញ្ចូល Azure Speech key និង region (ឧ. southeastasia) នៅក្នុងការកំណត់។' });
  }

  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const audio = await synthesize({ text, voice, rate, pitch, key, region });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(audio);
    } catch (e) {
      lastErr = e;
      if (e.status && e.status !== 429 && e.status < 500) break; // don't retry bad key etc.
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  return sendJson(res, 502, { error: lastErr?.message || 'TTS failed' });
}
