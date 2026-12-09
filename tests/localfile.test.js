import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_TYPES, LOCAL_ACCEPT, localTitle, saveButton, changedOnDisk, editorText, launchPick, MAX_LAUNCH, asHint, restoreRule, suggestedName, saveOptions, noSaveBackText,
} from '../src/localfile.js';
import { isMarkdown, isDeck } from '../src/filetypes.js';

const file = (text, lastModified) => ({ lastModified, text: async () => text });

test('the kinds of file opened are Markdown (a .jimd a deck) or plain text', () => {
  const exts = LOCAL_TYPES.flatMap((t) => Object.values(t.accept).flat());
  assert.deepEqual(exts, ['.md', '.markdown', '.mdx', '.jimd', '.txt']);
  for (const e of exts) assert.ok(isMarkdown(`a${e}`) || e === '.txt', e);
  assert.equal(LOCAL_ACCEPT, '.md,.markdown,.mdx,.jimd,.txt,text/markdown,text/plain');
  // a local file's name counts as a repository file's path does (src/ui/document.js docName)
  assert.ok(isDeck('talk.jimd', '# Just a heading\n'));
  assert.ok(!isDeck('README.md', '# Just a heading\n'));
});

test('title and save button', () => {
  assert.equal(localTitle('README.md'), 'README.md — meditor');
  const b = saveButton({ name: 'a.md', handle: {} }, true, true);
  assert.equal(b.label, 'save');
  assert.equal(b.title, 'save your changes to a.md (Ctrl+S)');
  assert.match(saveButton({ name: 'a.md', handle: {} }, false, false).title, /no unsaved changes/);
  // the scratchpad, or a file that cannot be saved back: as Ctrl+S, save as, or download (#130)
  assert.deepEqual(saveButton(null, false, true),
    { label: 'save as…', title: 'save the scratchpad as a file on this computer (Ctrl+S); to commit, open a file from a repository' });
  assert.deepEqual(saveButton(null, true, false),
    { label: 'download', title: 'download the scratchpad (Ctrl+S); to commit, open a file from a repository' });
  assert.equal(saveButton({ name: 'a.md', handle: null }, true, true).title.startsWith('save a.md as a file'), true);
  assert.equal(saveButton({ name: 'a.md', handle: null }, true, false).label, 'download');
});

test('changed on disk: only when the text differs, not when merely touched', async () => {
  const known = { lastModified: 100, text: 'a\nb\n' };
  // the same time: not even read
  assert.equal(await changedOnDisk(known, { lastModified: 100, text: () => { throw new Error('read'); } }), false);
  assert.equal(await changedOnDisk(known, file('a\nb\n', 200)), false);
  // its own line endings and BOM are not a change
  assert.equal(await changedOnDisk(known, file('﻿a\r\nb\r\n', 200)), false);
  assert.equal(await changedOnDisk(known, file('a\nc\n', 200)), true);
  assert.equal(await changedOnDisk(null, file('x', 1)), false);
  assert.equal(editorText('﻿x\ry\r\n'), 'x\ny\n');
});

test('a launch opens the first file and says so if there were more', () => {
  assert.equal(launchPick(undefined), null);
  assert.equal(launchPick([]), null);
  const a = { name: 'a.md' };
  assert.deepEqual(launchPick([a]), { handles: [a], note: '' });
  // several: a tab each
  const p = launchPick([a, { name: 'b.md' }, { name: 'c.md' }]);
  assert.deepEqual(p.handles.map((h) => h.name), ['a.md', 'b.md', 'c.md']);
  assert.equal(p.note, '');
  // too many: the first MAX_LAUNCH
  const many = Array.from({ length: MAX_LAUNCH + 2 }, (_, i) => ({ name: `${i}.md` }));
  assert.equal(launchPick(many).handles.length, MAX_LAUNCH);
  assert.match(launchPick(many).note, /2 more were given/);
  assert.match(launchPick(many.slice(0, MAX_LAUNCH + 1)).note, /1 more was given/);
});

test('the hint kept in local storage', () => {
  assert.deepEqual(asHint({ id: 'x', name: 'a.md', at: 5 }), { id: 'x', name: 'a.md', at: 5 });
  assert.deepEqual(asHint({ id: 'x', name: 'a.md' }), { id: 'x', name: 'a.md', at: 0 });
  for (const v of [null, undefined, 'x', {}, { id: 1, name: 'a.md' }, { id: 'x' }]) assert.equal(asHint(v), null, JSON.stringify(v));
});

test('restoring the scratchpad’s file: only while the scratchpad is still its', () => {
  const hint = { id: 'f1', name: 'a.md', at: 200 };
  const record = { id: 'f1', name: 'a.md', handle: {}, known: { lastModified: 1, text: 'on disk\n' } };
  const r = (over) => restoreRule({ hint, record, stored: { text: 'on disk\n', at: 100 }, shown: 'on disk\n', ...over });
  // unchanged since it was read or saved, whoever stored the draft
  assert.equal(r({}), 'restore');
  // changed, as last stored by a tab with the file
  assert.equal(r({ stored: { text: 'edited\n', at: 200 }, shown: 'edited\n' }), 'restore');
  // replaced since by a tab without it (or an import, the bin): forgotten
  assert.equal(r({ stored: { text: 'other\n', at: 300 }, shown: 'other\n' }), 'drop');
  // a draft without a time (a bare string, once) proves nothing either
  assert.equal(r({ hint: { ...hint, at: 0 }, stored: { text: 'other\n', at: 0 }, shown: 'other\n' }), 'drop');
  // nothing stored, the record gone or another's
  assert.equal(r({ stored: null }), 'drop');
  assert.equal(r({ record: null }), 'drop');
  assert.equal(r({ record: { ...record, id: 'f2' } }), 'drop');
  // nothing kept; or the database did not answer: nothing to take, nothing to forget
  assert.equal(r({ hint: null }), 'none');
  assert.equal(r({ record: undefined }), 'none');
  // this tab shows other text than is stored (another tab's, not taken): not yet
  assert.equal(r({ shown: 'mine\n' }), 'wait');
  assert.equal(r({ stored: { text: 'edited\n', at: 200 }, shown: 'mine\n' }), 'wait');
});

test('save as: the name suggested, and the kinds of file offered', () => {
  assert.equal(suggestedName(), 'scratchpad.md');
  assert.equal(suggestedName({ deck: true }), 'scratchpad.jimd');
  assert.equal(suggestedName({ local: { name: 'notes.txt' }, deck: true }), 'notes.txt');
  assert.equal(suggestedName({ path: 'docs/guide.md' }), 'guide.md');
  assert.equal(suggestedName({ path: 'Makefile' }), 'Makefile');
  const md = saveOptions('talk.jimd');
  assert.equal(md.suggestedName, 'talk.jimd');
  assert.equal(md.id, 'meditor-local'); // (the folder "open a local file" was last in)
  assert.deepEqual(md.types.map((t) => t.description), ['Markdown', 'Text']);
  assert.deepEqual(saveOptions('notes.TXT').types.map((t) => t.description), ['Text', 'Markdown']);
  // any other file goes as named, with no kinds that would change its extension
  assert.equal(saveOptions('main.js').types, undefined);
  assert.equal(saveOptions('Makefile').types, undefined);
});

test('noSaveBackText: Brave is told of its flag; other browsers that Chrome and Edge can', () => {
  assert.match(noSaveBackText(true), /brave:\/\/flags\/#file-system-access-api/);
  assert.match(noSaveBackText(false), /Chrome and Edge/);
  assert.match(noSaveBackText(false), /downloads a copy/);
});
