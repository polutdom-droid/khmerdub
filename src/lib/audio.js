// Audio helpers: decode media, make a small WAV for Gemini, encode WAV, mix the dub.

let sharedCtx;
function ctx() {
  if (!sharedCtx) sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
  return sharedCtx;
}

export async function decodeMedia(file) {
  const buf = await file.arrayBuffer();
  try {
    return await ctx().decodeAudioData(buf);
  } catch {
    throw new Error('មិនអាចអានសំឡេងពីឯកសារនេះបានទេ (browser មិនគាំទ្រ codec នេះ)។ សាកប្រើ MP4 (H.264/AAC)។');
  }
}

export async function decodeBytes(arrayBuffer) {
  return ctx().decodeAudioData(arrayBuffer);
}

/** Downmix + resample to 16 kHz mono — small enough to send to Gemini. */
export async function toSpeechWav(audioBuffer, sampleRate = 16000) {
  const length = Math.ceil(audioBuffer.duration * sampleRate);
  const off = new OfflineAudioContext(1, length, sampleRate);
  const src = off.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered);
}

export function encodeWav(audioBuffer) {
  const numCh = audioBuffer.numberOfChannels;
  const sr = audioBuffer.sampleRate;
  const frames = audioBuffer.length;
  const dataSize = frames * numCh * 2;
  const out = new ArrayBuffer(44 + dataSize);
  const v = new DataView(out);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, numCh, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * numCh * 2, true); v.setUint16(32, numCh * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, dataSize, true);
  const chans = [];
  for (let c = 0; c < numCh; c++) chans.push(audioBuffer.getChannelData(c));
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([out], { type: 'audio/wav' });
}

/**
 * Mix the original track (quiet) with dubbed clips.
 * clips: [{ start, buffer, playbackRate }]
 */
export async function mixDub({ original, clips, duration, bgVolume = 0.15, dubVolume = 1 }) {
  const sr = 44100;
  const off = new OfflineAudioContext(2, Math.ceil(duration * sr), sr);

  if (original && bgVolume > 0) {
    const g = off.createGain();
    g.gain.value = bgVolume;
    g.connect(off.destination);
    const s = off.createBufferSource();
    s.buffer = original;
    s.connect(g);
    s.start(0);
  }

  const dubGain = off.createGain();
  dubGain.gain.value = dubVolume;
  dubGain.connect(off.destination);
  for (const c of clips) {
    if (!c.buffer) continue;
    const s = off.createBufferSource();
    s.buffer = c.buffer;
    s.playbackRate.value = c.playbackRate || 1;
    s.connect(dubGain);
    s.start(Math.max(0, c.start));
  }
  return off.startRendering();
}
