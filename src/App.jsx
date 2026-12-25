import { useEffect, useMemo, useRef, useState } from 'react';
import { APP_NAME, APP_TAGLINE, VOICES, GEMINI_MODELS, DEFAULT_MODEL, TTS_CONCURRENCY, AZURE_REGIONS, GEMINI_VOICES } from './config.js';
import { geminiTts } from './lib/geminiTts.js';
import { decodeMedia, toSpeechBuffer, mixDub } from './lib/audio.js';
import { transcribeAndTranslate, fixKhmerLines } from './lib/gemini.js';
import { fetchTts } from './lib/tts.js';
import { lineProblem, PROBLEM_TEXT, isSpeakable } from './lib/script.js';
import { generateClips, placeClips } from './lib/dub.js';
import { toSrt, downloadBlob } from './lib/srt.js';
import { DEFAULT_SUB_STYLE } from './lib/subtitles.js';
import SubtitlePreview from './SubtitlePreview.jsx';
import { loadProject, saveProject, updateProject, clearClips, loadClip, saveClip } from './lib/store.js';
import { isPhone, isInAppBrowser, keepAwake, canShareFile } from './lib/device.js';

/** Time ranges left in `ranges` once `cut` is taken out. */
function subtract(ranges, [a, b]) {
  const out = [];
  for (const [x, y] of ranges) {
    if (b <= x || a >= y) { out.push([x, y]); continue; }
    if (a - x > 0.3) out.push([x, a]);
    if (y - b > 0.3) out.push([b, y]);
  }
  return out;
}

