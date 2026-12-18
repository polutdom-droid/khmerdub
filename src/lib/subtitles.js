// Burned-in subtitles: the text is drawn by the browser (correct Khmer shaping) on a canvas.
import { SUBTITLE_FONT, SUBTITLE_FONT_CSS } from '../config.js';

export const DEFAULT_SUB_STYLE = { size: 5, position: 'bottom', color: '#ffffff', look: 'outline' };

const MAX_LINES = 3;
const fontOf = (px) => `600 ${px}px "${SUBTITLE_FONT}", "Khmer OS", "Khmer Sangam MN", "Noto Sans Khmer", sans-serif`;

/** Lines in time order, without empty ones, never two on screen at once. */
export function toCues(segments) {
  const list = segments
    .map((s) => ({ start: Math.max(0, s.start), end: s.end, text: (s.khmer || '').trim() }))
    .filter((c) => c.text)
    .sort((a, b) => a.start - b.start);
  return list
    .map((c, i) => ({ ...c, end: Math.min(c.end, list[i + 1]?.start ?? Infinity) }))
    .filter((c) => c.end > c.start);
}

/** Web fonts load lazily, and a canvas does not wait for them. */
let stylesheet;
function addStylesheet() {
  stylesheet ||= new Promise((resolve) => {
    if (typeof document === 'undefined' || !SUBTITLE_FONT_CSS) return resolve();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = SUBTITLE_FONT_CSS;
    link.onload = link.onerror = () => resolve();
    document.head.appendChild(link);
  });
  return stylesheet;
}

export async function loadSubtitleFont(text) {
  try {
    await addStylesheet();
    await document.fonts.load(fontOf(40), text || 'ក');
  } catch { /* a system Khmer font is used */ }
}

// Khmer has no spaces between words, so line breaks need a word segmenter.
function pieces(text) {
  if (typeof Intl === 'undefined' || !Intl.Segmenter) return text.split(/(?<=[\s​])/);
  const out = [];
  for (const { segment } of new Intl.Segmenter('km', { granularity: 'word' }).segment(text)) {
    // Closing punctuation and ៗ stay with the word before them; an opening quote takes the word after it.
    const glue = /^[។៕៖ៗ៘,.!?;:…%)\]»”’]+$/.test(segment) || /[«“‘([]$/.test(out[out.length - 1] || '');
    if (out.length && glue) out[out.length - 1] += segment;
    else out.push(segment);
  }
  return out;
}

const clusters = (w) => (typeof Intl !== 'undefined' && Intl.Segmenter
  ? Array.from(new Intl.Segmenter('km', { granularity: 'grapheme' }).segment(w), (g) => g.segment)
  : [w]);

function wrap(ctx, text, maxWidth) {
  const fits = (s) => ctx.measureText(s.trim()).width <= maxWidth;
  const lines = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of pieces(para)) {
      if (fits(line + word)) { line += word; continue; }
      if (line.trim()) lines.push(line.trim());
      line = '';
      if (fits(word)) { line = word; continue; }
      for (const c of clusters(word)) { // one word wider than the picture
        if (line && !fits(line + c)) { lines.push(line); line = ''; }
        line += c;
      }
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
}

/** Draw one subtitle on a canvas of width × height (the video's displayed size). */
export function drawSubtitle(ctx, text, width, height, style) {
  if (!text) return;
  const maxWidth = width * 0.9;
  // Relative to the short side, so portrait videos do not get giant text.
  let px = Math.round((Math.min(width, height) * style.size) / 100);
  let lines;
  ctx.save();
  for (;;) {
    ctx.font = fontOf(px);
    lines = wrap(ctx, text, maxWidth);
    if (lines.length <= MAX_LINES || px <= 10) break;
    px = Math.max(10, Math.floor(px * 0.92));
  }
  const lineHeight = px * 1.65; // Khmer stacks marks above and below the letters
  const blockHeight = lineHeight * lines.length;
  const margin = height * 0.05;
  const top = style.position === 'top' ? margin : height - margin - blockHeight;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  if (style.look === 'box') {
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + px;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.beginPath();
    ctx.roundRect((width - w) / 2, top, w, blockHeight, px * 0.3);
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const y = top + lineHeight * i + px * 1.08;
    if (style.look !== 'box') {
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.lineWidth = Math.max(2, px * 0.18);
      ctx.strokeText(line, width / 2, y);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line, width / 2, y);
  });
  ctx.restore();
}
