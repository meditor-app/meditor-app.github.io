import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wrap, togglePrefix, orderedList, taskList, heading, link, table, indent, continueList, toggleTask, countWords,
  indentUnit, newlineIndent, pasteLink, isSubstitution,
} from '../src/edit.js';
import { lineDiff } from '../src/diff.js';

test('pasteLink onto an existing link replaces its URL', () => {
  // "‸" the caret, "«…»" the selection; the result shows the caret
  const S = (s) => {
    const a = s.indexOf('«');
    if (a < 0) {
      const i = s.indexOf('‸');
      return { text: s.replace('‸', ''), start: i, end: i };
    }
    const t = s.replace('«', '');
    const b = t.indexOf('»');
    return { text: t.replace('»', ''), start: a, end: b };
  };
  const show = (r) => r && r.text.slice(0, r.start) + '‸' + r.text.slice(r.start);
  const U = 'https://new.example/x';
  // the selection in its text, all of its text, the whole link; the caret in its text
  assert.equal(show(pasteLink(S('see [the «docs»](https://old.y) now'), U)), `see [the docs](${U})‸ now`);
  assert.equal(show(pasteLink(S('see [«the docs»](https://old.y) now'), U)), `see [the docs](${U})‸ now`);
  assert.equal(show(pasteLink(S('see «[the docs](https://old.y)» now'), U)), `see [the docs](${U})‸ now`);
  assert.equal(show(pasteLink(S('see [the d‸ocs](https://old.y) now'), U)), `see [the docs](${U})‸ now`);
  assert.equal(show(pasteLink(S('[‸](old)'), U)), `[](${U})‸`);
  // the title stays; <…> destinations, unbalanced parentheses, images, several links on a line
  assert.equal(show(pasteLink(S('[a‸](old "T")'), U)), `[a](${U} "T")‸`);
  assert.equal(show(pasteLink(S('[a‸](<old one>)'), 'https://n.y/a)b')), '[a](<https://n.y/a)b>)‸');
  assert.equal(show(pasteLink(S('«![alt](img.png)»'), 'https://n.y/i.png')), '![alt](https://n.y/i.png)‸');
  assert.equal(show(pasteLink(S('[a](x) and [b‸](y(1)) and [c](z)'), U)), `[a](x) and [b](${U})‸ and [c](z)`);
  assert.equal(show(pasteLink(S('[a \\] b‸](x)'), U)), `[a \\] b](${U})‸`);
  // autolinks
  assert.equal(show(pasteLink(S('go <https://ol‸d.y> now'), U)), `go <${U}>‸ now`);
  assert.equal(show(pasteLink(S('go «<https://old.y>» now'), U)), `go <${U}>‸ now`);
  // not a link of its own: the caret in its URL, after it, or a reference link; a caret elsewhere; code
  assert.equal(pasteLink(S('[a](ol‸d)'), U), null);
  assert.equal(pasteLink(S('[a](old)‸'), U), null);
  assert.equal(pasteLink(S('[a‸][ref]'), U), null);
  assert.equal(pasteLink(S('plain‸ text'), U), null);
  assert.equal(pasteLink(S('`[a‸](old)`'), U), null);
  // a selection that runs past the link's text: a new link around it, as before
  assert.equal(show(pasteLink(S('«see [a](old)»'), U)), `[see [a](old)](${U})‸`);
});

// "|" marks the cursor, "[...]" the selection.
const S = (s) => {
  const start = s.indexOf('[') >= 0 ? s.indexOf('[') : s.indexOf('|');
  const text = s.replace(/[[\]|]/g, '');
  const end = s.indexOf(']') >= 0 ? s.indexOf(']') - 1 : start;
  return { text, start, end };
};
const show = ({ text, start, end }) => (start === end
  ? text.slice(0, start) + '|' + text.slice(start)
  : text.slice(0, start) + '[' + text.slice(start, end) + ']' + text.slice(end));

