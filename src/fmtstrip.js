// The formatting buttons as a strip of their own (narrow screens, touch screens): which of its
// edges have more of it past them, and, while the on-screen keyboard is up, how far up it is
// moved to sit on the keyboard. Pure: src/ui/fmtbar.js measures, and moves the strip.

/**
 * Which edges of a strip that scrolls sideways have more past them: `left` once it is scrolled
 * at all, `right` until it is at its end; neither when it all fits. `slack`: px that do not
 * count (a fraction of a pixel left by zooming).
 * @returns {{left: boolean, right: boolean}}
 */
export function scrollEdges(scrollLeft, clientWidth, scrollWidth, slack = 2) {
  const max = scrollWidth - clientWidth;
  if (!(max > slack)) return { left: false, right: false };
  return { left: scrollLeft > slack, right: scrollLeft < max - slack };
}

/**
 * How far up (px) to move the strip, docked at the bottom of its containing block, so that it
 * rests on what is visible: `bottom`, where its bottom is when not moved; `viewport`, the visual
 * viewport ({offsetTop, height}: what the keyboard leaves of the page). 0 where the browser
 * shrank the page for the keyboard already (Chrome on Android), the keyboard's height where it
 * only covers it (Safari, where the page is not fitted to the visual viewport).
 */
export function dockShift(bottom, viewport) {
  const visible = viewport.offsetTop + viewport.height;
  return Math.max(0, Math.round(bottom - visible));
}
