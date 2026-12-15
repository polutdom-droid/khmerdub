import { GoogleGenAI, Type, createPartFromUri } from '@google/genai';

const INLINE_LIMIT = 14 * 1024 * 1024; // keep inline requests under Gemini's 20 MB cap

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

function buildPrompt(duration, extra) {
  return `You are a professional dubbing translator for Khmer (Cambodian) audiences.
Listen to the attached audio (total length ${duration.toFixed(1)} seconds).

1. Transcribe every spoken line and split it into segments of roughly 2–10 seconds, cutting at natural pauses.
2. For each segment give accurate start and end times in seconds (decimals allowed), relative to the start of the audio.
3. Detect whether the speaker of that segment sounds male or female.
4. Translate each segment into natural, conversational spoken Khmer, suitable for voice-over.
   Khmer speech is usually longer than the source language, so keep the translation concise enough
   to be spoken within the segment's duration. Write numbers the way they are spoken.
5. Skip music, silence and non-speech sounds. If there is no speech at all, return an empty array.
${extra ? `\nExtra instructions from the user: ${extra}\n` : ''}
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

export async function transcribeAndTranslate({ apiKey, model, fallbacks = [], wavBlob, duration, extra, onStatus }) {
  if (!apiKey) throw new Error('សូមបញ្ចូល Gemini API key ជាមុនសិន។');
  const ai = new GoogleGenAI({ apiKey });

  let audioPart;
  let uploaded;
  if (wavBlob.size <= INLINE_LIMIT) {
    onStatus?.('កំពុងផ្ញើសំឡេងទៅ Gemini…');
    audioPart = { inlineData: { mimeType: 'audio/wav', data: await blobToBase64(wavBlob) } };
  } else {
    onStatus?.('កំពុង upload សំឡេងទៅ Gemini…');
    uploaded = await ai.files.upload({ file: wavBlob, config: { mimeType: 'audio/wav' } });
    while (uploaded.state === 'PROCESSING') {
      await sleep(2000);
      uploaded = await ai.files.get({ name: uploaded.name });
    }
    if (uploaded.state === 'FAILED') throw new Error('Gemini មិនអាចដំណើរការឯកសារសំឡេងបានទេ។');
    audioPart = createPartFromUri(uploaded.uri, uploaded.mimeType);
  }

  try {
    const candidates = [...new Set([model, ...fallbacks])];
    let res;
    let lastErr;
    outer: for (const m of candidates) {
      for (let attempt = 0; attempt < 3; attempt++) {
        onStatus?.(
          attempt === 0
            ? `Gemini (${m}) កំពុងស្តាប់ និងបកប្រែ… (អាចចំណាយពេលមួយភ្លែត)`
            : `Gemini (${m}) រវល់ខ្លាំង — កំពុងព្យាយាមម្តងទៀត (${attempt + 1}/3)…`
        );
        try {
          res = await ai.models.generateContent({
            model: m,
            contents: [{ role: 'user', parts: [audioPart, { text: buildPrompt(duration, extra) }] }],
            config: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.3 },
          });
          break outer;
        } catch (e) {
          lastErr = e;
          if (isBusy(e)) {
            if (attempt < 2) await sleep(4000 * (attempt + 1));
            continue; // retry, then move to the next model
          }
          if (isModelProblem(e)) continue outer;
          throw friendly(e);
        }
      }
    }
    if (!res) throw friendly(lastErr);
    const raw = JSON.parse(res.text || '[]');
    return raw
      .map((s) => ({
        start: Math.max(0, Number(s.start) || 0),
        end: Math.min(duration, Number(s.end) || 0),
        gender: s.gender === 'female' ? 'female' : 'male',
        original: String(s.original || ''),
        khmer: String(s.khmer || ''),
      }))
      .filter((s) => s.khmer.trim() && s.end > s.start)
      .sort((a, b) => a.start - b.start);
  } finally {
    if (uploaded?.name) ai.files.delete({ name: uploaded.name }).catch(() => {});
  }
}