test('wrap toggles markers around the selection', () => {
  assert.equal(show(wrap(S('a [word] b'), '**')), 'a **[word]** b');
  assert.equal(show(wrap(S('a **[word]** b'), '**')), 'a [word] b');
  assert.equal(show(wrap(S('a [**word**] b'), '**')), 'a [word] b');
  assert.equal(show(wrap(S('a [word ]b'), '_')), 'a _[word]_ b');
  assert.equal(show(wrap(S('a | b'), '**', '**', 'bold')), 'a **[bold]** b');
});

test('line prefixes, lists, headings', () => {
  assert.equal(show(togglePrefix(S('[a\nb]'), '- ')), '[- a\n- b]');
  assert.equal(show(togglePrefix(S('[- a\n- b]'), '- ')), '[a\nb]');
  assert.equal(show(togglePrefix(S('[1. a]'), '- ')), '[- a]');
  assert.equal(show(orderedList(S('[a\nb\nc]'))), '[1. a\n2. b\n3. c]');
  assert.equal(show(taskList(S('[- a]'))), '[- [ ] a]');
  // the tasks among them keep their boxes, ticked ones ticked
  const mixed = '- a\n- [x] b\n1. [X]  c\nd';
  assert.equal(taskList({ text: mixed, start: 0, end: mixed.length }).text, '- [ ] a\n- [x] b\n- [X]  c\n- [ ] d');
  assert.equal(show(heading(S('ti|tle'), 2)), '## ti|tle');
  assert.equal(show(heading(S('## ti|tle'), 2)), 'ti|tle');
  assert.equal(show(heading(S('# ti|tle'), 3)), '### ti|tle');
});

test('links select the URL to type over', () => {
  assert.equal(show(link(S('see [docs] now'))), 'see [docs]([url]) now'.replace('[docs]([url])', '[docs]([url])'));
  const r = link(S('see [docs] now'));
  assert.equal(r.text, 'see [docs](url) now');
  assert.equal(r.text.slice(r.start, r.end), 'url');
  const u = link(S('[https://x.org]'));
  assert.equal(u.text, '[text](https://x.org)'.replace('text', 'https://x.org'));
});

test('Tab indents list items, Shift-Tab outdents', () => {
  assert.equal(show(indent(S('- a|'))), '  - a|');
  assert.equal(show(indent(S('  - a|'), true)), '- a|');
  assert.equal(show(indent(S('word|'))), 'word  |');
});

test('in a code file, Tab indents by the file\'s own unit, and Enter keeps the indentation', () => {
  // at a caret: the unit, even on a line that would be a list item in Markdown
  assert.equal(show(indent(S('- a|'), false, '    ')), '- a    |');
  assert.equal(show(indent(S('x|'), false, '\t')), 'x\t|');
  // lines: in and out by one unit (a tab, or up to 4 spaces, for a tab)
  assert.equal(show(indent(S('[a\nb]'), false, '    ')), '[    a\n    b]');
  assert.equal(show(indent(S('[      a\n  b]'), true, '    ')), '[  a\nb]');
  assert.equal(show(indent(S('[\ta\n    b]'), true, '\t')), '[a\nb]');
  assert.equal(indentUnit('a\n\tb\n\t\tc\n  d'), '\t');
  assert.equal(indentUnit('def f():\n    x\n        y'), '    ');
  assert.equal(indentUnit('a:\n  b:\n    c'), '  ');
  assert.equal(indentUnit('no indentation'), '  ');
  assert.equal(indentUnit('all:\n    x', true), '\t'); // a Makefile
  assert.equal(show(newlineIndent(S('    a = 1|'))), '    a = 1\n    |');
  assert.equal(show(newlineIndent(S('\tif x {| y'))), '\tif x {\n\t| y');
  assert.equal(show(newlineIndent(S('a\n  b[c]d'))), 'a\n  b\n  |d');
  assert.equal(show(newlineIndent(S('x|'))), 'x\n|');
});

