// What went wrong, in one place: every uncaught error and rejected promise, and the errors the
// page caught and told of (report()), kept in memory (src/errorlog.js); a notice that stays
// until dismissed for those nobody caught; and the diagnostics dialog, which lists them and
// copies a report, tokens taken out, to paste into an issue. Nothing is sent anywhere.
//
// index.html loads this module as a script of its own, before main.js, so that it listens
// before anything else runs: an error while the page starts, or a module of it that does not
// load, is caught too. It therefore depends on nothing of the page but the pure modules below
// (and wires its own elements), so that it works when the rest does not.

import { ErrorLog, describe, isNoise, diagnosticsReport } from '../errorlog.js';
import { AUTH_KEY } from '../auth.js';
import { buildLabel } from '../config.js';
import { rescue } from './deploy.js';

const log = new ErrorLog();
const $ = (id) => document.getElementById(id);

// Where the sign-in keeps what must never be copied (auth.js; and in src/ui/context.js, K.pending
// and K.oldToken): the token and its refresh token, a sign-in's state and PKCE verifier.
const SIGNIN_KEYS = [AUTH_KEY, 'meditor:signin', 'meditor:token'];
const SECRET_FIELDS = ['token', 'refresh', 'verifier', 'state'];

/** The secrets this browser holds now, for redact(): each is taken out wherever it appears. */
export function secrets() {
  const out = [];
  for (const area of [() => localStorage, () => sessionStorage]) {
    for (const k of SIGNIN_KEYS) {
      let v = null;
      try { v = area().getItem(k); } catch { continue; }
      if (!v) continue;
      out.push(v);
      try {
        const o = JSON.parse(v);
        if (typeof o === 'string') out.push(o);
        else if (o && typeof o === 'object') for (const f of SECRET_FIELDS) if (typeof o[f] === 'string') out.push(o[f]);
      } catch { /* a bare token (meditor:token) */ }
    }
  }
  return out;
}

// ---------------------------------------------------------------- what the user was doing

/** The last thing the user did (a click, a shortcut), so that an uncaught error says when it happened. */
let lastDid = null;
const DID_FOR = 15000; // ms: an error later than this is not put down to it

