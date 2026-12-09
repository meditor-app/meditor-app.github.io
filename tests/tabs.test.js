import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TabList, SCRATCH, locKey, localKey, readTabs, storedTab, storedKey, tabShortcut } from '../src/tabs.js';

const loc = (path, ref = 'main') => ({ owner: 'o', name: 'r', ref, path });
const doc = (l) => ({ loc: l });
const keyOf = (d) => (d.loc ? locKey(d.loc) : d.local ? localKey(d.local) : SCRATCH);

function list(...paths) {
  const t = new TabList(keyOf);
  for (const p of paths) t.focus(t.add(p === null ? {} : doc(loc(p))));
  return t;
}
const names = (t) => t.items.map((d) => d.loc?.path ?? 'scratch');

test('a tab opens after the one in front, and opening a document open already finds its tab', () => {
  const t = list(null, 'a.md', 'b.md');
  assert.deepEqual(names(t), ['scratch', 'a.md', 'b.md']);
  t.focus(t.find(locKey(loc('a.md'))));
  t.add(doc(loc('c.md')));
  assert.deepEqual(names(t), ['scratch', 'a.md', 'c.md', 'b.md']);
  assert.equal(t.find(locKey(loc('b.md'))), t.items[3]);
  assert.equal(t.find(locKey(loc('b.md', 'dev'))), null, 'another branch is another document');
  assert.equal(t.find(SCRATCH), t.items[0]);
  // with nothing in front: at the end
  const u = new TabList(keyOf);
  u.add(doc(loc('x.md')));
  u.add(doc(loc('y.md')));
  assert.deepEqual(names(u), ['x.md', 'y.md']);
});

test('the key follows the document (a file renamed is found under its new name)', () => {
  const t = list('a.md');
  t.items[0].loc = loc('docs/a.md');
  assert.equal(t.find(locKey(loc('a.md'))), null);
  assert.equal(t.find(locKey(loc('docs/a.md'))), t.items[0]);
});

test('closing the tab in front puts the next in front, or the one before at the end', () => {
  const t = list('a.md', 'b.md', 'c.md');
  const [a, b, c] = t.items;
  t.focus(b);
  assert.equal(t.remove(b), c);
  t.focus(c);
  assert.equal(t.remove(c), a);
  t.focus(a);
  assert.equal(t.remove(a), null, 'the last one');
  assert.equal(t.size, 0);
  // another tab than the one in front: it stays in front
  const u = list('a.md', 'b.md');
  assert.equal(u.remove(u.items[0]), u.items[0]);
  assert.equal(u.active.loc.path, 'b.md');
  assert.equal(u.remove({}), u.active, 'not a tab: nothing changes');
});

test('next and previous go round; Alt+9 is the last', () => {
  const t = list('a.md', 'b.md', 'c.md');
  assert.equal(t.step(1).loc.path, 'a.md');
  assert.equal(t.step(-1).loc.path, 'b.md');
  t.focus(t.items[0]);
  assert.equal(t.step(-1).loc.path, 'c.md');
  assert.equal(t.nth(2).loc.path, 'b.md');
  assert.equal(t.nth(9).loc.path, 'c.md');
  assert.equal(t.nth(5), null);
  assert.equal(new TabList(keyOf).step(1), null);
  assert.throws(() => t.focus({}), /not a tab/);
});

test('a tab moves to another place', () => {
  const t = list('a.md', 'b.md', 'c.md');
  t.move(t.items[2], 0);
  assert.deepEqual(names(t), ['c.md', 'a.md', 'b.md']);
  t.move(t.items[0], 99);
  assert.deepEqual(names(t), ['a.md', 'b.md', 'c.md']);
});

