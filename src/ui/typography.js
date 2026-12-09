// The source's typography (typography.js): its size, font and line width, set on #sources as
// CSS variables that app.css lays the textarea, its highlighted copy and the line numbers out
// by, alike.

import { typography, typographyVars, stepSize } from '../typography.js';
import { $ } from './context.js';
import { drawGutterSoon } from './gutter.js';
import { fitHl } from './highlighting.js';
import { sync, keepCaretInView } from './scrollsync.js';
import { savePrefs } from './view.js';

/** As in the prefs: {srcSize, srcFont, srcMeasure} (view.js savePrefs keeps it). */
export const typo = typography();

/** Takes the prefs' typography, and shows the source in it. */
export function initTypography(prefs) {
  Object.assign(typo, typography(prefs));
  applyTypography(false);
}

/** Changes the typography (some of {srcSize, srcFont, srcMeasure}), keeps it, shows it. */
export function setTypography(change) {
  Object.assign(typo, typography({ ...typo, ...change }));
  savePrefs();
  applyTypography();
}

/** A size larger (`dir` 1) or smaller (-1). */
export const stepTypeSize = (dir) => setTypography({ srcSize: stepSize(typo.srcSize, dir) });

/** `relayout`: the source was shown in another before (not as the page starts). */
function applyTypography(relayout = true) {
  const box = $('sources');
  for (const [k, v] of Object.entries(typographyVars(typo))) {
    if (v === null) box.style.removeProperty(k);
    else box.style.setProperty(k, v);
  }
  box.classList.toggle('measured', !!typo.srcMeasure);
  if (!relayout) return;
  // the lines wrap anew: measured again (the line numbers, sync scroll), and the copy fitted
  sync.lineTops = null;
  sync.previewBlocks = null;
  fitHl();
  drawGutterSoon();
  requestAnimationFrame(() => keepCaretInView());
}
