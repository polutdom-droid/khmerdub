// Audio helpers: decode media, make a small WAV for Gemini, encode WAV, mix the dub.

import { isPhone } from './device.js';

let sharedCtx;
function ctx() {
  // On phones voices are kept at 24 kHz (what the voice services send): half the memory.
  if (!sharedCtx) sharedCtx = isPhone ? new OfflineAudioContext(1, 1, 24000) : new (window.AudioContext || window.webkitAudioContext)();
  return sharedCtx;
}

const UNREADABLE = 'មិនអាចអានសំឡេងពីឯកសារនេះបានទេ (browser មិនគាំទ្រ codec នេះ)។ សាកប្រើ MP4 (H.264/AAC)។';

export async function decodeMedia(file, onProgress) {
  if (isPhone) {
    try {
      const small = await decodeSmall(file, onProgress);
      if (small) return small;
    } catch (e) {
      console.warn('Low-memory decoding failed:', e);
    }
    // Reading a big file whole would make the phone close the page.
    if (file.size > 300e6) throw new Error(`${UNREADABLE} ឯកសារនេះធំពេកសម្រាប់ទូរស័ព្ទ — សាកវីដេអូខ្លីជាង ឬប្រើកុំព្យូទ័រ។`);
  }
  try {
    return await ctx().decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(UNREADABLE);
  }
}

/**
 * The sound of a video as mono at a low rate, without ever holding the whole file or the full-quality sound
 * in memory. Returns null when this browser cannot do it.
 */
async function decodeSmall(file, onProgress) {
  const { Input, Output, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, AudioSampleSink, EncodedPacketSink, EncodedAudioPacketSource } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error('No sound in this file');
  const duration = await input.computeDuration();
  const rate = duration > 1800 ? 16000 : 24000;

  if (await track.canDecode().catch(() => false)) {
    const out = new AudioBuffer({ numberOfChannels: 1, length: Math.ceil(duration * rate), sampleRate: rate });
    const data = out.getChannelData(0);
    for await (const sample of new AudioSampleSink(track).samples()) {
      const { numberOfFrames: n, numberOfChannels: channels, sampleRate: sr, timestamp } = sample;
      const mono = new Float32Array(n);
      const one = new Float32Array(n);
      for (let c = 0; c < channels; c++) {
        sample.copyTo(one, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) mono[i] += one[i] / channels;
      }
      sample.close();
      addResampled(data, rate, mono, sr, timestamp);
      onProgress?.(Math.min(1, timestamp / duration));
    }
    return out;
  }

  // Older iPhones cannot decode piece by piece: take only the sound out of the file and decode that.
  const codec = await track.getCodec();
  if (!['aac', 'mp3'].includes(codec)) return null;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  await output.start();
  const decoderConfig = await track.getDecoderConfig();
  let first = true;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    await source.add(packet, first ? { decoderConfig } : undefined);
    first = false;
    onProgress?.(Math.min(1, packet.timestamp / duration));
  }
  await output.finalize();
  const full = await new OfflineAudioContext(1, 1, rate).decodeAudioData(output.target.buffer);
  if (full.numberOfChannels === 1) return full;
  const mono = new AudioBuffer({ numberOfChannels: 1, length: full.length, sampleRate: full.sampleRate });
  const m = mono.getChannelData(0);
  for (let c = 0; c < full.numberOfChannels; c++) {
    const d = full.getChannelData(c);
    for (let i = 0; i < d.length; i++) m[i] += d[i] / full.numberOfChannels;
  }
  return mono;
}

/**
 * Add `input` (starting at `time` seconds) to `out` at a lower rate. Every input sample is shared between the
 * output samples it overlaps, so pieces that follow each other join without a seam.
 */
export function addResampled(out, outRate, input, inRate, time) {
  const step = outRate / inRate;
  if (step > 1) { // already lower than what we keep: read between the samples
    const from = Math.max(0, Math.ceil(time * outRate));
    const to = Math.min(out.length, Math.ceil((time + input.length / inRate) * outRate));
    for (let o = from; o < to; o++) {
      const p = Math.max(0, (o / outRate - time) * inRate);
      const i = Math.min(input.length - 1, Math.floor(p));
      const next = input[Math.min(input.length - 1, i + 1)];
      out[o] = input[i] + (next - input[i]) * (p - i);
    }
    return;
  }
  // Snapped to the input's own sample grid: file times are rounded, and gaps would be heard as clicks.
  const base = Math.round(time * inRate);
  for (let i = 0; i < input.length; i++) {
    const a = (base + i) * step;
    const b = a + step;
    const o = Math.floor(a);
    if (o < 0 || o >= out.length) continue;
    if (b <= o + 1) out[o] += input[i] * step;
    else {
      out[o] += input[i] * (o + 1 - a);
      if (o + 1 < out.length) out[o + 1] += input[i] * (b - o - 1);
    }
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
  if (audioBuffer.numberOfChannels === 1 && audioBuffer.sampleRate === sampleRate) return audioBuffer;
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

function wavHeader(numCh, sr, dataSize) {
  const v = new DataView(new ArrayBuffer(44));
  const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, numCh, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * numCh * 2, true); v.setUint16(32, numCh * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, dataSize, true);
  return v.buffer;
}

function toPcm(audioBuffer) {
  const numCh = audioBuffer.numberOfChannels;
  const frames = audioBuffer.length;
  const pcm = new Int16Array(frames * numCh);
  for (let c = 0; c < numCh; c++) {
    const d = audioBuffer.getChannelData(c);
    for (let i = 0; i < frames; i++) {
      const s = Math.max(-1, Math.min(1, d[i]));
      pcm[i * numCh + c] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
  }
  return pcm;
}

export function encodeWav(audioBuffer) {
  const pcm = toPcm(audioBuffer);
  return new Blob([wavHeader(audioBuffer.numberOfChannels, audioBuffer.sampleRate, pcm.byteLength), pcm], { type: 'audio/wav' });
}

/**
 * Mix the original track (quiet) with dubbed clips into a WAV, one minute at a time so that long videos
 * do not need gigabytes of memory.
 * clips: [{ start, buffer, playbackRate }]
 */
export async function mixDub({ original, clips, duration, bgVolume = 0.15, dubVolume = 1, chunk = 60 }) {
  const sr = 44100;
  const numCh = isPhone ? 1 : 2;
  const total = Math.ceil(duration * sr);
  const parts = [];
  for (let from = 0; from < total; from += chunk * sr) {
    const length = Math.min(chunk * sr, total - from);
    const t0 = from / sr;
    const t1 = t0 + length / sr;
    const off = new OfflineAudioContext(numCh, length, sr);
    const play = (buffer, start, rate, volume) => {
      if (start >= t1 || start + buffer.duration / rate <= t0) return;
      const g = off.createGain();
      g.gain.value = volume;
      g.connect(off.destination);
      const s = off.createBufferSource();
      s.buffer = buffer;
      s.playbackRate.value = rate;
      s.connect(g);
      s.start(Math.max(0, start - t0), Math.max(0, t0 - start) * rate);
    };
    if (original && bgVolume > 0) play(original, 0, 1, bgVolume);
    for (const c of clips) if (c.buffer) play(c.buffer, Math.max(0, c.start), c.playbackRate || 1, dubVolume);
    parts.push(new Blob([toPcm(await off.startRendering())]));
  }
  return new Blob([wavHeader(numCh, sr, total * numCh * 2), ...parts], { type: 'audio/wav' });
}
