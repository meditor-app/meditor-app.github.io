import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_TYPES, LOCAL_ACCEPT, localTitle, saveButton, changedOnDisk, editorText, launchPick } from '../src/localfile.js';
import { isMarkdown, isDeck } from '../src/filetypes.js';

const file = (text, lastModified) => ({ lastModified, text: async () => text });

test('the kinds of file opened are Markdown (a .jimd a deck) or plain text', () => {
  const exts = LOCAL_TYPES.flatMap((t) => Object.values(t.accept).flat());
  assert.deepEqual(exts, ['.md', '.markdown', '.mdx', '.jimd', '.txt']);
  for (const e of exts) assert.ok(isMarkdown(`a${e}`) || e === '.txt', e);
  assert.equal(LOCAL_ACCEPT, '.md,.markdown,.mdx,.jimd,.txt,text/markdown,text/plain');
  // a local file's name counts as a repository file's path does (ui.js docName)
  assert.ok(isDeck('talk.jimd', '# Just a heading\n'));
  assert.ok(!isDeck('README.md', '# Just a heading\n'));
});

test('title and save button', () => {
  assert.equal(localTitle('README.md'), 'README.md — meditor');
  assert.equal(saveButton({ name: 'a.md', handle: null }, true), null);
  assert.equal(saveButton(null, false), null);
  const b = saveButton({ name: 'a.md', handle: {} }, true);
  assert.equal(b.label, 'save');
  assert.equal(b.title, 'save your changes to a.md (Ctrl+S)');
  assert.match(saveButton({ name: 'a.md', handle: {} }, false).title, /no unsaved changes/);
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
  assert.deepEqual(launchPick([a]), { handle: a, note: '' });
  const p = launchPick([a, { name: 'b.md' }, { name: 'c.md' }]);
  assert.equal(p.handle, a);
  assert.match(p.note, /^Opened a\.md only.*2 more were given/);
  assert.match(launchPick([a, { name: 'b.md' }]).note, /1 more was given/);
});
