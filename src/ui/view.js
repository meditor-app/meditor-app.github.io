// The view: which panels are shown, the file list, the panels' sizes, the on-screen keyboard,
// and the theme.

import { $, K, store, state, narrow, phone } from './context.js';
import { hasPreview } from './document.js';
import { subst } from './editor.js';
import { marks } from './changes.js';
import { gutter } from './gutter.js';
import { hl } from './highlighting.js';
import { sync, keepCaretInView, linesFit } from './scrollsync.js';
import { steps } from './steps.js';
import { typo } from './typography.js';

// The theme chosen with ◐ ('light' or 'dark'; null follows the system), kept in the prefs. It
// is set the moment this module runs, before boot() and, as a rule, before the page is first
// drawn (index.html loads main.js from <head>; the Content Security Policy allows no inline
// script that could do it sooner). app.css makes native controls follow it (color-scheme).
let theme = ((t) => (t === 'light' || t === 'dark' ? t : null))(store.get(K.prefs, {})?.theme);
if (theme) document.documentElement.dataset.theme = theme;

// ---------------------------------------------------------------- view, panels, theme

// A phone shows one panel at a time and does not offer "both"; what is chosen there is kept
// apart from the choice for wider screens, which the same browser may also have.
export function setView(v) {
  if (!phone.matches) state.wideView = v;
  else if (v !== 'split') state.phoneView = v;
  savePrefs();
  applyView();
}

/** Shows the view chosen (or, for a file that has no rendered page, the source alone). */
export function applyView() {
  let v = phone.matches ? state.phoneView : state.wideView;
  if (!hasPreview()) v = 'edit';
  state.view = v;
  $('workspace').dataset.view = v;
  for (const b of document.querySelectorAll('[data-view]')) {
    if (b.tagName === 'BUTTON') b.setAttribute('aria-checked', String(b.dataset.view === v));
  }
  sync.lineTops = null;
  sync.previewBlocks = null;
  placeSplits();
  showEqualWidths();
}

// On narrow screens the file list is a drawer over the panels: opened for a moment, and not
// remembered.
export function setFilesVisible(on) {
  $('workspace').classList.toggle('nofiles', !on);
  $('toggleFiles').setAttribute('aria-pressed', String(on));
  if (!narrow.matches) {
    state.filesPref = on;
    savePrefs();
  }
  sync.lineTops = null;
  sync.previewBlocks = null;
  placeSplits();
}

export function closeDrawer() {
  if (narrow.matches && !$('workspace').classList.contains('nofiles')) setFilesVisible(false);
}

export function savePrefs() {
  store.set(K.prefs, {
    view: state.wideView,
    phoneView: state.phoneView,
    files: state.filesPref,
    renderer: state.renderer,
    deckRenderer: state.deckRenderer,
    sync: state.sync,
    highlight: hl.on,
    substitute: subst.on,
    lineNumbers: gutter.on,
    changeMarks: marks.on,
    vim: state.vim,
    overlays: steps.on ? 'step' : 'all',
    mdOnly: state.mdOnly,
    ...typo,
    theme,
  });
}

function placeSplits() {
  const ws = $('workspace');
  const panes = ws.querySelectorAll('.files, .editorpane, .previewpane');
  const wsLeft = ws.getBoundingClientRect().left;
  const right = (el) => el.getBoundingClientRect().right - wsLeft;
  const [files, editor] = panes;
  ws.querySelector('[data-split="files"]').style.left = `${right(files)}px`;
  ws.querySelector('[data-split="editor"]').style.left = `${right(editor)}px`;
}

// The panels' sizes as dragged (kept): `files`, the file list's width in px; `editor`, the
// source's share of the width the two panels have (none: half each, the default).
let saved = {};
let apply = () => {};

/** Whether the source and the rendered page are not equally wide, side by side. */
export const unequalWidths = () => state.view === 'split' && !phone.matches && saved.editor != null && Math.abs(saved.editor - 0.5) > 0.005;

