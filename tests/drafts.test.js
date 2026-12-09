import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Drafts, ParsedDrafts, PARSE_KEEP, draftAction, draftOnOpen, newFileText, shouldAskPersist, PERSIST_RETRY } from '../src/drafts.js';

// local storage as the tabs of one browser share it; `full` makes it refuse writes
function storage() {
  const m = new Map();
  return {
    m,
    full: false,
    get(k) { return m.has(k) ? JSON.parse(m.get(k)) : null; },
    set(k, v) {
      if (this.full) return false;
      m.set(k, JSON.stringify(v));
      return true;
    },
    del(k) { m.delete(k); },
  };
}
let clock = 1000;
const now = () => ++clock;

// a tab: the drafts and the editor's text, as the page (src/ui/) drives them
function tab(store) {
  const d = new Drafts(store, now);
  const t = {
    d,
    text: '',
    scratch() { t.text = d.openScratch('scratch', 'WELCOME'); return t; },
    open(key, doc, template) { const r = d.openFile(key, doc, template); t.text = r.text; return r; },
    type(s) { t.text = s; d.edit(); return t.close(); },
    // (what was stored before: tested on its own below)
    close() { const { stored, ...r } = d.save(t.text); return r; },
  };
  return t;
}

const X = 'meditor:draft:o/r@main:X.md';
const fileX = { base: 'base\n', sha: 's1', isNew: false };

test('a tab that never edited the scratchpad leaves what another tab saved', () => {
  const s = storage();
  const a = tab(s).scratch();
  const b = tab(s).scratch();
  a.type('important notes');
  a.close();
  b.close();
  assert.equal(tab(s).scratch().text, 'important notes');
});

test('a tab that never edited a file does not delete another tab\'s draft of it', () => {
  const s = storage();
  const a = tab(s);
  const b = tab(s);
  a.open(X, fileX);
  b.open(X, fileX);
  a.type('mine\n');
  a.close();
  b.close(); // or opens another file, which saves first
  assert.equal(s.get(X).text, 'mine\n');
  const c = tab(s).open(X, fileX);
  assert.equal(c.kind, 'restored');
  assert.equal(c.text, 'mine\n');
});

test('a tab that edits back to the file\'s text keeps a newer draft from another tab', () => {
  const s = storage();
  const a = tab(s);
  const b = tab(s);
  a.open(X, fileX);
  b.open(X, fileX);
  b.type('x');
  a.type('mine\n');
  b.type('base\n'); // undone in b: back to the file's text, but a's draft is newer
  b.close();
  assert.equal(s.get(X).text, 'mine\n');
  // what b itself wrote, it may delete
  const c = tab(s);
  c.open(X, fileX);
  c.type('base\n');
  assert.equal(s.get(X), null);
});

test('another tab\'s draft of the open document is offered, then taken or overridden', () => {
  const s = storage();
  const a = tab(s);
  const b = tab(s);
  a.open(X, fileX);
  b.open(X, fileX);
  a.type('from a\n');
  const offer = b.d.incoming(X, s.get(X), b.text);
  assert.equal(offer.text, 'from a\n');
  assert.equal(b.d.incoming('meditor:draft:o/r@main:Y.md', s.get(X), b.text), null);
  assert.equal(a.d.incoming(X, s.get(X), a.text), null); // its own write
  b.d.take(offer);
  b.text = offer.text;
  b.close();
  assert.equal(s.get(X).text, 'from a\n');
  b.d.keepMine(offer);
  b.text = 'base\n';
  b.close(); // the user chose b's text, the file's own: the draft goes
  assert.equal(s.get(X), null);
});