function describeTarget(el) {
  const t = el.closest('button, a, [role="menuitem"], [role="tab"], [data-cmd], summary, label, select, input, textarea');
  if (!t) return null;
  if (t.matches('textarea, input[type="text"], input[type="search"], input:not([type])')) return null; // typing: not worth naming
  const label = (t.getAttribute('aria-label') || t.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const where = t.closest('dialog[id]')?.id;
  return `${t.id ? `#${t.id}` : t.dataset.cmd ? `[data-cmd=${t.dataset.cmd}]` : t.tagName.toLowerCase()}${label ? ` “${label}”` : ''}${where ? ` in #${where}` : ''}`;
}

addEventListener('click', (e) => {
  const what = e.target instanceof Element && describeTarget(e.target);
  if (what) lastDid = { what: `clicked ${what}`, at: Date.now() };
}, true);
addEventListener('keydown', (e) => {
  // a shortcut, never what was typed
  if (!(e.ctrlKey || e.metaKey || e.altKey) && !/^(?:F\d+|Escape|Enter|Tab)$/.test(e.key)) return;
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;
  const mods = `${e.ctrlKey ? 'Ctrl+' : ''}${e.metaKey ? 'Meta+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}`;
  lastDid = { what: `pressed ${mods}${e.key.length === 1 ? e.key.toUpperCase() : e.key}`, at: Date.now() };
}, true);

function guessAction() {
  if (!lastDid || Date.now() - lastDid.at > DID_FOR) return booted ? '' : 'starting';
  return `${lastDid.what} ${Math.round((Date.now() - lastDid.at) / 1000)} s before`;
}

let booted = false;
/** The page has started (boot() done): an error from now on is not "while starting". */
export function started() {
  booted = true;
}

// ---------------------------------------------------------------- recording

// errors already recorded (by busy(), say, then again by its caller, or as uncaught when
// nobody caught it after all), and their entries
const recorded = new WeakMap();

/**
 * Records an error the page caught (and told the user of, as a rule): `action` says what the
 * user was doing ("committing", "opening README.md"). `notice`: show the error notice too,
 * for an error nobody else told of. Noise (an aborted fetch or picker) is not recorded.
 * Returns the error, to rethrow or pass on.
 */
export function report(err, action = '', { notice = false, kind = 'caught' } = {}) {
  try {
    const object = err && typeof err === 'object';
    const seen = object && recorded.get(err);
    if (seen) {
      // (recorded as caught, and then nobody caught it after all)
      if (notice) {
        if (kind !== 'caught') seen.kind = kind;
        notify(seen, false);
      }
      return err;
    }
    const d = describe(err);
    if (isNoise(d, location.origin)) return err;
    const { entry, repeat } = log.add({ message: d.name && d.name !== 'Error' && !d.message.startsWith(d.name) ? `${d.name}: ${d.message}` : d.message, stack: d.stack, action, kind }, secrets());
    if (object) recorded.set(err, entry);
    showCount();
    if (notice) notify(entry, repeat);
    if ($('diagDlg')?.open) renderDiag();
  } catch { /* reporting must never fail the caller */ }
  return err;
}

// uncaught errors, and promises rejected with nobody to catch them
addEventListener('error', (e) => {
  // a script of the page that did not load (main.js, say): the event is the element's, caught on its way down
  if (!(e instanceof ErrorEvent)) {
    const t = e.target;
    if (t instanceof HTMLScriptElement && t.src.startsWith(location.origin)) {
      report(new Error(`could not load ${t.src.slice(location.origin.length + 1)}`), 'starting', { notice: true, kind: 'error' });
    }
    return;
  }
  const thrown = e.error ?? { name: '', message: e.message, stack: '' };
  if (isNoise({ ...describe(thrown), filename: e.filename }, location.origin)) return;
  if (!e.error && !describe(thrown).stack && e.filename) {
    // (no Error object: where it was is all there is)
    thrown.stack = `at ${e.filename}:${e.lineno}:${e.colno}`;
  }
  report(thrown, guessAction(), { notice: true, kind: 'error' });
}, true);
addEventListener('unhandledrejection', (e) => {
  report(e.reason, guessAction(), { notice: true, kind: 'rejection' });
});

// ---------------------------------------------------------------- the notice

const dismissed = new WeakSet(); // entries the user dismissed: their repeats do not bring the notice back
let shownEntries = [];

function notify(entry, repeat) {
  if (repeat && dismissed.has(entry)) return;
  const n = $('errNotice');
  if (!n) return;
  if (n.hidden) shownEntries = [];
  if (!shownEntries.includes(entry)) shownEntries.push(entry);
  const first = entry.message.split('\n')[0];
  $('errText').textContent = first.length > 160 ? `${first.slice(0, 160)}…` : first;
  $('errText').title = entry.message;
  const more = shownEntries.length - 1;
  $('errCount').textContent = [entry.count > 1 ? `×${entry.count}` : '', more ? `+${more} more` : ''].filter(Boolean).join(' · ');
  n.hidden = false;
  // (while starting: this deploy may be broken, and a newer one would mend it: deploy.js)
  if (!booted) rescue();
}

function dismiss() {
  for (const e of shownEntries) dismissed.add(e);
  shownEntries = [];
  $('errNotice').hidden = true;
}

/** The status bar's build label counts the errors recorded. */
function showCount() {
  const b = $('buildErrors');
  if (!b) return;
  const n = log.list.length;
  b.textContent = n ? `⚠ ${n}` : '';
  b.hidden = !n;
  $('build').setAttribute('aria-label', `${$('buildText').textContent}${n ? `, ${n === 1 ? '1 error' : `${n} errors`} recorded` : ''}: diagnostics`);
}

// ---------------------------------------------------------------- the diagnostics dialog

/** What the report says of the document in front, set by boot() (none before it). */
let describeDocument = () => '';
export function setDocumentInfo(fn) {
  describeDocument = fn;
}

function displayMode() {
  for (const m of ['fullscreen', 'standalone', 'minimal-ui', 'window-controls-overlay']) {
    if (matchMedia(`(display-mode: ${m})`).matches) return `${m} (installed app)`;
  }
  return navigator.standalone === true ? 'standalone (home screen)' : 'browser';
}

const build = () => {
  const a = $('build');
  const b = buildLabel(a?.dataset.sha, a?.dataset.date);
  return b.href ? `${a.dataset.sha}${/^\d{4}-\d{2}-\d{2}$/.test(a.dataset.date) ? ` (${a.dataset.date})` : ''}` : b.text;
};

/** The report "copy diagnostics" copies (and the dialog shows). */
export function diagnosticsText() {
  let doc = '';
  try { doc = describeDocument(); } catch (e) { doc = `(${e.message})`; }
  return diagnosticsReport({
    entries: log.entries(),
    build: build(),
    userAgent: navigator.userAgent,
    displayMode: displayMode(),
    online: navigator.onLine,
    page: location.origin + location.pathname,
    document: doc,
    secrets: secrets(),
  });
}

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function renderDiag() {
  const list = $('diagList');
  list.replaceChildren();
  const entries = log.entries().reverse();
  for (const x of entries) {
    const li = el('li');
    const head = el('div', 'diaghead');
    head.append(el('span', 'diagtime', clock(x.time)), el('span', `diagkind ${x.kind}`, x.kind === 'caught' ? 'handled' : x.kind === 'rejection' ? 'uncaught (promise)' : 'uncaught'));
    if (x.count > 1) head.append(el('span', 'diagcount', `×${x.count}`));
    if (x.action) head.append(el('span', 'diagaction', x.action));
    li.append(head, el('div', 'diagmsg', x.message));
    if (x.stack) {
      const d = el('details', 'diagstack');
      d.append(el('summary', '', 'stack'), el('pre', '', x.stack));
      li.append(d);
    }
    list.append(li);
  }
  $('diagEmpty').hidden = !!entries.length;
  $('diagClear').disabled = !entries.length;
  const a = $('diagBuild');
  const b = buildLabel(a.dataset.sha, a.dataset.date);
  $('diagBuild').textContent = b.text;
  if (b.href) $('diagBuild').href = b.href;
  else $('diagBuild').removeAttribute('href');
  $('diagReport').textContent = diagnosticsText();
}

export function openDiagnostics() {
  const d = $('diagDlg');
  $('diagNote').textContent = '';
  renderDiag();
  if (!d.open) d.showModal();
  $('diagCopy').focus();
  dismiss();
}

async function copyDiagnostics() {
  const text = diagnosticsText();
  $('diagReport').textContent = text;
  try {
    await navigator.clipboard.writeText(text);
    $('diagNote').textContent = 'Copied. Paste it into an issue (the report holds no token, nor the text of your documents; an error may name a repository or a file).';
  } catch {
    // no clipboard: the report is selected, to copy by hand
    $('diagReportBox').open = true;
    getSelection()?.selectAllChildren($('diagReport'));
    $('diagNote').textContent = 'This browser would not copy it: the report below is selected, copy it with Ctrl+C (⌘C).';
  }
}

// ---------------------------------------------------------------- wiring (the page may not have started)

function wire() {
  const a = $('build');
  if (!a) return;
  const b = buildLabel(a.dataset.sha, a.dataset.date);
  $('buildText').textContent = b.text;
  a.title = `${b.title}. Click for diagnostics: the errors recorded in this tab, and a report to copy into an issue.`;
  $('diagBuild').dataset.sha = a.dataset.sha;
  $('diagBuild').dataset.date = a.dataset.date;
  showCount();
  a.addEventListener('click', openDiagnostics);
  $('errDetails').addEventListener('click', openDiagnostics);
  $('diagOpen').addEventListener('click', () => {
    $('signinDlg').close();
    openDiagnostics();
  });
  $('errDismiss').addEventListener('click', dismiss);
  $('diagCopy').addEventListener('click', copyDiagnostics);
  $('diagClear').addEventListener('click', () => {
    log.clear();
    showCount();
    renderDiag();
    $('diagNote').textContent = '';
  });
  $('diagClose').addEventListener('click', () => $('diagDlg').close());
}
wire();
