// Completions besides links (completions.js): emoji, footnotes, reference labels, a deck's
// directives and macros.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  suggestMore, rankNames, inCodeBlock, inCodeSpan, emojiContext, emojiCandidates, footnotes,
  referenceDefinitions, normalizeLabel, deckMacros, DECK_DIRECTIVES, DECK_MACROS,
} from '../src/completions.js';
import { EMOJI } from '../src/emoji.js';
import { renderMarkdown } from '../src/markdown.js';
import { assertLinear } from './timing.js';

/** suggestMore at the '|' of `s`. */
const at = (s, opts) => suggestMore(s.replace('|', ''), s.indexOf('|'), opts);
const labels = (s, opts) => at(s, opts)?.items.map((i) => i.label) ?? null;
/** The text after taking the first suggestion at the '|' of `s`. */
const take = (s, opts, i = 0) => {
  const t = s.replace('|', '');
  const r = at(s, opts);
  return t.slice(0, r.start) + r.items[i].value + t.slice(r.end);
};

test('rankNames: prefix, then a word start, then anywhere, then a subsequence; shorter first', () => {
  const e = ['thumbsup', 'up', 'sweat_smile', 'smile', 'smiley', 'cup', 'upside_down_face'].map((name) => ({ name }));
  assert.deepEqual(rankNames('up', e).map((x) => x.name), ['up', 'upside_down_face', 'cup', 'thumbsup']);
  assert.deepEqual(rankNames('smi', e).map((x) => x.name), ['smile', 'smiley', 'sweat_smile']);
  assert.deepEqual(rankNames('tsp', e).map((x) => x.name), ['thumbsup']); // a subsequence
  assert.deepEqual(rankNames('ts', e).map((x) => x.name), []); // not from two characters
  assert.deepEqual(rankNames('SMILE', e).map((x) => x.name), ['smile', 'smiley', 'sweat_smile']);
  assert.equal(rankNames('', e).length, e.length);
  assert.equal(rankNames('s', e, { max: 2 }).length, 2);
});

test('emoji: `:` and two letters open the list; the emoji is shown, the shortcode inserted', () => {
  const r = at('Party :ta|');
  assert.equal(r.kind, 'emoji');
  assert.equal(r.items[0].label, 'taco');
  assert.ok(r.items.some((i) => i.label === 'tada' || i.label === 'tea'));
  assert.equal(r.items.find((i) => i.label === 'taco').icon, EMOJI.taco);
  assert.equal(take('Party :ta|'), 'Party :taco:');
  assert.equal(take(':thumbsu|'), ':thumbsup:');
  assert.equal(take('a :+1| b'), 'a :+1: b');
  assert.equal(take('a :smi|l b'), 'a :smile: b'); // the rest of the name, mid-word
  assert.equal(take('a :smi|le: b'), 'a :smile: b'); // and the closing colon
  assert.equal(take('(:fir|'), '(:fire:');
  assert.equal(take('**:fir|'), '**:fire:');
  assert.deepEqual(labels(':tsup|').slice(0, 1), ['thumbsup']); // fuzzy
  // what is inserted is what the renderer (as GitHub) turns into the emoji
  assert.match(renderMarkdown(take('Party :ta|')), new RegExp(EMOJI.taco));
});

test('emoji: not in prose with colons, times, URLs, after a word, or with one letter', () => {
  for (const s of ['Note: th|', 'Note:th|', '10:30|', 'at 10:3|', 'http:|', 'http://x.com/:ab|', 'see https://a.b:ab|',
    'www.a.b:ab|', 'C++ std::ma|', 'x :a|', ':|', 'a\\:smi|', 'a_:smi|', '[x]:smi|', '[^n]:smi|', ':nosuchname|']) {
    assert.equal(at(s), null, s);
  }
  // after a whole shortcode, another
  assert.equal(take(':smile::ta|'), ':smile::taco:');
  // asked for (Ctrl+Space), `:` alone does
  assert.ok(at('a :|', { explicit: true }).items.length > 10);
  assert.equal(at('Note:|', { explicit: true }), null);
});

test('emojiContext: the range a shortcode takes', () => {
  assert.deepEqual(emojiContext('a :sm b', 5, 'a :sm'), { start: 2, end: 5, name: 'sm' });
  assert.deepEqual(emojiContext('a :smile: b', 5, 'a :sm'), { start: 2, end: 9, name: 'sm' });
  assert.equal(emojiContext('a :s', 4, 'a :s'), null);
  assert.equal(emojiCandidates('zzzzz').length, 0);
});

