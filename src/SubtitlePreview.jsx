import { useEffect, useMemo, useRef, useState } from 'react';
import { toCues, loadSubtitleFont, drawSubtitle } from './lib/subtitles.js';

/** A real frame of the video with the subtitle drawn exactly as it will be exported. */
export default function SubtitlePreview({ src, segments, style }) {
  const canvasRef = useRef(null);
  const videoRef = useRef(null);
  const [index, setIndex] = useState(0);
  const [frame, setFrame] = useState(0); // goes up each time a new frame is ready
  const cues = useMemo(() => toCues(segments), [segments]);
  const i = Math.min(index, cues.length - 1);
  const cue = cues[i];
  const time = cue ? (cue.start + cue.end) / 2 : 0;

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const seek = () => { v.currentTime = Math.min(time, v.duration || time); };
    if (v.readyState >= 1) seek();
    else v.addEventListener('loadedmetadata', seek, { once: true });
    return () => v.removeEventListener('loadedmetadata', seek);
  }, [src, time]);

  useEffect(() => {
    let cancelled = false;
    loadSubtitleFont(cue?.text).then(() => {
      const v = videoRef.current;
      const c = canvasRef.current;
      if (cancelled || !c || !v?.videoWidth) return;
      c.width = v.videoWidth; c.height = v.videoHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0);
      if (cue) drawSubtitle(ctx, cue.text, c.width, c.height, style);
    });
    return () => { cancelled = true; };
  }, [cue?.text, style, frame]);

  return (
    <div className="subprev">
      <video ref={videoRef} src={src} muted playsInline preload="auto" hidden
        onLoadedData={() => setFrame((n) => n + 1)} onSeeked={() => setFrame((n) => n + 1)} />
      <canvas ref={canvasRef} className="media" />
      <div className="inline">
        <button className="ghost" disabled={i <= 0} onClick={() => setIndex(i - 1)} aria-label="ឃ្លាមុន">‹</button>
        <span className="hint">{cues.length ? `ឃ្លាទី ${i + 1} / ${cues.length}` : 'មិនទាន់មានអត្ថបទ'}</span>
        <button className="ghost" disabled={i >= cues.length - 1} onClick={() => setIndex(i + 1)} aria-label="ឃ្លាបន្ទាប់">›</button>
      </div>
    </div>
  );
}
