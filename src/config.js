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
export const TTS_CONCURRENCY = 3;