test('no completion in code: fenced blocks, front matter, code spans', () => {
  for (const s of ['```\n:ta|\n```', '~~~~\n```\n:ta|\n~~~~', '- item\n\n  ```js\n  x[^|\n  ```\n[^a]: A', '> ```\n> :ta|',
    'a `:ta|` b', 'a ``x ` :ta|``', '---\ntitle: :ta|\n---\n', '```:ta|']) {
    assert.equal(at(s), null, s);
  }
  // after a block closes, and past a closed span
  assert.equal(at('```\ncode\n```\n:ta|').kind, 'emoji');
  assert.equal(at('a `code` :ta|').kind, 'emoji');
  assert.equal(at('---\ntitle: x\n---\n:ta|').kind, 'emoji');
  assert.equal(at('```js\n```\n\n~~~\n~~~\n:ta|').kind, 'emoji');
  // a backtick fence's info string has no backtick: ```x``` is a code span
  assert.equal(at('```x``` :ta|').kind, 'emoji');
  assert.equal(at('a \\`:ta|').kind, 'emoji'); // an escaped backtick opens nothing
});

test('inCodeBlock and inCodeSpan', () => {
  const t = 'a\n```\nb\n~~~~\nc\n```\nd\n';
  const ls = (s) => t.indexOf(`${s}\n`);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((s) => inCodeBlock(t, ls(s))), [false, true, true, false]);
  assert.equal(inCodeBlock('---\nx', 4), true); // front matter not closed
  assert.equal(inCodeBlock('x\n---\ny', 6), false); // a rule, not front matter
  assert.equal(inCodeSpan('a `b'), true);
  assert.equal(inCodeSpan('a `b` c'), false);
  assert.equal(inCodeSpan('a ``b ` c'), true);
  assert.equal(inCodeSpan('a ``b `` c'), false);
});

test('footnotes: after `[^`, the labels defined; at a line start, those used but not defined', () => {
  const doc = 'Text[^one] and[^Two].\n\nMore [^|\n\n[^one]: The first note, which is long enough to be cut short somewhere.\n[^Two]: Second\n';
  const r = at(doc);
  assert.equal(r.kind, 'footnote');
  assert.deepEqual(r.items.map((i) => i.label), ['^one', '^Two']);
  assert.equal(r.items[1].detail, 'Second');
  assert.ok(r.items[0].detail.endsWith('…') && r.items[0].detail.length === 40);
  assert.equal(take(doc), doc.replace('|', '').replace('More [^', 'More [^one]'));
  assert.deepEqual(labels('x[^a][^b] y[^t|\n\n[^two]: 2\n[^three]: 3'), ['^two', '^three']);
  assert.equal(take('x[^a][^b] y[^t|x] z\n\n[^two]: 2'), 'x[^a][^b] y[^two] z\n\n[^two]: 2');
  assert.equal(take('a [^t|\n\n[^two]: 2'), 'a [^two]\n\n[^two]: 2'); // no ']' yet
  // a definition being begun: the labels referenced and not yet defined
  const def = 'One[^a], two[^b], three[^c].\n\n[^b]: B\n[^|';
  assert.deepEqual(labels(def), ['^a', '^c']);
  assert.equal(take(def), 'One[^a], two[^b], three[^c].\n\n[^b]: B\n[^a]: ');
  assert.equal(take('x[^a]\n[^|]: text\n'), 'x[^a]\n[^a]: text\n');
  // after the definition's label is closed, nothing
  assert.equal(at('x[^a]\n\n[^a]:|'), null);
  assert.equal(at('x[^a]\n\n[^a]: |'), null);
  // none defined, none to offer; escaped; in code
  assert.equal(at('a [^|'), null);
  assert.equal(at('a \\[^|\n\n[^x]: X'), null);
  assert.equal(at('a `[^|`\n\n[^x]: X'), null);
});

test('footnotes(): defined and used, outside code, labels compared without case', () => {
  const f = footnotes('a[^x] `[^code]` [^Y]\n```\n[^z]: in code\n```\n[^X]: ex\n[^y]: why\n');
  assert.deepEqual([...f.defined.keys()], ['x', 'y']);
  assert.deepEqual([...f.used.values()], ['x', 'Y']);
});

test('reference links: after `[text][`, the definitions\' labels, matched as CommonMark matches them', () => {
  const doc = 'See [the docs][|.\n\n[Docs]: https://example.com/docs\n[API  Reference]: api.md\n[^fn]: not a link\n\n```\n[code]: x\n```\n';
  const r = at(doc);
  assert.equal(r.kind, 'reference');
  assert.deepEqual(r.items.map((i) => i.label), ['Docs', 'API  Reference']);
  assert.equal(r.items[0].detail, 'https://example.com/docs');
  assert.equal(take(doc).split('\n')[0], 'See [the docs][Docs].');
  assert.deepEqual(labels(doc.replace('[|', '[DO|')), ['Docs']);
  assert.deepEqual(labels(doc.replace('[|', '[api r|')), ['API  Reference']); // white space collapsed
  // with nothing typed, the label named like the text first
  assert.deepEqual(labels(doc.replace('[the docs][|', '[api reference][|')), ['API  Reference', 'Docs']);
  // an image too; the rest of a label is taken over
  assert.equal(take('![logo][d|cs]\n\n[docs]: a.png').split('\n')[0], '![logo][docs]');
  // not a reference link: no text before, a footnote, escaped, no definitions, in code
  assert.equal(at('a ][|\n\n[x]: y'), null);
  assert.equal(at('a [^n][|\n\n[x]: y'), null);
  assert.equal(at('a [t\\][|\n\n[x]: y'), null);
  assert.equal(at('a [t][|'), null);
  assert.equal(at('`a [t][|`\n\n[x]: y'), null);
});

