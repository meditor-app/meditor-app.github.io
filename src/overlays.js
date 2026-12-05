// A jimbeamer deck's overlays, stepped through as beamer sets them, a slide of the PDF at a
// time (the preview's "overlays: step through"; src/ui/steps.js shows them). Pure (no DOM).
//
// jimbeamer hands overlays to beamer as written, so they mean what they mean to beamer
// (beamerbasedecode.sty, beamerbaseoverlay.sty): a frame's counter, beamerpauses, starts at 1;
// `\pause` adds one to it and uncovers what follows from then on; in a specification, `+` is
// the counter (and, once the specification is read, the counter goes up by one), `.` the
// counter less one, `+(n)` and `.(n)` those plus n. A specification is ranges, `2`, `2-`, `-3`,
// `2-4`, `1,3`, and, after `|`, actions, `alert@2`; a mode before a colon (`beamer:2`,
// `handout:0`) keeps what is for the slides alone. A frame has as many slides as the highest
// number its overlays name.
//
// What jimbeamer.js marks (data-jb-mode, data-jb-ov: the specification as written):
//   only      shown on its slides, taking no room on the others (\only, @only, @onlyenv)
//   uncover   shown on its slides, its room kept on the others (\uncover, \onslide{…},
//             \visible, \item<…>, @block<…>, @uncover …)
//   invisible the other way round (\invisible)
//   action    its formatting (\alert<2>, \textbf<2>) on its slides only
//   alt       its first child on its slides, its second on the others (\alt)
//   temporal  its first child before its slides, its second on them, its third after
//   pause     what follows it is uncovered from the next slide on (\pause, \pausex)
//   switch    what follows it is uncovered on its slides (\onslide<…> with no argument)
// An action part (`alert@…`) alerts on its slides, whatever the mode.

/** The classes stepping puts on what is not shown (or not formatted) on a slide. */
export const STEP_CLASSES = ['jb-step-gone', 'jb-step-hidden', 'jb-step-plain', 'jb-step-alert'];

const TERM = /^\s*(?:(\d+)|([+.])(?:\(\s*(-?\d+)\s*\))?)\s*$/;

/**
 * An overlay specification (with or without its <>) read at the counter's value `pauses`:
 * {ranges, alert, next}, ranges a list of [from, to] (to Infinity: open), null when the
 * specification names no slides (shown on all); alert the slides an `alert@` action names, or
 * null; next the counter after it. Null for what is not a specification.
 */
export function parseOverlay(spec, pauses = 1) {
  let s = String(spec ?? '').trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  let plus = false;
  const value = (t) => {
    const m = t.match(TERM);
    if (!m) return NaN;
    if (m[1] !== undefined) return +m[1];
    if (m[2] === '+') plus = true;
    return (m[2] === '+' ? pauses : pauses - 1) + (m[3] ? +m[3] : 0);
  };
  const readRanges = (text) => {
    const out = [];
    for (const part of text.split(',')) {
      const p = part.trim();
      if (!p) continue;
      const dash = p.search(/-(?!\d*\s*\))/);
      let from;
      let to;
      if (dash < 0) {
        from = to = value(p);
      } else {
        const a = p.slice(0, dash).trim();
        const b = p.slice(dash + 1).trim();
        from = a ? value(a) : 1;
        to = b ? value(b) : Infinity;
      }
      if (Number.isNaN(from) || Number.isNaN(to)) return undefined;
      from = Math.max(1, from);
      if (to >= from) out.push([from, to]);
    }
    return out;
  };
  let ranges = null;
  let alert = null;
  let any = false;
  for (const raw of s.split('|')) {
    let part = raw.trim();
    if (!part) continue;
    // a mode: what is for the slides, kept (beamer, presentation, all, second); the rest not
    const mode = part.match(/^([a-z]+)\s*:/);
    if (mode) {
      if (!['beamer', 'presentation', 'all', 'second'].includes(mode[1])) continue;
      part = part.slice(mode[0].length);
    }
    const action = part.match(/^([a-z]+)\s*@/);
    if (action) part = part.slice(action[0].length);
    const r = readRanges(part);
    if (r === undefined) return null;
    any = true;
    if (!action) ranges = [...(ranges || []), ...r];
    else if (action[1] === 'alert') alert = [...(alert || []), ...r];
  }
  if (!any && s.trim() && !/^[a-z]+\s*:/.test(s.trim())) return null;
  return { ranges, alert, next: plus ? pauses + 1 : pauses };
}

/** Whether `ranges` (null: all) take in slide `step`. */
export function onAt(ranges, step) {
  return !ranges || ranges.some(([a, b]) => step >= a && step <= b);
}

/** The highest slide `ranges` name (0: none). */
function highest(ranges) {
  let n = 0;
  for (const [a, b] of ranges || []) n = Math.max(n, a, Number.isFinite(b) ? b : 0);
  return n;
}

/**
 * A frame's overlays, in the order they come in it ([{mode, spec}]), read as beamer reads
 * them: {steps, list}, steps how many slides the frame has, list each overlay's {mode, ranges,
 * alert} (a pause's ranges: from the slide it uncovers on).
 */
export function resolveFrame(items) {
  let pauses = 1;
  let steps = 1;
  const list = items.map(({ mode, spec }) => {
    if (mode === 'pause') {
      pauses++;
      steps = Math.max(steps, pauses);
      return { mode, ranges: [[pauses, Infinity]], alert: null };
    }
    const r = parseOverlay(spec, pauses);
    if (!r) return { mode, ranges: null, alert: null };
    pauses = r.next;
    steps = Math.max(steps, highest(r.ranges), highest(r.alert));
    return { mode, ranges: r.ranges, alert: r.alert };
  });
  return { steps, list };
}

/**
 * The classes an overlay (resolveFrame's) takes on slide `step`: [its own, its first child's,
 * its second's, its third's] (the children: \alt's and \temporal's branches). For a pause or a
 * switch, its own are those of what follows it.
 */
export function overlayClasses({ mode, ranges, alert }, step) {
  const on = onAt(ranges, step);
  const own = [];
  const kids = [[], [], []];
  const gone = (yes) => (yes ? ['jb-step-gone'] : []);
  if (mode === 'only') { if (!on) own.push('jb-step-gone'); }
  else if (mode === 'uncover' || mode === 'pause' || mode === 'switch') { if (!on) own.push('jb-step-hidden'); }
  else if (mode === 'invisible') { if (on) own.push('jb-step-hidden'); }
  else if (mode === 'action') { if (!on) own.push('jb-step-plain'); }
  else if (mode === 'alt') {
    kids[0] = gone(!on);
    kids[1] = gone(on);
  } else if (mode === 'temporal') {
    const lo = ranges ? Math.min(...ranges.map((r) => r[0])) : 1;
    const hi = ranges ? Math.max(...ranges.map((r) => r[1])) : Infinity;
    kids[0] = gone(step >= lo);
    kids[1] = gone(!on);
    kids[2] = gone(step <= hi);
  }
  if (alert && onAt(alert, step)) own.push('jb-step-alert');
  return [own, ...kids];
}
