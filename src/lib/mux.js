// Replace a video's audio track with the dubbed WAV, entirely in the browser (ffmpeg.wasm).
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';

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
