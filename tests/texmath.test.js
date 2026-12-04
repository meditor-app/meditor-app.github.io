import { test } from 'node:test';
import assert from 'node:assert/strict';
import { texToMathML, KNOWN } from '../src/texmath.js';
import { VECTORS } from './xss-vectors.js';
import { assertLinear } from './timing.js';

const inline = (tex) => texToMathML(tex);
const display = (tex) => texToMathML(tex, { display: true });
/** The formula's MathML: inside <math><semantics><mrow>, without the TeX's <annotation>. */
const body = (tex, opts) => texToMathML(tex, opts)
  .replace(/^<math[^>]*><semantics><mrow>|<\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math>$/g, '');
const SEM = (x, tex) => `<semantics><mrow>${x}</mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics>`;
const REL = (op) => `<mo lspace="0.2778em" rspace="0.2778em">${op}</mo>`;
const BIN = (op) => `<mo lspace="0.2222em" rspace="0.2222em">${op}</mo>`;

test('letters, numbers, operators, with TeX\'s spacing', () => {
  assert.equal(inline('x'), `<math>${SEM('<mi>x</mi>', 'x')}</math>`);
  assert.equal(display('x'), `<math display="block">${SEM('<mi>x</mi>', 'x')}</math>`);
  // a word is letters side by side, each italic, as in TeX
  assert.equal(body('ab'), '<mi>a</mi><mi>b</mi>');
  assert.equal(body('3.14 + 12'), `<mn>3.14</mn>${BIN('+')}<mn>12</mn>`);
  assert.equal(body('x+y=z'), `<mi>x</mi>${BIN('+')}<mi>y</mi>${REL('=')}<mi>z</mi>`);
  // a binary operator with nothing on its left is ordinary: no space
  assert.equal(body('-x'), '<mo lspace="0" rspace="0">−</mo><mi>x</mi>');
  assert.equal(body('a = -b'), `<mi>a</mi>${REL('=')}<mo lspace="0" rspace="0">−</mo><mi>b</mi>`);
  assert.equal(body('(-1)'), '<mo lspace="0" rspace="0" stretchy="false">(</mo><mo lspace="0" rspace="0">−</mo><mn>1</mn><mo lspace="0" rspace="0" stretchy="false">)</mo>');
  assert.equal(body('a*b'), `<mi>a</mi>${BIN('∗')}<mi>b</mi>`);
  // punctuation: a thin space after
  assert.equal(body('a, b'), '<mi>a</mi><mo lspace="0" rspace="0.1667em">,</mo><mi>b</mi>');
  // in a script, no spaces around relations and binary operators
  assert.equal(body('x_{i=1}'), '<msub><mi>x</mi><mrow><mi>i</mi><mo lspace="0" rspace="0">=</mo><mn>1</mn></mrow></msub>');
  // uppercase Greek upright, lowercase italic
  assert.equal(body('\\Gamma\\gamma'), '<mi mathvariant="normal">Γ</mi><mi>γ</mi>');
  // a function: upright, a thin space before what it applies to (not before a parenthesis)
  assert.equal(body('\\sin x'), '<mi>sin</mi><mspace width="0.1667em"/><mi>x</mi>');
  assert.equal(body('\\sin(x)'), '<mi>sin</mi><mo lspace="0" rspace="0" stretchy="false">(</mo><mi>x</mi><mo lspace="0" rspace="0" stretchy="false">)</mo>');
});

test('relations typed side by side (::=, :=, <=) are one operator; a colon is a relation, \\colon punctuation', () => {
  assert.equal(body('e ::= x \\mid y'), `<mi>e</mi>${REL('::=')}<mi>x</mi><mo lspace="0.2778em" rspace="0.2778em" stretchy="false">∣</mo><mi>y</mi>`);
  assert.equal(body('a := b'), `<mi>a</mi>${REL(':=')}<mi>b</mi>`);
  assert.equal(body('p <= q'), `<mi>p</mi>${REL('&lt;=')}<mi>q</mi>`);
  assert.equal(body('f: A'), `<mi>f</mi>${REL(':')}<mi>A</mi>`);
  assert.equal(body('f\\colon A'), '<mi>f</mi><mo lspace="0" rspace="0.1667em">:</mo><mi>A</mi>');
  assert.equal(body('a \\coloneqq b'), `<mi>a</mi>${REL('≔')}<mi>b</mi>`);
});