test('a draft that conflicts with GitHub stays until it is restored or discarded', () => {
  const s = storage();
  s.set(X, { text: 'my edit\n', sha: 's1', at: 1 });
  const changed = { base: 'theirs\n', sha: 's2', isNew: false };
  const a = tab(s);
  const r = a.open(X, changed);
  assert.equal(r.kind, 'conflict');
  assert.equal(r.text, 'theirs\n');
  assert.equal(r.draft.text, 'my edit\n');
  a.close(); // the timer 0.4 s after opening, a reload, another file
  assert.equal(s.get(X).text, 'my edit\n');
  assert.equal(tab(s).open(X, changed).kind, 'conflict');
  // edits while it waits are not stored over it, but kept by the tab and reported
  const res = a.type('theirs, edited\n');
  assert.deepEqual(res, { action: 'keep', ok: false });
  assert.equal(a.d.pending, true);
  assert.equal(s.get(X).text, 'my edit\n');
  const again = a.open(X, changed); // away and back, in the same tab
  assert.equal(again.text, 'theirs, edited\n');
  assert.equal(again.kind, 'conflict');
  // restore my version
  a.d.resolve();
  a.type(r.draft.text);
  assert.deepEqual({ ...s.get(X), at: 0 }, { text: 'my edit\n', sha: 's2', at: 0 });
  assert.equal(tab(s).open(X, changed).kind, 'restored');
  // discard it
  s.set(X, { text: 'my edit\n', sha: 's1', at: 1 });
  const b = tab(s);
  b.open(X, changed);
  b.d.discard();
  b.type('theirs\n');
  assert.equal(s.get(X), null);
});

test('the decision itself', () => {
  const stored = { text: 'old', sha: 's1', at: 5 };
  // the issue's case: a conflicting draft, the text still the file's
  assert.equal(draftAction({ stored, text: 'b', base: 'b', edited: true, conflict: true, seen: 5 }), 'keep');
  assert.equal(draftAction({ stored, text: 'b', base: 'b', edited: false, conflict: false, seen: 5 }), 'keep');
  assert.equal(draftAction({ stored, text: 'b', base: 'b', edited: true, conflict: false, seen: 5 }), 'del');
  assert.equal(draftAction({ stored, text: 'b', base: 'b', edited: true, conflict: false, seen: 4 }), 'keep');
  assert.equal(draftAction({ stored, text: 'c', base: 'b', edited: true, conflict: false, seen: 4 }), 'set');
  assert.equal(draftAction({ stored: null, text: 'b', base: null, edited: true, conflict: false, seen: 0 }), 'set');
  // a draft equal to the file's text is dropped, one with the file's sha restored
  assert.deepEqual(draftOnOpen({ text: 'b', sha: 's1' }, { base: 'b', sha: 's1' }), { text: 'b', kind: null, drop: true });
  assert.deepEqual(draftOnOpen({ text: 'c', sha: 's1' }, { base: 'b', sha: 's1' }), { text: 'c', kind: 'restored', drop: false });
  assert.deepEqual(draftOnOpen({ text: 'c', sha: 's1' }, { base: 'b', sha: 's2' }), { text: 'b', kind: 'conflict', drop: false });
  assert.deepEqual(draftOnOpen(null, { base: 'b', sha: 's1' }), { text: 'b', kind: null, drop: false });
});

test('opening a path that does not exist stores nothing until the user types', () => {
  const s = storage();
  const key = 'meditor:draft:o/r@gh-pages:README.md';
  const doc = { base: '', sha: null, isNew: true };
  const tpl = newFileText('README.md');
  assert.equal(tpl, '# README\n\n');
  assert.equal(newFileText('docs/how-to_use.markdown'), '# How to use\n\n');
  const a = tab(s);
  const r = a.open(key, doc, tpl);
  assert.equal(r.text, '# README\n\n');
  assert.equal(r.kind, null);
  a.close();
  assert.equal(s.get(key), null);
  // a phantom left by older versions goes too
  s.set(key, { text: '# README\n\n', sha: null, at: 1 });
  assert.equal(tab(s).open(key, doc, tpl).kind, null);
  assert.equal(s.get(key), null);
  // typed: kept
  a.type('# README\n\nhello\n');
  assert.equal(s.get(key).text, '# README\n\nhello\n');
  assert.equal(tab(s).open(key, doc, tpl).kind, 'restored');
});

