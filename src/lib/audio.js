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

/** Voices come with up to a second of silence around the speech. Returns null if there is no sound at all. */
export function trimSilence(buffer, threshold = 0.004) {
  const sr = buffer.sampleRate;
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const loud = (i) => chans.some((d) => Math.abs(d[i]) > threshold);
  let from = 0;
  let to = buffer.length - 1;
  while (from <= to && !loud(from)) from++;
  if (from > to) return null;
  while (!loud(to)) to--;
  from = Math.max(0, from - Math.round(0.03 * sr));
  to = Math.min(buffer.length, to + Math.round(0.08 * sr));
  const out = ctx().createBuffer(chans.length, to - from, sr);
  chans.forEach((d, c) => out.copyToChannel(d.subarray(from, to), c));
  return out;
}

/** Downmix + resample to 16 kHz mono — what Gemini listens to. */
export async function toSpeechBuffer(audioBuffer, sampleRate = 16000) {
  const length = Math.ceil(audioBuffer.duration * sampleRate);
  const off = new OfflineAudioContext(1, length, sampleRate);
  const src = off.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(off.destination);
  src.start();
  return off.startRendering();
}

/** WAV of the part between two times (seconds). */
export function sliceWav(buffer, from, to) {
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0).subarray(Math.floor(from * sr), Math.ceil(to * sr));
  return encodeWav({ numberOfChannels: 1, sampleRate: sr, length: data.length, getChannelData: () => data });
}

/** The same part as small Ogg/Opus audio (about 8× less to upload), or null if this browser cannot make it. */
export async function sliceOpus(buffer, from, to) {
  if (typeof AudioEncoder === 'undefined') return null;
  try {
    const { Output, OggOutputFormat, BufferTarget, AudioBufferSource, canEncodeAudio } = await import('mediabunny');
    const sr = buffer.sampleRate;
    const bitrate = 32000;
    if (!await canEncodeAudio('opus', { numberOfChannels: 1, sampleRate: sr, bitrate })) return null;
    const data = buffer.getChannelData(0).subarray(Math.floor(from * sr), Math.ceil(to * sr));
    const part = new AudioBuffer({ numberOfChannels: 1, length: data.length, sampleRate: sr });
    part.copyToChannel(data, 0);
    const output = new Output({ format: new OggOutputFormat(), target: new BufferTarget() });
    const source = new AudioBufferSource({ codec: 'opus', bitrate });
    output.addAudioTrack(source);
    await output.start();
    await source.add(part);
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'audio/ogg' });
  } catch (e) {
    console.warn('Opus encoding failed, sending WAV instead:', e);
    return null;
  }
}

/** Loudness (RMS) between two times. */
export function loudness(buffer, from, to) {
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0).subarray(Math.floor(from * sr), Math.ceil(to * sr));
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  return data.length ? Math.sqrt(sum / data.length) : 0;
}

/** Cut a time range into parts of at most `max` seconds, at the quietest moment so no word is split. */
export function splitAtPauses(buffer, from, to, max, search = max / 4) {
  const parts = [];
  let start = from;
  while (to - start > max) {
    let cut = start + max;
    let best = Infinity;
    for (let t = start + max - search; t <= start + max - 0.3; t += 0.1) {
      const l = loudness(buffer, t, t + 0.3);
      if (l < best) { best = l; cut = t + 0.15; }
    }
    parts.push([start, cut]);
    start = cut;
  }
  parts.push([start, to]);
  return parts;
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
