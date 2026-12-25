// Make the final MP4 in one pass with the browser's own (hardware) encoders: the picture, with subtitles
// drawn on it when asked, plus the dubbed WAV as the soundtrack. Unlike ffmpeg.wasm, nothing has to fit in
// its small memory, so long videos (an hour or more) work too.
import { drawSubtitle } from './subtitles.js';
import { isPhone } from './device.js';

const AAC_BITRATE = isPhone ? 128000 : 192000; // one channel on phones

/**
 * cues: [{ start, end, text }] to burn in, or null to keep the picture as it is.
 * Returns an MP4 Blob, or null when this browser cannot do it (the caller then uses ffmpeg).
 */
export async function exportWithBrowser({ videoFile, audioBlob, cues, style, onProgress, onStatus }) {
  if (typeof VideoEncoder === 'undefined') return null;
  const {
    Input, Output, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, QUALITY_HIGH,
    EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource, VideoSampleSink, CanvasSource,
    AudioSampleSink, AudioSampleSource, canEncodeAudio, canEncodeVideo,
  } = await import('mediabunny');

  const video = new Input({ source: new BlobSource(videoFile), formats: ALL_FORMATS });
  const vTrack = await video.getPrimaryVideoTrack();
  if (!vTrack || !(await vTrack.canDecode().catch(() => false))) return null;
  const duration = await vTrack.computeDuration();
  const codec = await vTrack.getCodec();
  const rotation = await vTrack.getRotation();

  const format = new Mp4OutputFormat({ fastStart: 'in-memory' });
  const output = new Output({ format, target: new BufferTarget() });

  // Sound: the dubbed WAV, or else the video's own sound. Copied when MP4 can hold it as it is,
  // otherwise encoded as AAC (plays everywhere).
  let audio = null;
  const trackOf = (blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS }).getPrimaryAudioTrack();
  let aTrack = audioBlob
    ? await trackOf(audioBlob)
    : await video.getPrimaryAudioTrack();
  if (audioBlob && !aTrack) return null;
  let aCodec = aTrack && await aTrack.getCodec();
  // iPhones before iOS 26 (and some others) can encode the picture but not the sound: ffmpeg makes only the sound.
  if (audioBlob) {
    const opts = { numberOfChannels: await aTrack.getNumberOfChannels(), sampleRate: await aTrack.getSampleRate(), bitrate: AAC_BITRATE };
    if (typeof AudioEncoder === 'undefined' || !(await canEncodeAudio('aac', opts))) {
      const { wavToAac } = await import('./mux.js');
      aTrack = await trackOf(await wavToAac(audioBlob, onStatus));
      aCodec = await aTrack.getCodec();
      onStatus?.('កំពុងបង្កើតវីដេអូ…');
    }
  }
  // Only AAC and MP3 play everywhere (QuickTime, phones); others (Opus, PCM…) are encoded again.
  if (aTrack && ['aac', 'mp3'].includes(aCodec)) {
    audio = { track: aTrack, copy: true, source: new EncodedAudioPacketSource(aCodec) };
    output.addAudioTrack(audio.source);
  } else if (aTrack) {
    if (!(await aTrack.canDecode().catch(() => false))) return null;
    const opts = { numberOfChannels: await aTrack.getNumberOfChannels(), sampleRate: await aTrack.getSampleRate(), bitrate: AAC_BITRATE };
    if (!(await canEncodeAudio('aac', opts))) return null;
    audio = { track: aTrack, source: new AudioSampleSource({ codec: 'aac', bitrate: AAC_BITRATE }) };
    output.addAudioTrack(audio.source);
  }

  // Picture: copied as it is when nothing is drawn on it and MP4 can hold it, otherwise drawn and encoded.
  const copy = !cues && format.getSupportedVideoCodecs().includes(codec);
  let picture;
  if (copy) {
    picture = { source: new EncodedVideoPacketSource(codec) };
    output.addVideoTrack(picture.source, { rotation });
  } else {
    // H.264 needs even sizes; display size already has the rotation applied.
    const width = (await vTrack.getDisplayWidth()) & ~1;
    const height = (await vTrack.getDisplayHeight()) & ~1;
    if (!(await canEncodeVideo('avc', { width, height, bitrate: QUALITY_HIGH }))) return null;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    picture = { canvas, ctx, width, height, source: new CanvasSource(canvas, { codec: 'avc', bitrate: QUALITY_HIGH }) };
    const rate = await vTrack.computePacketStats(100).then((s) => s.averagePacketRate).catch(() => 30);
    output.addVideoTrack(picture.source, { frameRate: Math.min(60, Math.max(1, Math.round(rate))) });
  }

  await output.start();

  const writeVideo = async () => {
    if (copy) {
      const decoderConfig = await vTrack.getDecoderConfig();
      let first = true;
      for await (const packet of new EncodedPacketSink(vTrack).packets()) {
        await picture.source.add(packet, first ? { decoderConfig } : undefined);
        first = false;
        onProgress?.(Math.min(1, packet.timestamp / duration));
      }
    } else {
      const { canvas, ctx, width, height } = picture;
      let i = 0;
      for await (const sample of new VideoSampleSink(vTrack).samples()) {
        const t = sample.timestamp;
        const d = sample.duration;
        sample.draw(ctx, 0, 0, width, height);
        sample.close();
        if (cues) {
          while (i < cues.length && cues[i].end <= t) i++;
          if (i < cues.length && t >= cues[i].start) drawSubtitle(ctx, cues[i].text, canvas.width, canvas.height, style);
        }
        await picture.source.add(t, d);
        onProgress?.(Math.min(1, t / duration));
      }
    }
    picture.source.close();
  };

  const writeAudio = async () => {
    if (!audio) return;
    if (audio.copy) {
      const decoderConfig = await audio.track.getDecoderConfig();
      let first = true;
      for await (const packet of new EncodedPacketSink(audio.track).packets()) {
        if (packet.timestamp >= duration) break;
        await audio.source.add(packet, first ? { decoderConfig } : undefined);
        first = false;
      }
      audio.source.close();
      return;
    }
    // The soundtrack ends with the picture (like ffmpeg's -shortest).
    for await (const sample of new AudioSampleSink(audio.track).samples(0, duration)) {
      await audio.source.add(sample);
      sample.close();
    }
    audio.source.close();
  };

  try {
    await Promise.all([writeVideo(), writeAudio()]);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}