test('when storage is full the text is reported unsaved and kept in memory', () => {
  const s = storage();
  const a = tab(s);
  a.open(X, fileX);
  s.full = true;
  assert.deepEqual(a.type('big edit\n'), { action: 'set', ok: false });
  assert.equal(a.d.pending, true); // the page asks before the page is left
  a.open('meditor:draft:o/r@main:Y.md', { base: 'y', sha: 'sy', isNew: false });
  const back = a.open(X, fileX);
  assert.equal(back.text, 'big edit\n');
  assert.equal(back.unsaved, true);
  assert.equal(a.d.pending, true);
  s.full = false;
  assert.deepEqual(a.close(), { action: 'set', ok: true });
  assert.equal(a.d.pending, false);
  assert.equal(s.get(X).text, 'big edit\n');
  // the scratchpad too
  s.full = true;
  a.scratch();
  assert.equal(a.type('notes').ok, false);
  assert.equal(a.scratch().text, 'notes');
});

test('the scratchpad stored as a bare string by earlier versions still opens', () => {
  const s = storage();
  s.m.set('scratch', JSON.stringify('old notes'));
  assert.equal(tab(s).scratch().text, 'old notes');
  assert.equal(tab(storage()).scratch().text, 'WELCOME');
});

test('commit, move and a newer base', () => {
  const s = storage();
  const a = tab(s);
  a.open(X, fileX);
  a.type('changed\n');
  a.d.committed(X, 'changed\n', 's2');
  assert.equal(s.get(X), null);
  assert.equal(a.close().action, 'keep');
  a.type('more\n');
  assert.equal(s.get(X).sha, 's2');
  const Z = 'meditor:draft:o/r@main:Z.md';
  s.set(Z, s.get(X)); // the page moves the stored draft
  s.del(X);
  a.d.rename(Z);
  a.type('more, moved\n');
  assert.equal(s.get(Z).text, 'more, moved\n');
  assert.equal(s.get(X), null);
  a.d.rebase('newer\n', 's3');
  a.close();
  assert.equal(s.get(Z).sha, 's3');
});

test('text only in memory keeps the tab asking after another document is opened', () => {
  const s = storage();
  const Y = 'meditor:draft:o/r@main:Y.md';
  const fileY = { base: 'y', sha: 'sy', isNew: false };
  const a = tab(s);
  a.open(X, fileX);
  s.full = true;
  a.type('big edit\n');
  assert.equal(a.d.unstored, 'full');
  a.open(Y, fileY);
  assert.equal(a.d.pending, true); // the page asks before the page is left
  assert.equal(a.d.unstored, 'other'); // and keeps the warning up
  a.scratch();
  assert.equal(a.d.pending, true);
  // edits held back by a conflict, then another document
  const s2 = storage();
  s2.set(X, { text: 'my edit\n', sha: 's0', at: 1 });
  const b = tab(s2);
  b.open(X, fileX);
  b.type('base, edited\n');
  assert.equal(b.d.unstored, 'held');
  b.open(Y, fileY);
  assert.equal(b.d.pending, true);
  assert.equal(b.d.unstored, 'other');
  // stored at last: nothing is pending
  s.full = false;
  a.open(X, fileX);
  a.close();
  assert.equal(a.d.pending, false);
  assert.equal(a.d.unstored, null);
});

test('text only in memory, made before the file changed on GitHub, is offered as a conflict', () => {
  const s = storage();
  const a = tab(s);
  const c1 = { base: 'c', sha: 'c1', isNew: false };
  const c2 = { base: 'c2', sha: 'c2', isNew: false };
  a.open(X, c1);
  s.full = true;
  a.type('c work');
  s.full = false;
  a.open('meditor:draft:o/r@main:Y.md', { base: 'y', sha: 'sy', isNew: false });
  const r = a.open(X, c2);
  assert.equal(r.kind, 'conflict');
  assert.equal(r.text, 'c2');
  assert.equal(r.draft.text, 'c work');
  assert.equal(r.unsaved, true);
  assert.equal(a.d.unstored, 'full');
  // edits while it waits do not replace it
  a.type('c2, edited');
  a.open('meditor:draft:o/r@main:Y.md', { base: 'y', sha: 'sy', isNew: false });
  const back = a.open(X, c2);
  assert.equal(back.kind, 'conflict');
  assert.equal(back.text, 'c2, edited');
  assert.equal(back.draft.text, 'c work');
  // restore my version: stored, with the file's sha now
  a.d.resolve();
  a.type(back.draft.text);
  assert.equal(s.get(X).text, 'c work');
  assert.equal(s.get(X).sha, 'c2');
  assert.equal(a.d.pending, false);
});

