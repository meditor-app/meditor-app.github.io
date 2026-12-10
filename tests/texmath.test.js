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

// ---------------------------------------------------------------- macros (texmacros.js)

/** The macros `defs` defines. */
const macros = (defs) => {
  const m = new Map();
  if (defs) texToMathML(defs, { macros: m });
  return m;
};
/** A name for macro number k: letters only. */
const word = (k) => { let s = ''; do { s += String.fromCharCode(97 + (k % 26)); k = Math.floor(k / 26); } while (k); return s; };

test('macros: \\newcommand with arguments and a default for #1, nested, taking arguments from what follows', () => {
  const m = macros('\\newcommand{\\R}{\\mathbb{R}}\\newcommand{\\pair}[2]{(#1, #2)}\\newcommand{\\opt}[2][0]{#1_{#2}}'
    + '\\newcommand*\\norm[1]{\\lVert #1 \\rVert}\\newcommand{\\f}{\\frac}\\newcommand{\\g}{\\h}\\newcommand{\\h}[1]{[#1]}');
  assert.deepEqual([...m.keys()], ['R', 'pair', 'opt', 'norm', 'f', 'g', 'h']);
  assert.deepEqual(m.get('opt'), { nargs: 2, default: '0', body: '#1_{#2}' });
  const same = (a, b) => assert.equal(body(a, { macros: m }), body(b), a);
  same('x \\in \\R', 'x \\in \\mathbb{R}');
  same('\\R^n', '\\mathbb{R}^n');
  same('\\pair{a}{b}', '(a, b)');
  same('\\pair ab', '(a, b)');
  same('\\pair{\\pair12}{c}', '((1, 2), c)');
  same('\\opt{x}', '0_{x}');
  same('\\opt[k]{x}', 'k_{x}');
  same('\\norm{\\R}', '\\lVert \\mathbb{R} \\rVert');
  same('\\f12', '\\frac12'); // the expansion takes its arguments from the text after it
  same('\\g{x}', '[x]');
  same('\\text{in \\R}', '\\text{in \\mathbb{R}}');
  same('\\alpha\\R', '\\alpha\\mathbb{R}');
  // the annotation is the TeX as written
  assert.match(texToMathML('\\R', { macros: m }), /<annotation encoding="application\/x-tex">\\R<\/annotation>/);
  // macros given as a Map by the caller
  const given = new Map([['N', { nargs: 0, body: '\\mathbb{N}' }], ['abs', { nargs: 1, default: null, body: '|#1|' }]]);
  assert.equal(body('\\abs{\\N}', { macros: given }), body('|\\mathbb{N}|'));
});

test('macros: \\renewcommand wins over a known command; \\providecommand only defines; \\def, \\let, \\DeclareMathOperator', () => {
  const m = macros('\\renewcommand{\\vec}[1]{\\mathbf{#1}}\\providecommand{\\vec}{NO}\\providecommand{\\eps}{\\varepsilon}'
    + '\\def\\twice#1{#1#1}\\def\\sq#1#2{#1^{#2}}\\let\\phi\\varphi\\let\\alias=\\eps\\DeclareMathOperator{\\rank}{rank}\\DeclareMathOperator*{\\argmax}{arg\\,max}');
  const same = (a, b, o = {}) => assert.equal(body(a, { macros: m, ...o }), body(b, o), a);
  same('\\vec v', '\\mathbf{v}');
  same('\\eps', '\\varepsilon');
  same('\\twice{ab}', 'abab');
  same('\\sq x2', 'x^{2}');
  same('\\phi + \\alias', '\\varphi + \\varepsilon');
  // an operator as \sin is one: upright, a thin space before what follows; starred, limits under
  same('\\rank A', '\\operatorname{rank} A');
  assert.equal(body('\\rank A', { macros: m }), body('\\sin A').replace('sin', 'rank'));
  same('\\argmax_x f', '\\operatorname*{arg\\,max}_x f', { display: true });
  assert.match(body('\\argmax_x f', { macros: m, display: true }), /<munder>/);
  // what \let copies is the meaning then: a later \renewcommand of the original leaves it
  const n = macros('\\newcommand{\\a}{1}\\let\\b\\a\\renewcommand{\\a}{2}');
  assert.equal(body('\\a\\b', { macros: n }), body('21'));
});

