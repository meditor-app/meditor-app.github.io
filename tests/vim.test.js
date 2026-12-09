import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vim, vimKey, searchRegExp, expandReplacement } from '../src/vim.js';
import { UndoHistory } from '../src/undo.js';

// A stand-in for the page (src/ui/vim.js): the text, the caret, the undo history; what is
// typed in insert mode goes in as the textarea would put it, a step of the history each
// character, and Esc ends it. `|` in a text is the cursor.

function parseKeys(s) {
  const keys = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === '<') {
      const j = s.indexOf('>', i);
      if (j > i + 1) {
        keys.push(s.slice(i, j + 1));
        i = j + 1;
        continue;
      }
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    keys.push(ch);
    i += ch.length;
  }
  return keys;
}

class Page {
  constructor(marked, opts) {
    const at = marked.indexOf('|');
    this.text = marked.replace('|', '');
    this.vim = new Vim(opts);
    this.undo = new UndoHistory();
    this.undo.reset(this.text);
    this.vim.sync(this.text, at < 0 ? 0 : at);
    this.caret = at;
    this.cmds = [];
    this.msgs = [];
    this.clip = null;
    this.mark = null;
  }

  apply(r) {
    if (r.begin) this.mark = this.undo.mark();
    if (r.changed) {
      this.text = r.text;
      this.undo.record(this.text);
    }
    if (r.end) {
      this.undo.squash(this.mark);
      this.mark = null;
    }
    if (r.msg) this.msgs.push(r.msg);
    if (r.error) this.msgs.push(`E: ${r.error}`);
    if (r.clipboard !== undefined) this.clip = r.clipboard;
    if (r.prompt) this.prompt = r.prompt;
    this.caret = r.sel[0];
    if (r.cmd) {
      this.cmds.push(r.cmd);
      if (r.cmd.name === 'undo' || r.cmd.name === 'redo') {
        for (let i = 0; i < r.cmd.count; i++) {
          const e = r.cmd.name === 'undo' ? this.undo.undo() : this.undo.redo();
          if (!e) break;
          this.text = e.text;
          this.vim.sync(this.text, e.select[0]);
        }
      }
    }
    if (r.readClipboard) this.apply(this.vim.clipboard(this.clip));
    return r;
  }

  /** Keys, as Vim writes them; in insert mode, characters are typed, <Esc> and <CR> as keys. */
  keys(s) {
    let last;
    const ks = parseKeys(s);
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      if (this.prompt) {
        // the command line: up to <CR>
        let line = '';
        while (i < ks.length && ks[i] !== '<CR>' && ks[i] !== '<Esc>') line += ks[i++];
        const p = this.prompt;
        this.prompt = null;
        last = this.apply(ks[i] === '<Esc>' ? this.vim.cancel() : this.vim.submit(p.init + line));
        continue;
      }
      if (this.vim.mode === 'insert') {
        if (k === '<Esc>') {
          last = this.apply(this.vim.endInsert(this.text, this.vim.cursor));
          continue;
        }
        const ch = k === '<CR>' ? '\n' : k === '<BS>' ? '' : k;
        let c = this.vim.cursor;
        if (k === '<BS>') {
          if (c > 0) {
            this.text = this.text.slice(0, c - 1) + this.text.slice(c);
            c--;
          }
          this.undo.record(this.text, 'deleteContentBackward');
        } else {
          this.text = this.text.slice(0, c) + ch + this.text.slice(c);
          c += ch.length;
          this.undo.record(this.text, 'insertText');
        }
        this.vim.sync(this.text, c);
        continue;
      }
      last = this.apply(this.vim.key(k));
    }
    return last;
  }

  /** The text, with | at the cursor (normal mode) or around the selection (visual: [ ]). */
  get shown() {
    const v = this.vim;
    if (v.mode === 'visual' || v.mode === 'vline') {
      const [s, e] = v.visualRange();
      return `${this.text.slice(0, s)}[${this.text.slice(s, e)}]${this.text.slice(e)}`;
    }
    return this.text.slice(0, v.cursor) + '|' + this.text.slice(v.cursor);
  }
}

/** Runs `keys` on `marked` and checks the text and cursor that come out. */
function t(marked, keys, want, opts) {
  const p = new Page(marked, opts);
  p.keys(keys);
  assert.equal(p.shown, want, `${JSON.stringify(marked)} ${keys}`);
  return p;
}

// ---------------------------------------------------------------- motions

test('h l j k, with counts, keep to the lines and the column wanted', () => {
  t('ab|cd', 'h', 'a|bcd');
  t('ab|cd', 'l', 'abc|d');
  t('ab|cd', 'll', 'abc|d'); // not past the last character
  t('ab|cd', '5h', '|abcd');
  t('ab|cd\nefgh', 'j', 'abcd\nef|gh');
  t('abc|d\nx\nefgh', 'jj', 'abcd\nx\nefg|h'); // the column wanted, back after a short line
  t('abc|d\nx\nefgh', 'j', 'abcd\n|x\nefgh');
  t('a\nb\nc|\nd', '2k', '|a\nb\nc\nd');
  t('a|b\ncd', '<Down>', 'ab\nc|d');
  t('ab|c\nd', '$j', 'abc\n|d');
  t('ab|c\ndefg', '$j', 'abc\ndef|g'); // $ wants the line's end
});

