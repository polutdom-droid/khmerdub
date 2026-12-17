# KhmerDub — AI Khmer Video Dubbing

Dub any video into Khmer:

1. Gemini AI listens to the audio in parts of up to 2 minutes (and listens again where lines seem to be missing), splits it into timed lines, detects male/female speakers and translates to Khmer.
2. You review and edit the translation.
3. Each line is spoken by Edge TTS (free, no key, default — `api/edge-tts.py`), Gemini TTS (needs billing) or Azure Speech (ពិសិដ្ឋ Piseth / ស្រីមុំ Sreymom, needs an Azure key), auto-sped-up to fit the timing.
   Lines never overlap, and if some fail, pressing the button again only makes the missing ones.
4. The voice-over is mixed over the (quieter) original audio and put back into the video in your browser (ffmpeg.wasm).

5. Khmer subtitles can be burned into the picture (size, colour, position, outline or box, with a live preview),
   with the Khmer voice-over or with the original sound.

Exports: dubbed and/or subtitled **MP4**, dubbed **WAV**, Khmer **SRT** and original-language **SRT**.

## Deploy to Vercel (free)

1. Create a new GitHub repository and upload all the files in this folder.
2. Go to https://vercel.com/new, import the repository and press **Deploy**
   (Vercel detects Vite automatically; `api/tts.js` becomes the TTS server function).
3. (Optional, only for the Azure voice engine) Get an Azure Speech key (free F0 tier ≈ 500k characters/month): Azure Portal → Create → Speech → copy *Key 1* and *Region*.
   Either add them in Vercel → Project → Settings → Environment Variables as `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION`
   (then redeploy), or type them into the app.
4. Open your site, paste a Gemini API key from https://aistudio.google.com/apikey and start dubbing.

Or with the CLI: `npm i -g vercel && vercel --prod`.

## Updating Edge TTS

If the free voices stop working (Microsoft changes its service from time to time), raise the version in
`requirements.txt` to the newest `edge-tts` release (https://pypi.org/project/edge-tts/) and redeploy.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173  (Azure /api/tts works; for Edge TTS use `npx vercel dev`)
# optional: AZURE_SPEECH_KEY=... AZURE_SPEECH_REGION=southeastasia npm run dev
```

## Customise

- App name, tagline, voices, models: `src/config.js`
- Logo: `public/logo.svg`
- Colours: top of `src/styles.css`
- Gemini prompt: `src/lib/gemini.js`

## Notes

- The Gemini key is stored only in the user's browser (localStorage) and sent directly to Google.
- Voices come from the official Azure Speech REST API. If AZURE_SPEECH_KEY is set in Vercel, anyone using your site
  spends your quota — keep the site link private or leave the env vars empty so each user enters their own key.
- If a Gemini model is retired or unavailable for a key, the app automatically tries the next model in `src/config.js`.
- MP4 export downloads ffmpeg.wasm (~30 MB) once from jsDelivr. Very long/large videos may run out of browser memory;
  for those, download the WAV and combine it with your video editor.