test('Enter continues lists and quotes', () => {
  assert.equal(show(continueList(S('- a|'))), '- a\n- |');
  assert.equal(show(continueList(S('1. a|'))), '1. a\n2. |');
  const t = '  - [x] a';
  assert.equal(continueList({ text: t, start: t.length, end: t.length }).text, '  - [x] a\n  - [ ] ');
  assert.equal(show(continueList(S('- a\n- |'))), '- a\n|');
  assert.equal(show(continueList(S('> q|'))), '> q\n> |');
  assert.equal(show(continueList(S('> q\n> |'))), '> q\n|'); // an empty one ends it
  // at the start of a quoted line's text: the line breaks, the marker stays (#120)
  assert.equal(show(continueList(S('> |foo'))), '> \n> |foo');
  assert.equal(show(continueList(S('>|foo'))), '>\n>|foo');
  assert.equal(show(continueList(S('> > |foo'))), '> > \n> > |foo');
  assert.equal(continueList(S('plain|')), null);
  // not in a fenced code block: a diff, a shell's prompt, numbered output
  assert.equal(continueList(S('```\n- a|')), null);
  assert.equal(continueList(S('~~~diff\n- |')), null);
  assert.equal(continueList(S('```\n> ls|')), null);
  assert.equal(continueList(S('- x\n  ```\n  1. a|')), null);
  assert.equal(show(continueList(S('```\nx\n```\n- a|'))), '```\nx\n```\n- a\n- |');
});

test('task boxes tick in the source', () => {
  assert.equal(toggleTask('x\n- [ ] a\n- [x] b', 1), 'x\n- [x] a\n- [x] b');
  assert.equal(toggleTask('x\n- [ ] a\n- [x] b', 2), 'x\n- [ ] a\n- [ ] b');
  assert.equal(toggleTask('> 1. [ ] q', 0), '> 1. [x] q');
  assert.equal(toggleTask('no box', 0), 'no box');
});

test('word count skips code blocks', () => {
  assert.equal(countWords("It's two-words here\n```\nnot counted\n```\nčeský text"), 5);
});

// #30: formatting buttons, Enter and word count on lists, quotes, tables and words
const all = (text) => ({ text, start: 0, end: text.length });

test('list, numbered, task and quote buttons start one on an empty line', () => {
  assert.equal(show(togglePrefix(S('para\n|\nnext'), '- ')), 'para\n- |\nnext');
  assert.equal(show(togglePrefix(S('para\n|\nnext'), '> ')), 'para\n> |\nnext');
  assert.equal(show(orderedList(S('para\n|\nnext'))), 'para\n1. |\nnext');
  assert.equal(show(taskList(S('para\n|\nnext'))), 'para\n- [ ] |\nnext');
  assert.equal(show(togglePrefix(S('|'), '- ')), '- |');
  assert.equal(show(orderedList(S('|'))), '1. |');
  assert.equal(show(heading(S('para\n|\nnext'), 1)), 'para\n# |\nnext');
});

test('the quote button unquotes a quote with blank ">" lines, and quotes paragraphs as one', () => {
  assert.equal(togglePrefix(all('> a\n>\n> b'), '> ').text, 'a\n\nb');
  assert.equal(togglePrefix(all('a\n\nb'), '> ').text, '> a\n>\n> b');
  assert.equal(togglePrefix(all('> a\n>\n> b'), '> ').text, togglePrefix(all('> a\n>\n> b'), '> ').text);
  assert.equal(togglePrefix(all('\na\n'), '> ').text, '\n> a\n');
});