const load = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const loadStyle = () => { try { return { ...DEFAULT_SUB_STYLE, ...JSON.parse(load('kd_substyle', '{}')) }; } catch { return DEFAULT_SUB_STYLE; } };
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
  const [issues, setIssues] = useState({}); // segment id → voice problem to show
  const clipCache = useRef(new Map());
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

  const [burnSubs, setBurnSubs] = useState(() => load('kd_burn', '1') === '1');
  const [subStyle, setSubStyle] = useState(loadStyle);
  const patchStyle = (patch) => setSubStyle((s) => ({ ...s, ...patch }));

  const [busy, setBusy] = useState('');
  const [held, setHeld] = useState(null); // earlier work that is not opened by itself (see below)
  useEffect(() => (busy ? keepAwake() : undefined), [!!busy]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);

  const [mixBlob, setMixBlob] = useState(null);
  const [missing, setMissing] = useState([]); // [from, to] parts the last translation could not do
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

  useEffect(() => save('kd_burn', burnSubs ? '1' : '0'), [burnSubs]);
  useEffect(() => save('kd_substyle', JSON.stringify(subStyle)), [subStyle]);

  const duration = originalRef.current?.duration || 0;

  // Open the last project again after a refresh, a closed tab or a crash.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    loadProject().then((p) => {
      if (!p?.file) return;
      const file = p.file instanceof File ? p.file : new File([p.file], p.name || 'video', { type: p.file.type });
      const segments = (p.segments || []).map((s, i) => ({ ...s, id: s.id || `r${i}` }));
      const open = () => { setHeld(null); onPick(file, { segments, missing: p.missing || [] }); };
      // The page died while opening this file last time: ask first, or it could crash again and again.
      if (load('kd_opening', '')) setHeld({ name: file.name, lines: segments.length, open });
      else open();
    });
  }, []);

  // Keep edits too (not while translating: then each finished part is saved as it comes).
  useEffect(() => {
    if (!file || busy === 'translate' || busy === 'decode') return;
    const t = setTimeout(() => updateProject({ segments, missing }), 500);
    return () => clearTimeout(t);
  }, [segments, missing, busy, file]);

  function resetOutputs() {
    if (mixUrl) URL.revokeObjectURL(mixUrl);
    if (outVideoUrl) URL.revokeObjectURL(outVideoUrl);
    setMixBlob(null); setMixUrl(''); setOutVideoUrl(''); outVideoBlob.current = null;
  }

  async function onPick(f, restored = null) {
    if (!f) return;
    setHeld(null);
    setError(''); setSegments(restored?.segments || []); setMissing(restored?.missing || []); setIssues({}); clipCache.current.clear(); resetOutputs();
    if (!restored) {
      saveProject({ file: f, name: f.name, segments: [], missing: [], saved: Date.now() });
      clearClips();
    }
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    setFile(f);
    setFileUrl(URL.createObjectURL(f));
    setIsVideo(f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name));
    setBusy('decode'); setStatus('កំពុងអានសំឡេងពីឯកសារ…');
    try {
      originalRef.current = null; // free the old sound first
      save('kd_opening', '1');
      originalRef.current = await decodeMedia(f, (p) => setStatus(`កំពុងអានសំឡេងពីឯកសារ… ${Math.round(p * 100)}%`));
      setStatus(restored
        ? `✓ បានបន្តការងារពីមុន (${restored.segments.length} ឃ្លា)${restored.missing.length ? ' — ចុច «🔁 បកប្រែតែផ្នែកដែលខ្វះ» ដើម្បីបន្តបកប្រែ' : ''}`
        : `រួចរាល់ — រយៈពេល ${fmt(originalRef.current.duration)}`);
    } catch (e) {
      originalRef.current = null;
      setError(e.message); setStatus('');
    } finally { save('kd_opening', ''); setBusy(''); }
  }

  async function onFixLines() {
    setError(''); setBusy('fix');
    try {
      const fixed = await fixKhmerLines({
        apiKey: apiKey.trim(), model: model.trim() || DEFAULT_MODEL, fallbacks: GEMINI_MODELS,
        segments, extra, onStatus: setStatus,
      });
      const byId = new Map(fixed.map((s) => [s.id, s.khmer]));
      // Lines edited by the user in the meantime keep the user's text.
      setSegments((ss) => ss.map((s) => (lineProblem(s) && byId.has(s.id) ? { ...s, khmer: byId.get(s.id) } : s)));
      const left = fixed.filter((s) => lineProblem(s)).length;
      setStatus(left ? `នៅសល់ ${left} ឃ្លាដែលកែមិនបាន (មានសញ្ញា ⚠) — សូមកែដោយដៃ ឬចុចម្តងទៀត។` : 'បានកែគ្រប់ឃ្លារួចហើយ!');
    } catch (e) {
      setError(e.message || String(e)); setStatus('');
    } finally { setBusy(''); }
  }

  const badLines = useMemo(() => segments.filter((s) => lineProblem(s)).length, [segments]);

  // onlyMissing: translate just the parts that failed last time, and keep the lines already there.
  async function onTranslate(onlyMissing = false) {
    if (!originalRef.current) return;
    const only = onlyMissing === true ? missing : null;
    // What is saved while this runs: the lines so far, and what is still left to translate.
    let kept = only ? segments.map(({ id, ...s }) => s) : [];
    let left = only ? missing : [[0, originalRef.current.duration]];
    await updateProject({ segments: kept, missing: left });
    setError(''); resetOutputs(); setBusy('translate');
    try {
      setStatus('កំពុងរៀបចំសំឡេង…');
      const speech = await toSpeechBuffer(originalRef.current);
      const { segments: segs, failed, error: partError } = await transcribeAndTranslate({
        apiKey: apiKey.trim(), model: model.trim() || DEFAULT_MODEL, fallbacks: GEMINI_MODELS, speech,
        duration: originalRef.current.duration, extra, onStatus: setStatus, only,
        onPart: (lines, range, gapsFailed) => {
          kept = [...kept, ...lines].sort((a, b) => a.start - b.start);
          left = [...subtract(left, range), ...gapsFailed].sort((a, b) => a[0] - b[0]);
          return updateProject({ segments: kept, missing: left });
        },
      });
      const fresh = segs.map((s, i) => ({ ...s, id: `${Date.now()}-${i}` }));
      setSegments((old) => (only ? [...old, ...fresh].sort((a, b) => a.start - b.start) : fresh));
      setMissing(failed);
      await updateProject({ segments: only ? [...segments, ...fresh] : fresh, missing: failed });
      if (failed.length) {
        setError(`បកប្រែមិនបានគ្រប់ទេ។ ខ្វះត្រង់៖ ${failed.map(([a, b]) => `${fmt(a)}–${fmt(b)}`).join(', ')}។ ${partError?.message || ''}`);
      }
      setStatus(only ? `បានបន្ថែម ${segs.length} ឃ្លា${failed.length ? '' : ' — បកប្រែគ្រប់ហើយ!'}` : segs.length ? `បានបកប្រែ ${segs.length} ឃ្លា។ អ្នកអាចកែអត្ថបទខាងក្រោមមុនបង្កើតសំឡេង។` : 'រកមិនឃើញការនិយាយក្នុងឯកសារនេះទេ។');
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
    const segs = segments.filter((s) => isSpeakable(s.khmer)).sort((a, b) => a.start - b.start);
    if (!segs.length) return;
    setError(''); setIssues({}); resetOutputs(); setBusy('dub'); setProgress(0);
    try {
      const useGemini = engine === 'gemini';
      const lines = segs.map((s, i) => {
        const female = s.gender === 'female';
        const text = s.khmer.trim();
        const slot = Math.max(0.5, (segs[i + 1]?.start ?? duration) - s.start);
        const voice = useGemini ? (female ? gFemale : gMale) : (female ? femaleVoice : maleVoice);
        const pitch = female ? femalePitch : malePitch;
        // Gemini has no speed or pitch setting, so those do not matter for its clips.
        const key = JSON.stringify(useGemini ? [engine, voice, text] : [engine, voice, text, pitch, baseRate, autoFit && slot.toFixed(1)]);
        return { id: s.id, text, slot, speaker: `${voice} ${pitch}`, voice, pitch, key };
      });
      const { clips, failed, error: ttsError } = await generateClips({
        lines,
        cache: clipCache.current,
        concurrency: TTS_CONCURRENCY[engine] || 2,
        baseRate,
        canSpeedUp: autoFit && !useGemini,
        attempts: useGemini ? 1 : 3, // geminiTts already retries by itself
        onStatus: setStatus,
        // Every clip is kept in the browser, so after a refresh only the missing ones are made again.
        speak: async (l, rate) => {
          const id = JSON.stringify([l.key, useGemini ? 0 : rate]);
          const old = await loadClip(id);
          if (old) return old.slice(0);
          const bytes = await (useGemini
            ? geminiTts({ apiKey: apiKey.trim(), text: l.text, voice: l.voice })
            : fetchTts({
              text: l.text, voice: l.voice, rate, pitch: l.pitch, azureKey: azureKey.trim(), azureRegion,
              endpoint: engine === 'edge' ? '/api/edge-tts' : '/api/tts',
            }));
          await saveClip(id, bytes.slice(0));
          return bytes;
        },
        onProgress: (n) => {
          setProgress(n / lines.length);
          setStatus(`កំពុងបង្កើតសំឡេង ${n}/${lines.length}…`);
        },
      });
      if (!clips.size) throw ttsError;

      setStatus('កំពុងលាយសំឡេង…');
      const placed = placeClips(
        segs.filter((s) => clips.has(s.id)).map((s) => ({ id: s.id, start: s.start, buffer: clips.get(s.id) })),
        { duration, fit: autoFit, speed: useGemini ? 1 + baseRate / 100 : 1, maxSpeed: useGemini ? 1.35 : 1.2 },
      );
      const notes = {};
      for (const id of failed) notes[id] = 'មិនទាន់មានសំឡេង — ចុចបង្កើតសំឡេងម្តងទៀត';
      for (const c of placed) {
        if (c.cut) notes[c.id] = 'សំឡេងវែងហួសចុងវីដេអូ — សូមសម្រួលអត្ថបទឱ្យខ្លី';
        else if (c.late > 1) notes[c.id] = `សំឡេងចាប់ផ្តើមយឺត ${c.late.toFixed(1)} វិនាទី — សូមសម្រួលឃ្លាមុនៗឱ្យខ្លី`;
      }
      setIssues(notes);
      const blob = await mixDub({ original: originalRef.current, clips: placed, duration, bgVolume: bgVolume / 100 });
      setMixBlob(blob); setMixUrl(URL.createObjectURL(blob));
      const timing = Object.keys(notes).length - failed.size;
      if (failed.size) {
        setError(`បង្កើតបាន ${clips.size}/${lines.length} ឃ្លា។ ខ្វះ ${failed.size} ឃ្លា (មានសញ្ញា ⚠)។ ចុចបង្កើតសំឡេងម្តងទៀត ដើម្បីបង្កើតតែឃ្លាដែលខ្វះ។ ${ttsError?.message || ''}`);
      }
      setStatus(timing
        ? `សំឡេង Dub រួចរាល់ តែ ${timing} ឃ្លាវែងពេក (មានសញ្ញា ⚠)។`
        : 'សំឡេង Dub រួចរាល់! ស្តាប់សាកល្បង ឬ Export ជាវីដេអូខាងក្រោម។');
    } catch (e) {
      setError(e.message || String(e)); setStatus('');
    } finally { setBusy(''); }
  }

  /** withDub: use the Khmer voice-over; otherwise keep the original sound and only add subtitles. */
  async function onExportVideo(withDub) {
    const subs = !withDub || (burnSubs && stepReady.dub);
    if (!file || (withDub && !mixBlob)) return;
    setError(''); setBusy(withDub ? 'mux' : 'burn'); setProgress(0);
    try {
      let out = null;
      // One pass with the browser's own encoders; ffmpeg only where the browser cannot.
      try {
        const { exportWithBrowser } = await import('./lib/export.js');
        const { toCues, loadSubtitleFont } = await import('./lib/subtitles.js');
        const cues = subs ? toCues(segments) : null;
        if (cues) await loadSubtitleFont(cues.map((c) => c.text).join(' '));
        setStatus(withDub ? 'កំពុងបង្កើតវីដេអូ (សំឡេង Dub + អក្សររត់)…' : 'កំពុងដាក់អក្សររត់ក្នុងវីដេអូ…');
        if (!subs || cues.length) {
          out = await exportWithBrowser({ videoFile: file, audioBlob: withDub ? mixBlob : null, cues, style: subStyle, onProgress: setProgress, onStatus: setStatus });
        }
      } catch (e) {
        console.warn('Browser export failed, using ffmpeg instead:', e);
        out = null;
      }
      if (out) {
        outVideoBlob.current = out;
        if (outVideoUrl) URL.revokeObjectURL(outVideoUrl);
        setOutVideoUrl(URL.createObjectURL(out));
        downloadBlob(out, `${baseName(file)}_khmer${withDub ? '' : '_sub'}.mp4`);
        setStatus('វីដេអូរួចរាល់! បើមិនឃើញក្នុង Downloads សូមចុច «⬇ រក្សាទុកវីដេអូ» ខាងក្រោម។');
        return;
      }
      setProgress(0);
      out = file;
      if (subs) {
        const { burnSubtitles } = await import('./lib/burn.js');
        out = await burnSubtitles({ videoFile: file, segments, style: subStyle, onStatus: setStatus, onProgress: setProgress });
      }
      if (withDub) {
        const { muxVideo } = await import('./lib/mux.js');
        const videoFile = subs ? new File([out], 'burned.mp4', { type: 'video/mp4' }) : file;
        setProgress(0);
        out = await muxVideo({ videoFile, audioBlob: mixBlob, onStatus: setStatus, onProgress: setProgress });
      }
      outVideoBlob.current = out;
      if (outVideoUrl) URL.revokeObjectURL(outVideoUrl);
      setOutVideoUrl(URL.createObjectURL(out));
      downloadBlob(out, `${baseName(file)}_khmer${withDub ? '' : '_sub'}.mp4`);
      setStatus('វីដេអូរួចរាល់! បើមិនឃើញក្នុង Downloads សូមចុច «⬇ រក្សាទុកវីដេអូ» ខាងក្រោម។');
    } catch (e) {
      const m = e.message || String(e);
      setError(/ffmpeg|wasm|Worker|import/i.test(m) && !/^ffmpeg បរាជ័យ/.test(m)
        ? `មិនអាចដំណើរការ ffmpeg បានទេ (${m})។ សាក browser Chrome ឬ Edge លើកុំព្យូទ័រ ឬទាញយក WAV ជំនួស។`
        : m);
      setStatus('');
    } finally { setBusy(''); }
  }

  // Phones often block a download that starts by itself after a long export; a tap on this always counts.
  async function onSaveVideo() {
    const name = `${baseName(file)}_khmer.mp4`;
    const video = new File([outVideoBlob.current], name, { type: 'video/mp4' });
    if (canShareFile(video)) {
      try { await navigator.share({ files: [video] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    downloadBlob(outVideoBlob.current, name);
  }

  const stepReady = useMemo(() => ({
    translate: !!originalRef.current && !!apiKey.trim(),
    dub: segments.some((s) => isSpeakable(s.khmer)),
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

      {isInAppBrowser && (
        <p className="notice">⚠ អ្នកកំពុងបើកក្នុង Facebook, Messenger ឬ app ផ្សេង ដែលអាចជ្រើស ឬទាញយកវីដេអូមិនបាន។ សូមចុច ⋯ រួចជ្រើស «Open in browser» ដើម្បីបើកក្នុង Chrome ឬ Safari។</p>
      )}
      {held && (
        <div className="notice">
          ការងារពីមុននៅមាន៖ {held.name} ({held.lines} ឃ្លា)។ លើកមុនទំព័របានបិទពេលកំពុងបើកឯកសារនេះ។
          <div className="inline wrap">
            <button className="ghost" onClick={held.open}>បន្តការងារពីមុន</button>
            <button className="ghost" onClick={() => setHeld(null)}>ចាប់ផ្តើមថ្មី</button>
          </div>
        </div>
      )}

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
          ? <video className="media" src={fileUrl} controls playsInline />
          : <audio className="media" src={fileUrl} controls />)}
        <label className="block">ការណែនាំបន្ថែមសម្រាប់ការបកប្រែ (ស្រេចចិត្ត)
          <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="ឧ. ប្រើភាសាកម្រិតផ្លូវការ, ហៅតួអង្គថា 'បង'…" />
        </label>
        <button className="primary" disabled={!stepReady.translate || !!busy} onClick={() => onTranslate(false)}>
          {busy === 'translate' ? 'កំពុងបកប្រែ…' : '2 · បកប្រែជាខ្មែរ'}
        </button>
        {missing.length > 0 && (
          <button className="ghost" disabled={!stepReady.translate || !!busy} onClick={() => onTranslate(true)}>
            🔁 បកប្រែតែផ្នែកដែលខ្វះ ({missing.length}) — មិនបាត់ឃ្លាដែលមានរួច
          </button>
        )}
        {!apiKey.trim() && <p className="hint warn">⚠ សូមបញ្ចូល Gemini API key ខាងលើសិន ទើបប៊ូតុងបកប្រែចុចបាន។ Key ដែលបានដាក់លើកុំព្យូទ័រ មិនមកលើទូរស័ព្ទទេ — ត្រូវដាក់ម្តងទៀត។</p>}
        {isPhone && <p className="hint">📱 ពេលកំពុងដំណើរការ សូមទុកទំព័រនេះឱ្យបើក កុំប្តូរទៅ app ផ្សេង។ វីដេអូខ្លីដំណើរការល្អជាងលើទូរស័ព្ទ។</p>}
      </section>

      {segments.length > 0 && (
        <section className="card">
          <div className="head">
            <h2><span className="num">3</span> ពិនិត្យ និងកែការបកប្រែ ({segments.length})</h2>
            <div className="inline wrap">
              {badLines > 0 && (
                <button className="ghost" disabled={!!busy || !apiKey.trim()} onClick={onFixLines} title="ឱ្យ Gemini បកប្រែឃ្លាដែលមានសញ្ញា ⚠ ម្តងទៀត">
                  {busy === 'fix' ? 'កំពុងកែ…' : `🔧 កែឃ្លាដែលខុស (${badLines})`}
                </button>
              )}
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
                {lineProblem(s) && <p className="hint warn">⚠ {PROBLEM_TEXT[lineProblem(s)]} — ចុច «🔧 កែឃ្លាដែលខុស» ឬសរសេរជាខ្មែរដោយដៃ</p>}
                {issues[s.id] && <p className="hint warn">⚠ {issues[s.id]}</p>}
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

      {segments.length > 0 && isVideo && (
        <section className="card">
          <h2><span className="num">5</span> អក្សររត់ក្នុងវីដេអូ (Subtitles)</h2>
          <label className="check">
            <input type="checkbox" checked={burnSubs} onChange={(e) => setBurnSubs(e.target.checked)} />
            ដាក់អក្សររត់ខ្មែរជាប់ក្នុងរូបភាពវីដេអូ
          </label>
          {burnSubs && (
            <>
              <SubtitlePreview src={fileUrl} segments={segments} style={subStyle} />
              <div className="row">
                <label>ទីតាំង
                  <select value={subStyle.position} onChange={(e) => patchStyle({ position: e.target.value })}>
                    <option value="bottom">ខាងក្រោម</option>
                    <option value="top">ខាងលើ</option>
                  </select>
                </label>
                <label>រចនាប័ទ្ម
                  <select value={subStyle.look} onChange={(e) => patchStyle({ look: e.target.value })}>
                    <option value="outline">គែមខ្មៅ</option>
                    <option value="box">ប្រអប់ខ្មៅ</option>
                  </select>
                </label>
                <label>ពណ៌អក្សរ
                  <select value={subStyle.color} onChange={(e) => patchStyle({ color: e.target.value })}>
                    <option value="#ffffff">ស</option>
                    <option value="#ffe14d">លឿង</option>
                    <option value="#7de8ff">ខៀវខ្ចី</option>
                  </select>
                </label>
              </div>
              <label>ទំហំអក្សរ: {subStyle.size}%
                <input type="range" min="3" max="9" step="0.5" value={subStyle.size} onChange={(e) => patchStyle({ size: Number(e.target.value) })} />
              </label>
              <button className="ghost" disabled={!stepReady.dub || !!busy} onClick={() => onExportVideo(false)}>
                {busy === 'burn' ? `កំពុង Export… ${Math.round(progress * 100)}%` : '⬇ MP4 អក្សររត់ + សំឡេងដើម (គ្មានសំឡេងខ្មែរ)'}
              </button>
            </>
          )}
        </section>
      )}

      {mixUrl && (
        <section className="card">
          <h2><span className="num">6</span> លទ្ធផល</h2>
          <audio className="media" src={mixUrl} controls />
          <div className="inline wrap">
            {isVideo && (
              <button className="primary" disabled={!!busy} onClick={() => onExportVideo(true)}>
                {busy === 'mux' ? `កំពុង Export… ${Math.round(progress * 100)}%` : (burnSubs ? '🎬 ទាញយក MP4 (Dub + អក្សររត់)' : '🎬 ទាញយកវីដេអូ MP4')}
              </button>
            )}
            <button className="ghost" onClick={() => downloadBlob(mixBlob, `${baseName(file)}_khmer.wav`)}>⬇ សំឡេង WAV</button>
          </div>
        </section>
      )}

      {outVideoUrl && (
        <section className="card">
          <h2>វីដេអូដែលបាន Export</h2>
          <video className="media" src={outVideoUrl} controls playsInline />
          <button className="primary" onClick={onSaveVideo}>⬇ រក្សាទុកវីដេអូ</button>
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