test('w b e ge, W B E, across lines and punctuation', () => {
  t('|foo bar baz', 'w', 'foo |bar baz');
  t('|foo bar baz', '2w', 'foo bar |baz');
  t('|foo.bar baz', 'w', 'foo|.bar baz');
  t('|foo.bar baz', 'W', 'foo.bar |baz');
  t('foo bar |baz', 'b', 'foo |bar baz');
  t('foo.bar |baz', 'B', '|foo.bar baz');
  t('|foo bar', 'e', 'fo|o bar');
  t('fo|o bar', 'e', 'foo ba|r');
  t('foo ba|r', 'ge', 'fo|o bar');
  t('|foo\n\nbar', 'w', 'foo\n|\nbar'); // an empty line is a word
  t('|foo\n  bar', 'w', 'foo\n  |bar');
  t('foo\n  |bar', 'b', '|foo\n  bar');
  t('foo|', 'w', 'fo|o');
});

test('0 ^ $ gg G {count}G _ + -', () => {
  t('  ab|c', '0', '|  abc');
  t('  ab|c', '^', '  |abc');
  t('|  abc', '$', '  ab|c');
  t('a\nb\nc|', 'gg', '|a\nb\nc');
  t('|a\nb\n  c', 'G', 'a\nb\n  |c');
  t('|a\nb\nc', '2G', 'a\n|b\nc');
  t('|a\nb\nc', '2gg', 'a\n|b\nc');
  t('|a\n  b', '+', 'a\n  |b');
  t('a\n  |b', '-', '|a\n  b');
  t('a\n  b|', '<CR>', 'a\n  |b'); // (no line below)
});

test('f F t T ; , within the line', () => {
  t('|a-b-c-d', 'f-', 'a|-b-c-d');
  t('|a-b-c-d', '2f-', 'a-b|-c-d');
  t('|a-b-c-d', 'f-;', 'a-b|-c-d');
  t('|a-b-c-d', 'f-;,', 'a|-b-c-d');
  t('|a-b-c-d', 't-', '|a-b-c-d'); // before it (here: where it is)
  t('|ab-c-d', 't-', 'a|b-c-d');
  t('|ab-c-d', 't-;', 'ab-|c-d'); // ; does not stick before the same one
  t('a-b-c-|d', 'F-', 'a-b-c|-d');
  t('a-b-c-|d', 'T-', 'a-b-c-|d');
  t('a-b-c-|d', '2T-', 'a-b-|c-d');
  t('|abc\nx', 'fx', '|abc\nx'); // not on another line
});

test('% { } H M L', () => {
  t('|f(a, (b))', '%', 'f(a, (b)|)');
  t('f(a, (b)|)', '%', 'f|(a, (b))');
  t('|[x]', '%', '[x|]');
  t('|a\nb\n\nc\nd\n\ne', '}', 'a\nb\n|\nc\nd\n\ne');
  t('|a\nb\n\nc\nd\n\ne', '2}', 'a\nb\n\nc\nd\n|\ne');
  t('a\nb\n\nc\n|d', '{', 'a\nb\n|\nc\nd');
  t('a\nb\n\nc\n|d', '2{', '|a\nb\n\nc\nd');
  const p = new Page('|a\nb\nc\nd\ne');
  p.vim.view = { first: 1, last: 3 };
  p.keys('L');
  assert.equal(p.shown, 'a\nb\nc\n|d\ne');
  p.keys('H');
  assert.equal(p.shown, 'a\n|b\nc\nd\ne');
  p.keys('M');
  assert.equal(p.shown, 'a\nb\n|c\nd\ne');
});

test('/ ? n N * #: forward and back, wrapping around', () => {
  const p = t('|one two one three one', '/one<CR>', 'one two |one three one');
  p.keys('n');
  assert.equal(p.shown, 'one two one three |one');
  p.keys('n');
  assert.equal(p.shown, '|one two one three one');
  assert.match(p.msgs.at(-1), /hit BOTTOM/);
  p.keys('N');
  assert.equal(p.shown, 'one two one three |one');
  t('one two |one', '?one<CR>', '|one two one');
  t('|foo food foo', '*', 'foo food |foo'); // the whole word
  t('foo food |foo', '#', '|foo food foo');
  t('|a b', '/zz<CR>', '|a b');
  t('|ab\ncd', '/^c<CR>', 'ab\n|cd'); // ^ at each line
  t('|xAx ax', '/a<CR>', 'xAx |ax');
  t('|xAx ax', '/a\\c<CR>', 'x|Ax ax');
  t('|xAx ax', ':set ic<CR>/a<CR>', 'x|Ax ax');
  t('|xAx ax', ':set ic scs<CR>/A<CR>', 'x|Ax ax');
  t('|ab abc', '/\\<abc\\><CR>', 'ab |abc');
});

// ---------------------------------------------------------------- operators