test('macros: xparse\'s \\NewDocumentCommand and its kin (m o O s t d g), \\IfNoValueTF, \\IfValueTF, \\IfBooleanTF', () => {
  const m = macros('\\NewDocumentCommand{\\nrm}{s O{2} m}{\\IfBooleanTF{#1}{\\left\\lVert #3 \\right\\rVert}{\\lVert #3 \\rVert}_{#2}}'
    + '\\NewDocumentCommand\\ev{o m}{\\mathbb{E}\\IfValueT{#1}{_{#1}}[#2]}'
    + '\\NewDocumentCommand\\pr{t\' d() g}{P\\IfBooleanT{#1}{\'}\\IfNoValueF{#2}{(#2)}\\IfNoValueTF{#3}{}{\\{#3\\}}}'
    + '\\RenewDocumentCommand\\vec{m}{\\mathbf{#1}}\\ProvideDocumentCommand\\ev{}{NO}\\DeclareDocumentCommand\\one{}{1}');
  assert.deepEqual(m.get('ev').spec, [{ t: 'o' }, { t: 'm' }]);
  const same = (a, b) => assert.equal(body(a, { macros: m }), body(b), a);
  same('\\nrm{x}', '\\lVert x \\rVert_{2}');
  same('\\nrm*[1]{x}', '\\left\\lVert x \\right\\rVert_{1}');
  same('\\ev{X}', '\\mathbb{E}[X]');
  same('\\ev[\\mu]{X}', '\\mathbb{E}_{\\mu}[X]');
  same('\\pr', 'P');
  same('\\pr\'(a,b){c}', 'P\'(a,b)\\{c\\}');
  same('\\vec v + \\one', '\\mathbf{v} + 1');
  // a specification it does not read is an error, in its place
  assert.match(texToMathML('\\NewDocumentCommand\\e{e{^_}}{x}\\e', { macros: new Map() }), /tex-error|merror/);
});

test('macros: in reading order; one used before its definition is unknown, as LaTeX has it', () => {
  const m = new Map();
  assert.match(texToMathML('\\later', { macros: m }), /<mtext class="tex-unknown">\\later<\/mtext>/);
  texToMathML('\\newcommand{\\later}{L}', { macros: m });
  assert.equal(body('\\later', { macros: m }), '<mi>L</mi>');
  texToMathML('\\renewcommand{\\later}{M}', { macros: m });
  assert.equal(body('\\later', { macros: m }), '<mi>M</mi>');
  // in one formula too: the definition holds from where it is
  assert.equal(body('\\x \\newcommand{\\x}{y} \\x'), '<mtext class="tex-unknown">\\x</mtext><mi>y</mi>');
  // a definition in a formula goes into the map (MathJax), or stays in the formula (scoped: LaTeX)
  const k = new Map();
  texToMathML('\\newcommand{\\q}{Q}\\q', { macros: k, scoped: true });
  assert.equal(k.size, 0);
  texToMathML('\\newcommand{\\q}{Q}\\q', { macros: k });
  assert.ok(k.has('q'));
  // without a map, a formula's definitions are its own
  assert.equal(body('\\def\\z{Z}\\z'), '<mi>Z</mi>');
  // a definition makes nothing
  assert.equal(body('\\newcommand{\\w}{W}'), '');
  // strict: \newcommand of a macro defined is LaTeX's error, and the first stays
  const s = macros('\\newcommand{\\c}{1}');
  assert.match(body('\\newcommand{\\c}{2}\\c', { macros: s, strict: true }), /<mtext class="tex-error"[^>]*>\\newcommand\{\\c\}: \\c is already defined[^<]*<\/mtext><mn>1<\/mn>/);
  // and \DeclareMathOperator outside the preamble
  assert.match(body('\\DeclareMathOperator{\\op}{op}\\op', { preamble: false }), /tex-error[^>]*>\\DeclareMathOperator\{\\op\}: can be used only in the preamble<\/mtext><mtext class="tex-unknown">\\op/);
  // what cannot be read is said
  assert.match(body('\\newcommand{\\n}[x]{y}'), /tex-error[^>]*>\\newcommand\{\\n\}: \[x\] is not a number/);
  assert.match(body('\\def\\d(#1){#1}'), /tex-error[^>]*>\\def\\d: delimited parameters/);
  // ## in a body is a # of a definition inside it
  assert.equal(body('\\newcommand{\\mk}{\\newcommand{\\in}[1]{[##1]}}\\mk\\in{q}'), body('[q]'));
});

