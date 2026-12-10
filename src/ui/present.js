// Presenting a jimbeamer deck (the "present" button, F5, the palette): the slides one at a
// time, full screen (or, where the browser refuses that, over the whole window), each as
// large as the screen allows at the deck's shape, its overlays stepped through as the PDF's
// pages go (src/present.js moves through them; steps.js shows a frame's slide). What is shown
// is a copy of the preview's frame, cloned as it is rendered: nothing is rendered again, and
// the preview is left as it was. Loaded on first use (steps.js present()).
//
// → Space PageDown Enter or a click: the next slide; ← Backspace PageUp: the one before;
// Home, End; N: a strip with the slide's number, the time since the start and its @note;
// Esc, or leaving full screen, ends it, with the preview scrolled to the slide shown last. On
// a touch screen, a swipe to the left or right.

import { presentAction, swipeAction, frameAtLine, move, infoLine } from '../present.js';
import { readFrame, showSlide, stepTo } from './steps.js';
import { $, state, status } from './context.js';
import { src } from './document.js';

let session = null;

/** The frame across the middle of the preview, or the first one in view: its index. */
function middleFrame(frames) {
  const pv = $('previewScroll').getBoundingClientRect();
  const mid = (pv.top + pv.bottom) / 2;
  let best = 0;
  let dist = Infinity;
  frames.forEach((f, k) => {
    const r = f.getBoundingClientRect();
    const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
    if (d < dist) { dist = d; best = k; }
  });
  return best;
}