test('fractions, binomials, radicals', () => {
  assert.equal(body('\\frac{a}{b}'), '<mfrac><mi>a</mi><mi>b</mi></mfrac>');
  assert.equal(body('\\frac12'), '<mfrac><mn>1</mn><mn>2</mn></mfrac>');
  assert.equal(body('\\frac{a+b}{2}'), `<mfrac><mrow><mi>a</mi><mo lspace="0" rspace="0">+</mo><mi>b</mi></mrow><mn>2</mn></mfrac>`);
  // in display, the numerator is in text style: spaced
  assert.equal(body('\\frac{a+b}{2}', { display: true }), `<mfrac><mrow><mi>a</mi>${BIN('+')}<mi>b</mi></mrow><mn>2</mn></mfrac>`);
  assert.equal(body('\\dfrac{a}{b}'), '<mrow displaystyle="true" scriptlevel="0"><mfrac><mi>a</mi><mi>b</mi></mfrac></mrow>');
  assert.equal(body('\\tfrac{a}{b}', { display: true }), '<mrow displaystyle="false"><mfrac><mi>a</mi><mi>b</mi></mfrac></mrow>');
  assert.equal(body('{a \\over b}'), '<mfrac><mi>a</mi><mi>b</mi></mfrac>');
  assert.match(body('\\binom{n}{k}'), /^<mrow><mo [^>]*stretchy="true"[^>]*>\(<\/mo><mfrac linethickness="0"><mi>n<\/mi><mi>k<\/mi><\/mfrac><mo [^>]*>\)<\/mo><\/mrow>$/);
  assert.equal(body('\\sqrt{x}'), '<msqrt><mi>x</mi></msqrt>');
  assert.equal(body('\\sqrt[3]{x}'), '<mroot><mi>x</mi><mn>3</mn></mroot>');
});

test('scripts and primes', () => {
  assert.equal(body('x^2'), '<msup><mi>x</mi><mn>2</mn></msup>');
  assert.equal(body('x_1^2'), '<msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup>');
  assert.equal(body('x^{2}_{1}'), '<msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup>');
  assert.equal(body('x^\\alpha'), '<msup><mi>x</mi><mi>α</mi></msup>');
  assert.equal(body('e^{-x^2}'), '<msup><mi>e</mi><mrow><mo lspace="0" rspace="0">−</mo><msup><mi>x</mi><mn>2</mn></msup></mrow></msup>');
  // primes follow the base (the font's prime is already raised)
  assert.equal(body("f'"), '<mrow><mi>f</mi><mo lspace="0" rspace="0">′</mo></mrow>');
  assert.equal(body("f''^2"), '<msup><mrow><mi>f</mi><mo lspace="0" rspace="0">″</mo></mrow><mn>2</mn></msup>');
  // a script with nothing before it, and a double superscript, go on an empty base
  assert.equal(body('^2'), '<msup><mrow></mrow><mn>2</mn></msup>');
  assert.equal(body('x^a^b'), '<msup><mi>x</mi><mi>a</mi></msup><msup><mrow></mrow><mi>b</mi></msup>');
});