test('d with motions and counts', () => {
  t('|foo bar baz', 'dw', '|bar baz');
  t('|foo bar baz', 'd2w', '|baz');
  t('|foo bar baz', '2dw', '|baz');
  t('|a b c d e f', '2d2w', '|e f');
  t('foo |bar\nbaz', 'dw', 'foo| \nbaz'); // not the line break
  t('|foo bar', 'de', '| bar');
  t('foo b|ar', 'db', 'foo |ar');
  t('a|bcd', 'd$', '|a');
  t('a|bcd', 'D', '|a');
  t('ab|cd', 'd0', '|cd');
  t('a|-b-c', 'dt-', 'a|-c');
  t('|a-b-c', 'df-', '|b-c');
  t('|a-b-c', 'd2f-', '|c');
  t('|f(a, b) x', 'd%', '| x');
  t('f|(a, b) x', 'd%', 'f| x');
  t('|x\n', 'd$', '|\n');
});

test('dd, counts of lines, and the line kept at the end', () => {
  t('a\n|b\nc', 'dd', 'a\n|c');
  t('a\n|b\nc\nd', '2dd', 'a\n|d');
  t('|a\nb\nc\nd', '3dd', '|d');
  t('a\nb\n|c', 'dd', 'a\n|b');
  t('|only', 'dd', '|');
  t('a\n|  b\n  c\nd', 'dj', 'a\n|d');
  t('a\nb\n|c', 'dk', '|a');
  t('a\n|b\nc', 'dG', '|a');
  t('a\n|b\nc', 'dgg', '|c');
  t('|a\nb\n\nc', 'd}', '|\nc');
  t('|a\nb\n\nc', 'dap', '|c');
  t('a\n|b', '5dd', '|a');
});

test('c: changes, and insert mode after', () => {
  t('|foo bar', 'cwxy<Esc>', 'x|y bar');
  t('|foo bar', 'cexy<Esc>', 'x|y bar');
  t('fo|o bar', 'cwX<Esc>', 'fo|X bar');
  t('|foo bar baz', 'c2wX<Esc>', '|X baz');
  t('|foo bar', 'Cz<Esc>', '|z');
  t('a\n  |b\nc', 'ccX<Esc>', 'a\n  |X\nc'); // the indentation stays
  t('a\n  |b\nc', 'SX<Esc>', 'a\n  |X\nc');
  t('|abc', 'sX<Esc>', '|Xbc');
  t('|abc', '2sX<Esc>', '|Xc');
  t('a(b|, c)d', 'ci(x<Esc>', 'a(|x)d');
  t('a "b|c" d', 'ci"x<Esc>', 'a "|x" d');
  t('a "b|c" d', 'ca"x<Esc>', 'a |xd');
  t('|ab cd', 'ciwx<Esc>', '|x cd');
});

test('y and p, P, linewise and not', () => {
  t('|foo bar', 'ywP', 'foo| foo bar');
  t('|foo bar', 'yw$p', 'foo barfoo| ');
  t('a\n|b\nc', 'yyp', 'a\nb\n|b\nc');
  t('a\n|b\nc', 'yyP', 'a\n|b\nb\nc');
  t('a\n|b', 'yyp', 'a\nb\n|b');
  t('a\n|b', 'yy3p', 'a\nb\n|b\nb\nb');
  t('|a\nb', 'Yjp', 'a\nb\n|a');
  t('a\n|b\nc', 'ddp', 'a\nc\n|b');
  t('|ab', 'xp', 'b|a');
  t('|abc', 'yl2p', 'aa|abc');
  t('a\n|b\nc', 'yyjgp', 'a\nb\nc\n|b');
  t('|ab', 'ylgp', 'aa|b');
  t('a\n|  b', 'yykp', 'a\n  |b\n  b');
  t('|x', 'yyp', 'x\n|x');
  t('|x\ny', 'yjGp', 'x\ny\n|x\ny');
});

test('> < shift lines; J joins; ~ and g~ gu gU change case', () => {
  t('|a\nb', '>>', '  |a\nb');
  t('|a\nb', '2>>', '  |a\n  b');
  t('|a\nb\nc', '>j', '  |a\n  b\nc');
  t('    |a', '<<', '  |a');
  t('|a', '>>', '\t|a', { indent: '\t' });
  t('|a\n  b\nc', 'J', 'a| b\nc');
  t('|a\n  b\nc', '3J', 'a b| c');
  t('|a \nb', 'J', 'a |b');
  t('|a\n\nb', 'J', '|a\nb'); // an empty line: nothing put between
  t('|a\n  b', 'gJ', 'a|  b');
  t('|abc', '~', 'A|bc');
  t('|abc', '2~', 'AB|c');
  t('|abc def', 'g~w', '|ABC def');
  t('|abc def', 'gUiw', '|ABC def');
  t('|ABC def', 'guu', '|abc def');
  t('|abc', 'gUU', '|ABC');
});

test('x X r R', () => {
  t('a|bcd', 'x', 'a|cd');
  t('a|bcd', '2x', 'a|d');
  t('a|bc', '5x', '|a');
  t('ab|c', 'X', 'a|c');
  t('ab|c', '5X', '|c');
  t('|abc', 'rx', '|xbc');
  t('|abc', '2rx', 'x|xc');
  t('|abc', '5rx', '|abc'); // not past the line's end
  t('|abcd', 'Rxy<Esc>', 'x|ycd');
  t('|ab', 'Rxyz<Esc>', 'xy|z'); // past the end: added
  t('|abcd', 'Rxy<BS><Esc>', '|xbcd');
  // a line break replaces nothing, so <BS> after it puts back what was there (#119)
  t('|abc', 'Rx<CR>y<BS><Esc>', 'x\n|bc');
  t('|abcd', 'Rxy<CR>z<BS><BS><Esc>', 'x|ycd');
  t('|abc', 'R😀y<BS><BS><Esc>', '|abc');
  t('|a😀c', 'Rxy<BS><Esc>', '|x😀c');
});