test('stored tabs are read back checked: no duplicates, no junk, the one in front by its place', () => {
  const v = {
    tabs: [
      { scratch: true }, { loc: loc('a.md') }, { loc: loc('a.md') }, { loc: { ...loc('../x'), owner: 'o' } },
      { loc: { owner: 'bad owner!', name: 'r', ref: 'main', path: 'a.md' } }, 'junk', null, { local: 'f-1' },
      { local: 'no spaces allowed' }, { loc: loc('b.md') },
    ],
    active: 9,
  };
  const r = readTabs(v);
  assert.deepEqual(r.tabs.map(storedKey), [SCRATCH, locKey(loc('a.md')), localKey('f-1'), locKey(loc('b.md'))]);
  assert.equal(r.active, 3);
  assert.deepEqual(readTabs({ tabs: [{ scratch: true }], active: 4 }), { tabs: [{ scratch: true }], active: -1 });
  assert.deepEqual(readTabs(null), { tabs: [], active: -1 });
  assert.deepEqual(readTabs({ tabs: 'x' }), { tabs: [], active: -1 });
  // only what a tab is, nothing more
  assert.deepEqual(storedTab({ loc: { ...loc('a.md'), sha: 'x' } }), { loc: loc('a.md') });
  assert.deepEqual(storedTab({ local: 'f-1', name: 'notes.md', x: 1 }), { local: 'f-1', name: 'notes.md' });
  assert.deepEqual(storedTab({ local: 'f-1', name: 'a.py', shared: true }), { local: 'f-1', name: 'a.py', shared: true });
  assert.deepEqual(storedTab({ local: 'f-1', name: 'a.py', shared: 'yes' }), { local: 'f-1', name: 'a.py' });
  assert.equal(storedTab({ loc: { owner: 'o', name: 'r', path: 'a.md' } }), null, 'a branch is needed');
  // at most 50
  assert.equal(readTabs({ tabs: Array.from({ length: 80 }, (_, i) => ({ loc: loc(`${i}.md`) })) }).tabs.length, 50);
});

const k = (key, mods = {}, code = '') => ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('keys: Ctrl+Tab, Ctrl+PageDown/Up, ⌥⌘←/→ on a Mac, Alt+digit (^digit on a Mac); Ctrl+W only in the app', () => {
  assert.deepEqual(tabShortcut(k('Tab', { ctrlKey: true })), { go: 'next' });
  assert.deepEqual(tabShortcut(k('Tab', { ctrlKey: true, shiftKey: true })), { go: 'prev' });
  assert.deepEqual(tabShortcut(k('Tab', { ctrlKey: true }), { mac: true }), { go: 'next' }, 'Ctrl+Tab on a Mac too');
  assert.equal(tabShortcut(k('Tab')), null);
  assert.deepEqual(tabShortcut(k('PageDown', { ctrlKey: true })), { go: 'next' });
  assert.deepEqual(tabShortcut(k('PageUp', { ctrlKey: true })), { go: 'prev' });
  assert.equal(tabShortcut(k('PageUp', { ctrlKey: true, shiftKey: true })), null, 'Ctrl+Shift+PageUp is not a tab key');
  assert.equal(tabShortcut(k('PageUp')), null);
  assert.deepEqual(tabShortcut(k('ArrowRight', { metaKey: true, altKey: true }), { mac: true }), { go: 'next' });
  assert.deepEqual(tabShortcut(k('ArrowLeft', { metaKey: true, altKey: true }), { mac: true }), { go: 'prev' });
  assert.equal(tabShortcut(k('ArrowLeft', { metaKey: true, altKey: true })), null, 'not elsewhere');
  assert.deepEqual(tabShortcut(k('2', { altKey: true }, 'Digit2')), { go: 2 });
  assert.deepEqual(tabShortcut(k('™', { altKey: true }, 'Digit2'), { mac: true }), null, '⌥2 types a character on a Mac');
  assert.deepEqual(tabShortcut(k('2', { ctrlKey: true }, 'Digit2'), { mac: true }), { go: 2 });
  assert.equal(tabShortcut(k('2', { ctrlKey: true }, 'Digit2')), null, 'Ctrl+2 is heading 2 elsewhere');
  assert.equal(tabShortcut(k('0', { altKey: true }, 'Digit0')), null);
  assert.equal(tabShortcut(k('w', { ctrlKey: true })), null, 'in a browser Ctrl+W is the browser’s');
  assert.deepEqual(tabShortcut(k('w', { ctrlKey: true }), { app: true }), { close: true });
  assert.deepEqual(tabShortcut(k('w', { metaKey: true }), { app: true, mac: true }), { close: true });
  assert.equal(tabShortcut(k('w', { ctrlKey: true }), { app: true, mac: true }), null);
  assert.equal(tabShortcut(k('w', { ctrlKey: true, shiftKey: true }), { app: true }), null);
  // a layout without Latin letters (#129): Russian 'ц' is on W's key
  assert.deepEqual(tabShortcut(k('ц', { ctrlKey: true }, 'KeyW'), { app: true }), { close: true });
  assert.deepEqual(tabShortcut(k('ц', { metaKey: true }, 'KeyW'), { app: true, mac: true }), { close: true });
  assert.equal(tabShortcut(k('ы', { ctrlKey: true }, 'KeyS'), { app: true }), null);
});