test('big operators: limits under and over in display, beside inline; integrals beside', () => {
  const sum = '<mo lspace="0" rspace="0" largeop="true" movablelimits="false" stretchy="false">∑</mo>';
  assert.equal(body('\\sum_{i=1}^n', { display: true }), `<munderover>${sum}<mrow><mi>i</mi><mo lspace="0" rspace="0">=</mo><mn>1</mn></mrow><mi>n</mi></munderover>`);
  assert.equal(body('\\sum_{i=1}^n'), `<msubsup>${sum}<mrow><mi>i</mi><mo lspace="0" rspace="0">=</mo><mn>1</mn></mrow><mi>n</mi></msubsup>`);
  assert.equal(body('\\sum\\limits_i'), `<munder>${sum}<mi>i</mi></munder>`);
  assert.equal(body('\\sum\\nolimits_i', { display: true }), `<msub>${sum}<mi>i</mi></msub>`);
  assert.match(body('\\int_0^1', { display: true }), /^<msubsup><mo [^>]*largeop="true"[^>]*>∫<\/mo><mn>0<\/mn><mn>1<\/mn><\/msubsup>$/);
  assert.match(body('\\int\\limits_0^1', { display: true }), /^<munderover>/);
  // an operator, then what it operates on: a thin space
  assert.equal(body('\\sum x', { display: true }), `${sum.replace('rspace="0"', 'rspace="0.1667em"')}<mi>x</mi>`);
  // lim and kin are words with limits; \operatorname* too
  assert.equal(body('\\lim_{n}', { display: true }), '<munder><mo lspace="0" rspace="0" movablelimits="false">lim</mo><mi>n</mi></munder>');
  assert.equal(body('\\lim_{n}'), '<msub><mo lspace="0" rspace="0" movablelimits="false">lim</mo><mi>n</mi></msub>');
  assert.equal(body('\\limsup'), '<mo lspace="0" rspace="0" movablelimits="false">lim\u2006sup</mo>');
  assert.equal(body('\\operatorname*{argmax}_x', { display: true }), '<munder><mo lspace="0" rspace="0" movablelimits="false">argmax</mo><mi>x</mi></munder>');
  assert.equal(body('\\operatorname{rk} A'), '<mi>rk</mi><mspace width="0.1667em"/><mi>A</mi>');
  // in a fraction's numerator, even in display, they are beside
  assert.match(body('\\frac{\\sum_i x}{2}', { display: true }), /<mfrac><mrow><msub><mo/);
});

test('the maths alphabets: Unicode\'s, as Chrome only knows mathvariant="normal"', () => {
  assert.equal(body('\\mathbb{R}'), '<mi>ℝ</mi>');
  assert.equal(body('\\mathbb{N}\\mathbb{1}'), '<mi>ℕ</mi><mn>𝟙</mn>');
  assert.equal(body('\\mathcal{L}\\mathcal{A}'), '<mi>ℒ</mi><mi>𝒜</mi>');
  assert.equal(body('\\mathfrak{g}'), '<mi>𝔤</mi>');
  assert.equal(body('\\mathbf{v}'), '<mi>𝐯</mi>');
  assert.equal(body('\\mathbf{x\\alpha\\Gamma 1}'), '<mrow><mi>𝐱</mi><mi>α</mi><mi>𝚪</mi><mn>𝟏</mn></mrow>');
  assert.equal(body('\\boldsymbol{\\alpha x}'), '<mrow><mi>𝜶</mi><mi>𝒙</mi></mrow>');
  assert.equal(body('\\mathit{diff}'), '<mi>𝑑𝑖𝑓𝑓</mi>');
  assert.equal(body('\\mathit{h}'), '<mi>ℎ</mi>');
  assert.equal(body('\\mathsf{A}\\mathtt{x}'), '<mi>𝖠</mi><mi>𝚡</mi>');
  // upright: one letter needs telling, a word is upright anyway
  assert.equal(body('\\mathrm{d}x'), '<mi mathvariant="normal">d</mi><mi>x</mi>');
  assert.equal(body('\\mathrm{max}'), '<mi>max</mi>');
  // the old switches, to the end of the group
  assert.equal(body('{\\rm d} x {\\bf v}'), '<mi mathvariant="normal">d</mi><mi>x</mi><mi>𝐯</mi>');
});

test('text, with maths of its own; spaces kept', () => {
  assert.equal(body('\\text{if } x'), '<mtext>if\u00A0</mtext><mi>x</mi>');
  assert.equal(body('\\text{for $x<1$ only}'), `<mrow><mtext>for\u00A0</mtext><mrow><mi>x</mi>${REL('&lt;')}<mn>1</mn></mrow><mtext>\u00A0only</mtext></mrow>`);
  assert.equal(body('\\textbf{a}'), '<mtext class="tex-bf">a</mtext>');
  assert.equal(body('\\text{a \\textit{b}}'), '<mrow><mtext>a\u00A0</mtext><mtext class="tex-it">b</mtext></mrow>');
});