// ---------------------------------------------------------------- text objects

test('word objects: iw aw iW aW, with counts', () => {
  t('a b|cd e', 'diw', 'a | e');
  t('a b|cd e', 'daw', 'a |e');
  t('a b|cd', 'daw', '|a');
  t('a b|.d e', 'diW', 'a | e');
  t('a b|.d e', 'daW', 'a |e');
  t('|ab cd ef', 'd3iw', '| ef');
  t('|ab cd ef', 'd2aw', '|ef');
  t('a | b', 'diw', 'a|b');
});

test('quote and bracket objects', () => {
  t("x 'a|b' y", "di'", "x '|' y");
  t('x "a|b" y', 'da"', 'x |y');
  t('x `a|b` y', 'di`', 'x `|` y');
  t('|x "ab" y', 'di"', 'x "|" y'); // the first pair after the cursor
  t('"a" |"b"', 'di"', '"a" "|"');
  t('f(a, g(b|), c)', 'di(', 'f(a, g(|), c)');
  t('f(a, g(b|), c)', 'd2i(', 'f(|)');
  t('f(a, g(b|), c)', 'da(', 'f(a, g|, c)');
  t('f(a, g(b|), c)', 'dib', 'f(a, g(|), c)');
  t('x[1|2]', 'di[', 'x[|]');
  t('x{1|2}', 'diB', 'x{|}');
  t('x<a|b>', 'di<', 'x<|>');
  t('if {\n  |a\n  b\n}', 'di{', 'if {\n|}');
  t('if {\n  |a\n  b\n}', 'ci{x<Esc>', 'if {\n  |x\n}');
  t('f(a|)', 'yi(P', 'f(|aa)');
  t('|x', 'di(', '|x');
});

test('paragraph objects', () => {
  t('a\n|b\n\nc', 'dip', '|\nc');
  t('a\n|b\n\nc', 'dap', '|c');
  t('a\n\n|b', 'dap', '|a');
  t('a\n|\n\nb', 'dip', 'a\n|b');
  t('|a\n\nb\n\nc', 'd2ap', '|c');
  t('|a\nb', 'yipP', '|a\nb\na\nb');
});

// ---------------------------------------------------------------- insert mode

test('i a I A o O, with counts', () => {
  t('a|bc', 'ix<Esc>', 'a|xbc');
  t('a|bc', 'ax<Esc>', 'ab|xc');
  t('  a|bc', 'Ix<Esc>', '  |xabc');
  t('a|bc', 'Ax<Esc>', 'abc|x');
  t('  a|bc\nd', 'ox<Esc>', '  abc\n  |x\nd');
  t('  a|bc', 'Ox<Esc>', '  |x\n  abc');
  t('|', 'ix<Esc>', '|x');
  t('|a', '3ix<Esc>', 'xx|xa');
  t('|a', '2ox<Esc>', 'a\nx\n|x');
  t('a|bc', 'i<Esc>', '|abc');
  t('|abc', 'A<CR>d<Esc>', 'abc\n|d');
});

test('insert mode left at the line\'s start stays there', () => {
  t('a\n|b', 'i<Esc>', 'a\n|b');
});

// ---------------------------------------------------------------- visual mode

test('v and V select, and operators act on the selection', () => {
  t('|abcdef', 'vlld', '|def');
  t('|abcdef', 'vlly$p', 'abcdefab|c');
  t('a|bcdef', 'vex', '|a');
  t('|ab\ncd\nef', 'Vjd', '|ef');
  t('|ab\ncd\nef', 'Vjy', '|ab\ncd\nef');
  t('ab\n|cd', 'Vkd', '|');
  t('|ab\ncd', 'vjd', '|d');
  t('ab|cd', 'vhd', 'a|d');
  t('|abc', 'vU', '|Abc');
  t('|abc', 'vlu', '|abc');
  t('|abc', 'v~', '|Abc');
  t('|abc', 'vlrx', '|xxc');
  t('|a\nb\nc', 'Vj>', '  |a\n  b\nc');
  t('|a\nb\nc', 'Vj3>', '      |a\n      b\nc');
  t('|a\nb\nc', 'VjJ', 'a| b\nc');
  t('|abc def', 'vecX<Esc>', '|X def');
  t('|abc def', 'VcX<Esc>', '|X');
  t('a b|c d', 'viwd', 'a | d');
  t('a (b|c) d', 'va(d', 'a | d');
  t('a (b|c) d', 'vi(y', 'a (|bc) d');
  t('|abc', 'vlo<Esc>', '|abc');
  t('|abc', 'vlov', '|abc');
  t('a|bc', 'vl<Esc>', 'ab|c');
});

