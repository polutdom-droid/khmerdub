import { GoogleGenAI, Type } from '@google/genai';
import { sliceWav, loudness, splitAtPauses } from './audio.js';

// Given a long recording at once, Gemini tends to skip lines, so it gets short parts one by one.
const PART_SECONDS = 120;
const MIN_PART_SECONDS = 15;
// A stretch this long without any line is listened to a second time, if it is not silent.
const GAP_SECONDS = 4;

const schema = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      start: { type: Type.NUMBER, description: 'Start time in seconds' },
      end: { type: Type.NUMBER, description: 'End time in seconds' },
      gender: { type: Type.STRING, enum: ['male', 'female'] },
      original: { type: Type.STRING, description: 'Original spoken text' },
      khmer: { type: Type.STRING, description: 'Khmer translation to be spoken' },
    },
    required: ['start', 'end', 'gender', 'original', 'khmer'],
    propertyOrdering: ['start', 'end', 'gender', 'original', 'khmer'],
  },
};

function buildPrompt(duration, extra, context) {
  return `You are a professional dubbing translator for Khmer (Cambodian) audiences.
Listen to the attached audio (total length ${duration.toFixed(1)} seconds).

1. Transcribe every spoken line from the very beginning to the very end, without skipping or summarising anything, and split it into segments of roughly 2–10 seconds, cutting at natural pauses.
2. For each segment give accurate start and end times in seconds (decimals allowed), relative to the start of the audio.
   Always use plain seconds, never minutes: 1 minute 30 seconds is 90, not 1.30.
3. Detect whether the speaker of that segment sounds male or female.
4. Translate each segment into natural, conversational spoken Khmer, suitable for voice-over.
   Khmer speech is usually longer than the source language, so keep the translation concise enough
   to be spoken within the segment's duration. Write numbers the way they are spoken.
5. Skip music, silence and non-speech sounds. If there is no speech at all, return an empty array.
${context ? `\nThis audio continues a longer video. The lines just before it, for context only (do not repeat them):\n${context}\n` : ''}${extra ? `\nExtra instructions from the user: ${extra}\n` : ''}
Return only the JSON array.`;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function errText(e) {
  return String(e?.message || e || '');
}

// Model retired, unknown, or not available for this key → try the next model.
function isModelProblem(e) {
  const s = errText(e);
  return /\b(404|NOT_FOUND)\b/.test(s) || /not (found|supported)|no longer available|is not available|limited|deprecated/i.test(s);
}

// Temporary overload / rate limit → wait and retry, then try another model.
function isBusy(e) {
  const s = errText(e);
  return /\b(503|500|502|504|429)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|high demand|INTERNAL/i.test(s);
}

function friendly(e) {
  const s = errText(e);
  if (/\b503\b|UNAVAILABLE|high demand|overloaded/i.test(s)) return new Error('Gemini រវល់ខ្លាំងនៅពេលនេះ (ម៉ូដែលទាំងអស់)។ សូមរង់ចាំ 1–2 នាទី ហើយចុចបកប្រែម្តងទៀត។');
  if (/API key not valid|API_KEY_INVALID/i.test(s)) return new Error('Gemini API key មិនត្រឹមត្រូវ។ សូមពិនិត្យ key ម្តងទៀត។');
  if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(s)) return new Error('Gemini: ប្រើលើសកំណត់ (quota) ហើយ។ សូមរង់ចាំបន្តិច ឬប្តូរ model។');
  if (/\b403\b|PERMISSION_DENIED/i.test(s)) return new Error(`Gemini: គ្មានសិទ្ធិប្រើ (403)។ ${s.slice(0, 200)}`);
  if (/Failed to fetch|NetworkError/i.test(s)) return new Error('មិនអាចភ្ជាប់ទៅ Gemini បានទេ។ សូមពិនិត្យអ៊ីនធឺណិត។');
  return new Error(`Gemini error: ${s.slice(0, 300)}`);
}

// These will fail again for every other part, so there is no point in going on.
function isFatal(e) {
  return /API key not valid|API_KEY_INVALID|\b403\b|PERMISSION_DENIED|Failed to fetch|NetworkError/i.test(errText(e));
}

