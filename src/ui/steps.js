// A jimbeamer deck's overlays, in the preview: shown all at once, with markers where they are
// (the default, jimbeamer.js's HTML as it is), or stepped through, a frame's slides one at a
// time, as in the PDF ("step overlays" in the rendered panel's head). Stepping, a
// frame with overlays has a small control on it, ‹ 2/4 ›, and ←/→ (PageUp/PageDown) step the
// frame in the middle of the preview while the preview has the focus. A frame starts at its
// last slide, as the PDF's last page of it is laid out; the slide chosen stays across
// renders (by the frame's place in the deck). What is read is overlays.js's; what is not
// shown on a slide only takes classes (deck.css), never a style.

import { resolveFrame, overlayClasses, STEP_CLASSES } from '../overlays.js';
import { $, toast } from './context.js';
import { escapeHtml } from '../markdown.js';
import { report } from './errors.js';

export const steps = { on: false };

const frames = new WeakMap(); // a frame's element → {els, list, steps, step}
const chosen = new Map(); // a frame's place in the deck → the slide chosen ('last': the last)
let shownDoc = null; // the document they were chosen in
const SELECTOR = STEP_CLASSES.map((c) => `.${c}`).join(', ');

const deckFrames = (root) => [...root.querySelectorAll('.jb-deck .jb-frame')];

/**
 * After the preview is shown (preview.js): the choice shown or hidden, and, stepping, the
 * frames just rendered (`fresh`: the elements just shown) set at their slides.
 */
export function noteSteps(root, fresh, doc) {
  const deck = root.querySelector('.jb-deck');
  $('overlaysBox').hidden = !deck;
  $('present').hidden = !deck;
  root.classList.toggle('jb-stepping', steps.on && !!deck);
  if (doc !== shownDoc) { chosen.clear(); shownDoc = doc; }
  if (!steps.on || !deck) return;
  const all = deckFrames(root);
  // the frames rendered anew, and those blocks of which were (a long deck's blocks are smaller)
  const isFresh = new Set(fresh.flatMap((el) => {
    const inside = el.closest('.jb-frame');
    return inside ? [inside] : [...el.querySelectorAll('.jb-frame')];
  }));
  all.forEach((f, k) => {
    const info = frames.get(f);
    if (isFresh.has(f) || !info) setUp(f, info ? choice(info) : chosen.get(k));
  });
  remember(all);
}

/**
 * The preview shows a document's page again as it was left (tabs): the slides chosen are
 * that page's, and stepping is set as it is now.
 */
export function restoreSteps(root, doc) {
  const deck = root.querySelector('.jb-deck');
  $('overlaysBox').hidden = !deck;
  $('present').hidden = !deck;
  shownDoc = doc;
  const all = deckFrames(root);
  remember(all);
  if (root.classList.contains('jb-stepping') !== (steps.on && !!deck)) applySteps();
}

/** Stepping turned on or off: every frame set at its slide, or shown all at once again. */
export function applySteps() {
  const root = $('preview');
  const all = deckFrames(root);
  root.classList.toggle('jb-stepping', steps.on && all.length > 0);
  all.forEach((f, k) => (steps.on ? setUp(f, chosen.get(k)) : clear(f)));
}

/** The slides chosen, by the frames' places in the deck now. */
function remember(all) {
  chosen.clear();
  all.forEach((f, k) => {
    const info = frames.get(f);
    if (info && info.steps > 1) chosen.set(k, choice(info));
  });
}

const choice = (info) => (info.step === info.steps ? 'last' : info.step);

function clear(f) {
  for (const el of f.querySelectorAll(SELECTOR)) el.classList.remove(...STEP_CLASSES);
  f.querySelector(':scope > .jb-stepper')?.remove();
  frames.delete(f);
}

/**
 * A frame's overlays, read (the preview's frame, or a copy of one: ui/present.js): {els, list,
 * steps, step}, at its last slide.
 */
export function readFrame(f) {
  const els = [...f.querySelectorAll('[data-jb-mode]')];
  const r = resolveFrame(els.map((el) => ({ mode: el.dataset.jbMode, spec: el.dataset.jbOv || '' })));
  return { els, list: r.list, steps: r.steps, step: r.steps };
}

/** Show frame `f` (readFrame's `info`) at slide `step`: a copy's, presenting. */
export function showSlide(f, info, step) {
  info.step = Math.min(Math.max(1, step), info.steps);
  show(f, info);
}

/** Read a frame's overlays, and show it at slide `want` (absent or 'last': its last). */
function setUp(f, want) {
  clear(f);
  if (!f.querySelector('[data-jb-mode]')) return;
  const info = readFrame(f);
  if (typeof want === 'number') info.step = Math.min(Math.max(1, want), info.steps);
  frames.set(f, info);
  if (info.steps > 1) f.append(stepper());
  show(f, info);
}

