// Voice generation for all lines, and placing them on the timeline without overlaps.
import { decodeBytes, trimSilence } from './audio.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIVE_UP_AFTER = 5; // failures in a row: the service is down or the quota is used up
const PAUSE = 0.05; // shortest silence between two lines, in seconds

// A wrong key or a missing server function fails the same way for every line.
const isFatal = (e) => /\bkey\b|billing|PERMISSION_DENIED|HTTP 40[1345]\b/i.test(String(e?.message || e));

/**
 * lines: [{ id, text, start, slot, key, ... }]; speak(line, rate) returns encoded audio.
 * Finished clips stay in `cache` (a Map), so a second run only asks for what failed or changed.
 * Returns { clips: Map id → AudioBuffer, failed: Set of ids, error }.
 */
export async function generateClips({ lines, speak, cache, concurrency, baseRate, canSpeedUp, attempts = 3, onProgress, waits = [1500, 4000] }) {
  const clips = new Map();
  const failed = new Set();
  let error;
  let stop = false;
  let inARow = 0;
  let next = 0;

  const request = async (line, rate) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const buffer = trimSilence(await decodeBytes(await speak(line, rate)));
        if (!buffer) throw new Error('សំឡេងទទេ');
        return buffer;
      } catch (e) {
        if (stop || isFatal(e) || attempt >= attempts - 1) throw e;
        await sleep(waits[Math.min(attempt, waits.length - 1)]);
      }
    }
  };

  const make = async (line) => {
    const buffer = await request(line, baseRate);
    if (!canSpeedUp || buffer.duration <= line.slot * 1.03) return buffer;
    const rate = Math.min(60, baseRate + Math.ceil((buffer.duration / line.slot - 1) * (100 + baseRate)) + 3);
    if (rate <= baseRate) return buffer;
    try { return await request(line, rate); } catch { return buffer; } // the slower take is better than none
  };

  const worker = async () => {
    while (next < lines.length) {
      const line = lines[next++];
      if (cache.has(line.key)) clips.set(line.id, cache.get(line.key));
      else if (stop) failed.add(line.id);
      else {
        try {
          const buffer = await make(line);
          cache.set(line.key, buffer);
          clips.set(line.id, buffer);
          inARow = 0;
        } catch (e) {
          failed.add(line.id);
          error = e;
          if (isFatal(e) || ++inARow >= GIVE_UP_AFTER) stop = true;
        }
      }
      onProgress?.(clips.size + failed.size);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, worker));

  // Forget lines that were edited or deleted.
  const used = new Set(lines.map((l) => l.key));
  for (const k of cache.keys()) if (!used.has(k)) cache.delete(k);
  return { clips, failed, error };
}

/**
 * items: [{ id, start, buffer }] in time order. A line that is still too long is sped up (to maxSpeed at most),
 * and the next one waits for it to finish instead of talking over it.
 */
export function placeClips(items, { duration, speed = 1, maxSpeed = 1, fit = true }) {
  let free = 0;
  return items.map((c, i) => {
    const start = Math.max(c.start, free);
    const room = (items[i + 1]?.start ?? duration) - start - PAUSE;
    let playbackRate = speed;
    if (fit && c.buffer.duration / speed > room) {
      playbackRate = Math.max(speed, room > 0 ? Math.min(maxSpeed, c.buffer.duration / room) : maxSpeed);
    }
    const end = start + c.buffer.duration / playbackRate;
    free = end + PAUSE;
    return { id: c.id, start, end, buffer: c.buffer, playbackRate, late: start - c.start, cut: end > duration + 0.1 };
  });
}