test('a text object again in visual mode grows the selection (as in Vim)', () => {
  const p = (marked, keys, want) => {
    const q = new Page(marked);
    q.keys(keys);
    assert.equal(q.shown, want, `${JSON.stringify(marked)} ${keys}`);
  };
  p('|one two three', 'viwiw', '[one ]two three');
  p('|one two three', 'viwiwiw', '[one two] three');
  p('|one two three', 'vawaw', '[one two ]three');
  p('one two |three', 'viwoiw', 'one two[ three]');
  p('one two |three', 'viwoaw', 'one [two three]');
  p('one |two three', 'vlliw', 'one [two ]three');
  p('one |two three', 'vlhiw', 'one [two] three'); // (one character: the word around it)
  p('x (a (b|c) d) y', 'vi(i(', 'x ([a (bc) d]) y');
  p('x (a (b|c) d) y', 'va(a(', 'x [(a (bc) d)] y');
  p('x (a (b|c) d) y', 'vi(a(', 'x (a [(bc)] d) y');
  p('x (a (b|c) d) y', 'va(i(', 'x ([a (bc) d]) y');
});

test('the selection shown: v from anchor to cursor, inclusive; V whole lines', () => {
  const p = new Page('a|bcd\nef');
  p.keys('vl');
  assert.equal(p.shown, 'a[bc]d\nef');
  assert.deepEqual(p.vim.selection(), [1, 3, 'forward']);
  p.keys('<Esc>hvh');
  assert.deepEqual(p.vim.selection(), [0, 2, 'backward']);
  p.keys('<Esc>V');
  assert.equal(p.shown, '[abcd\n]ef');
  p.keys('j');
  assert.equal(p.shown, '[abcd\nef]');
  assert.equal(p.vim.status().label, '-- VISUAL LINE --');
});

test('p in visual mode replaces the selection, which goes to the register', () => {
  const p = t('|foo bar', 'yiwwviwp', 'foo fo|o');
  p.keys('0viwp');
  assert.equal(p.shown, 'ba|r foo');
});

test('gv selects again', () => {
  t('|abc', 'vl<Esc>gvd', '|c');
});

// ---------------------------------------------------------------- repeat

test('. repeats the last change, counts and insertions too', () => {
  t('|a b c d', 'dw.', '|c d');
  t('|a b c d e', 'dw2.', '|d e');
  t('|a\nb\nc\nd', 'dd.', '|c\nd');
  t('|ab ab ab', 'cwxy<Esc>w.', 'xy x|y ab');
  t('|a\nb', 'Ax<Esc>j.', 'ax\nb|x');
  t('|a\nb', 'ox<Esc>.', 'a\nx\n|x\nb');
  t('|abc', 'x..', '|');
  t('|abcd', 'rxl.', 'x|xcd');
  t('|a\nb', '>>j.', '  a\n  |b');
  t('|a-b-c', 'df-.', '|c');
  t('|a b c d', 'vd.', '|b c d');
  t('|ab\ncd\nef\ngh', 'Vjd.', '|');
  t('|aaaa', 'Rxy<Esc>l.', 'xyx|y');
  t('|x foo x foo', 'd/foo<CR>.', '|foo');
  t('|ab ab', 'ciwX<Esc>w.', 'X |X');
  t('|ab', 'u', '|ab');
});

test('a count given to . replaces the change\'s, the one after the operator too (as in Vim)', () => {
  t('|a b c d e f g h', 'd3w2.', '|f g h');
  t('|a b c d e f g h', 'd3w2..', '|h');
  t('|a b c d e f g h', 'd3w.', '|g h');
  t('|a b c d e f g h', '2d2w.', '|');
  t('|a\nb\nc\nd\ne', 'd2d.', '|e');
  t('|a\nb\nc\nd\ne', 'd2d1.', '|d\ne');
});

test('. without a change before does nothing', () => {
  t('|ab', '.', '|ab');
});

// ---------------------------------------------------------------- registers

test('registers: named, appended, "0, "1, "-, "_', () => {
  const p = t('|a\nb\nc', '"ayyj"byy"ap', 'a\nb\n|a\nc');
  p.keys('"bP');
  assert.equal(p.shown, 'a\nb\n|b\na\nc');
  t('|ab cd', '"ayw"Aywe"ap', 'abab ab|  cd');
  t('|ab\ncd', 'yyjdd"0p', 'ab\n|ab');
  t('|a\nb\nc', 'dddd"2p', 'c\n|a');
  t('|ab', 'x"-p', 'b|a');
  t('|ab cd', 'yw"_dwP', 'ab| cd');
  t('|ab', '"zp', '|ab');
});

test('"+ and "*: the system clipboard, written and read through the page', () => {
  const p = new Page('|hello world');
  p.keys('"+yiw');
  assert.equal(p.clip, 'hello');
  p.clip = 'X';
  const r = p.keys('$"+p');
  assert.equal(r.readClipboard, true);
  assert.equal(p.shown, 'hello world|X');
  p.clip = null; // the clipboard cannot be read: what "+ last held
  p.keys('0"*P');
  assert.equal(p.shown, '|Xhello worldX');
  const q = new Page('|a');
  q.clip = null;
  q.keys('"+p');
  assert.match(q.msgs.at(-1), /clipboard/);
});