test('macros: one that never stops, or makes too much, is an error at once, in its place', () => {
  // exponential: each level doubles the last, 2^40 tokens
  const names = Array.from({ length: 41 }, (_, k) => `\\bb${'I'.repeat(k)}`);
  const doubling = `\\def${names[0]}{x}${names.slice(1).map((n, k) => `\\def${n}{${names[k]}${names[k]}}`).join('')}${names[40]}`;
  const bombs = ['\\def\\a{\\a}\\a', '\\def\\a{\\a\\a}\\a', '\\def\\a{x\\a}\\a', '\\newcommand{\\a}[1]{\\a{#1#1}}\\a{x}', doubling];
  for (const b of bombs) {
    const t = performance.now();
    const html = texToMathML(`${b} + 1`);
    assert.ok(performance.now() - t < 2000, b.slice(0, 30));
    assert.match(html, /<mtext class="tex-error"[^>]*>\\[a-zA-Z]+: (?:macros nested over 100 deep|expands to over 20000 tokens)<\/mtext>/, b.slice(0, 30));
    // and the rest of the formula is there
    assert.match(html, /<mn>1<\/mn>/, b.slice(0, 30));
    assert.ok(html.length < 100000, b.slice(0, 30));
  }
  // a macro that blew up does so again at once (and those using it)
  const m = macros('\\def\\a{\\a\\a}\\newcommand{\\b}{\\a}');
  const t = performance.now();
  for (let i = 0; i < 1000; i++) assert.match(texToMathML('\\a + \\b', { macros: m }), /tex-error[^]*tex-error/);
  assert.ok(performance.now() - t < 2000);
  // many uses of a big (but bounded) macro: the formula's output is bounded
  const big = macros(`\\newcommand{\\big}{${' y'.repeat(5000)}}`);
  assert.match(texToMathML('\\big'.repeat(200), { macros: big }), /tex-error[^>]*>macros: output over/);
});

