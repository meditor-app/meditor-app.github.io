// The formatting buttons on narrow and touch screens, where they are a strip of their own that
// scrolls sideways (app.css): a fade and a chevron at each edge that has more past it (a tap on
// the chevron scrolls that way), and, while the on-screen keyboard is up and the source has
// the focus, the strip docked on the keyboard, where the thumb is, as iA Writer, Obsidian and
// GitHub's app have it. The arithmetic is in fmtstrip.js.

import { scrollEdges, dockShift } from '../fmtstrip.js';
import { src } from './document.js';

// where the buttons are a strip (app.css asks the same of the toolbar)
const strip = matchMedia('(max-width: 900px), (max-height: 500px) and (max-width: 960px), (pointer: coarse) and (max-width: 1279px)');
const CHEVRON = 30; // px: the chevron's width (app.css)

export function initFmtbar() {
  const bar = document.querySelector('.fmtbar');
  if (!bar) return;
  const root = document.documentElement.style;

  const edges = () => {
    const e = scrollEdges(bar.scrollLeft, bar.clientWidth, bar.scrollWidth);
    if (bar.classList.contains('more-left') !== e.left) bar.classList.toggle('more-left', e.left);
    if (bar.classList.contains('more-right') !== e.right) bar.classList.toggle('more-right', e.right);
  };
  bar.addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(edges).observe(bar);
  strip.addEventListener('change', edges);

  // the chevrons are the strip's own (::before, ::after): a tap there, not on a button
  const side = (e) => {
    if (e.target !== bar) return 0;
    const r = bar.getBoundingClientRect();
    if (e.clientX >= r.right - CHEVRON && bar.classList.contains('more-right')) return 1;
    if (e.clientX <= r.left + CHEVRON && bar.classList.contains('more-left')) return -1;
    return 0;
  };
  bar.addEventListener('mousedown', (e) => { if (e.target === bar) e.preventDefault(); }); // (the focus stays in the text)
  bar.addEventListener('click', (e) => {
    const dir = side(e);
    if (dir) bar.scrollBy({ left: dir * bar.clientWidth * 0.7, behavior: 'smooth' });
  });

  // Docked: position: fixed at the bottom of the page (app.css, body.fmtdock), then moved up by
  // what the keyboard covers of it. The page leaves room for it below the panels (--fmt-h).
  const dock = () => {
    const vv = window.visualViewport;
    const on = !!vv && strip.matches && document.body.classList.contains('keyboard') && document.activeElement === src();
    if (document.body.classList.contains('fmtdock') !== on) document.body.classList.toggle('fmtdock', on);
    if (!on) {
      root.removeProperty('--fmt-shift');
      root.removeProperty('--fmt-h');
      return;
    }
    root.setProperty('--fmt-h', `${bar.offsetHeight}px`);
    const was = parseFloat(root.getPropertyValue('--fmt-shift')) || 0;
    root.setProperty('--fmt-shift', `${dockShift(bar.getBoundingClientRect().bottom + was, vv)}px`);
    edges();
  };
  // (view.js sets body.keyboard: after it, whatever told it)
  new MutationObserver(dock).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  window.visualViewport?.addEventListener('resize', dock);
  window.visualViewport?.addEventListener('scroll', dock);
  addEventListener('focusin', dock);
  addEventListener('focusout', () => setTimeout(dock, 120));
  edges();
}
