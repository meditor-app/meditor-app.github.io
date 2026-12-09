// The command palette and the shortcut list (commands.js), and go to…'s modes (quickopen.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMMANDS, formatKeys, keysOf, filterCommands, shortcutListKey } from '../src/commands.js';
import { parseQuery, queryPrefix, withMode } from '../src/quickopen.js';

test('go to…: > lists the commands, ? the shortcuts', () => {
  assert.deepEqual(parseQuery('>'), { mode: 'command', text: '' });
  assert.deepEqual(parseQuery(' > line num '), { mode: 'command', text: 'line num' });
  assert.deepEqual(parseQuery('?bold'), { mode: 'shortcut', text: 'bold' });
  assert.deepEqual(parseQuery('docs/a>b'), { mode: 'file', text: 'docs/a>b' });
  assert.equal(queryPrefix('command'), '>');
  assert.equal(queryPrefix('file'), '');
  assert.equal(withMode('#intro', 'command'), '>intro');
  assert.equal(withMode('>vim', 'file'), 'vim');
  assert.equal(withMode('vim', 'shortcut'), '?vim');
  assert.equal(withMode('', 'heading'), '#');
});

test('keys as macOS writes them, and as the others do', () => {
  assert.equal(formatKeys('Mod+B'), 'Ctrl+B');
  assert.equal(formatKeys('Mod+B', true), '⌘B');
  assert.equal(formatKeys('Mod+Shift+Z'), 'Ctrl+Shift+Z');
  assert.equal(formatKeys('Mod+Shift+Z', true), '⇧⌘Z');
  assert.equal(formatKeys('Alt+Mod+F', true), '⌥⌘F');
  assert.equal(formatKeys('Mod+Alt+F', true), '⌥⌘F'); // (in macOS's order, whatever the order written)
  assert.equal(formatKeys('Ctrl+Alt+C', true), '⌃⌥C');
  assert.equal(formatKeys('Ctrl+Tab', true), '⌃Tab'); // Control itself, not ⌘
  assert.equal(formatKeys('Mod+P #'), 'Ctrl+P #');
  assert.equal(formatKeys('Mod+P #', true), '⌘P #');
  assert.equal(formatKeys('Mod+/'), 'Ctrl+/');
  assert.equal(formatKeys('?', true), '?');
  assert.equal(formatKeys('Shift+Tab'), 'Shift+Tab');
  const redo = COMMANDS.find((c) => c.id === 'redo');
  assert.deepEqual(keysOf(redo), ['Ctrl+Shift+Z', 'Ctrl+Y']);
  assert.deepEqual(keysOf(redo, true), ['⇧⌘Z']); // (no ⌘Y on a Mac)
  assert.deepEqual(keysOf(COMMANDS.find((c) => c.id === 'tab.nth'), true), ['⌃1…9']);
  assert.deepEqual(keysOf(COMMANDS.find((c) => c.id === 'fmt.strike')), []);
});

test('the commands: unique ids, each with a label; the keys as the page takes them', () => {
  const ids = COMMANDS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of COMMANDS) assert.ok(c.label && c.group, c.id);
  // the shortcuts the page has, listed (as its handlers take them: see find.js, edit.js, tabs.js)
  const keys = new Map(COMMANDS.filter((c) => c.keys).map((c) => [c.id, c.keys]));
  assert.deepEqual(keys.get('fmt.bold'), ['Mod+B']);
  assert.deepEqual(keys.get('fmt.link'), ['Mod+K']);
  assert.deepEqual(keys.get('save'), ['Mod+S']);
  assert.deepEqual(keys.get('quick.file'), ['Mod+P']);
  assert.deepEqual(keys.get('repo.open'), ['Mod+O']);
  assert.ok(keys.get('shortcuts').includes('Mod+/'));
  // the toolbar's formatting commands, each one
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [, cmd] of html.matchAll(/data-cmd="([a-z0-9]+)"/g)) assert.ok(ids.includes(`fmt.${cmd}`), `no command for the toolbar's ${cmd}`);
});