test('macros: their text is escaped as typed text is', () => {
  const m = macros('\\newcommand{\\x}{<script>alert(1)</script>}\\newcommand{\\q}{\\text{"&amp;" <b>}}\\newcommand{\\e}[1]{#1}');
  for (const tex of ['\\x', '\\q', '\\e{<img src=x onerror=alert(1)>}', '\\e{"}', '\\newcommand{\\y}{\\text{</mtext><script>}}\\y']) {
    const html = texToMathML(tex, { macros: m });
    assert.doesNotMatch(html, /<(?!\/?(?:math|semantics|mrow|annotation|mi|mo|mn|mtext|mspace)\b)[a-z]/i, tex);
    assert.doesNotMatch(html.replace(/<annotation[^]*<\/annotation>/, ''), /"&|& |<script|<img|<b>/, tex);
  }
  // an error's message is text, in an attribute and out
  assert.match(texToMathML('\\newcommand{\\n}[<x" y>]{}'), /tex-error" title="\\newcommand\{\\n\}: \[&lt;x&quot; y&gt;\]/);
});

test('macros: linear time, uses and definitions by the thousand', () => {
  const m = macros('\\newcommand{\\R}{\\mathbb{R}}\\newcommand{\\pair}[2]{(#1, #2)}\\newcommand{\\opt}[2][0]{#1_{#2}}\\def\\a{\\a\\a}');
  const cases = {
    uses: (n) => '\\R + \\pair{x}{\\R} - \\opt{y} '.repeat(n),
    definitions: (n) => Array.from({ length: n }, (_, k) => `\\newcommand{\\m${word(k)}}{x}\\m${word(k)} `).join(''),
    nested: (n) => `${'\\pair{'.repeat(n)}x${'}{y}'.repeat(n)}`,
    bombs: (n) => '\\a + '.repeat(n),
    unclosed: (n) => '\\newcommand{\\z}{'.repeat(n),
    'unknown names': (n) => '\\foo \\bar '.repeat(n),
  };
  for (const [label, make] of Object.entries(cases)) {
    assertLinear(`macros: ${label}`, (n) => {
      const s = make(n);
      return () => texToMathML(s, { macros: new Map(m) });
    }, { n: 2000 });
  }
});

test('macros: one that failed with these arguments, or with the text after it, still works with others (#108)', () => {
  const m = macros('\\newcommand{\\wrap}[1]{(#1)}\\def\\loop{\\loop}\\def\\w{\\wrap}\\def\\x{y}\\def\\l{\\x\\l}\\newcommand{\\b}[1]{#1#1}');
  const ok = (tex, want) => assert.equal(body(tex, { macros: m }), body(want));
  assert.match(body('\\wrap{\\loop}', { macros: m }), /tex-error[^>]*>\\loop: macros nested/);
  ok('\\wrap{y}', '(y)');
  // a macro of no arguments that takes them from the text after it
  assert.match(body('\\w{\\loop}', { macros: m }), /tex-error/);
  ok('\\w{y}', '(y)');
  // the one nested too deep may be an innocent one
  assert.match(body('\\l', { macros: m }), /tex-error/);
  ok('\\x', 'y');
  // too much made from a big argument: a small one is fine
  assert.match(body(`\\b{${'x '.repeat(12000)}}`, { macros: m }), /tex-error[^>]*>\\b: expands to over/);
  ok('\\b{y}', 'yy');
});

test('\\\\ takes its [length] only right after it: a row may start with a bracket; \\\\* is \\\\ (#110)', () => {
  const rows = (tex) => [...display(tex).matchAll(/<mtr>([^]*?)<\/mtr>/g)].map((r) => r[1]);
  for (const env of ['aligned', 'gathered', 'matrix']) {
    const r = rows(`\\begin{${env}} a \\\\\n[x, y] \\\\[1pt] b \\\\*[2pt] c \\end{${env}}`);
    assert.equal(r.length, 4, env);
    assert.match(r[1], /stretchy="false">\[<\/mo><mi>x<\/mi>/, env);
    assert.doesNotMatch(r.slice(2).join(''), /1pt|2pt|<mn>|∗/, env);
  }
  const top = rows('a \\\\* b \\\\\n[c]');
  assert.equal(top.length, 3);
  assert.doesNotMatch(top[1], /∗/);
  assert.match(top[2], /\[<\/mo><mi>c<\/mi>/);
  // LaTeX's own array still looks past the space
  assert.doesNotMatch(body('\\begin{array}{c} a \\\\ [2pt] b \\end{array}', { display: true }), /2pt|<mn>2/);
});

test('\\char reads a whole number, as TeX does: decimal, "hex, \'octal, `character (#126)', () => {
  for (const t of ['\\char65', '\\char"41', "\\char'101", '\\char`A', '\\char 65', '\\char{65}', '\\char{"41}', '\\unicode{65}', '\\unicode{x41}']) {
    assert.equal(body(t), '<mi>A</mi>', t);
  }
  assert.equal(body('\\char65 1'), '<mi>A</mi><mn>1</mn>');
});

test('a length\'s long run of digits: linear time (#126)', () => {
  for (const [label, make] of [['\\hspace', (d) => `\\hspace{${d}}`], ['\\hspace with no unit', (d) => `\\hspace{${d}x}`], ['\\kern', (d) => `\\kern${d}x`]]) {
    assertLinear(label, (n) => {
      const s = make('1'.repeat(n));
      return () => texToMathML(s);
    }, { n: 20000 });
  }
});

test('\\xspace (a macro\'s, from the xspace package) is no command in maths: nothing there, a space in \\text before a word', () => {
  const m = macros('\\newcommand{\\zz}{Z3\\xspace}');
  for (const src of ['\\xspace x', '\\text{\\zz}', 'a\\text{\\zz} b']) {
    assert.doesNotMatch(texToMathML(src, { macros: m }).replace(/<annotation[^]*<\/annotation>/, ''), /xspace|tex-unknown/, src);
  }
  assert.match(texToMathML('\\text{\\zz is}', { macros: m }), /Z3[ \u00a0]is/);
  assert.match(texToMathML('\\text{\\zz, x}', { macros: m }), /Z3,[ \u00a0]x/);
});