test('accents, braces, boxes', () => {
  assert.equal(body('\\hat{x}'), '<mover accent="true"><mi>x</mi><mo lspace="0" rspace="0" stretchy="false" class="tex-accent">ˆ</mo></mover>');
  assert.match(body('\\vec v'), /<mo [^>]*class="tex-accent tex-vec">→<\/mo>/);
  assert.match(body('\\widehat{xy}'), /<mo [^>]*stretchy="true"[^>]*>\u0302<\/mo>/);
  assert.equal(body('\\overline{AB}'), '<mrow class="tex-overline"><mrow><mi>A</mi><mi>B</mi></mrow></mrow>');
  assert.equal(body('\\overbrace{a}^{n}'), '<mover><mover accent="true"><mi>a</mi><mo lspace="0" rspace="0" stretchy="true">⏞</mo></mover><mi>n</mi></mover>');
  assert.equal(body('\\underbrace{a}_{n}'), '<munder><munder accentunder="true"><mi>a</mi><mo lspace="0" rspace="0" stretchy="true">⏟</mo></munder><mi>n</mi></munder>');
  assert.equal(body('\\boxed{x}'), '<mrow class="tex-boxed"><mi>x</mi></mrow>');
  assert.match(body('x \\xrightarrow{f} y'), /<mover><mo [^>]*stretchy="true" class="tex-xarrow">→<\/mo><mrow class="tex-xlabel"><mi>f<\/mi><\/mrow><\/mover>/);
  assert.equal(body('\\overset{!}{=}'), '<mover><mo lspace="0" rspace="0">=</mo><mo lspace="0" rspace="0">!</mo></mover>');
});

