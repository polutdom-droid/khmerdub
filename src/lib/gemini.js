import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { sliceWav, sliceOpus, loudness, splitAtPauses } from './audio.js';
import { TRANSLATE_CONCURRENCY } from '../config.js';
import { lineProblem } from './script.js';
import { alignToSpeech } from './align.js';
import { isNetworkError, waitForInternet } from './net.js';

// Given a long recording at once, Gemini tends to skip lines, so it gets short parts.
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

const fixSchema = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: { id: { type: Type.INTEGER }, khmer: { type: Type.STRING } },
    required: ['id', 'khmer'],
  },
};

const KHMER_ONLY = 'Write Khmer in Khmer script only. Never use Thai, Lao, Chinese, Japanese or Korean characters, not even for one word or a name: spell names the way they sound in Khmer letters.';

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
   ${KHMER_ONLY}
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

// Temporary overload → wait and retry, then try another model.
function isBusy(e) {
  const s = errText(e);
  return /\b(503|500|502|504)\b|UNAVAILABLE|overloaded|high demand|INTERNAL/i.test(s);
}

// Too many requests for this key (free keys allow only a few per minute and per day).
function isQuota(e) {
  return /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(errText(e));
}

// The day's allowance is used up: waiting a minute will not help.
function isDailyQuota(e) {
  return /PerDay|per day|daily/i.test(errText(e));
}

// How long Gemini asks us to wait, in seconds (60 when it does not say).
function retryDelay(e) {
  const s = errText(e);
  const m = s.match(/retryDelay\W+(\d+(?:\.\d+)?)s/i) || s.match(/retry in (\d+(?:\.\d+)?)\s*s/i);
  return Math.min(120, Math.max(5, m ? Math.ceil(Number(m[1])) + 2 : 60));
}

function dailyQuotaError() {
  const e = new Error('Gemini: API key នេះប្រើអស់ចំនួនសម្រាប់ថ្ងៃនេះហើយ (គ្រប់ model)។ សូមរង់ចាំដល់ថ្ងៃស្អែក (ប្រហែលម៉ោង 3 រសៀល ម៉ោងកម្ពុជា) ឬប្រើ API key ពីគណនី Google ផ្សេង។');
  e.daily = true;
  return e;
}

/**
 * Shared by all parts: when Gemini says "too many requests", every part waits, and only one part
 * asks at a time from then on. Models whose daily allowance is used up are skipped.
 */
function newPace() {
  return { until: 0, limit: TRANSLATE_CONCURRENCY, exhausted: new Set() };
}

async function waitForPace(pace, label, onStatus) {
  while (pace.until > Date.now()) {
    const left = Math.ceil((pace.until - Date.now()) / 1000);
    onStatus?.(`${label} — Gemini ឱ្យរង់ចាំ (quota) កំពុងរង់ចាំ ${left} វិនាទី រួចបន្តដោយខ្លួនឯង…`);
    await sleep(Math.min(1000, pace.until - Date.now()));
  }
}

function friendly(e) {
  const s = errText(e);
  if (/\b503\b|UNAVAILABLE|high demand|overloaded/i.test(s)) return new Error('Gemini រវល់ខ្លាំងនៅពេលនេះ (ម៉ូដែលទាំងអស់)។ សូមរង់ចាំ 1–2 នាទី ហើយចុចបកប្រែម្តងទៀត។');
  if (/API key not valid|API_KEY_INVALID/i.test(s)) return new Error('Gemini API key មិនត្រឹមត្រូវ។ សូមពិនិត្យ key ម្តងទៀត។');
  if (e?.daily) return e;
  if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(s)) return new Error('Gemini: ប្រើលើសកំណត់ (quota) ហើយ។ សូមរង់ចាំបន្តិច ឬប្តូរ model។');
  if (/\b403\b|PERMISSION_DENIED/i.test(s)) return new Error(`Gemini: គ្មានសិទ្ធិប្រើ (403)។ ${s.slice(0, 200)}`);
  if (/Failed to fetch|NetworkError/i.test(s)) return new Error('មិនអាចភ្ជាប់ទៅ Gemini បានទេ។ សូមពិនិត្យអ៊ីនធឺណិត។');
  return new Error(`Gemini error: ${s.slice(0, 300)}`);
}

// These will fail again for every other part, so there is no point in going on.
function isFatal(e) {
  return !!e?.daily || /API key not valid|API_KEY_INVALID|\b403\b|PERMISSION_DENIED/i.test(errText(e));
}

/**
 * After a "bad request", switch off one speed-up (shared by all parts) and say whether to ask again.
 * `used` is what the failed request had; another part may have switched something off in the meantime.
 */
