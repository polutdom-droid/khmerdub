// Voice generation for all lines, and placing them on the timeline without overlaps.
import { decodeBytes, trimSilence } from './audio.js';
import { isNetworkError, waitForInternet } from './net.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIVE_UP_AFTER = 5; // failures in a row: the service is down or the quota is used up
const PAUSE = 0.05; // shortest silence between two lines, in seconds

// A wrong key or a missing server function fails the same way for every line.
const isFatal = (e) => /\bkey\b|billing|PERMISSION_DENIED|HTTP 40[1345]\b/i.test(String(e?.message || e));

/**
 * lines: [{ id, text, slot, key, speaker }]; speak(line, rate) returns encoded audio.
 * Finished clips stay in `cache` (a Map), so a second run only asks for what failed or changed.
 * Returns { clips: Map id → AudioBuffer, failed: Set of ids, error }.
 */
export async function generateClips({ lines, speak, cache, concurrency, baseRate, canSpeedUp, attempts = 3, onProgress, onStatus, waits = [1500, 4000] }) {
  const clips = new Map();
  const failed = new Set();
  let error;
  let stop = false;
  let inARow = 0;
  let next = 0;

  // How fast each voice reads (characters per second at normal speed), learned from finished lines,
  // so a line that needs to be faster is asked for at the right speed straight away instead of twice.
  const seen = new Map();
  const learn = (line, rate, seconds) => {
    const s = seen.get(line.speaker) || { chars: 0, seconds: 0, n: 0 };
    s.chars += line.text.length; s.seconds += seconds * (1 + rate / 100); s.n++;
    seen.set(line.speaker, s);
  };
  const fitRate = (line, normalSeconds) => Math.max(baseRate, Math.min(60, Math.ceil((normalSeconds / line.slot - 1) * 100) + 3));
  const guessRate = (line) => {
    const s = seen.get(line.speaker);
    return canSpeedUp && s?.n >= 3 ? fitRate(line, (line.text.length * s.seconds) / s.chars) : baseRate;
  };

  let offline = 0; // shared: all lines wait for the same connection
  const request = async (line, rate) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const buffer = trimSilence(await decodeBytes(await speak(line, rate)));
        if (!buffer) throw new Error('សំឡេងទទេ');
        offline = 0;
        return buffer;
      } catch (e) {
        // No internet: wait for it (up to about an hour) and ask again; this is not the line's fault.
        if (!stop && isNetworkError(e) && offline < 120 * concurrency) {
          await waitForInternet(offline++, onStatus);
          attempt--;
          continue;
        }
        if (stop || isFatal(e) || attempt >= attempts - 1) throw e;
        await sleep(waits[Math.min(attempt, waits.length - 1)]);
      }
    }
  };

  const make = async (line) => {
    const first = guessRate(line);
    const buffer = await request(line, first);
    if (!canSpeedUp) return buffer;
    learn(line, first, buffer.duration);
    // Small leftovers are fitted while mixing; only ask again when it is clearly too long.
    if (buffer.duration <= line.slot * (first > baseRate ? 1.1 : 1.03)) return buffer;
    const rate = fitRate(line, buffer.duration * (1 + first / 100));
    if (rate <= first) return buffer;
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
