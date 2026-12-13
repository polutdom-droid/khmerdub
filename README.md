# KhmerDub — AI Khmer Video Dubbing

Dub any video into Khmer:

1. Gemini AI listens to the audio, splits it into timed lines, detects male/female speakers and translates to Khmer.
2. You review and edit the translation.
3. Microsoft Edge neural voices (ពិសិដ្ឋ Piseth / ស្រីមុំ Sreymom) speak each line, auto-sped-up to fit the timing.
4. The voice-over is mixed over the (quieter) original audio and put back into the video in your browser (ffmpeg.wasm).

Exports: dubbed **MP4**, dubbed **WAV**, Khmer **SRT** and original-language **SRT**.

## Deploy to Vercel (free)

1. Create a new GitHub repository and upload all the files in this folder.
2. Go to https://vercel.com/new, import the repository and press **Deploy**
   (Vercel detects Vite automatically; `api/tts.js` becomes the TTS server function).
3. Open your site, paste a Gemini API key from https://aistudio.google.com/apikey and start dubbing.

Or with the CLI: `npm i -g vercel && vercel --prod`.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173  (the /api/tts route works in dev too)
```

## Customise

- App name, tagline, voices, models: `src/config.js`
- Logo: `public/logo.svg`
- Colours: top of `src/styles.css`
- Gemini prompt: `src/lib/gemini.js`

## Notes

- The Gemini key is stored only in the user's browser (localStorage) and sent directly to Google.
- Edge TTS is an unofficial Microsoft endpoint; if Microsoft changes it, update `CHROMIUM_FULL_VERSION`
  in `api/tts.js` (match the latest version used by the Python `edge-tts` project).
- MP4 export downloads ffmpeg.wasm (~30 MB) once from jsDelivr. Very long/large videos may run out of browser memory;
  for those, download the WAV and combine it with your video editor.
