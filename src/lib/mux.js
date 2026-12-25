// Replace a video's audio track with the dubbed WAV, entirely in the browser (ffmpeg.wasm).
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { drawSubtitle } from './subtitles.js';

const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
let ffmpeg;

async function load(onStatus) {
  if (ffmpeg) return ffmpeg;
  onStatus?.('កំពុងទាញយក ffmpeg (≈30MB, តែម្តងប៉ុណ្ណោះ)…');
  const f = new FFmpeg();
  await f.load({
    coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
  });
  ffmpeg = f;
  return f;
}

/** Only the sound: WAV → AAC in an MP4 container. */
export async function wavToAac(wav, onStatus) {
  const f = await load(onStatus);
  onStatus?.('កំពុងរៀបចំសំឡេង…');
  try {
    await f.writeFile('in.wav', await fetchFile(wav));
    if (await f.exec(['-i', 'in.wav', '-c:a', 'aac', '-b:a', '128k', 'sound.mp4']) !== 0) throw new Error('ffmpeg បរាជ័យ (សំឡេង)។');
    return new Blob([(await f.readFile('sound.mp4')).buffer], { type: 'audio/mp4' });
  } finally {
    for (const n of ['in.wav', 'sound.mp4']) f.deleteFile(n).catch(() => {});
  }
}

export async function muxVideo({ videoFile, audioBlob, onStatus, onProgress }) {
  const f = await load(onStatus);
  const ext = (videoFile.name.split('.').pop() || 'mp4').toLowerCase();
  const input = `input.${ext}`;
  const handler = ({ progress }) => onProgress?.(Math.min(1, Math.max(0, progress)));
  f.on('progress', handler);
  try {
    onStatus?.('កំពុងបញ្ចូលសំឡេងថ្មីទៅក្នុងវីដេអូ…');
    await f.writeFile(input, await fetchFile(videoFile));
    await f.writeFile('dub.wav', await fetchFile(audioBlob));
    const code = await f.exec([
      '-i', input, '-i', 'dub.wav',
      '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-shortest', '-movflags', '+faststart', 'out.mp4',
    ]);
    if (code !== 0) throw new Error('ffmpeg បរាជ័យ។ សាកប្រើវីដេអូ MP4 (H.264)។');
    const data = await f.readFile('out.mp4');
    return new Blob([data.buffer], { type: 'video/mp4' });
  } finally {
    f.off('progress', handler);
    for (const n of [input, 'dub.wav', 'out.mp4']) f.deleteFile(n).catch(() => {});
  }
}

const toPng = (canvas) => new Promise((res, rej) => {
  canvas.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a))) : rej(new Error('PNG'))), 'image/png');
});

/** Displayed size and length of a video, as the browser sees it (rotation applied). */
function probe(file) {
  return new Promise((res, rej) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const end = (fn, x) => { URL.revokeObjectURL(url); fn(x); };
    v.onloadedmetadata = () => (v.videoWidth
      ? end(res, { width: v.videoWidth, height: v.videoHeight, duration: v.duration })
      : end(rej, new Error('មិនអាចអានរូបភាពពីវីដេអូនេះបានទេ។')));
    v.onerror = () => end(rej, new Error('មិនអាចអានវីដេអូនេះបានទេ។'));
    v.src = url;
  });
}

/**
 * Slow fallback for browsers without a video encoder. ffmpeg has no Khmer font or shaping we can rely on,
 * so each subtitle is drawn as a transparent picture and laid over the video at the right time.
 */
export async function burnWithFfmpeg({ videoFile, cues, style, onStatus, onProgress }) {
  const { width, height, duration } = await probe(videoFile);
  const f = await load(onStatus);
  onStatus?.('កំពុងដាក់អក្សររត់ក្នុងវីដេអូ (អាចយូរបន្តិច)…');
  const input = `burn.${(videoFile.name.split('.').pop() || 'mp4').toLowerCase()}`;
  const files = [input, 'subs.txt', 'burned.mp4'];
  const handler = ({ time }) => onProgress?.(Math.min(1, Math.max(0, time / 1e6 / duration)));
  f.on('progress', handler);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    const addPicture = async (name, text) => {
      ctx.clearRect(0, 0, width, height);
      drawSubtitle(ctx, text, width, height, style);
      files.push(name);
      await f.writeFile(name, await toPng(canvas));
    };
    await addPicture('blank.png', '');
    const list = ['ffconcat version 1.0'];
    let t = 0;
    const show = (name, until) => {
      if (until - t < 0.001) return;
      list.push(`file ${name}`, `duration ${(until - t).toFixed(3)}`);
      t = until;
    };
    for (let i = 0; i < cues.length; i++) {
      await addPicture(`s${i}.png`, cues[i].text);
      show('blank.png', cues[i].start);
      show(`s${i}.png`, cues[i].end);
    }
    list.push('file blank.png');
    await f.writeFile('subs.txt', list.join('\n'));
    await f.writeFile(input, await fetchFile(videoFile));
    const code = await f.exec([
      '-i', input, '-f', 'concat', '-i', 'subs.txt',
      '-filter_complex', '[0:v:0][1:v]overlay=0:0:eof_action=repeat,crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,format=yuv420p[v]',
      '-map', '[v]', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart', 'burned.mp4',
    ]);
    if (code !== 0) throw new Error('ffmpeg បរាជ័យ។ សាកប្រើវីដេអូ MP4 (H.264)។');
    const data = await f.readFile('burned.mp4');
    return new Blob([data.buffer], { type: 'video/mp4' });
  } finally {
    f.off('progress', handler);
    for (const n of files) f.deleteFile(n).catch(() => {});
  }
}
