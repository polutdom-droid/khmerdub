// Gemini text-to-speech, called directly from the browser with the user's Gemini key.
import { GEMINI_TTS_MODELS } from '../config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Wrap raw 16-bit little-endian PCM in a WAV header so the browser can decode it.
function pcmToWav(pcm, sampleRate = 24000, channels = 1) {
  const buf = new ArrayBuffer(44 + pcm.length);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, channels, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true); v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, pcm.length, true);
  new Uint8Array(buf, 44).set(pcm);
  return buf;
}

let workingModel = null;

async function callModel(model, apiKey, text, voice) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error?.message || msg; } catch {}
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) throw new Error('Gemini TTS មិនបានផ្ញើសំឡេងមកវិញទេ។ សាកម្តងទៀត។');
  const mime = String(part.inlineData.mimeType || '');
  const bytes = b64ToBytes(part.inlineData.data);
  if (/wav/i.test(mime) || (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)) {
    return bytes.buffer;
  }
  const rate = Number((mime.match(/rate=(\d+)/) || [])[1]) || 24000;
  return pcmToWav(bytes, rate);
}

/** Returns an ArrayBuffer of WAV audio. */
export async function geminiTts({ apiKey, text, voice }) {
  if (!apiKey) throw new Error('សូមបញ្ចូល Gemini API key ជាមុនសិន។');
  const models = workingModel ? [workingModel] : GEMINI_TTS_MODELS;
  let lastErr;
  for (const model of models) {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const audio = await callModel(model, apiKey, text, voice);
        workingModel = model;
        return audio;
      } catch (e) {
        lastErr = e;
        if (e.status === 429 || e.status >= 500) { await sleep(3000 * (attempt + 1)); continue; }
        break; // 404 / 400 / 403 → try the next model
      }
    }
  }
  const s = String(lastErr?.message || lastErr);
  if (lastErr?.status === 429) throw new Error(`Gemini TTS: ប្រើលើសកំណត់ (quota)។ សូមរង់ចាំមួយភ្លែត ឬប្តូរទៅ Azure។ (${s.slice(0, 150)})`);
  throw new Error(`Gemini TTS: ${s.slice(0, 250)}`);
}