test('a put from the clipboard is dropped if keys are typed while it is read', () => {
  // (the page reads the clipboard after the key: a permission prompt, Firefox's Paste button)
  const v = new Vim();
  v.sync('abc', 0);
  for (const k of '"+p') v.key(k);
  v.key('A');
  v.sync('abcx', 4); // typed meditor-side meanwhile
  let r = v.clipboard('CLIP');
  assert.equal(r.text, 'abcx');
  assert.equal(r.mode, 'insert');
  assert.equal(r.changed, false);
  // a motion meanwhile: no put either (and the register has the clipboard's text)
  v.endInsert('abcx', 4);
  for (const k of '"+p') v.key(k);
  v.key('0');
  r = v.clipboard('CLIP');
  assert.equal(r.text, 'abcx');
  assert.equal(v.regs.get('+').text, 'CLIP');
  // nothing meanwhile: put
  for (const k of '"+P') v.key(k);
  r = v.clipboard('Y');
  assert.equal(r.text, 'Yabcx');
});

// ---------------------------------------------------------------- undo

test('undo: one change is one step', () => {
  const p = new Page('|a\nb\nc\nd');
  p.keys('3dd');
  assert.equal(p.text, 'd');
  p.keys('u');
  assert.equal(p.text, 'a\nb\nc\nd');
  assert.equal(p.vim.cursor, 0);
  p.keys('<C-r>');
  assert.equal(p.text, 'd');
  assert.deepEqual(p.cmds.map((c) => c.name), ['undo', 'redo']);
});

test('undo: cw and what is typed after it are one step', () => {
  const p = new Page('|foo bar');
  p.keys('cwhello world<Esc>');
  assert.equal(p.text, 'hello world bar');
  p.keys('u');
  assert.equal(p.text, 'foo bar');
  assert.equal(p.undo.canUndo, false);
});

test('undo: an insert after another is a step of its own', () => {
  const p = new Page('|');
  p.keys('ifoo<Esc>abar<Esc>');
  assert.equal(p.text, 'foobar');
  p.keys('u');
  assert.equal(p.text, 'foo');
  p.keys('u');
  assert.equal(p.text, '');
});

test('undo: o and typing, and a replayed change, one step each', () => {
  const p = new Page('|a');
  p.keys('ox y<Esc>.');
  assert.equal(p.text, 'a\nx y\nx y');
  p.keys('u');
  assert.equal(p.text, 'a\nx y');
  p.keys('u');
  assert.equal(p.text, 'a');
});

test('undo: R and what it overwrote, one step', () => {
  const p = new Page('|abcd');
  p.keys('Rxyz<Esc>');
  assert.equal(p.text, 'xyzd');
  p.keys('u');
  assert.equal(p.text, 'abcd');
});

test('undo: :s over the whole text is one step', () => {
  const p = new Page('|a a\na');
  p.keys(':%s/a/b/g<CR>');
  assert.equal(p.text, 'b b\nb');
  p.keys('u');
  assert.equal(p.text, 'a a\na');
});

test('UndoHistory squash: not past an undo, nor a reset', () => {
  const h = new UndoHistory();
  h.reset('');
  const m = h.mark();
  h.record('a', 'insertText');
  h.record('ab', 'insertText');
  h.record('ab c', 'insertText');
  h.squash(m);
  assert.equal(h.done.length, 1);
  const m2 = h.mark();
  h.record('ab cd', 'insertText'); // (not joined to the step before the mark)
  assert.equal(h.done.length, 2);
  h.undo();
  h.undo();
  h.record('x');
  h.squash(m2);
  assert.equal(h.done.length, 1);
  const m3 = h.mark();
  h.reset('y');
  h.record('yz');
  h.record('yz!');
  h.squash(m3);
  assert.equal(h.done.length, 2);
});

// ---------------------------------------------------------------- ex commands

test(':{n} and ranges go to lines', () => {
  t('|a\nb\n  c', ':3<CR>', 'a\nb\n  |c');
  t('|a\nb\nc', ':$<CR>', 'a\nb\n|c');
  t('|a\nb\nc', ':99<CR>', 'a\nb\n|c');
  t('a\nb\n|c', ':1<CR>', '|a\nb\nc');
  t('|a\nb\nc', ':.+1<CR>', 'a\n|b\nc');
});

test(':s and :%s, with flags, groups and ranges', () => {
  t('|a a\na a', ':s/a/b/<CR>', '|b a\na a');
  t('|a a\na a', ':s/a/b/g<CR>', '|b b\na a');
  t('|a a\na a', ':%s/a/b/<CR>', 'b a\n|b a');
  t('|a a\na a', ':%s/a/b/g<CR>', 'b b\n|b b');
  t('|foo bar', ':s/(\\w+) (\\w+)/\\2 \\1/<CR>', '|bar foo');
  t('|foo', ':s/o/[&]/g<CR>', '|f[o][o]');
  t('|foo', ':s/f/\\u&/<CR>', '|Foo');
  t('|ab', ':s/a/x\\ry/<CR>', '|x\nyb');
  t('|a\nb\nc\nd', ':2,3s/$/!/<CR>', 'a\nb!\n|c!\nd');
  t('|A a', ':s/a/x/gi<CR>', '|x x');
  t('|a/b', ':s#/#-#<CR>', '|a-b');
  t('|a/b', ':s/\\//-/<CR>', '|a-b');
  t('|a\nb\nc', 'Vj:s/^/> /<CR>', '> a\n|> b\nc');
  t('|aa\naa', ':s/a/b/<CR>j:&&<CR>', 'ba\n|ba');
  t('|ab', ':s/zz/y/<CR>', '|ab');
  t('|ab', ':s/a/b/c<CR>', '|ab');
});

