import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  strWidth, splitCells, findTable, formatTable, formatRows, nextCell, tableEnter, addRow, removeRow, addColumn, removeColumn, inTable,
} from '../src/table.js';
import { renderMarkdown } from '../src/markdown.js';

// "‸" marks the caret; in results "‸" a caret, "[…]" a selection
const S = (s) => {
  const i = s.indexOf('‸');
  return { text: s.replace('‸', ''), start: i, end: i };
};
const show = (r) => (r.start === r.end
  ? r.text.slice(0, r.start) + '‸' + r.text.slice(r.start)
  : r.text.slice(0, r.start) + '[' + r.text.slice(r.start, r.end) + ']' + r.text.slice(r.end));

test('strWidth: wide characters and emoji count two columns, combining marks none', () => {
  assert.equal(strWidth('abc'), 3);
  assert.equal(strWidth('日本語'), 6);
  assert.equal(strWidth('한국어'), 6);
  assert.equal(strWidth('ｆｕｌｌ'), 8);
  assert.equal(strWidth('é'), 1);
  assert.equal(strWidth('🎉'), 2);
  assert.equal(strWidth('👩‍👩‍👧'), 2);
  assert.equal(strWidth('❤️'), 2);
  assert.equal(strWidth('a​b'), 2);
});

test('splitCells splits as the renderer does: escaped pipes stay, pipes in code spans split', () => {
  const t = (l) => splitCells(l).map((c) => c.text);
  assert.deepEqual(t('| a | b |'), ['a', 'b']);
  assert.deepEqual(t('a | b'), ['a', 'b']);
  assert.deepEqual(t('| a \\| b | c |'), ['a \\| b', 'c']);
  assert.deepEqual(t('| `x|y` |'), ['`x', 'y`']);
  assert.deepEqual(t('| a \\|'), ['a \\|']);
  assert.deepEqual(t('  | a |  '), ['a']);
  assert.deepEqual(t('|  |'), ['']);
});

test('findTable: the table around the caret, and the caret\'s cell', () => {
  const doc = 'text\n\n| h1 | h2 |\n|----|---:|\n| a  | b‸c |\n| d |\n\nafter | not a row\n';
  const t = findTable(S(doc).text, S(doc).start);
  assert.deepEqual({ rows: t.rows, align: t.align, line: t.line, col: t.col, off: t.off }, {
    rows: [['h1', 'h2'], ['a', 'bc'], ['d']], align: ['', 'right'], line: 2, col: 1, off: 1,
  });
  assert.equal(S(doc).text.slice(t.from, t.to), '| h1 | h2 |\n|----|---:|\n| a  | bc |\n| d |');
  // on the header, on the delimiter row
  assert.equal(findTable('| a | b |\n|---|---|\n', 3).line, 0);
  assert.equal(findTable('| a | b |\n|---|---|\n', 12).line, 1);
  // not tables: a paragraph with a pipe, a delimiter of another width, inside a code block,
  // the line after the table
  assert.equal(findTable('a | b\nc | d\n', 1), null);
  assert.equal(findTable('| a | b |\n|---|\n| 1 | 2 |\n', 2), null);
  assert.equal(findTable('```\n| a | b |\n|---|---|\n```\n', 6), null);
  assert.equal(findTable('| a |\n|---|\n\nx', 15), null);
  assert.equal(inTable(S('| a‸ |\n|---|')), true);
  assert.equal(inTable(S('no‸ table')), false);
});

test('formatTable pads columns, keeps alignment markers, and keeps the caret in its cell', () => {
  assert.equal(show(formatTable(S('| Name | Qty |\n|:-|-:|\n|apple‸|3|\n|kiwi fruit| 12 |\n'))),
    '| Name       | Qty |\n| :--------- | --: |\n| apple‸      |   3 |\n| kiwi fruit |  12 |\n');
  assert.equal(show(formatTable(S('a|b‸\n:-:|---\n1|2'))),
    '|  a  | b‸   |\n| :-: | --- |\n|  1  | 2   |');
  // wide characters, a cell with an escaped pipe, missing and extra cells
  assert.equal(show(formatTable(S('| 名前 | x |\n|---|---|\n| 日本語‸ |\n| a \\| b | c | extra |'))),
    '| 名前   | x   |\n| ------ | --- |\n| 日本語‸ |     |\n| a \\| b | c   | extra |');
  // the caret in the padding goes to the end of the cell's text
  assert.equal(show(formatTable(S('| a  ‸  | b |\n|---|---|'))), '| a‸   | b   |\n| --- | --- |');
  // indented (in a list item): the indentation stays
  assert.equal(show(formatTable(S('- item\n\n  | a | b‸ |\n  |-|-|\n  | 1 | 2 |'))),
    '- item\n\n  | a   | b‸   |\n  | --- | --- |\n  | 1   | 2   |');
  assert.equal(formatTable(S('no ‸table')), null);
});