function slowDown(fast, used, e) {
  if (!/\b400\b|INVALID_ARGUMENT/.test(errText(e)) || isFatal(e)) return false;
  if (used.opus !== fast.opus || used.lowThinking !== fast.lowThinking) return true;
  if (fast.lowThinking && (/think/i.test(errText(e)) || !fast.opus)) fast.lowThinking = false;
  else if (fast.opus) fast.opus = false;
  else return false;
  return true;
}

/** One request, with retries and fallback models. Returns the parsed list, or null if the answer was cut off. */
async function ask({ ai, models, fast, pace, speech, from, to, prompt, label, onStatus, responseSchema = schema }) {
  const audioPart = async (opus) => {
    if (!speech) return null; // a question about text only
    const blob = (opus && await sliceOpus(speech, from, to)) || sliceWav(speech, from, to);
    return { inlineData: { mimeType: blob.type, data: await blobToBase64(blob) } };
  };
  let used = { ...fast };
  let audio = await audioPart(used.opus);
  let lastErr;
  for (const m of [...models]) {
    if (pace.exhausted.has(m)) continue;
    let waits = 0;
    let offline = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      await waitForPace(pace, label, onStatus);
      if (pace.exhausted.has(m)) break; // another part found this model used up while we waited
      onStatus?.(
        attempt === 0
          ? `${label} — Gemini (${m}) កំពុងស្តាប់ និងបកប្រែ…`
          : `${label} — Gemini (${m}) រវល់ខ្លាំង កំពុងព្យាយាមម្តងទៀត (${attempt + 1}/3)…`
      );
      try {
        const res = await ai.models.generateContent({
          model: m,
          contents: [{ role: 'user', parts: [audio, { text: prompt }].filter(Boolean) }],
          config: {
            responseMimeType: 'application/json', responseSchema, temperature: 0.3,
            // Writing down and translating speech needs little reasoning; the default makes it wait much longer.
            ...(used.lowThinking && { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          },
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
        // No internet: wait for it (up to about an hour), then ask again. Nothing done so far is lost.
        if (isNetworkError(e) && offline < 120) {
          await waitForInternet(offline++, (t) => onStatus?.(`${label} — ${t}`));
          attempt--;
          continue;
        }
        if (slowDown(fast, used, e)) {
          if (used.opus !== fast.opus) audio = await audioPart(fast.opus);
          used = { ...fast };
          attempt--; // not a failure of the service
          continue;
        }
        if (isQuota(e)) {
          if (isDailyQuota(e) || waits >= 5) {
            pace.exhausted.add(m); // try the next model, which has its own allowance
            break;
          }
          waits++;
          attempt--; // waiting for the allowance is not a failure of the service
          pace.limit = 1; // ask one part at a time from now on
          pace.until = Math.max(pace.until, Date.now() + retryDelay(e) * 1000);
          continue;
        }
        if (isBusy(e)) {
          if (attempt < 2) await sleep(4000 * (attempt + 1));
          continue; // retry, then move to the next model
        }
        if (isModelProblem(e)) break;
        throw e;
      }
    }
  }
  if (models.every((m) => pace.exhausted.has(m))) throw dailyQuotaError();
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

/**
 * Ask again for lines that are empty, untranslated or contain foreign letters. Bigger batches first, then a
 * few at a time for the stubborn ones. Lines that stay wrong are left for the user to see.
 */
async function fixLines(segments, { ai, models, fast, pace, extra, onStatus }) {
  for (const size of [40, 40, 5]) {
    const bad = segments.filter((s) => lineProblem(s));
    if (!bad.length) return;
    for (let i = 0; i < bad.length; i += size) {
      const batch = bad.slice(i, i + size);
      const lines = batch.map((s, id) => ({ id, original: s.original, khmer: s.khmer }));
      const list = await ask({
        ai, models, fast, pace, onStatus, responseSchema: fixSchema,
        label: `កំពុងកែឃ្លាដែលមិនទាន់ត្រឹមត្រូវ ${Math.min(i + size, bad.length)}/${bad.length}`,
        prompt: `These are lines of a Khmer dub. Each "khmer" is wrong: empty, not translated, or it contains
letters of another script (Thai, Chinese, …). Using "original" (the spoken line) and "khmer", write each line
as natural spoken Khmer for voice-over, with the same meaning and about the same length. ${KHMER_ONLY}
Use Khmer punctuation (។ ?), not Chinese punctuation.${extra ? `\nExtra instructions from the user: ${extra}` : ''}
Return a JSON array with the same ids.

${JSON.stringify(lines)}`,
      });
      for (const r of list || []) {
        const text = String(r.khmer || '').trim();
        if (batch[r.id] && !lineProblem({ khmer: text, original: batch[r.id].original }) && text) batch[r.id].khmer = text;
      }
    }
  }
}

/** For the "fix" button: returns a copy of the lines with the bad ones fixed where Gemini could. */
export async function fixKhmerLines({ apiKey, model, fallbacks = [], segments, extra, onStatus }) {
  if (!apiKey) throw new Error('សូមបញ្ចូល Gemini API key ជាមុនសិន។');
  const ai = new GoogleGenAI({ apiKey });
  const copy = segments.map((s) => ({ ...s }));
  try {
    await fixLines(copy, { ai, models: [...new Set([model, ...fallbacks])], fast: { opus: true, lowThinking: true }, pace: newPace(), extra, onStatus });
  } catch (e) {
    throw friendly(e);
  }
  return copy;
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
 * only: translate just these [from, to] ranges (the parts that failed last time) instead of everything.
 * onPart(lines, [from, to]): called as soon as each part is finished, so it can be saved right away.
 */
export async function transcribeAndTranslate({ apiKey, model, fallbacks = [], speech, duration, extra, onStatus, only, onPart }) {
  if (!apiKey) throw new Error('សូមបញ្ចូល Gemini API key ជាមុនសិន។');
  const ai = new GoogleGenAI({ apiKey });
  const models = [...new Set([model, ...fallbacks])];
  const total = Math.min(duration, speech.duration);
  const parts = only?.length
    ? only.flatMap(([a, b]) => splitAtPauses(speech, Math.max(0, a), Math.min(total, b), PART_SECONDS)).filter(([a, b]) => b - a > 0.3)
    : splitAtPauses(speech, 0, total, PART_SECONDS);
  const segments = [];
  const fast = { opus: true, lowThinking: true };
  const pace = newPace();
  const failed = [];
  let error;

  const translate = async (from, to, label) => {
    // Parts run side by side, so the lines before this one are only there if they happen to be finished.
    const context = segments.filter((s) => s.end <= from + 0.5 && s.end > from - 30)
      .sort((a, b) => a.start - b.start).slice(-4)
      .map((s) => `${s.original} → ${s.khmer}`).join('\n');
    const raw = await ask({
      ai, models, fast, pace, speech, from, to, label, onStatus, prompt: buildPrompt(to - from, extra, context),
    });
    if (raw) return alignToSpeech(speech, clean(raw, from, to), from, to);
    // The answer was cut off: ask again for smaller pieces.
    if (to - from < MIN_PART_SECONDS * 2) throw new Error('ចម្លើយរបស់ Gemini មិនពេញលេញ។');
    const out = [];
    for (const [a, b] of splitAtPauses(speech, from, to, (to - from) * 0.6)) out.push(...await translate(a, b, label));
    return out;
  };

  let done = 0;
  let next = 0;
  let stop = false;
  const worker = async (n) => {
    // After a "too many requests", the extra workers stop and one goes on alone.
    while (next < parts.length && (n < pace.limit || stop)) {
      const [from, to] = parts[next++];
      if (stop) { failed.push([from, to]); continue; }
      const label = () => `បានបកប្រែ ${done}/${parts.length} ផ្នែក`;
      try {
        const found = await translate(from, to, label());
        const lines = [...found];
        const gapsFailed = [];
        for (const [a, b] of findGaps(speech, found, from, to)) {
          try {
            lines.push(...await translate(a, b, `${label()} (ពិនិត្យកន្លែងបាត់)`));
          } catch (e) {
            error = friendly(e);
            gapsFailed.push([a, b]);
            if (isFatal(e)) { stop = true; break; }
          }
        }
        segments.push(...lines);
        failed.push(...gapsFailed);
        try { await onPart?.(lines, [from, to], gapsFailed); } catch (e) { console.warn(e); }
      } catch (e) {
        error = friendly(e);
        failed.push([from, to]);
        if (isFatal(e)) stop = true;
      }
      done++;
      onStatus?.(label());
    }
  };
  await Promise.all(Array.from({ length: Math.min(TRANSLATE_CONCURRENCY, parts.length) }, (_, n) => worker(n)));
  failed.sort((a, b) => a[0] - b[0]);
  segments.sort((a, b) => a.start - b.start);
  if (!segments.length && failed.length) throw error;
  if (!stop) {
    try {
      await fixLines(segments, { ai, models, fast, pace, extra, onStatus });
    } catch (e) { console.warn('Could not fix some lines:', e); }
  }
  return { segments, failed, error };
}