test('list buttons keep nested lists nested and quotes quoted', () => {
  assert.equal(orderedList(all('- a\n  - b\n- c')).text, '1. a\n   1. b\n2. c');
  assert.equal(orderedList(all('- a\n  - b\n  - c\n- d\n  - e')).text, '1. a\n   1. b\n   2. c\n2. d\n   1. e');
  assert.equal(taskList(all('- a\n  - b')).text, '- [ ] a\n  - [ ] b');
  assert.equal(togglePrefix(all('1. a\n   1. b'), '- ').text, '- a\n  - b');
  assert.equal(orderedList(all('> - a\n> - b')).text, '> 1. a\n> 2. b');
  assert.equal(togglePrefix(all('> 1. a\n>    1. b'), '- ').text, '> - a\n>   - b');
  assert.equal(orderedList(all('> 1. a\n> 2. b')).text, '> a\n> b');
  assert.equal(orderedList(all('- a\n\n  more\n- b')).text, '1. a\n\n   more\n2. b');
  assert.equal(orderedList(all('- [ ] a\n  - [ ] b\n- [x] c')).text, '1. a\n   1. b\n2. c');
});

test('a table inserted before text leaves a blank line after it', () => {
  const t = '| Column | Column |\n| ------ | ------ |\n| cell   | cell   |\n';
  assert.equal(table(S('abc|def')).text, `abc\n\n${t}\ndef`);
  assert.equal(table(S('para\n\n|foo')).text, `para\n\n${t}\nfoo`);
  assert.equal(table(S('para\n\n|')).text, `para\n\n${t}`);
  assert.equal(table(S('para\n\n|\nfoo')).text, `para\n\n${t}\nfoo`);
});

test('the bullet button turns a task list into bullets', () => {
  assert.equal(togglePrefix(all('- [ ] a\n- [ ] b'), '- ').text, '- a\n- b');
  assert.equal(togglePrefix(all('- a\n- b'), '- ').text, 'a\nb');
});

test('italic with "*" works inside a word and leaves bold alone', () => {
  assert.equal(show(wrap(S('un[beli]evable'), '*')), 'un*[beli]*evable');
  assert.equal(show(wrap(S('un*[beli]*evable'), '*')), 'un[beli]evable');
  assert.equal(show(wrap(S('a **[word]** b'), '*')), 'a ***[word]*** b');
  assert.equal(show(wrap(S('a ***[word]*** b'), '*')), 'a **[word]** b');
  assert.equal(show(wrap(S('a ***[word]*** b'), '**')), 'a *[word]* b');
  assert.equal(show(wrap(S('a [*word*] b'), '*')), 'a [word] b');
  assert.equal(show(wrap(S('a [**word**] b'), '*')), 'a *[**word**]* b');
  assert.equal(show(wrap(S('snake_[case]_name'), '*')), 'snake_*[case]*_name');
});

test('the heading button on several lines makes them all headings, or none', () => {
  assert.equal(heading(all('# a\nb'), 1).text, '# a\n# b');
  assert.equal(heading(all('# a\n# b'), 1).text, 'a\nb');
  assert.equal(heading(all('# a\n\n## b'), 1).text, '# a\n\n# b');
});

test('Enter after a thematic break does not start a list', () => {
  assert.equal(continueList(S('* * *|')), null);
  assert.equal(continueList(S('- - -|')), null);
  assert.equal(continueList(S('> * * *|')), null);
  assert.equal(show(continueList(S('* a|'))), '* a\n* |');
});

test('a task in a quote inside a list item ticks', () => {
  assert.equal(toggleTask('- > - [ ] x', 0), '- > - [x] x');
  assert.equal(toggleTask('1. > * [x] x', 0), '1. > * [ ] x');
  assert.equal(toggleTask('- [ ] a [ ] b', 0), '- [x] a [ ] b');
});