/** The caret's line in the source (0 on). */
function caretLine() {
  const ta = src();
  let n = 0;
  for (let i = ta.value.indexOf('\n'); i >= 0 && i < ta.selectionStart; i = ta.value.indexOf('\n', i + 1)) n++;
  return n;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

/** Start presenting the deck the preview shows, at the slide the caret (or the preview) is at. */
export function startPresenting() {
  if (session) return;
  const deck = $('preview').querySelector('.jb-deck');
  const frames = deck ? [...deck.querySelectorAll('.jb-frame')] : [];
  if (!frames.length) {
    status('There are no slides to present: render the deck with jimbeamer first.', 'warn');
    return;
  }
  const counts = frames.map((f) => readFrame(f).steps);
  const fromPreview = state.view === 'preview' || $('previewScroll').contains(document.activeElement);
  const start = fromPreview ? middleFrame(frames) : frameAtLine(frames.map((f) => parseInt(f.dataset.line, 10)), caretLine());

  const root = el('div', 'markdown-body jb-stepping jb-present');
  root.id = 'presenting';
  root.tabIndex = -1;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'presentation');
  // the deck's own element, empty: its classes give the slides their shape, type and look
  const stage = deck.cloneNode(false);
  stage.removeAttribute('id');
  const info = el('div', 'jb-presentinfo');
  info.hidden = true;
  info.setAttribute('aria-live', 'polite');
  const line = el('div', 'jb-presentline');
  const notes = el('div', 'jb-presentnotes');
  info.append(line, notes);
  const close = el('button', 'jb-presentclose', '×');
  close.type = 'button';
  close.title = 'leave the presentation (Esc)';
  close.setAttribute('aria-label', 'leave the presentation');
  root.append(stage, info, close);

  const s = session = {
    root, frames, counts, pos: { frame: start, step: 1 }, shown: null, full: false,
    began: Date.now(), timer: 0, idle: 0, swiped: 0, touch: null, back: document.activeElement,
  };

  /** Show the slide at s.pos (the frame copied anew only when it changes). */
  const draw = () => {
    const { frame, step } = s.pos;
    if (s.shown?.frame !== frame) {
      const f = frames[frame].cloneNode(true);
      f.querySelector(':scope > .jb-stepper')?.remove();
      f.classList.remove('jb-overflow');
      // (the copy's ids would be the preview's twice over)
      for (const x of f.querySelectorAll('[id]')) x.removeAttribute('id');
      s.shown = { frame, el: f, info: readFrame(f) };
      stage.replaceChildren(f);
    }
    showSlide(s.shown.el, s.shown.info, step);
    root.dataset.frame = frame + 1;
    root.dataset.step = step;
    if (!info.hidden) fill();
  };
  /** The strip: where the presentation is, how long it has run, the slide's notes. */
  const fill = () => {
    line.textContent = infoLine(s.pos, counts, Date.now() - s.began);
    const kept = [...s.shown.el.querySelectorAll('.jb-note')].map((n) => {
      const c = n.cloneNode(true);
      c.querySelector(':scope > .jb-tag')?.remove();
      c.className = 'jb-presentnote';
      return c;
    });
    notes.replaceChildren(...kept);
  };
  const act = (a) => {
    if (a === 'exit') return stopPresenting();
    if (a === 'info') {
      info.hidden = !info.hidden;
      clearInterval(s.timer);
      if (!info.hidden) {
        fill();
        s.timer = setInterval(() => { line.textContent = infoLine(s.pos, counts, Date.now() - s.began); }, 1000);
      }
      return;
    }
    const to = move(s.pos, counts, a);
    if (to.frame === s.pos.frame && to.step === s.pos.step) return;
    s.pos = to;
    draw();
  };

  s.onKey = (e) => {
    // (the page's own keys wait: nothing under the presentation is to act)
    e.stopPropagation();
    const a = presentAction(e);
    if (a) {
      e.preventDefault();
      act(a);
    } else if (e.key === 'Tab' || e.key === 'F5') {
      e.preventDefault();
    }
  };
  s.onFull = () => {
    if (document.fullscreenElement === root) s.full = true;
    else if (s.full) stopPresenting();
  };
  root.addEventListener('click', (e) => {
    if (e.target.closest('.jb-presentclose')) return stopPresenting();
    if (Date.now() - s.swiped < 500 || e.target.closest('.jb-presentinfo')) return;
    const a = e.target.closest('a[href]');
    if (a) {
      // a link to elsewhere opens in a tab of its own (preview.js fixRelative); one into the
      // page would move the editor behind
      if (a.getAttribute('href').startsWith('#')) e.preventDefault();
      return;
    }
    act('next');
  });
  root.addEventListener('pointerdown', (e) => {
    s.touch = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY };
  });
  root.addEventListener('pointerup', (e) => {
    const t = s.touch;
    s.touch = null;
    if (!t) return;
    const a = swipeAction(e.clientX - t.x, e.clientY - t.y);
    if (a) {
      s.swiped = Date.now();
      act(a);
    }
  });
  // the pointer hidden while it stays still
  root.addEventListener('pointermove', () => {
    root.classList.remove('jb-idle');
    clearTimeout(s.idle);
    s.idle = setTimeout(() => root.classList.add('jb-idle'), 2500);
  });

  addEventListener('keydown', s.onKey, true);
  document.addEventListener('fullscreenchange', s.onFull);
  document.body.append(root);
  draw();
  root.focus({ preventScroll: true });
  s.idle = setTimeout(() => root.classList.add('jb-idle'), 2500);
  // full screen if the browser lets it; else the presentation fills the window, as it is
  if (document.fullscreenEnabled && root.requestFullscreen) {
    root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  }
}

/** Stop presenting: the preview scrolled to the slide shown last, which it steps to. */
export function stopPresenting() {
  const s = session;
  if (!s) return;
  session = null;
  removeEventListener('keydown', s.onKey, true);
  document.removeEventListener('fullscreenchange', s.onFull);
  clearInterval(s.timer);
  clearTimeout(s.idle);
  const left = document.fullscreenElement === s.root ? document.exitFullscreen().catch(() => {}) : Promise.resolve();
  s.root.remove();
  if (s.back?.isConnected) s.back.focus({ preventScroll: true });
  left.then(() => requestAnimationFrame(() => {
    const pv = $('previewScroll');
    const f = s.frames[s.pos.frame]?.isConnected ? s.frames[s.pos.frame] : $('preview').querySelectorAll('.jb-deck .jb-frame')[s.pos.frame];
    if (!f) return;
    stepTo(f, s.pos.step);
    if (!pv.offsetParent) return; // (the rendered panel not shown)
    pv.scrollTop += f.getBoundingClientRect().top - pv.getBoundingClientRect().top - 12;
  }));
}