function stepper() {
  const box = document.createElement('div');
  box.className = 'jb-stepper';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'overlays: the slide shown');
  const button = (d, text, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.step = d;
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.title = `${label} (← →, PageUp, PageDown)`;
    return b;
  };
  const count = document.createElement('span');
  count.className = 'jb-stepcount';
  box.append(button(-1, '‹', 'the slide before'), count, button(1, '›', 'the next slide'));
  return box;
}

/** Put the classes of the slide chosen on a frame's overlays. */
function show(f, info) {
  for (const el of f.querySelectorAll(SELECTOR)) el.classList.remove(...STEP_CLASSES);
  const body = f.querySelector('.jb-framebody') || f;
  // what follows a pause or a switch, up to the next one, is theirs
  const marks = info.els.filter((el) => el.dataset.jbMode === 'pause' || el.dataset.jbMode === 'switch');
  info.els.forEach((el, k) => {
    const [own, ...kids] = overlayClasses(info.list[k], info.step);
    const mode = el.dataset.jbMode;
    if (mode === 'pause' || mode === 'switch') {
      if (own.length) following(el, marks[marks.indexOf(el) + 1] ?? null, body, own);
      return;
    }
    if (own.length) el.classList.add(...own);
    kids.forEach((cls, i) => { if (cls.length) el.children[i]?.classList.add(...cls); });
  });
  const count = f.querySelector(':scope > .jb-stepper .jb-stepcount');
  if (count) count.textContent = `${info.step}/${info.steps}`;
}

/** Give `cls` to everything after `mark` up to `stop` (or the end of `root`). */
function following(mark, stop, root, cls) {
  const put = (n) => {
    if (n.nodeType === 1) n.classList.add(...cls);
    else if (n.nodeType === 3 && n.data.trim()) {
      // (text: in a span of its own, kept from then on)
      const span = document.createElement('span');
      span.className = 'jb-stepwrap';
      n.replaceWith(span);
      span.append(n);
      span.classList.add(...cls);
    }
  };
  // into what holds `stop`: what is before it
  const into = (el) => {
    for (let c = el.firstChild; c;) {
      const next = c.nextSibling;
      if (c === stop) return;
      if (c.nodeType === 1 && c.contains(stop)) return into(c);
      put(c);
      c = next;
    }
  };
  for (let n = mark; n && n !== root; n = n.parentNode) {
    for (let s = n.nextSibling; s;) {
      const next = s.nextSibling;
      if (stop && (s === stop || (s.nodeType === 1 && s.contains(stop)))) {
        if (s !== stop) into(s);
        return;
      }
      put(s);
      s = next;
    }
  }
}

/** Step frame `f` by `d` slides; false if it has no slide that way. */
function stepBy(f, d) {
  const info = f && frames.get(f);
  if (!info || info.steps < 2) return false;
  const to = info.step + d;
  if (to < 1 || to > info.steps) return false;
  info.step = to;
  show(f, info);
  remember(deckFrames($('preview')));
  return true;
}

/** The preview's frame `f`, stepping, at slide `step` (as a presentation left it). */
export function stepTo(f, step) {
  const info = steps.on && frames.get(f);
  if (!info || info.steps < 2 || info.step === step) return;
  info.step = Math.min(Math.max(1, step), info.steps);
  show(f, info);
  remember(deckFrames($('preview')));
}

/** Present the deck the preview shows (src/ui/present.js, loaded on first use). */
export function present() {
  return import('./present.js').then((m) => m.startPresenting(),
    (e) => toast(escapeHtml(report(e, 'loading the presentation').message), 8000, { error: true }));
}

/** The frame the keys step: the one with the focus, else the one across the preview's middle. */
function currentFrame() {
  const focused = document.activeElement?.closest?.('.jb-frame');
  if (focused && frames.has(focused)) return focused;
  const pv = $('previewScroll').getBoundingClientRect();
  const mid = (pv.top + pv.bottom) / 2;
  let best = null;
  let dist = Infinity;
  for (const f of deckFrames($('preview'))) {
    const r = f.getBoundingClientRect();
    if (r.bottom < pv.top || r.top > pv.bottom) continue;
    const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
    if (d < dist) { dist = d; best = f; }
  }
  return best;
}

export function initSteps() {
  $('previewScroll').addEventListener('click', (e) => {
    const b = e.target.closest?.('.jb-stepper button[data-step]');
    if (b) stepBy(b.closest('.jb-frame'), +b.dataset.step);
  });
  $('previewScroll').addEventListener('keydown', (e) => {
    if (!steps.on || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const d = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 }[e.key];
    if (!d) return;
    // (at a frame's first or last slide, the keys do what they did: scroll)
    if (stepBy(currentFrame(), d)) e.preventDefault();
  });
}