test('committing in one tab leaves a newer draft another tab wrote', () => {
  const s = storage();
  const a = tab(s);
  const b = tab(s);
  a.open(X, fileX);
  b.open(X, fileX);
  a.type('A work\n');
  b.type('B work\n');
  a.d.committed(X, 'A work\n', 's2');
  assert.equal(s.get(X).text, 'B work\n');
  assert.equal(tab(s).open(X, { base: 'A work\n', sha: 's2', isNew: false }).kind, 'conflict');
  // its own draft goes
  a.type('A more\n');
  a.d.committed(X, 'A more\n', 's3');
  assert.equal(s.get(X), null);
});

test('another tab\'s draft made on another version of the file is offered as such', () => {
  const s = storage();
  const a = tab(s);
  const b = tab(s);
  a.open(X, { base: 'old', sha: 's1', isNew: false });
  b.open(X, { base: 'new', sha: 's2', isNew: false });
  const c = tab(s);
  c.open(X, { base: 'old', sha: 's1', isNew: false });
  a.type('old + A edits');
  assert.equal(b.d.incoming(X, s.get(X), b.text).stale, true);
  assert.equal(c.d.incoming(X, s.get(X), c.text).stale, false);
  const d = tab(s).scratch();
  tab(s).scratch().type('notes');
  assert.equal(d.d.incoming('scratch', s.get('scratch'), d.text).stale, false);
});

test('the browser is asked to keep the drafts once, then a week later or as an installed app', () => {
  const t = 1e12;
  assert.equal(shouldAskPersist({ last: null, now: t, installed: false }), true);
  assert.equal(shouldAskPersist({ last: { at: t - 1000, app: false }, now: t, installed: false }), false);
  assert.equal(shouldAskPersist({ last: { at: t - PERSIST_RETRY, app: false }, now: t, installed: false }), true);
  // installed since it was last asked in a tab: asked again (browsers grant it to apps)
  assert.equal(shouldAskPersist({ last: { at: t - 1000, app: false }, now: t, installed: true }), true);
  assert.equal(shouldAskPersist({ last: { at: t - 1000, app: true }, now: t, installed: true }), false);
  // nonsense stored (a clock gone back, a hand-edited value) asks again rather than never
  assert.equal(shouldAskPersist({ last: { at: t + 5000 }, now: t, installed: false }), true);
  assert.equal(shouldAskPersist({ last: { at: 'x' }, now: t, installed: false }), true);
});

test('tabs: each document keeps its session (key, base, edits not yet saved), swapped in when its tab is in front', () => {
  const s = storage();
  const d = new Drafts(s, now);
  const Y = 'meditor:draft:o/r@main:Y.md';
  d.openFile(X, fileX);
  d.edit();
  assert.equal(d.session.key, X);
  assert.equal(d.session.edited, true);
  // to another tab: X is saved first, as the page does
  d.save('x draft');
  const xs = d.session;
  assert.equal(xs.edited, false);
  d.session = null;
  assert.equal(d.key, null);
  assert.equal(d.session, null);
  d.openFile(Y, { base: 'y\n', sha: 's9', isNew: false });
  d.edit();
  d.save('y draft');
  const ys = d.session;
  // back to X: saving writes X's draft, on X's version
  d.session = xs;
  assert.equal(d.key, X);
  assert.equal(d.base, 'base\n');
  d.edit();
  d.save('x again');
  assert.equal(s.get(X).text, 'x again');
  assert.equal(s.get(X).sha, 's1');
  assert.equal(s.get(Y).text, 'y draft');
  d.session = ys;
  assert.equal(d.sha, 's9');
  // another tab's draft of X, while Y is in front, is not offered here; with X in front it is
  assert.equal(d.incoming(X, { text: 'other', sha: 's1', at: 1e12 }, 'y draft'), null);
  d.session = d.session && { ...xs, seen: s.get(X).at };
  assert.ok(d.incoming(X, { text: 'other', sha: 's1', at: 1e12 }, 'x again'));
});

