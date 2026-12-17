// Burn subtitles into the picture. Uses the browser's own (hardware) video encoder when it can,
// and falls back to the much slower ffmpeg.wasm when it cannot.
import { toCues, loadSubtitleFont, drawSubtitle } from './subtitles.js';
import { burnWithFfmpeg } from './mux.js';

export async function burnSubtitles({ videoFile, segments, style, onStatus, onProgress }) {
  const cues = toCues(segments);
  if (!cues.length) throw new Error('មិនមានអត្ថបទសម្រាប់ដាក់អក្សររត់ទេ។');
  await loadSubtitleFont(cues.map((c) => c.text).join(' '));
  onStatus?.('កំពុងដាក់អក្សររត់ក្នុងវីដេអូ…');
  let out = null;
  try {
    out = await burnWithBrowser({ videoFile, cues, style, onProgress });
  } catch (e) {
    console.warn('Browser video encoder failed, using ffmpeg instead:', e);
  }
  if (out) return out;
  onProgress?.(0);
  return burnWithFfmpeg({ videoFile, cues, style, onStatus, onProgress });
}

/** Returns null when this browser cannot decode or encode the video. */
async function burnWithBrowser({ videoFile, cues, style, onProgress }) {
  if (typeof VideoEncoder === 'undefined') return null;
  const { Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, QUALITY_HIGH } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(videoFile), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  let canvas;
  let ctx;
  const conversion = await Conversion.init({
    input,
    output,
    video: {
      codec: 'avc',
      quality: QUALITY_HIGH,
      forceTranscode: true,
      allowRotationMetadata: false,
      process: (sample) => {
        if (!canvas) {
          // H.264 needs even dimensions.
          canvas = new OffscreenCanvas(sample.displayWidth & ~1, sample.displayHeight & ~1);
          ctx = canvas.getContext('2d');
        }
        sample.draw(ctx, 0, 0, canvas.width, canvas.height);
        const t = sample.timestamp;
        const cue = cues.find((c) => t >= c.start && t < c.end);
        if (cue) drawSubtitle(ctx, cue.text, canvas.width, canvas.height, style);
        return canvas;
      },
    },
  });
  if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.type === 'video')) return null;
  conversion.onProgress = (p) => onProgress?.(p);
  await conversion.execute();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}