test('formatting never changes the rendered table', () => {
  const tables = [
    '| Name | Qty |\n|:-|-:|\n|apple|3|\n|kiwi fruit| 12 |',
    'a|b\n:-:|---\n1|2\n3',
    '| 名前 | x |\n|---|---|\n| 日本語 |\n| a \\| b | c | extra |',
    '| `code` | **bold** | [link](https://x.y) |\n|---|:--:|---|\n| `a\\|b` | x | ![i](i.png) |',
    '|a|\n|-|\n|b|',
    '| emoji 🎉 | x |\n|---|---|\n|  | é |',
  ];
  for (const t of tables) {
    const r = formatTable({ text: t, start: 1, end: 1 });
    assert.ok(r, t);
    assert.equal(renderMarkdown(r.text), renderMarkdown(t), t);
    // and formatting twice changes nothing more
    assert.equal(formatTable({ text: r.text, start: 1, end: 1 }).text, r.text);
  }
});

test('nextCell: Tab to the next cell (selecting it), Shift+Tab back; Tab in the last cell adds a row', () => {
  const t = '| a | b |\n|---|---|\n| 1‸ | 2 |';
  assert.equal(show(nextCell(S(t))), '| a   | b   |\n| --- | --- |\n| 1   | [2]   |');
  assert.equal(show(nextCell(S(t), true)), '| a   | [b]   |\n| --- | --- |\n| 1   | 2   |');
  assert.equal(show(nextCell(S('| a | b‸ |\n|---|---|\n| 1 | 2 |'))), '| a   | b   |\n| --- | --- |\n| [1]   | 2   |');
  assert.equal(show(nextCell(S('| a | b |\n|---|---|\n| 1 | 2‸ |\n\nnext'))), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n| ‸    |     |\n\nnext');
  // on the delimiter row: forward to the first row, back to the header
  assert.equal(show(nextCell(S('| a | b |\n|-‸--|---|\n| 1 | 2 |'))), '| a   | b   |\n| --- | --- |\n| [1]   | 2   |');
  assert.equal(show(nextCell(S('| a | b |\n|-‸--|---|\n| 1 | 2 |'), true)), '| a   | [b]   |\n| --- | --- |\n| 1   | 2   |');
  // Shift+Tab in the first cell stays there
  assert.equal(show(nextCell(S('| ‸a | b |\n|---|---|'), true)), '| [a]   | b   |\n| --- | --- |');
  assert.equal(nextCell(S('not a ‸table')), null);
});

test('tableEnter: a new row at the end of the last one; on an empty last row, out of the table', () => {
  assert.equal(show(tableEnter(S('| a | b |\n|---|---|\n| 1 | 2 |‸\n\ntext'))), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n| ‸    |     |\n\ntext');
  assert.equal(show(tableEnter(S('| a | b |\n|---|---|‸'))), '| a   | b   |\n| --- | --- |\n| ‸    |     |');
  assert.equal(show(tableEnter(S('| a | b |\n|---|---|\n| 1 | 2 |\n|   |   |‸'))), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n‸');
  assert.equal(show(tableEnter(S('| a | b |\n|---|---|\n| 1 | 2 |\n| | |‸\nx'))), '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n‸\nx');
  assert.equal(show(tableEnter(S('| a |\n|---|\n| 1 |\n| ‸  |'))), '| a   |\n| --- |\n| 1   |\n‸');
  // elsewhere: what Enter always does
  assert.equal(tableEnter(S('| a | b |\n|---|---|\n| 1 ‸| 2 |')), null);
  assert.equal(tableEnter(S('| a | b |‸\n|---|---|\n| 1 | 2 |')), null);
  assert.equal(tableEnter({ text: '| a |\n|---|', start: 0, end: 3 }), null);
});

test('add and remove rows and columns', () => {
  const t = '| a | b |\n|---|--:|\n| 1‸ | 2 |\n| 3 | 4 |';
  assert.equal(show(addRow(S(t))), '| a   |   b |\n| --- | --: |\n| 1   |   2 |\n| ‸    |     |\n| 3   |   4 |');
  assert.equal(show(addRow(S('| a‸ |\n|---|\n| 1 |'))), '| a   |\n| --- |\n| ‸    |\n| 1   |');
  assert.equal(show(removeRow(S(t))), '| a   |   b |\n| --- | --: |\n| ‸3   |   4 |');
  assert.equal(show(removeRow(S('| a |\n|---|\n| 1‸ |'))), '| ‸a   |\n| --- |');
  assert.equal(removeRow(S('| a‸ |\n|---|\n| 1 |')), null);
  assert.equal(show(addColumn(S(t))), '| a   |     |   b |\n| --- | --- | --: |\n| 1   | ‸    |   2 |\n| 3   |     |   4 |');
  assert.equal(show(removeColumn(S(t))), '|   b |\n| --: |\n|   ‸2 |\n|   4 |');
  assert.equal(removeColumn(S('| a‸ |\n|---|')), null);
  for (const f of [addRow, removeRow, addColumn, removeColumn]) assert.equal(f(S('no ‸table')), null);
});

test('formatRows (for pasted tables)', () => {
  assert.equal(formatRows([['A', 'Long header'], ['1']], ['right', '']), '|   A | Long header |\n| --: | ----------- |\n|   1 |             |');
});