test('fences: \\left \\middle \\right stretch, \\big… are sized', () => {
  assert.equal(body('\\left( x \\right)'),
    '<mrow><mo lspace="0" rspace="0" fence="true" stretchy="true" symmetric="true">(</mo><mi>x</mi><mo lspace="0" rspace="0" fence="true" stretchy="true" symmetric="true">)</mo></mrow>');
  assert.equal(body('\\left. x \\right|'), '<mrow><mi>x</mi><mo lspace="0" rspace="0" fence="true" stretchy="true" symmetric="true">|</mo></mrow>');
  assert.match(body('\\left\\{ x \\middle| y \\right\\}'), /<mo lspace="0" rspace="0" stretchy="true" symmetric="true">\|<\/mo>/);
  assert.match(body('\\left\\langle x \\right\\rangle'), /⟨.*⟩/);
  assert.equal(body('\\big('), '<mo lspace="0" rspace="0" stretchy="true" symmetric="true" minsize="1.2em" maxsize="1.2em">(</mo>');
  assert.match(body('\\Bigg]'), /minsize="2.47em"/);
  // unclosed: closed at the end
  assert.match(body('\\left( x'), /^<mrow><mo [^>]*>\(<\/mo><mi>x<\/mi><\/mrow>$/);
});

test('spacing commands, \\not, ignored commands', () => {
  assert.equal(body('a\\,b\\;c\\quad d\\qquad e\\!f~g'),
    '<mi>a</mi><mspace width="0.1667em"/><mi>b</mi><mspace width="0.2778em"/><mi>c</mi><mspace width="1em"/><mi>d</mi><mspace width="2em"/><mi>e</mi><mspace width="-0.1667em"/><mi>f</mi><mspace width="0.3333em"/><mi>g</mi>');
  assert.equal(body('a\\hspace{2em}b\\mkern3mu c'), '<mi>a</mi><mspace width="2em"/><mi>b</mi><mspace width="0.1667em"/><mi>c</mi>');
  assert.equal(body('a \\not= b'), `<mi>a</mi>${REL('≠')}<mi>b</mi>`);
  assert.equal(body('a \\not\\in B'), `<mi>a</mi>${REL('∉')}<mi>B</mi>`);
  assert.equal(body('a \\not\\prec b'), `<mi>a</mi>${REL('⊀')}<mi>b</mi>`);
  assert.equal(body('x \\label{eq:1} \\nonumber \\color{red} y'), '<mi>x</mi><mi>y</mi>');
  assert.equal(body('\\textcolor{red}{x}'), '<mi>x</mi>');
});

test('environments: matrices, cases, aligned, array, as tables', () => {
  const cell = (x, a = 'center') => `<mtd columnalign="${a}" class="tex-${a}">${x}</mtd>`;
  assert.equal(body('\\begin{matrix} a & b \\\\ c & d \\end{matrix}'),
    `<mtable class="tex-matrix"><mtr>${cell('<mi>a</mi>')}${cell('<mi>b</mi>')}</mtr><mtr>${cell('<mi>c</mi>')}${cell('<mi>d</mi>')}</mtr></mtable>`);
  const p = body('\\begin{pmatrix} 1 \\\\ 2 \\\\ \\end{pmatrix}');
  assert.match(p, /^<mrow><mo [^>]*stretchy="true"[^>]*>\(<\/mo><mtable class="tex-matrix">/);
  assert.equal(p.match(/<mtr>/g).length, 2, 'a trailing \\\\ makes no row');
  assert.match(body('\\begin{bmatrix}a\\end{bmatrix}'), /\[.*\]/);
  assert.match(body('\\begin{vmatrix}a\\end{vmatrix}'), /\|.*\|/);
  assert.match(body('\\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}'), /^<mrow><mo [^>]*>\{<\/mo><mtable class="tex-cases"><mtr><mtd columnalign="left"/);
  // aligned: right, left …, in display style; a relation after & is spaced as after {}
  const al = body('\\begin{aligned} a &= b \\\\ &\\le c \\end{aligned}');
  assert.equal(al, `<mtable class="tex-aligned" displaystyle="true"><mtr>${cell('<mi>a</mi>', 'right')}${cell(`${REL('=')}<mi>b</mi>`, 'left')}</mtr>`
    + `<mtr>${cell('', 'right')}${cell(`${REL('≤')}<mi>c</mi>`, 'left')}</mtr></mtable>`);
  assert.equal(body('\\begin{align*} a &= b \\end{align*}'), `<mtable class="tex-aligned" displaystyle="true"><mtr>${cell('<mi>a</mi>', 'right')}${cell(`${REL('=')}<mi>b</mi>`, 'left')}</mtr></mtable>`);
  assert.match(body('\\begin{array}{lr} a & b \\end{array}'), /<mtd columnalign="left"[^>]*><mi>a<\/mi><\/mtd><mtd columnalign="right"[^>]*><mi>b<\/mi><\/mtd>/);
  // an equation is its body; gathered lines are centred
  assert.equal(body('\\begin{equation} x \\label{a} \\end{equation}'), '<mrow displaystyle="true"><mi>x</mi></mrow>');
  assert.match(body('\\begin{gather} a \\\\ b \\end{gather}'), /^<mtable class="tex-gathered" displaystyle="true"><mtr><mtd columnalign="center"/);
  // lines outside an environment: gathered, or aligned at their &
  assert.match(body('a \\\\ b', { display: true }), /^<mtable class="tex-gathered" displaystyle="true">/);
  assert.match(body('a &= b \\\\ c &= d', { display: true }), /^<mtable class="tex-aligned" displaystyle="true">/);
  // \substack, under a sum
  assert.match(body('\\sum_{\\substack{i < n \\\\ j}} x', { display: true }), /<munder><mo[^>]*>∑<\/mo><mtable class="tex-small"><mtr><mtd[^>]*><mi>i<\/mi>/);
});

test('every symbol the old renderer knew is known', () => {
  for (const name of ['alpha', 'varepsilon', 'Omega', 'leq', 'neq', 'approx', 'equiv', 'subseteq', 'cup', 'bigcup', 'emptyset',
    'forall', 'exists', 'neg', 'land', 'lor', 'Rightarrow', 'mapsto', 'implies', 'iff', 'hookrightarrow', 'leadsto', 'times', 'cdot',
    'cdots', 'ldots', 'vdots', 'ddots', 'pm', 'circ', 'oplus', 'otimes', 'infty', 'partial', 'nabla', 'sum', 'prod', 'int', 'oint',
    'langle', 'rangle', 'lceil', 'rfloor', 'mid', 'parallel', 'perp', 'top', 'bot', 'vdash', 'models', 'ell', 'hbar', 'aleph', 'prime',
    'Box', 'Diamond', 'checkmark', 'colon', 'lbrace', 'vert', 'Vert', 'backslash', 'wr', 'quad', 'qquad', 'dagger', 'sharp', 'Re', 'Im',
    'wp', 'imath', 'lhd', 'unrhd', 'bowtie', 'smile', 'frown', 'nleq', 'nsubseteq', 'approxeq', 'asymp', 'upharpoonright', 'lbrack',
    'surd', 'mathellipsis', 'varpropto', 'boxtimes', 'boxplus', 'coloneqq', 'triangleq', 'sqsubseteq', 'nexists', 'blacksquare']) {
    assert.ok(KNOWN.has(name), name);
    assert.doesNotMatch(inline(`\\${name}`), /tex-unknown/, name);
  }
});

test('what is not known is shown, never thrown', () => {
  assert.equal(body('\\foo{bar}'), '<mtext class="tex-unknown">\\foo</mtext><mrow><mi>b</mi><mi>a</mi><mi>r</mi></mrow>');
  assert.match(body('\\begin{foo} x \\end{foo}'), /<mtext class="tex-unknown">\\begin\{foo\}<\/mtext>/);
  assert.equal(body('\\@'), '<mtext class="tex-unknown">\\@</mtext>');
  // broken input of every kind: some MathML, no exception
  for (const t of ['{', '}', '\\', '^', '_', '\\frac', '\\frac{', '\\sqrt[', '\\left', '\\right)', '\\begin', '\\begin{matrix}', '\\end{matrix}',
    '&&&', '\\\\\\\\', "''''''", '\\text{', '\\text{$', '\\text{$x', '\\not', '\\middle|', '\\operatorname', '\\big', '\\hspace{x}', '%', '\\unicode{xyz}',
    '\\char"110000', '\\char55296', 'a^b^c_d_e', '\\over\\over', '\\color', '\\mathbb', '\\overbrace', '\\xrightarrow[', '$', '\\substack{']) {
    assert.match(inline(t), /^<math>[\s\S]*<\/math>$/, t);
    assert.match(display(t), /^<math display="block">[\s\S]*<\/math>$/, t);
  }
});

test('escaped: no markup of the input\'s choosing, and only MathML of its own', () => {
  assert.equal(body('a < b'), `<mi>a</mi>${REL('&lt;')}<mi>b</mi>`);
  assert.equal(body('a > b \\& c'), `<mi>a</mi>${REL('&gt;')}<mi>b</mi><mi>&amp;</mi><mi>c</mi>`);
  assert.equal(body('"'), '<mi>&quot;</mi>');
  assert.equal(body('\\text{<b>"&amp;\'</b>}'), '<mtext>&lt;b&gt;&quot;&amp;amp;\'&lt;/b&gt;</mtext>');
  assert.equal(body('\\foo<script>'), `<mtext class="tex-unknown">\\foo</mtext>${REL('&lt;')}<mi>s</mi><mi>c</mi><mi>r</mi><mi>i</mi><mi>p</mi><mi>t</mi><mo lspace="0.2778em" rspace="0">&gt;</mo>`);
  assert.match(body('\\begin{<x>}y\\end{<x>}'), /\\begin\{&lt;x&gt;\}/);
  assert.match(body('\\unicode{60}'), /<mi>&lt;<\/mi>/);
  // the TeX that goes along, unseen, is escaped too
  assert.equal(inline('a<b & "c" </annotation><img src=x>'), `<math>${SEM(body('a<b & "c" </annotation><img src=x>'),
    'a&lt;b &amp; &quot;c&quot; &lt;/annotation&gt;&lt;img src=x&gt;')}</math>`);
  const TAGS = new Set('math mi mn mo mtext mspace mrow msub msup msubsup munder mover munderover mfrac msqrt mroot mtable mtr mtd mphantom mpadded semantics annotation'.split(' '));
  const ATTRS = new Set(('encoding display lspace rspace stretchy largeop movablelimits fence symmetric minsize maxsize mathvariant accent accentunder '
    + 'linethickness displaystyle scriptlevel columnalign class width height depth').split(' '));
  const tricky = [...VECTORS, '\\text{<math><maction actiontype="statusline" xlink:href="javascript:__xss()">x</maction></math>}',
    '\\begin{array}{l"onclick="x} a \\end{array}', '\\hspace{1em" onclick="x}', '\\operatorname{<img src=x onerror=__xss()>}',
    '\\left< x \\right>', '\\href{javascript:__xss()}{x}', '\\class{x" onclick="y}{z}', '\\unicode{0x3C}script\\unicode{0x3E}'];
  for (const v of tricky) {
    for (const opts of [{}, { display: true }]) {
      const out = texToMathML(v, opts);
      for (const m of out.matchAll(/<\/?([^\s/>]+)([^>]*)>/g)) {
        assert.ok(TAGS.has(m[1]), `<${m[1]}> from ${v}`);
        for (const [, a, val] of m[2].matchAll(/\s([^\s=]+)="([^"]*)"/g)) {
          assert.ok(ATTRS.has(a), `${a} from ${v}`);
          if (a === 'encoding') assert.equal(val, 'application/x-tex');
          else assert.match(val, /^[\w .-]*$/, `${a}="${val}" from ${v}`);
        }
      }
      // every tag closed, in order
      const stack = [];
      for (const m of out.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>/g)) {
        if (m[3]) continue;
        if (m[1]) assert.equal(stack.pop(), m[2], v);
        else stack.push(m[2]);
      }
      assert.deepEqual(stack, [], v);
    }
  }
});

test('nesting is capped: deep groups are shown as their source, without a stack overflow', () => {
  for (const n of [40, 5000]) {
    for (const t of ['{'.repeat(n) + 'x' + '}'.repeat(n), 'x^'.repeat(n) + 'y', '\\frac'.repeat(n) + 'ab', '\\sqrt'.repeat(n) + 'x',
      '\\left('.repeat(n) + 'x', '\\begin{matrix}'.repeat(n), '\\text{$'.repeat(n), '\\not'.repeat(n) + '=', '\\hat'.repeat(n) + 'x',
      '\\displaystyle'.repeat(n), '\\sqrt['.repeat(n), '\\substack{'.repeat(n)]) {
      const out = inline(t);
      assert.match(out, /^<math>[\s\S]*<\/math>$/);
      // a browser builds a few elements per level: well under its limits
      let depth = 0;
      let most = 0;
      for (const m of out.matchAll(/<(\/?)[a-z]+[^>]*?(\/?)>/g)) {
        if (m[2]) continue;
        depth += m[1] ? -1 : 1;
        most = Math.max(most, depth);
      }
      assert.ok(most < 200, `${t.slice(0, 20)}…: ${most} deep`);
    }
  }
});

test('linear time', () => {
  const pieces = ['x_{i}^{2} + \\frac{a}{b} ', '\\left( \\sum_{k=0}^n \\binom{n}{k} \\right) ', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} ',
    '\\text{if $x$} ', '{{{{', '}}}}', '\\left(', '\\right)', '\\frac', '\\sqrt[', '\\begin{aligned}', '& \\\\ ', "x'''", '\\foo ', '\\hspace{',
    '\\text{', '$', '\\not', '{\\over}', '\\big(', '%\n', '\\mathbb{R}'];
  pieces.forEach((p) => {
    assertLinear(`texToMathML ${JSON.stringify(p.slice(0, 16))}…`, (n) => {
      const s = p.repeat(n);
      return () => { texToMathML(s); texToMathML(s, { display: true }); };
    }, { n: 4000 });
  });
  // and not slow: a long formula against a scan of its text
  assertLinear('a long formula', (n) => {
    const s = pieces.slice(0, 4).join('').repeat(n);
    return [() => texToMathML(s, { display: true }), s];
  }, { n: 400, fast: 30 });
});