/** The source and the rendered page equally wide again (as a double click on their divider). */
export function equalWidths() {
  delete saved.editor;
  store.set(K.panels, saved);
  apply(saved);
  sync.lineTops = null;
  sync.previewBlocks = null;
}

/** The "equal widths" button: shown only when there is something for it to do. */
function showEqualWidths() {
  const b = $('equalWidths');
  if (b) b.hidden = !unequalWidths();
}

export function initSplits() {
  const ws = $('workspace');
  saved = store.get(K.panels, {}) || {};
  apply = (s) => {
    if (s.files) ws.style.setProperty('--files-w', `${s.files}px`);
    else ws.style.removeProperty('--files-w');
    if (s.editor) {
      ws.style.setProperty('--editor-fr', `${s.editor}fr`);
      ws.style.setProperty('--preview-fr', `${1 - s.editor}fr`);
    } else {
      ws.style.removeProperty('--editor-fr');
      ws.style.removeProperty('--preview-fr');
    }
    requestAnimationFrame(placeSplits);
    showEqualWidths();
  };
  apply(saved);
  $('equalWidths').addEventListener('click', equalWidths);
  for (const h of ws.querySelectorAll('.split')) {
    const which = h.dataset.split;
    h.addEventListener('dblclick', () => {
      if (which === 'editor') return equalWidths();
      delete saved[which];
      store.set(K.panels, saved);
      apply(saved);
      sync.lineTops = null;
      sync.previewBlocks = null;
    });
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      h.classList.add('active');
      document.body.classList.add('resizing');
      const r = ws.getBoundingClientRect();
      const move = (ev) => {
        if (which === 'files') {
          saved.files = Math.round(Math.min(Math.max(ev.clientX - r.left, 150), r.width * 0.45));
        } else {
          const ed = ws.querySelector('.editorpane').getBoundingClientRect();
          const pv = ws.querySelector('.previewpane').getBoundingClientRect();
          const total = pv.right - ed.left - 8;
          saved.editor = Math.min(Math.max((ev.clientX - ed.left - 4) / total, 0.15), 0.85);
        }
        apply(saved);
      };
      const up = () => {
        h.removeEventListener('pointermove', move);
        h.removeEventListener('pointerup', up);
        h.removeEventListener('pointercancel', up);
        h.classList.remove('active');
        document.body.classList.remove('resizing');
        store.set(K.panels, saved);
        sync.lineTops = null;
        sync.previewBlocks = null;
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    });
  }
  new ResizeObserver(() => {
    placeSplits();
    if (!linesFit()) sync.lineTops = null; // (the source's lines wrap anew: not when only its height changed)
    sync.previewBlocks = null;
  }).observe(ws);
}

// The on-screen keyboard. Chrome on Android shrinks the page for it (the viewport's
// interactive-widget), Safari only the part of it that is visible: there the page is fitted
// to the visual viewport (--vvh and --vvtop in app.css). Either way the caret is kept in
// sight, and while the keyboard is up, body.keyboard lets the narrow layout drop its masthead.
export function initViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  let width = 0;
  let tallest = 0;
  const fit = () => {
    if (vv.scale > 1.01) return; // zoomed in with two fingers: leave the layout alone
    if (innerWidth !== width) { // turned: the keyboard has another height now
      width = innerWidth;
      tallest = 0;
    }
    tallest = Math.max(tallest, vv.height);
    if (vv.height < innerHeight - 1) {
      root.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.setProperty('--vvtop', `${Math.round(vv.offsetTop)}px`);
    } else {
      root.removeProperty('--vvh');
      root.removeProperty('--vvtop');
    }
    const typing = !!document.activeElement?.matches('input, textarea, select');
    document.body.classList.toggle('keyboard', typing && vv.height < tallest * 0.75);
    requestAnimationFrame(() => keepCaretInView());
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  addEventListener('focusout', () => setTimeout(fit, 100));
  fit();
}

export function initTheme() {
  $('theme').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    theme = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    savePrefs();
  });
}