/** One request, with retries and fallback models. Returns the parsed list, or null if the answer was cut off. */
async function ask({ ai, models, wav, prompt, label, onStatus }) {
  const audioPart = { inlineData: { mimeType: 'audio/wav', data: await blobToBase64(wav) } };
  let lastErr;
  for (const m of [...models]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      onStatus?.(
        attempt === 0
          ? `${label} — Gemini (${m}) កំពុងស្តាប់ និងបកប្រែ…`
          : `${label} — Gemini (${m}) រវល់ខ្លាំង កំពុងព្យាយាមម្តងទៀត (${attempt + 1}/3)…`
      );
      try {
        const res = await ai.models.generateContent({
          model: m,
          contents: [{ role: 'user', parts: [audioPart, { text: prompt }] }],
          config: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.3 },
        });
        // Start with the model that works for the next parts.
        models.splice(models.indexOf(m), 1);
        models.unshift(m);
        const reason = res.candidates?.[0]?.finishReason;
        if (reason && reason !== 'STOP') return null;
        try {
          const list = JSON.parse(res.text || '');
          return Array.isArray(list) ? list : null;
        } catch { return null; }
      } catch (e) {
        lastErr = e;
        if (isBusy(e)) {
          if (attempt < 2) await sleep(4000 * (attempt + 1));
          continue; // retry, then move to the next model
        }
        if (isModelProblem(e)) break;
        throw e;
      }
    }
  }
  throw lastErr;
}

/** Gemini's times are relative to the part; make them absolute. Lines with a bad end time are repaired, not dropped. */
function clean(raw, from, to) {
  const list = raw
    .map((s) => ({
      start: from + Math.max(0, Number(s.start) || 0),
      end: from + (Number(s.end) || 0),
      gender: s.gender === 'female' ? 'female' : 'male',
      original: String(s.original || '').trim(),
      khmer: String(s.khmer || '').trim(),
    }))
    .filter((s) => s.khmer || s.original)
    .sort((a, b) => a.start - b.start);
  return list.map((s, i) => {
    const start = Math.min(s.start, to - 0.5);
    const next = list[i + 1]?.start ?? to;
    const end = s.end > start ? s.end : Math.max(start + 0.5, Math.min(next, start + 4));
    return { ...s, start, end: Math.min(end, to) };
  });
}

/** Stretches with sound but without any line. */
function findGaps(buffer, segments, from, to) {
  const levels = segments.map((s) => loudness(buffer, s.start, s.end)).sort((a, b) => a - b);
  const speech = levels[Math.floor(levels.length / 2)] || 0.02;
  const gaps = [];
  let t = from;
  for (const s of [...segments, { start: to, end: to }]) {
    if (s.start - t >= GAP_SECONDS && loudness(buffer, t, s.start) > Math.max(0.003, speech * 0.25)) gaps.push([t, s.start]);
    t = Math.max(t, s.end);
  }
  return gaps;
}

/**
 * speech: mono AudioBuffer. Returns { segments, failed } where failed lists the [from, to] parts
 * that could not be translated, with the reason in `error`.
 */
export async function transcribeAndTranslate({ apiKey, model, fallbacks = [], speech, duration, extra, onStatus }) {
  if (!apiKey) throw new Error('សូមបញ្ចូល Gemini API key ជាមុនសិន។');
  const ai = new GoogleGenAI({ apiKey });
  const models = [...new Set([model, ...fallbacks])];
  const total = Math.min(duration, speech.duration);
  const parts = splitAtPauses(speech, 0, total, PART_SECONDS);
  let segments = [];
  const failed = [];
  let error;

  const translate = async (from, to, label) => {
    const context = segments.filter((s) => s.end <= from + 0.5).slice(-4)
      .map((s) => `${s.original} → ${s.khmer}`).join('\n');
    const raw = await ask({
      ai, models, label, onStatus, wav: sliceWav(speech, from, to), prompt: buildPrompt(to - from, extra, context),
    });
    if (raw) return clean(raw, from, to);
    // The answer was cut off: ask again for smaller pieces.
    if (to - from < MIN_PART_SECONDS * 2) throw new Error('ចម្លើយរបស់ Gemini មិនពេញលេញ។');
    const out = [];
    for (const [a, b] of splitAtPauses(speech, from, to, (to - from) * 0.6)) out.push(...await translate(a, b, label));
    return out;
  };

  for (let i = 0; i < parts.length; i++) {
    const [from, to] = parts[i];
    const label = `ផ្នែក ${i + 1}/${parts.length}`;
    try {
      const found = await translate(from, to, label);
      segments.push(...found);
      for (const [a, b] of findGaps(speech, found, from, to)) {
        try {
          segments.push(...await translate(a, b, `${label} (ពិនិត្យកន្លែងបាត់)`));
        } catch (e) {
          if (isFatal(e)) throw e;
          failed.push([a, b]); error = friendly(e);
        }
      }
    } catch (e) {
      if (isFatal(e) && !segments.length) throw friendly(e);
      error = friendly(e);
      if (isFatal(e)) { failed.push([from, total]); break; }
      failed.push([from, to]);
    }
    segments.sort((a, b) => a.start - b.start);
  }
  segments.sort((a, b) => a.start - b.start);
  if (!segments.length && failed.length) throw error;
  return { segments, failed, error };
}
