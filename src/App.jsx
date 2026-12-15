import { useEffect, useMemo, useRef, useState } from 'react';
import { APP_NAME, APP_TAGLINE, VOICES, GEMINI_MODELS, DEFAULT_MODEL, TTS_CONCURRENCY, AZURE_REGIONS, GEMINI_VOICES } from './config.js';
import { geminiTts } from './lib/geminiTts.js';
import { decodeMedia, decodeBytes, toSpeechWav, encodeWav, mixDub } from './lib/audio.js';
import { transcribeAndTranslate } from './lib/gemini.js';
import { fetchTts, pool } from './lib/tts.js';
import { toSrt, downloadBlob } from './lib/srt.js';

const load = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const fmt = (s) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};
const baseName = (f) => (f?.name || 'video').replace(/\.[^.]+$/, '');

export default function App() {
  const [apiKey, setApiKey] = useState(() => load('kd_key', ''));
  const [model, setModel] = useState(() => {
    const m = load('kd_model', DEFAULT_MODEL);
    return /^gemini-(1|2)\./.test(m) ? DEFAULT_MODEL : m; // old models are closed to new users
  });
  const [extra, setExtra] = useState(() => load('kd_extra', ''));
  const [showKey, setShowKey] = useState(false);
  const [azureKey, setAzureKey] = useState(() => load('kd_azkey', ''));
  const [azureRegion, setAzureRegion] = useState(() => load('kd_azregion', 'southeastasia'));

  const [file, setFile] = useState(null);
  const [fileUrl, setFileUrl] = useState('');
  const [isVideo, setIsVideo] = useState(false);
  const originalRef = useRef(null); // decoded AudioBuffer of the upload

  const [segments, setSegments] = useState([]);
  const [engine, setEngine] = useState(() => load('kd_engine2', 'edge'));
  const [maleVoice, setMaleVoice] = useState(VOICES[0].id);
  const [femaleVoice, setFemaleVoice] = useState(VOICES[1].id);
  const [gMale, setGMale] = useState(() => load('kd_gmale', 'Orus'));
  const [gFemale, setGFemale] = useState(() => load('kd_gfemale', 'Kore'));
  const [baseRate, setBaseRate] = useState(0);
  const [malePitch, setMalePitch] = useState(0);
  const [femalePitch, setFemalePitch] = useState(0);
  const [bgVolume, setBgVolume] = useState(15);
  const [autoFit, setAutoFit] = useState(true);

  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);

  const [mixBlob, setMixBlob] = useState(null);
  const [mixUrl, setMixUrl] = useState('');
  const [outVideoUrl, setOutVideoUrl] = useState('');
  const outVideoBlob = useRef(null);

  useEffect(() => save('kd_key', apiKey), [apiKey]);
  useEffect(() => save('kd_model', model), [model]);
  useEffect(() => save('kd_extra', extra), [extra]);
  useEffect(() => save('kd_azkey', azureKey), [azureKey]);
  useEffect(() => save('kd_engine2', engine), [engine]);
  useEffect(() => save('kd_gmale', gMale), [gMale]);
  useEffect(() => save('kd_gfemale', gFemale), [gFemale]);
  useEffect(() => save('kd_azregion', azureRegion), [azureRegion]);

  const duration = originalRef.current?.duration || 0;

  function resetOutputs() {
    if (mixUrl) URL.revokeObjectURL(mixUrl);
    if (outVideoUrl) URL.revokeObjectURL(outVideoUrl);
    setMixBlob(null); setMixUrl(''); setOutVideoUrl(''); outVideoBlob.current = null;
  }

  async function onPick(f) {
    if (!f) return;
    setError(''); setSegments([]); resetOutputs();
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    setFile(f);
    setFileUrl(URL.createObjectURL(f));
    setIsVideo(f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name));
    setBusy('decode'); setStatus('កំពុងអានសំឡេងពីឯកសារ…');
    try {
      originalRef.current = await decodeMedia(f);
      setStatus(`រួចរាល់ — រយៈពេល ${fmt(originalRef.current.duration)}`);
    } catch (e) {
      originalRef.current = null;
      setError(e.message); setStatus('');
    } finally { setBusy(''); }
  }

  async function onTranslate() {
    if (!originalRef.current) return;
    setError(''); resetOutputs(); setBusy('translate');
    try {
      setStatus('កំពុងរៀបចំសំឡេង…');
      const wav = await toSpeechWav(originalRef.current);
      const segs = await transcribeAndTranslate({
        apiKey: apiKey.trim(), model: model.trim() || DEFAULT_MODEL, fallbacks: GEMINI_MODELS, wavBlob: wav,
        duration: originalRef.current.duration, extra, onStatus: setStatus,
      });
      setSegments(segs.map((s, i) => ({ ...s, id: `${Date.now()}-${i}` })));
      setStatus(segs.length ? `បានបកប្រែ ${segs.length} ឃ្លា។ អ្នកអាចកែអត្ថបទខាងក្រោមមុនបង្កើតសំឡេង។` : 'រកមិនឃើញការនិយាយក្នុងឯកសារនេះទេ។');
    } catch (e) {
      setError(e.message || String(e)); setStatus('');
    } finally { setBusy(''); }
  }

  function update(id, patch) {
    setSegments((ss) => ss.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }
  function remove(id) { setSegments((ss) => ss.filter((s) => s.id !== id)); }
  function addRow() {
    const last = segments[segments.length - 1];
    const start = last ? last.end + 0.2 : 0;
    setSegments((ss) => [...ss, { id: `${Date.now()}`, start, end: Math.min(duration || start + 3, start + 3), gender: 'male', original: '', khmer: '' }]);
  }

  async function onDub() {
    const segs = segments.filter((s) => s.khmer.trim());
    if (!segs.length) return;
    setError(''); resetOutputs(); setBusy('dub'); setProgress(0);
    let done = 0;
    try {
      const useGemini = engine === 'gemini';
      const clips = await pool(segs, useGemini ? 2 : TTS_CONCURRENCY, async (s, i) => {
        const female = s.gender === 'female';
        const next = segs[i + 1];
        const slot = Math.max(0.5, (next ? next.start : duration) - s.start);
        let buffer;
        let playbackRate = 1;
        if (useGemini) {
          // Gemini has no numeric speed setting: speed is applied while mixing.
          buffer = await decodeBytes(await geminiTts({ apiKey: apiKey.trim(), text: s.khmer, voice: female ? gFemale : gMale }));
          playbackRate = 1 + baseRate / 100;
          if (autoFit && buffer.duration / playbackRate > slot * 1.03) {
            playbackRate = Math.min(1.35, buffer.duration / slot);
          }
        } else {
          const voice = female ? femaleVoice : maleVoice;
          const pitch = female ? femalePitch : malePitch;
          const tts = (r) => fetchTts({
            text: s.khmer, voice, rate: r, pitch, azureKey: azureKey.trim(), azureRegion,
            endpoint: engine === 'edge' ? '/api/edge-tts' : '/api/tts',
          });
          let rate = baseRate;
          buffer = await decodeBytes(await tts(rate));
          if (autoFit && buffer.duration > slot * 1.03) {
            // Speak faster so the line fits before the next one starts.
            const needed = Math.ceil((buffer.duration / slot - 1) * (100 + rate)) + 3;
            const newRate = Math.min(60, rate + needed);
            if (newRate > rate) {
              rate = newRate;
              buffer = await decodeBytes(await tts(rate));
            }
            if (buffer.duration > slot * 1.03) playbackRate = Math.min(1.2, buffer.duration / slot);
          }
        }
        done++; setProgress(done / segs.length);
        setStatus(`កំពុងបង្កើតសំឡេង ${done}/${segs.length}…`);
        return { start: s.start, buffer, playbackRate };
      });
      setStatus('កំពុងលាយសំឡេង…');
      const mixed = await mixDub({ original: originalRef.current, clips, duration, bgVolume: bgVolume / 100 });
      const blob = encodeWav(mixed);
      setMixBlob(blob); setMixUrl(URL.createObjectURL(blob));
      setStatus('សំឡេង Dub រួចរាល់! ស្តាប់សាកល្បង ឬ Export ជាវីដេអូខាងក្រោម។');
    } catch (e) {
      setError(e.message || String(e)); setStatus('');
    } finally { setBusy(''); }
  }

  async function onExportVideo() {
    if (!mixBlob || !file) return;
    setError(''); setBusy('mux'); setProgress(0);
    try {
      const { muxVideo } = await import('./lib/mux.js');
      const out = await muxVideo({ videoFile: file, audioBlob: mixBlob, onStatus: setStatus, onProgress: setProgress });
      outVideoBlob.current = out;
      if (outVideoUrl) URL.revokeObjectURL(outVideoUrl);
      setOutVideoUrl(URL.createObjectURL(out));
      downloadBlob(out, `${baseName(file)}_khmer.mp4`);
      setStatus('វីដេអូ Dub រួចរាល់ ហើយបានទាញយកហើយ!');
    } catch (e) {
      const m = e.message || String(e);
      setError(/ffmpeg|wasm|Worker|import/i.test(m) && !/^ffmpeg បរាជ័យ/.test(m)
        ? `មិនអាចដំណើរការ ffmpeg បានទេ (${m})។ សាក browser Chrome ឬ Edge លើកុំព្យូទ័រ ឬទាញយក WAV ជំនួស។`
        : m);
      setStatus('');
    } finally { setBusy(''); }
  }

  const stepReady = useMemo(() => ({
    translate: !!originalRef.current && !!apiKey.trim(),
    dub: segments.some((s) => s.khmer.trim()),
  }), [segments, apiKey, file, busy]);

  return (
    <div className="app">
      <header className="hero">
        <img src="/logo.svg" alt="" className="logo" />
        <div>
          <h1>{APP_NAME}</h1>
          <p>{APP_TAGLINE}</p>
        </div>
      </header>

      <section className="card">
        <h2><span className="num">⚙</span> Gemini API</h2>
        <div className="row">
          <label className="grow">API key
            <div className="inline">
              <input type={showKey ? 'text' : 'password'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="AIza…" autoComplete="off" />
              <button className="ghost" onClick={() => setShowKey((v) => !v)}>{showKey ? 'លាក់' : 'បង្ហាញ'}</button>
            </div>
          </label>
          <label>Model
            <input list="models" value={model} onChange={(e) => setModel(e.target.value)} />
            <datalist id="models">{GEMINI_MODELS.map((m) => <option key={m} value={m} />)}</datalist>
          </label>
        </div>
        <p className="hint">
          យក key ឥតគិតថ្លៃពី <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>។
          Key ត្រូវបានរក្សាទុកតែក្នុង browser របស់អ្នកប៉ុណ្ណោះ។
        </p>
      </section>

      <section className="card">
        <h2><span className="num">1</span> ជ្រើសរើសវីដេអូ ឬសំឡេង</h2>
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); onPick(e.dataTransfer.files?.[0]); }}
        >
          <input type="file" accept="video/*,audio/*" onChange={(e) => onPick(e.target.files?.[0])} hidden />
          {file ? <span>📁 {file.name} {duration ? `· ${fmt(duration)}` : ''}</span> : <span>ចុច ឬអូសឯកសារមកទីនេះ (MP4, MOV, WEBM, MP3…)</span>}
        </label>
        {fileUrl && (isVideo
          ? <video className="media" src={fileUrl} controls />
          : <audio className="media" src={fileUrl} controls />)}
        <label className="block">ការណែនាំបន្ថែមសម្រាប់ការបកប្រែ (ស្រេចចិត្ត)
          <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="ឧ. ប្រើភាសាកម្រិតផ្លូវការ, ហៅតួអង្គថា 'បង'…" />
        </label>
        <button className="primary" disabled={!stepReady.translate || !!busy} onClick={onTranslate}>
          {busy === 'translate' ? 'កំពុងបកប្រែ…' : '2 · បកប្រែជាខ្មែរ'}
        </button>
        {!apiKey.trim() && file && <p className="hint warn">សូមបញ្ចូល Gemini API key ខាងលើ។</p>}
      </section>

      {segments.length > 0 && (
        <section className="card">
          <div className="head">
            <h2><span className="num">3</span> ពិនិត្យ និងកែការបកប្រែ ({segments.length})</h2>
            <div className="inline">
              <button className="ghost" onClick={() => downloadBlob(new Blob([toSrt(segments)], { type: 'text/plain' }), `${baseName(file)}_khmer.srt`)}>⬇ SRT ខ្មែរ</button>
              <button className="ghost" onClick={() => downloadBlob(new Blob([toSrt(segments, 'original')], { type: 'text/plain' }), `${baseName(file)}_original.srt`)}>⬇ SRT ដើម</button>
            </div>
          </div>
          <div className="segs">
            {segments.map((s) => (
              <div key={s.id} className="seg">
                <div className="meta">
                  <input type="number" step="0.1" min="0" value={s.start} onChange={(e) => update(s.id, { start: Number(e.target.value) })} />
                  <span>→</span>
                  <input type="number" step="0.1" min="0" value={s.end} onChange={(e) => update(s.id, { end: Number(e.target.value) })} />
                  <select value={s.gender} onChange={(e) => update(s.id, { gender: e.target.value })}>
                    <option value="male">ប្រុស</option>
                    <option value="female">ស្រី</option>
                  </select>
                  <button className="icon" title="លុប" onClick={() => remove(s.id)}>✕</button>
                </div>
                {s.original && <p className="orig">{s.original}</p>}
                <textarea rows={2} value={s.khmer} onChange={(e) => update(s.id, { khmer: e.target.value })} />
              </div>
            ))}
          </div>
          <button className="ghost" onClick={addRow}>+ បន្ថែមឃ្លា</button>
        </section>
      )}

      {segments.length > 0 && (
        <section className="card">
          <h2><span className="num">4</span> បង្កើតសំឡេងខ្មែរ</h2>
          <label>ម៉ាស៊ីនសំឡេង (Voice engine)
            <select value={engine} onChange={(e) => setEngine(e.target.value)}>
              <option value="edge">Edge TTS — ពិសិដ្ឋ / ស្រីមុំ (ឥតគិតថ្លៃ មិនចាំបាច់ key)</option>
              <option value="gemini">Gemini TTS — ប្រើ Gemini key (ត្រូវបើក billing)</option>
              <option value="azure">Azure Speech — ពិសិដ្ឋ / ស្រីមុំ (ត្រូវការ Azure key)</option>
            </select>
          </label>
          {engine === 'gemini' ? (
            <div className="row">
              <label>សំឡេងសម្រាប់អ្នកនិយាយប្រុស
                <select value={gMale} onChange={(e) => setGMale(e.target.value)}>
                  {GEMINI_VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
              <label>សំឡេងសម្រាប់អ្នកនិយាយស្រី
                <select value={gFemale} onChange={(e) => setGFemale(e.target.value)}>
                  {GEMINI_VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
            </div>
          ) : (
            <>
              <div className="row">
                <label>សំឡេងសម្រាប់អ្នកនិយាយប្រុស
                  <select value={maleVoice} onChange={(e) => setMaleVoice(e.target.value)}>
                    {VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                </label>
                <label>សំឡេងសម្រាប់អ្នកនិយាយស្រី
                  <select value={femaleVoice} onChange={(e) => setFemaleVoice(e.target.value)}>
                    {VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                </label>
              </div>
              {engine === 'azure' && <div className="row">
                <label className="grow">Azure Speech key
                  <input type="password" value={azureKey} onChange={(e) => setAzureKey(e.target.value)} placeholder="ទុកទទេ ប្រសិនបើបានដាក់ក្នុង Vercel" autoComplete="off" />
                </label>
                <label>Region
                  <input list="regions" value={azureRegion} onChange={(e) => setAzureRegion(e.target.value)} />
                  <datalist id="regions">{AZURE_REGIONS.map((r) => <option key={r} value={r} />)}</datalist>
                </label>
              </div>}
            </>
          )}
          <div className="row">
            <label className="grow">ល្បឿននិយាយ: {baseRate > 0 ? '+' : ''}{baseRate}%
              <input type="range" min="-30" max="40" value={baseRate} onChange={(e) => setBaseRate(Number(e.target.value))} />
            </label>
            <label className="grow">សំឡេងដើមនៅខាងក្រោយ: {bgVolume}%
              <input type="range" min="0" max="100" value={bgVolume} onChange={(e) => setBgVolume(Number(e.target.value))} />
            </label>
          </div>
          {engine !== 'gemini' && <div className="row">
            <label className="grow">កម្រិតសំឡេងប្រុស (pitch): {malePitch > 0 ? '+' : ''}{malePitch}%
              <input type="range" min="-30" max="30" value={malePitch} onChange={(e) => setMalePitch(Number(e.target.value))} />
            </label>
            <label className="grow">កម្រិតសំឡេងស្រី (pitch): {femalePitch > 0 ? '+' : ''}{femalePitch}%
              <input type="range" min="-30" max="30" value={femalePitch} onChange={(e) => setFemalePitch(Number(e.target.value))} />
            </label>
          </div>}
          <label className="check">
            <input type="checkbox" checked={autoFit} onChange={(e) => setAutoFit(e.target.checked)} />
            និយាយលឿនដោយស្វ័យប្រវត្តិ បើឃ្លាវែងជាងពេលវេលា
          </label>
          <button className="primary" disabled={!stepReady.dub || !!busy} onClick={onDub}>
            {busy === 'dub' ? `កំពុងបង្កើត… ${Math.round(progress * 100)}%` : '🎙 បង្កើតសំឡេង Dub'}
          </button>
        </section>
      )}

      {mixUrl && (
        <section className="card">
          <h2><span className="num">5</span> លទ្ធផល</h2>
          <audio className="media" src={mixUrl} controls />
          <div className="inline wrap">
            {isVideo && (
              <button className="primary" disabled={!!busy} onClick={onExportVideo}>
                {busy === 'mux' ? `កំពុង Export… ${Math.round(progress * 100)}%` : '🎬 ទាញយកវីដេអូ MP4'}
              </button>
            )}
            <button className="ghost" onClick={() => downloadBlob(mixBlob, `${baseName(file)}_khmer.wav`)}>⬇ សំឡេង WAV</button>
          </div>
          {outVideoUrl && <video className="media" src={outVideoUrl} controls />}
        </section>
      )}

      {(status || error) && (
        <div className={`toast ${error ? 'err' : ''}`}>
          {busy && !error && <span className="spin" />}
          {error || status}
        </div>
      )}

      <footer>{APP_NAME} · Gemini AI · ដំណើរការក្នុង browser របស់អ្នក</footer>
    </div>
  );
}