test('word count skips markup', () => {
  assert.equal(countWords('[docs](https://example.com/path/to/page.html)'), 1);
  assert.equal(countWords('![a cat](cat.png "A cat") sits'), 3);
  assert.equal(countWords('1. apple\n2. pear'), 2);
  assert.equal(countWords('> 1. apple'), 1);
  assert.equal(countWords('<details><summary>Hi</summary></details>'), 1);
  assert.equal(countWords('a <!-- hidden note --> b'), 2);
  assert.equal(countWords('~~~\nfoo bar baz\n~~~'), 0);
  assert.equal(countWords('````\n```\nx\n````\ny'), 1);
  assert.equal(countWords('---\ntitle: x y\n---\nhello'), 1);
  assert.equal(countWords('[r]: https://example.com/a/b\nword'), 1);
  assert.equal(countWords('2024 was 1 year'), 4);
});

test('line diff shows changes with context', () => {
  const d = lineDiff('a\nb\nc\nd\ne\nf\ng', 'a\nb\nc\nD\ne\nf\ng', 1);
  assert.deepEqual(d, [
    { op: '…', line: '' }, { op: ' ', line: 'c' }, { op: '-', line: 'd' }, { op: '+', line: 'D' },
    { op: ' ', line: 'e' }, { op: '…', line: '' },
  ]);
  assert.deepEqual(lineDiff('x', 'x'), [{ op: '…', line: '' }]);
});

test('isSubstitution: what Chrome on macOS substitutes (insertText over a selection nobody made) is stopped', () => {
  // smart quotes and dashes, a text replacement, double space to full stop
  assert.equal(isSubstitution({ inputType: 'insertText', data: '“', replaced: '"', chosen: false }), true);
  assert.equal(isSubstitution({ inputType: 'insertText', data: '’', replaced: "'", chosen: false }), true);
  assert.equal(isSubstitution({ inputType: 'insertText', data: '—', replaced: '--', chosen: false }), true);
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'On my way!', replaced: 'omw', chosen: false }), true);
  assert.equal(isSubstitution({ inputType: 'insertText', data: '. ', replaced: '  ', chosen: false }), true);
});

test('isSubstitution: what the user types, pastes, drops, deletes or composes goes through', () => {
  // typed at the caret, or over the user's own selection
  assert.equal(isSubstitution({ inputType: 'insertText', data: '"', replaced: '' }), false);
  assert.equal(isSubstitution({ inputType: 'insertText', data: '"', replaced: '', chosen: false }), false);
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'x', replaced: 'word', chosen: true }), false);
  // Edit > Transformations > Make Upper Case, on the user's selection
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'WORD', replaced: 'word', chosen: true }), false);
  for (const inputType of ['insertFromPaste', 'insertFromDrop', 'deleteContentBackward', 'insertLineBreak', 'historyUndo', 'insertFromDictation']) {
    assert.equal(isSubstitution({ inputType, data: '“', replaced: '"', chosen: false }), false, inputType);
  }
  // an input method (Japanese, dead keys), even when it replaces text
  assert.equal(isSubstitution({ inputType: 'insertText', data: '日本', replaced: 'nihon', chosen: false, composing: true }), false);
  assert.equal(isSubstitution({ inputType: 'insertCompositionText', data: '日', replaced: 'n', chosen: false }), false);
  assert.equal(isSubstitution({ inputType: 'insertReplacementText', data: 'x', composing: true }), false);
  // press-and-hold "e", then "é": an accent on the letter just typed
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'é', replaced: 'e', chosen: false }), false);
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'é', replaced: 'e', chosen: false }), false);
  // the same text again changes nothing
  assert.equal(isSubstitution({ inputType: 'insertText', data: 'a', replaced: 'a', chosen: false }), false);
});

test('isSubstitution: insertReplacementText (Safari substitutions, autocorrect) only from the context menu', () => {
  assert.equal(isSubstitution({ inputType: 'insertReplacementText', data: '“' }), true);
  assert.equal(isSubstitution({ inputType: 'insertReplacementText', data: 'the', replaced: '' }), true);
  assert.equal(isSubstitution({ inputType: 'insertReplacementText', data: null }), true);
  // a spelling suggestion picked from the context menu
  assert.equal(isSubstitution({ inputType: 'insertReplacementText', data: 'the', picked: true }), false);
});
