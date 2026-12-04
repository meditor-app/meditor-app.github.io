// Large documents, for the speed of rendering and highlighting: a long README, a deck of 100
// frames, and a page that is mostly maths. Generated (deterministic), so the repository keeps
// no large fixture files. Used by tests/render.test.js and tests/smoke.mjs.

import { readFileSync } from 'node:fs';

const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

/** About `lines` lines of Markdown: meditor's README, again and again, each copy numbered. */
export function bigReadme(lines = 5000) {
  const one = README.split('\n');
  const out = [];
  for (let k = 1; out.length < lines; k++) {
    out.push(`# Copy ${k}`, '');
    for (const l of one) out.push(l);
  }
  return out.slice(0, lines).join('\n') + '\n';
}

/** A jimbeamer deck of `frames` frames: lists, columns, a block, maths, code, a table. */
export function bigDeck(frames = 100) {
  const out = ['---', 'title: A long talk', 'author: Someone', 'aspectratio: 169', 'theme: Madrid', '---', ''];
  for (let i = 1; i <= frames; i++) {
    out.push(`# Frame ${i}`, '',
      '@columns', '@column 0.5',
      `- point ${i}, with *emphasis* and \`code\``,
      `- the sum $\\sum_{k=1}^{${i}} k^2 = \\frac{n(n+1)(2n+1)}{6}$`,
      '  - nested, ==highlighted==',
      '@column 0.5',
      '@block{A theorem}',
      'For all $x \\in \\mathbb{R}$: $e^{ix} = \\cos x + i \\sin x$.',
      '@end',
      '@end', '',
      '| a | b | c |', '|---|---|---|', `| ${i} | ${i * 2} | ${i * 3} |`, '',
      '```python', 'def f(x):', `    return x ** ${i}`, '```', '');
  }
  return out.join('\n');
}

/** About `lines` lines of Markdown that are mostly maths, inline and displayed. */
export function bigMaths(lines = 2000) {
  const out = ['# Maths', ''];
  for (let i = 1; out.length < lines; i++) {
    out.push(`## Section ${i}`, '',
      `Let $f_${i}(x) = \\int_0^x \\frac{\\sin t}{t}\\,dt$ and $g(x) = \\sqrt[3]{x^2 + ${i}}$, so that $\\lim_{x\\to\\infty} f_${i}(x) = \\frac{\\pi}{2}$.`,
      '',
      '$$',
      `\\begin{aligned} \\sum_{n=0}^{\\infty} \\frac{x^n}{n!} &= e^x \\\\ \\prod_{k=1}^{${i}} \\left(1 + \\frac{1}{k}\\right) &= ${i + 1} \\end{aligned}`,
      '$$',
      '',
      'A matrix: $\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}^{-1} = \\frac{1}{ad - bc}\\begin{pmatrix} d & -b \\\\ -c & a \\end{pmatrix}$.',
      '');
  }
  return out.slice(0, lines).join('\n') + '\n';
}