test(':s and its messages', () => {
  const p = t('|a\na\na', ':%s/a/b/<CR>', 'b\nb\n|b');
  assert.equal(p.msgs.at(-1), '3 substitutions on 3 lines');
  const q = t('|a', ':s/x/y/<CR>', '|a');
  assert.match(q.msgs.at(-1), /^E: pattern not found/);
});

test(':w :q :wq :x and others ask the page', () => {
  const names = (keys) => {
    const p = new Page('|a');
    p.keys(keys);
    return p.cmds.map((c) => c.name + (c.option ? `:${c.option}=${c.value}` : ''));
  };
  assert.deepEqual(names(':w<CR>'), ['write']);
  assert.deepEqual(names(':write<CR>'), ['write']);
  assert.deepEqual(names(':q<CR>'), ['quit']);
  assert.deepEqual(names(':q!<CR>'), ['quit']);
  assert.deepEqual(names(':wq<CR>'), ['writequit']);
  assert.deepEqual(names(':x<CR>'), ['writequit']);
  assert.deepEqual(names(':set nu<CR>'), ['set:number=true']);
  assert.deepEqual(names(':set nonumber<CR>'), ['set:number=false']);
  assert.deepEqual(names(':set nu!<CR>'), ['set:number=toggle']);
  assert.deepEqual(names(':noh<CR>'), []);
  const p = new Page('|a');
  p.keys(':frobnicate<CR>');
  assert.match(p.msgs.at(-1), /not an editor command/);
});

test(':d :y :> :< :j over ranges', () => {
  t('|a\nb\nc\nd', ':2,3d<CR>', 'a\n|d');
  t('|a\nb\nc', ':%y<CR>Gp', 'a\nb\nc\n|a\nb\nc');
  t('|a\nb', ':%><CR>', '  |a\n  b');
  t('|a\nb\nc', ':1,2j<CR>', 'a| b\nc');
});

test('the command line, cancelled, does nothing', () => {
  t('|ab', ':%d<Esc>', '|ab');
  t('|ab', 'd/b<Esc>', '|ab');
});

// ---------------------------------------------------------------- the rest

test('a count before : gives a range', () => {
  const p = new Page('|a\nb\nc');
  const r = p.vim.key('3');
  assert.equal(r.keys, '3');
  const r2 = p.vim.key(':');
  assert.equal(r2.prompt.init, '.,.+2');
});

test('the status: the mode, and the keys of a command not finished', () => {
  const p = new Page('|ab');
  assert.equal(p.keys('2').keys, '2');
  assert.equal(p.keys('d').keys, '2d');
  assert.equal(p.keys('<Esc>').keys, '');
  assert.equal(p.keys('"a').keys, '"a');
  p.keys('<Esc>');
  assert.equal(p.keys('i').mode, 'insert');
  assert.equal(p.vim.status().label, '-- INSERT --');
  p.keys('<Esc>');
  assert.equal(p.vim.status().label, '');
  p.keys('R');
  assert.equal(p.vim.status().label, '-- REPLACE --');
});

test('an unknown key, or a motion that cannot go, ends the command quietly', () => {
  t('|ab', 'Qx', '|b');
  t('|ab', 'dQx', '|b');
  t('|ab', 'fzx', '|b');
  t('|ab', 'dh', '|ab');
  t('|a\nb', 'dkx', '|\nb');
});

test('the selection a normal-mode cursor shows: the character under it', () => {
  const p = new Page('a|b');
  assert.deepEqual(p.vim.selection(), [1, 2, 'backward']);
  const q = new Page('ab\n|');
  assert.deepEqual(q.vim.selection(), [3, 3, 'none']);
  const r = new Page('a\n|\nb');
  assert.deepEqual(r.vim.selection(), [2, 3, 'backward']); // an empty line: its line break
});

test('sync: a caret placed on a line\'s end goes onto its last character; a selection is visual mode', () => {
  const v = new Vim();
  v.sync('abc\nd', 3);
  assert.equal(v.cursor, 2);
  assert.equal(v.mode, 'normal');
  v.sync('abc\nd', 1, 2, 'backward'); // the block itself
  assert.equal(v.mode, 'normal');
  assert.equal(v.cursor, 1);
  v.sync('abc\nd', 0, 3);
  assert.equal(v.mode, 'visual');
  assert.deepEqual([v.anchor, v.cursor], [0, 2]);
  v.sync('abc\nd', 0, 3, 'backward');
  assert.deepEqual([v.anchor, v.cursor], [2, 0]);
  v.sync('abc\nd', 1);
  assert.equal(v.mode, 'normal');
});

