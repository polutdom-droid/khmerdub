// Change the app's name and defaults here.
export const APP_NAME = 'KhmerDub';
export const APP_TAGLINE = 'បកប្រែ និង Dub វីដេអូជាភាសាខ្មែរដោយ AI';

export const VOICES = [
  { id: 'km-KH-PisethNeural', label: 'ពិសិដ្ឋ (Piseth) — ប្រុស' },
  { id: 'km-KH-SreymomNeural', label: 'ស្រីមុំ (Sreymom) — ស្រី' },
];

export const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'];
export const DEFAULT_MODEL = 'gemini-2.5-flash';

// Number of TTS requests sent at the same time.
export const TTS_CONCURRENCY = 3;
