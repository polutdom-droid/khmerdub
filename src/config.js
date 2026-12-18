// Change the app's name and defaults here.
export const APP_NAME = 'KhmerDub';
export const APP_TAGLINE = 'បកប្រែ និង Dub វីដេអូជាភាសាខ្មែរដោយ AI';

export const VOICES = [
  { id: 'km-KH-PisethNeural', label: 'ពិសិដ្ឋ (Piseth) — ប្រុស' },
  { id: 'km-KH-SreymomNeural', label: 'ស្រីមុំ (Sreymom) — ស្រី' },
];

// If the chosen model fails (retired / not available for this key), the next ones are tried.
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'];
export const DEFAULT_MODEL = 'gemini-3.8-flash';

// Azure Speech regions (free F0 tier works in all of them).
export const AZURE_REGIONS = ['southeastasia', 'eastasia', 'eastus', 'westeurope', 'japaneast', 'australiaeast'];

// Number of TTS requests sent at the same time.
export const TTS_CONCURRENCY = { edge: 8, azure: 3, gemini: 2 };

// Number of parts of the audio translated at the same time.
export const TRANSLATE_CONCURRENCY = 3;

// Voice engines. Gemini uses the same Gemini key; Azure needs its own key.
export const GEMINI_TTS_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
export const GEMINI_VOICES = [
  { id: 'Orus', label: 'Orus — ប្រុស (រឹងមាំ)', gender: 'male' },
  { id: 'Charon', label: 'Charon — ប្រុស (ពន្យល់)', gender: 'male' },
  { id: 'Puck', label: 'Puck — ប្រុស (រស់រវើក)', gender: 'male' },
  { id: 'Fenrir', label: 'Fenrir — ប្រុស (រំភើប)', gender: 'male' },
  { id: 'Gacrux', label: 'Gacrux — (ចាស់ទុំ)', gender: 'any' },
  { id: 'Kore', label: 'Kore — ស្រី (រឹងមាំ)', gender: 'female' },
  { id: 'Aoede', label: 'Aoede — ស្រី (ស្រាល)', gender: 'female' },
  { id: 'Leda', label: 'Leda — ស្រី (ក្មេង)', gender: 'female' },
  { id: 'Zephyr', label: 'Zephyr — ស្រី (ភ្លឺ)', gender: 'female' },
  { id: 'Sulafat', label: 'Sulafat — (កក់ក្តៅ)', gender: 'any' },
];

// Font for subtitles burned into the video, and the Google Fonts stylesheet it comes from
// (loaded when subtitles are first drawn).
export const SUBTITLE_FONT = 'Siemreap';
export const SUBTITLE_FONT_CSS = 'https://fonts.googleapis.com/css2?family=Siemreap&display=swap';
