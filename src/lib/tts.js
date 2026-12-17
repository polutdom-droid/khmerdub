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