test('a save says what was stored before it, and reads nothing when there is nothing to save (#132)', () => {
  const s = new Map();
  let reads = 0;
  const store = { get: (k) => { reads++; return s.get(k) ?? null; }, set: (k, v) => { s.set(k, v); return true; }, del: (k) => s.delete(k) };
  const d = new Drafts(store, now);
  d.openFile(X, fileX);
  reads = 0;
  assert.deepEqual(d.save('base\n'), { action: 'keep', ok: true });
  assert.equal(reads, 0);
  d.edit();
  const first = d.save('one\n');
  assert.equal(first.stored, null);
  assert.equal(reads, 1);
  d.edit();
  const second = d.save('two\n');
  assert.equal(second.action, 'set');
  assert.equal(second.stored.text, 'one\n');
  reads = 0;
  assert.deepEqual(d.save('two\n'), { action: 'keep', ok: true }); // (saved: nothing edited since)
  assert.equal(reads, 0);
});

test('a long draft is parsed once: what is read is what JSON.parse gives, whatever another tab stored (#132)', () => {
  // local storage, faked: strings, as it keeps them
  const storage = new Map();
  const p = new ParsedDrafts(2);
  let parses = 0;
  const parse = JSON.parse;
  const get = (k) => { const raw = storage.get(k); return raw === undefined ? null : p.parse(k, raw); };
  const set = (k, v) => { const raw = JSON.stringify(v); storage.set(k, raw); p.keep(k, raw, v); };
  JSON.parse = (...a) => { parses++; return parse(...a); };
  try {
    const long = 'word '.repeat(PARSE_KEEP);
    const v = { text: long, sha: 's1', at: 5 };
    set('a', v);
    v.text = 'changed by the caller after it was stored';
    assert.deepEqual(get('a'), { text: long, sha: 's1', at: 5 });
    assert.equal(parses, 0, 'written by this tab: not parsed');
    const got = get('a');
    got.at = 99; // the caller's copy: not what is kept
    assert.deepEqual(get('a'), { text: long, sha: 's1', at: 5 });
    assert.equal(parses, 0);
    // another tab stores something else under it: read anew
    storage.set('a', JSON.stringify({ text: long + 'x', sha: 's2', at: 6 }));
    assert.deepEqual(get('a'), { text: long + 'x', sha: 's2', at: 6 });
    assert.equal(parses, 1);
    assert.deepEqual(get('a'), { text: long + 'x', sha: 's2', at: 6 });
    assert.equal(parses, 1, 'once');
    // short drafts and other values are parsed as they come
    set('b', { text: 'short', at: 1 });
    assert.deepEqual(get('b'), { text: 'short', at: 1 });
    assert.equal(parses, 2);
    storage.set('c', JSON.stringify(long));
    assert.equal(get('c'), long);
    // only so many are kept; one forgotten (deleted, or storage refused it) is read anew
    set('d', { text: long + 'd' });
    set('e', { text: long + 'e' });
    parses = 0;
    get('a');
    assert.equal(parses, 1, 'the oldest kept went');
    get('e');
    assert.equal(parses, 1);
    p.forget('e');
    get('e');
    assert.equal(parses, 2);
    // random reads and writes: always JSON.parse's answer
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let i = 0; i < 500; i++) {
      const k = 'k' + rnd(4);
      const value = rnd(5) ? { text: (rnd(2) ? long : 'x') + rnd(3), at: rnd(3), ...(rnd(2) ? { sha: 's' + rnd(2) } : {}) } : 'bare ' + long;
      const r = rnd(4);
      if (r === 0) set(k, value);
      else if (r === 1) storage.set(k, JSON.stringify(value)); // another tab
      else if (r === 2) { storage.delete(k); p.forget(k); }
      else assert.deepEqual(get(k), storage.has(k) ? parse(storage.get(k)) : null);
    }
  } finally {
    JSON.parse = parse;
  }
});
