// Presenting a jimbeamer deck (src/ui/present.js shows it): the slides one at a time, full
// screen, a frame's overlays stepped through as in the PDF (overlays.js counts them). Pure
// (no DOM): where the presentation starts, how a key, a click or a swipe moves it, and what
// the strip of notes says.
//
// A place in the deck is {frame, step}: the frame's index (0 on), its slide (1 on). `counts`
// is how many slides each frame has (1: no overlays).

/** What a key does while presenting (a KeyboardEvent's key and modifiers): an action, or null. */
export function presentAction(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'ArrowRight': case 'ArrowDown': case ' ': case 'Spacebar': case 'PageDown': case 'Enter':
      return e.shiftKey && e.key === ' ' ? 'prev' : 'next';
    case 'ArrowLeft': case 'ArrowUp': case 'Backspace': case 'PageUp':
      return 'prev';
    case 'Home': return 'first';
    case 'End': return 'last';
    case 'Escape': return 'exit';
    case 'n': case 'N': case 'i': case 'I': return 'info';
    default: return null;
  }
}

/** A swipe (the finger's travel, px) as an action: left is the next slide, right the one before. */
export function swipeAction(dx, dy, min = 50) {
  if (Math.abs(dx) < min || Math.abs(dx) < 1.5 * Math.abs(dy)) return null;
  return dx < 0 ? 'next' : 'prev';
}

/**
 * The frame a presentation starts at: the last whose source line (`lines`, NaN: not known) is
 * at or before `line`, the caret's; the first if none is.
 */
export function frameAtLine(lines, line) {
  let at = 0;
  lines.forEach((l, k) => { if (Number.isFinite(l) && l <= line) at = k; });
  return Math.min(at, Math.max(0, lines.length - 1));
}

const clampPos = ({ frame, step }, counts) => {
  const f = Math.min(Math.max(0, frame), counts.length - 1);
  return { frame: f, step: Math.min(Math.max(1, step), counts[f] || 1) };
};

/**
 * Where `action` ('next', 'prev', 'first', 'last') moves `pos`: the next slide of the frame,
 * else the next frame's first; the slide before, else the frame before's last (as the PDF's
 * pages go). At either end it stays.
 */
export function move(pos, counts, action) {
  if (!counts.length) return { frame: 0, step: 1 };
  const p = clampPos(pos, counts);
  const last = counts.length - 1;
  switch (action) {
    case 'next':
      if (p.step < counts[p.frame]) return { frame: p.frame, step: p.step + 1 };
      return p.frame < last ? { frame: p.frame + 1, step: 1 } : p;
    case 'prev':
      if (p.step > 1) return { frame: p.frame, step: p.step - 1 };
      return p.frame > 0 ? { frame: p.frame - 1, step: counts[p.frame - 1] || 1 } : p;
    case 'first': return { frame: 0, step: 1 };
    case 'last': return { frame: last, step: counts[last] || 1 };
    default: return p;
  }
}

/** Which page of the PDF `pos` is, of how many: {page (1 on), pages}. */
export function pageOf(pos, counts) {
  const p = clampPos(pos, counts);
  let page = p.step;
  for (let k = 0; k < p.frame; k++) page += counts[k] || 1;
  return { page, pages: counts.reduce((a, n) => a + (n || 1), 0) };
}

/** Elapsed time as a clock shows it: 0:07, 12:34, 1:02:03. */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The strip's line: "slide 3 / 12 · overlay 2 / 3 · 4:05". */
export function infoLine(pos, counts, ms) {
  const p = clampPos(pos, counts);
  const parts = [`slide ${p.frame + 1} / ${counts.length}`];
  if ((counts[p.frame] || 1) > 1) parts.push(`overlay ${p.step} / ${counts[p.frame]}`);
  parts.push(clock(ms));
  return parts.join(' · ');
}