test('referenceDefinitions and normalizeLabel', () => {
  assert.deepEqual(referenceDefinitions('[A]: <a b.md>\n> [b]: b.md\n    [c]: indented code\n[a]: again\n[e]:\n'),
    [{ label: 'A', url: 'a' }, { label: 'b', url: 'b.md' }]);
  assert.equal(normalizeLabel('  Foo \t BAR '), 'foo bar');
  assert.equal(normalizeLabel('Straße'), normalizeLabel('STRASSE'));
});

test('a deck: `@` at a line start lists its directives; not in a plain document, nor mid-line', () => {
  const deck = { deck: true };
  assert.deepEqual(labels('# Frame\n\n@col|', deck).slice(0, 2), ['@column', '@columns']);
  assert.equal(at('@col|', deck).kind, 'directive');
  assert.equal(take('  @onl|', deck), '  @only');
  assert.equal(take('@al|ert', deck), '@alert');
  assert.equal(labels('@|', deck).length, Math.min(60, DECK_DIRECTIVES.length));
  assert.equal(at('@col|'), null); // not a deck
  assert.equal(at('mail me@col|', deck), null);
  assert.equal(at('```\n@col|\n```', deck), null);
  // typed whole: Enter is a new line, not @columns
  assert.equal(at('@column|', deck), null);
  assert.equal(at('@zzz|', deck), null);
});

test('a deck: `\\` and a letter lists its own macros first, then jimbeamer\'s', () => {
  const deck = { deck: true };
  const doc = '---\nheader-includes:\n  - \\newcommand{\\hlfoo}[2]{#1}\n---\n\\def\\half{\\frac12}\n\n# F\n\n\\h|';
  const r = at(doc, deck);
  assert.equal(r.kind, 'macro');
  assert.deepEqual(r.items.slice(0, 2).map((i) => i.label), ['\\half', '\\hlfoo']);
  assert.equal(r.items[1].detail, "the deck's, 2 arguments");
  assert.ok(r.items.some((i) => i.label === '\\hlbl'));
  assert.equal(take('a \\tex|tb', deck), 'a \\textbf');
  assert.equal(at('a \\|', deck), null); // a letter first
  assert.ok(at('a \\|', { deck: true, explicit: true }).items.length > 10);
  assert.equal(at('a \\\\p|', deck), null); // \\ is a line break, then a p
  assert.equal(at('a \\\\\\pau|', deck).kind, 'macro');
  assert.equal(at('a \\pause|', deck), null); // typed whole
  assert.equal(at('a \\tex|'), null); // not a deck
  assert.equal(at('`\\tex|`', deck), null);
});

test('deckMacros: every definition, as texmacros.js reads it', () => {
  const m = deckMacros('\\newcommand{\\a}[1]{x}\n\\renewcommand\\b{y}\n\\DeclareMathOperator{\\rank}{rank}\n\\let\\c\\a\n\\newcommand{\\broken}{');
  assert.deepEqual([...m.keys()].sort(), ['a', 'b', 'c', 'rank']);
  assert.equal(m.get('a').nargs, 1);
});

test('the deck lists are what jimbeamer.js reads', () => {
  // (its text symbols are in latexwords.js, shared with latex.js)
  const src = ['jimbeamer.js', 'latexwords.js'].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const { name } of DECK_DIRECTIVES) assert.match(src, new RegExp(`\\b${name}\\b`), `@${name}`);
  for (const name of DECK_MACROS) assert.ok(src.includes(name), `\\${name}`);
});

test('prose does not open the list', () => {
  const prose = 'Note: this is a test. At 10:30, see https://example.com:8080/x. Ratio 3:2. a::b. Time: 12:00:00.';
  for (let i = 0; i <= prose.length; i++) assert.equal(suggestMore(prose, i), null, prose.slice(0, i));
  for (let i = 0; i <= prose.length; i++) assert.equal(suggestMore(prose, i, { deck: true }), null, prose.slice(0, i));
});

test('linear in the document\'s length', () => {
  const part = 'para[^a] text, `code` and :smile:\n[x]: y\n\n```\ncode\n```\n';
  assertLinear('suggestMore', (n) => {
    const t = `${part.repeat(n)}[^a]: A\nmore [^`;
    return () => suggestMore(t, t.length);
  }, { n: 5000 });
});
