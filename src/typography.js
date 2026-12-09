// The source's typography, set under its gear (src/ui/srcmenu.js) and kept in the prefs: the
// text's size, a proportional font in place of the monospaced one, and a maximum line width.
// Pure: what the prefs say, checked, and the CSS variables that say it to app.css
// (src/ui/typography.js sets them on #sources, so the textarea, its highlighted copy and the
// line numbers all follow, laid out alike).
//
// The line width is the source's only: the rendered page already has GitHub's width (920 px
// at most), which is what it shows, so it stays.

/** The sizes offered, in px; 13.5 the default (app.css's). */
export const SIZES = [12, 13.5, 15, 17, 20];
export const DEFAULT_SIZE = 13.5;
/** The line widths offered, in characters; 0: as wide as the panel. */
export const MEASURES = [0, 100, 80, 72];

/**
 * The typography the prefs ask for, anything unknown left at its default.
 * @returns {{srcSize: number, srcFont: 'mono'|'sans', srcMeasure: number}}
 */
export function typography(prefs = {}) {
  return {
    srcSize: SIZES.includes(prefs?.srcSize) ? prefs.srcSize : DEFAULT_SIZE,
    srcFont: prefs?.srcFont === 'sans' ? 'sans' : 'mono',
    srcMeasure: MEASURES.includes(prefs?.srcMeasure) ? prefs.srcMeasure : 0,
  };
}

/** The size `dir` steps (+1 larger, -1 smaller) from `size`, kept within SIZES. */
export function stepSize(size, dir) {
  const i = SIZES.indexOf(size);
  const at = i < 0 ? SIZES.indexOf(DEFAULT_SIZE) : i;
  return SIZES[Math.max(0, Math.min(SIZES.length - 1, at + Math.sign(dir)))];
}

/**
 * The CSS variables of typography `t` (see typography()): a value to set, or null to remove
 * the variable, so that app.css's default holds (as it does for the defaults).
 * @returns {Record<string, string|null>}
 */
export function typographyVars(t) {
  const { srcSize, srcFont, srcMeasure } = typography(t);
  return {
    '--src-size': srcSize === DEFAULT_SIZE ? null : `${srcSize}px`,
    '--src-font': srcFont === 'sans' ? 'var(--sans)' : null,
    '--src-measure': srcMeasure ? String(srcMeasure) : null,
  };
}
