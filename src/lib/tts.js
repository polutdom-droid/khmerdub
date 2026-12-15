export async function fetchTts({ text, voice, rate = 0, pitch = 0, azureKey = '', azureRegion = '', endpoint = '/api/tts' }) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, rate: Math.round(rate), pitch: Math.round(pitch), azureKey, azureRegion }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(`TTS: ${msg}`);
  }
  return res.arrayBuffer();
}

/** Run async jobs with a concurrency limit. */
export async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