test('every command the palette lists has something to do on the page (src/ui/palette.js)', () => {
  const palette = readFileSync(new URL('../src/ui/palette.js', import.meta.url), 'utf8');
  const actions = palette.slice(palette.indexOf('const ACTIONS = {'));
  for (const c of COMMANDS) {
    const has = actions.includes(`'${c.id}':`) || new RegExp(`\\n  ${c.id.replace(/\./g, '\\.')}:`).test(actions);
    if (c.info) assert.ok(!has, `${c.id} is a key to know, with nothing to run, yet has an action`);
    else assert.ok(has, `${c.id} has no action in palette.js`);
  }
});

test('the palette matches the label, else the keys; the shortcut list only what has keys', () => {
  const ids = (r) => r.map((h) => h.cmd.id);
  // empty: all that can be run, in order; no info-only keys
  const all = filterCommands('');
  assert.equal(all.length, COMMANDS.filter((c) => !c.info).length);
  assert.equal(all[0].cmd.id, COMMANDS[0].id);
  // fuzzy, best first, with the matched characters
  const ln = filterCommands('line num');
  assert.equal(ln[0].cmd.id, 'set.lineNumbers');
  assert.equal(ln[0].positions.map((p) => ln[0].cmd.label[p]).join(''), 'linenum');
  assert.equal(filterCommands('vim')[0].cmd.id, 'set.vim');
  assert.equal(filterCommands('format table')[0].cmd.id, 'table.format');
  assert.deepEqual(filterCommands('zzzzqqq'), []);
  // by the keys: 'ctrl+b' is bold (its label does not have those letters)
  assert.equal(filterCommands('ctrl+b')[0].cmd.id, 'fmt.bold');
  assert.deepEqual(filterCommands('ctrl+b')[0].positions, []);
  assert.equal(filterCommands('cmd+b', undefined, { mac: true })[0].cmd.id, 'fmt.bold');
  // the shortcut list: those with keys, info ones too, written for the platform
  const sc = filterCommands('', undefined, { shortcuts: true });
  assert.ok(sc.every((h) => h.keys.length));
  assert.ok(ids(sc).includes('paste.plain') && !ids(sc).includes('fmt.strike'));
  const mac = filterCommands('bold', undefined, { mac: true, shortcuts: true });
  assert.deepEqual(mac[0].keys, ['⌘B']);
  assert.ok(!ids(filterCommands('paste as plain')).includes('paste.plain'));
});

test('Ctrl+/ (⌘/) opens the shortcut list anywhere; ? only where it types nothing', () => {
  const k = (key, mods = {}) => ({ key, code: '', ...mods });
  assert.ok(shortcutListKey(k('/', { ctrlKey: true }), false));
  assert.ok(shortcutListKey(k('/', { ctrlKey: true }), false, true)); // (in the text too)
  assert.ok(shortcutListKey(k('/', { ctrlKey: true, shiftKey: true }), false)); // German: Shift+7 is '/'
  assert.ok(!shortcutListKey(k('/', { ctrlKey: true }), true)); // on a Mac ⌃/ is not it
  assert.ok(shortcutListKey(k('/', { metaKey: true }), true));
  assert.ok(!shortcutListKey(k('/', { metaKey: true }), false));
  assert.ok(!shortcutListKey(k('/', { ctrlKey: true, altKey: true }), false)); // AltGr
  assert.ok(!shortcutListKey(k('/', { ctrlKey: true, altGraph: true }), false));
  assert.ok(shortcutListKey(k('?', { shiftKey: true }), false));
  assert.ok(!shortcutListKey(k('?', { shiftKey: true }), false, true)); // typed (vim's ? searches back)
  assert.ok(!shortcutListKey(k('/'), false));
});