test('Ctrl+D and Ctrl+U: half the lines in sight, and the scroll asked for', () => {
  const p = new Page('|' + Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n'));
  p.vim.view = { first: 0, last: 19 };
  const r = p.keys('<C-d>');
  assert.equal(r.scroll, 'halfdown');
  assert.equal(p.text.slice(p.vim.cursor, p.vim.cursor + 3), 'l10');
  p.keys('<C-u>');
  assert.equal(p.vim.cursor, 0);
  assert.equal(p.keys('zz').scroll, 'center');
});

test('searchRegExp and expandReplacement', () => {
  assert.equal(searchRegExp('a(').source, 'a\\(');
  assert.ok(searchRegExp('\\<is\\>').test('this is'));
  assert.ok(!searchRegExp('\\<is\\>').test('this'));
  // an escaped backslash is not the start of \c, \C, \< or \> (#118)
  assert.equal(String(searchRegExp('\\\\cite')), '/\\\\cite/gm');
  assert.equal(String(searchRegExp('\\\\Cref', { ignorecase: true })), '/\\\\Cref/gim');
  assert.ok(searchRegExp('\\\\<x').test('\\<x'));
  assert.ok(searchRegExp('\\\\cite\\c').test('\\CITE'));
  t('|rewrite \\cite{a}', ':s/\\\\cite/\\\\citep/<CR>', '|rewrite \\citep{a}');
  t('|write \\cite{x}', '/\\\\cite<CR>', 'write |\\cite{x}');
  assert.equal(expandReplacement('<&>\\1\\\\', ['ab', 'a']), '<ab>a\\');
  assert.equal(expandReplacement('\\U&\\E!', ['ab']), 'AB!');
});

test('vimKey: names of keys, and the shortcuts left to the page', () => {
  const k = (key, mods = {}) => vimKey({ key, ...mods });
  assert.equal(k('j'), 'j');
  assert.equal(k('J'), 'J');
  assert.equal(k('Escape'), '<Esc>');
  assert.equal(k('['), '[');
  assert.equal(k('[', { ctrlKey: true }), '<C-[>');
  assert.equal(k('r', { ctrlKey: true }), '<C-r>');
  assert.equal(k('d', { ctrlKey: true }), '<C-d>');
  assert.equal(k('s', { ctrlKey: true }), null); // Ctrl+S: the page's
  assert.equal(k('f', { ctrlKey: true }), null);
  assert.equal(k('c', { ctrlKey: true }), null); // Ctrl+C copies
  assert.equal(k('z', { ctrlKey: true }), null);
  assert.equal(k('p', { ctrlKey: true }), null);
  assert.equal(k('r', { metaKey: true }), null); // ⌘R: the browser's
  assert.equal(k('Shift'), null);
  assert.equal(k('F5'), null);
  assert.equal(k('ArrowDown'), '<Down>');
  assert.equal(k('й', { ctrlKey: true, code: 'KeyR' }), '<C-r>');
  assert.equal(k('@', { ctrlKey: true, altKey: true }), '@'); // AltGr
  assert.equal(k('ø', { altKey: true }), null); // Alt+O: a menu's
  // on a Mac, what Option types is a character: '{' is Option+8 on a German layout (#121)
  const mac = (key, mods = {}) => vimKey({ key, altKey: true, ...mods }, true);
  assert.equal(mac('{', { code: 'Digit8' }), '{');
  assert.equal(mac('[', { code: 'Digit5' }), '[');
  assert.equal(mac('|', { code: 'Digit7' }), '|');
  assert.equal(mac('@', { code: 'KeyL' }), '@');
  assert.equal(mac('Dead', { code: 'KeyN' }), null); // Option+N: a dead key (~)
  assert.equal(mac('Alt'), null);
  assert.equal(mac('ArrowLeft'), '<Left>');
  assert.equal(mac('r', { metaKey: true }), null);
});

test('edge cases: cw on blanks, a multi-line charwise put, gi, e at the end, yanks counted', () => {
  t('a|   b', 'cwX<Esc>', 'a|Xb');
  t('|ab\ncd', 'vjyGo<Esc>p', 'ab\ncd\n|ab\nc');
  t('ab|c', 'ix<Esc>0gix<Esc>', 'abx|xc');
  t('a|b', 'ee', 'a|b');
  const p = t('|a\nb\nc', 'y2j', '|a\nb\nc');
  assert.equal(p.msgs.at(-1), '3 lines yanked');
  t('|a b', 'wi<CR><Esc>', 'a \n|b');
});

test('an emoji is one character: never split by a motion, x, r, ~, s or visual mode (#117)', () => {
  t('|a😀b', 'l', 'a|😀b');
  t('|a😀b', 'll', 'a😀|b');
  t('a😀|b', 'h', 'a|😀b');
  t('|a😀b', 'llx', 'a|😀');
  t('|a😀b', 'lx', 'a|b');
  t('|😀b', 'x', '|b');
  t('a😀|b', 'X', 'a|b');
  t('|😀b', 'rx', '|xb');
  t('|😀😀b', '2rx', 'x|xb');
  t('|😀b', '~', '😀|b');
  t('|a😀b', 'vlr-', '|--b');
  t('|a😀b', 'vl', '[a😀]b');
  t('|a😀b', 'v$d', '|');
  t('a😀|', '0$', 'a|😀');
  t('a\n😀b', 'jx', 'a\n|b');
  const p = new Page('|😀b');
  assert.deepEqual(p.vim.selection().slice(0, 2), [0, 2]);
  p.keys('sz<Esc>');
  assert.equal(p.text, 'zb');
});
