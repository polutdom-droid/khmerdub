// Gemini's times are often off by a second or two, and the error grows towards the end of a part.
// Here they are moved onto where people actually speak in the audio.

const FRAME = 0.02; // seconds

/**
 * For each 20 ms frame between `from` and `to`: is someone speaking?
 * Only the voice band (about 250–3500 Hz) is measured, so music and rumble count less.
 */
export function speechFrames(buffer, from, to) {
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0);
  const a = Math.max(0, Math.floor(from * sr));
  const b = Math.min(data.length, Math.ceil(to * sr));
  const step = Math.round(FRAME * sr);
  const n = Math.max(0, Math.floor((b - a) / step));
  const hp = Math.exp((-2 * Math.PI * 250) / sr);
  const lp = 1 - Math.exp((-2 * Math.PI * 3500) / sr);
  let prevX = 0; let h = 0; let l = 0;
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = a + f * step, end = i + step; i < end; i++) {
      const x = data[i];
      h = hp * (h + x - prevX); prevX = x;
      l += lp * (h - l);
      sum += l * l;
    }
    db[f] = 10 * Math.log10(sum / step + 1e-10);
  }
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(n * 0.15)] ?? -100;
  const top = sorted[Math.floor(n * 0.95)] ?? -100;
  const threshold = Math.max(floor + 6, floor + (top - floor) * 0.35, -55);
  const on = new Uint8Array(n);
  for (let f = 0; f < n; f++) on[f] = db[f] > threshold ? 1 : 0;
  // Fill short pauses inside words (< 0.2 s), then drop clicks (< 0.1 s).
  fill(on, 0, 10);
  fill(on, 1, 5);
  return on;
}

function fill(on, value, maxLen) {
  let f = 0;
  while (f < on.length) {
    if (on[f] !== value) { f++; continue; }
    let g = f;
    while (g < on.length && on[g] === value) g++;
    if (g - f < maxLen && f > 0 && g < on.length) on.fill(1 - value, f, g);
    f = g;
  }
}

/**
 * segments: lines of one part (absolute times), in time order. Returns new lines with better times.
 * 1. The whole part is shifted/stretched as one, where that clearly fits the speech better.
 * 2. Each line's start and end are moved to the nearest start/end of speech close by.
 */
export function alignToSpeech(buffer, segments, from, to) {
  if (!segments.length || to - from < 3) return segments;
  const on = speechFrames(buffer, from, to);
  const n = on.length;
  if (!n) return segments;
  const speechShare = on.reduce((s, v) => s + v, 0) / n;
  if (speechShare < 0.05 || speechShare > 0.95) return segments; // nothing to go by

  // Prefix sums of +1 (speech) / -1 (silence): a line covering speech scores high.
  const pre = new Float64Array(n + 1);
  for (let f = 0; f < n; f++) pre[f + 1] = pre[f] + (on[f] ? 1 : -1);
  const frameOf = (t) => Math.max(0, Math.min(n, Math.round((t - from) / FRAME)));
  const score = (shift, scale) => {
    let s = 0;
    for (const seg of segments) {
      const a = frameOf(from + (seg.start - from) * scale + shift);
      const b = frameOf(from + (seg.end - from) * scale + shift);
      if (b > a) s += pre[b] - pre[a];
    }
    return s;
  };

  const base = score(0, 1);
  let best = { shift: 0, scale: 1, s: base };
  for (let scale = 0.94; scale <= 1.0601; scale += 0.01) {
    for (let shift = -3; shift <= 3.001; shift += 0.05) {
      // A small preference for "no change", so noise alone does not move anything.
      const s = score(shift, scale) - (Math.abs(shift) * 2 + Math.abs(scale - 1) * 200);
      if (s > best.s) best = { shift, scale, s };
    }
  }
  const total = segments.reduce((s, seg) => s + Math.max(0, seg.end - seg.start), 0) / FRAME;
  // Only take it when it is clearly better (at least 5 % of the covered time).
  if (best.s - base < total * 0.05) best = { shift: 0, scale: 1 };
  const moved = segments.map((seg) => ({
    ...seg,
    start: from + (seg.start - from) * best.scale + best.shift,
    end: from + (seg.end - from) * best.scale + best.shift,
  }));

  const timeOf = (f) => from + f * FRAME;
  const isOn = (f) => f >= 0 && f < n && on[f] === 1;
  const out = [];
  for (let i = 0; i < moved.length; i++) {
    const seg = moved[i];
    const prevEnd = out[i - 1]?.end ?? from;
    const nextStart = moved[i + 1]?.start ?? to;
    let a = frameOf(seg.start);
    // Start: on the beginning of the nearest stretch of speech (within 0.8 s).
    let found = -1;
    for (let d = 0; d <= 40; d++) {
      for (const f of [a - d, a + d]) {
        if (f < 1 || f >= n || found >= 0) continue;
        if (isOn(f) && !isOn(f - 1) && timeOf(f) >= prevEnd - 0.05) found = f;
      }
      if (found >= 0) break;
    }
    // Already inside speech that started long before: leave it (a new sentence without a pause).
    if (found >= 0 && !(isOn(a) && isOn(a - 1) && Math.abs(found - a) > 15)) a = found;
    let start = Math.max(prevEnd, Math.min(timeOf(a), to - 0.3));

    // End: where that speech stops (within 0.8 s), but not into the next line.
    let b = frameOf(seg.end);
    if (isOn(b)) {
      let f = b;
      while (f < n && isOn(f) && f - b < 40) f++;
      if (!isOn(f)) b = f;
    } else {
      let f = b;
      while (f > 0 && !isOn(f - 1) && b - f < 40) f--;
      if (isOn(f - 1)) b = f;
    }
    let end = Math.min(timeOf(b) + 0.1, nextStart, to);
    if (end - start < 0.4) end = Math.min(start + Math.max(0.4, seg.end - seg.start), to);
    if (end <= start) { start = seg.start; end = seg.end; }
    out.push({ ...seg, start, end });
  }
  // Hundredths of a second are plenty, and easier to read and edit.
  return out.map((s) => ({ ...s, start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100 }));
}
