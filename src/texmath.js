// Maths: TeX in, MathML out, for the browser to lay out (Chrome, Firefox and Safari draw
// MathML themselves: stacked fractions, radicals, scripts, limits, stretchy fences, tables).
//
// Pure (no DOM), so it runs headless under `node --test`. Used by markdown.js (GitHub's
// `$…$`, `$$…$$` and ```` ```math ````) and jimbeamer.js (LaTeX's maths).
//
// It reads the maths subset documents use: letters, numbers, operators, the symbols and
// functions of LaTeX and amsmath, the maths alphabets (\mathbb, \mathcal, \mathbf …, as
// Unicode's Mathematical Alphanumeric Symbols: Chrome only knows mathvariant="normal"),
// \text with maths of its own, scripts and primes, limits on big operators in display style,
// fractions, binomials, radicals, accents, braces, \left \middle \right and the \big sizes,
// spacing, \not, and the environments (matrix and its kin, cases, aligned, gathered, array
// …) as tables. Spacing is TeX's own: each atom is classed (ordinary, operator, binary,
// relation, opening, closing, punctuation, inner), binary operators that have nothing to
// operate on become ordinary, and the spaces between atoms come from TeX's table, set on the
// <mo>s (lspace, rspace) or as <mspace>, never left to the browser's operator dictionary
// (which differs from TeX's, and between browsers). Relations typed side by side (`::=`,
// `:=`, `<=`) are one operator, as TeX sets them.
//
// Everything it does not know is shown, never dropped and never thrown: an unknown command
// as its name, muted. All text is escaped and every tag and attribute is its own, so no
// input makes markup of its choosing. Each character is read once (linear time) and nesting
// is capped (MAX_DEPTH): deeper groups are shown as their source.
//
// A document's own macros (\newcommand, \def, \DeclareMathOperator …) are expanded first, by
// texmacros.js, within its bounds (a macro that never stops is an error, in red); a formula
// that uses none is read as it is.

import { expandMacros, hasMacros, ERR_OPEN, ERR_CLOSE } from './texmacros.js';

const MAX_DEPTH = 30;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

// ---------------------------------------------------------------- symbols

// The class of a symbol, by its first letter: g a lowercase Greek letter (italic), G an
// uppercase one (upright), m another italic letter, o an ordinary symbol, d an ordinary one
// set as an operator (|, /), b binary, r relation, p opening, c closing, u punctuation,
// i inner (dots), l a big operator with limits, L an integral (limits beside it).
const SYMBOLS = {};
const add = (cls, list) => {
  for (const p of list.trim().split(/\s+/)) SYMBOLS[p.slice(0, p.indexOf(':'))] = cls + p.slice(p.indexOf(':') + 1);
};
add('g', `alpha:α beta:β gamma:γ delta:δ epsilon:ϵ varepsilon:ε zeta:ζ eta:η theta:θ vartheta:ϑ iota:ι kappa:κ
  varkappa:ϰ lambda:λ mu:μ nu:ν xi:ξ omicron:ο pi:π varpi:ϖ rho:ρ varrho:ϱ sigma:σ varsigma:ς tau:τ upsilon:υ
  phi:ϕ varphi:φ chi:χ psi:ψ omega:ω digamma:ϝ`);
add('G', `Gamma:Γ Delta:Δ Theta:Θ Lambda:Λ Xi:Ξ Pi:Π Sigma:Σ Upsilon:Υ Phi:Φ Psi:Ψ Omega:Ω`);
add('m', `partial:∂ ell:ℓ hbar:ℏ hslash:ℏ imath:ı jmath:ȷ`);
add('o', `infty:∞ nabla:∇ forall:∀ exists:∃ nexists:∄ neg:¬ lnot:¬ emptyset:∅ varnothing:∅ aleph:ℵ beth:ℶ gimel:ℷ
  prime:′ backprime:‵ angle:∠ measuredangle:∡ sphericalangle:∢ triangle:△ vartriangle:△ triangledown:▽ Box:□
  Diamond:◇ square:□ blacksquare:■ checkmark:✓ top:⊤ bot:⊥ Re:ℜ Im:ℑ wp:℘ sharp:♯ flat:♭ natural:♮ surd:√
  clubsuit:♣ diamondsuit:♢ heartsuit:♡ spadesuit:♠ degree:° mho:℧ complement:∁ Bbbk:𝕜 eth:ð
  blacktriangle:▲ blacktriangledown:▼ lozenge:◊ blacklozenge:⧫ bigstar:★ diagup:╱ diagdown:╲ maltese:✠
  infin:∞ S:§ P:¶ pounds:£ yen:¥ copyright:© circledR:® dag:† ddag:‡ AA:Å O:Ø o:ø ss:ß`);
add('d', `vert:| Vert:‖ backslash:\\ vdots:⋮ lbrack:[ rbrack:]`);
add('p', `langle:⟨ lceil:⌈ lfloor:⌊ lbrace:{ lvert:| lVert:‖ lgroup:⟮ lmoustache:⎰ ulcorner:⌜ llcorner:⌞ llbracket:⟦`);
add('c', `rangle:⟩ rceil:⌉ rfloor:⌋ rbrace:} rvert:| rVert:‖ rgroup:⟯ rmoustache:⎱ urcorner:⌝ lrcorner:⌟ rrbracket:⟧`);
add('u', `colon:: ldotp:. cdotp:·`);
add('i', `ldots:… cdots:⋯ dots:… ddots:⋱ dotsb:⋯ dotsc:… dotsm:⋯ dotsi:⋯ dotso:… mathellipsis:…`);
add('b', `pm:± mp:∓ times:× div:÷ cdot:⋅ ast:∗ star:⋆ circ:∘ bullet:∙ oplus:⊕ ominus:⊖ otimes:⊗ oslash:⊘ odot:⊙
  uplus:⊎ cup:∪ cap:∩ sqcup:⊔ sqcap:⊓ setminus:∖ smallsetminus:∖ wedge:∧ land:∧ vee:∨ lor:∨ dagger:† ddagger:‡
  amalg:⨿ wr:≀ diamond:⋄ bigtriangleup:△ bigtriangledown:▽ triangleleft:◃ triangleright:▹ lhd:⊲ rhd:⊳ unlhd:⊴
  unrhd:⊵ boxtimes:⊠ boxplus:⊞ boxminus:⊟ boxdot:⊡ ltimes:⋉ rtimes:⋊ leftthreetimes:⋋ rightthreetimes:⋌ bigcirc:◯
  dotplus:∔ divideontimes:⋇ centerdot:⋅ intercal:⊺ curlyvee:⋎ curlywedge:⋏ barwedge:⌅ veebar:⊻ doublebarwedge:⩞
  Cup:⋓ Cap:⋒ circledast:⊛ circledcirc:⊚ circleddash:⊝`);
add('r', `le:≤ leq:≤ ge:≥ geq:≥ leqslant:⩽ geqslant:⩾ leqq:≦ geqq:≧ lesssim:≲ gtrsim:≳ lessgtr:≶ gtrless:≷ lneq:⪇
  gneq:⪈ lneqq:≨ gneqq:≩ neq:≠ ne:≠ approx:≈ approxeq:≊ equiv:≡ sim:∼ simeq:≃ cong:≅ propto:∝ varpropto:∝ ll:≪
  gg:≫ lll:⋘ ggg:⋙ prec:≺ succ:≻ preceq:⪯ succeq:⪰ preccurlyeq:≼ succcurlyeq:≽ precsim:≾ succsim:≿ doteq:≐
  doteqdot:≑ Doteq:≑ coloneqq:≔ eqqcolon:≕ coloneq:≔ triangleq:≜ in:∈ notin:∉ ni:∋ owns:∋ subset:⊂ subseteq:⊆
  supset:⊃ supseteq:⊇ subsetneq:⊊ supsetneq:⊋ nsubseteq:⊈ nsupseteq:⊉ sqsubseteq:⊑ sqsupseteq:⊒ sqsubset:⊏
  sqsupset:⊐ Subset:⋐ Supset:⋑ mid:∣ nmid:∤ parallel:∥ nparallel:∦ perp:⊥ vdash:⊢ dashv:⊣ models:⊨ Vdash:⊩
  vDash:⊨ VDash:⊫ nvdash:⊬ nvDash:⊭ Vvdash:⊪ nleq:≰ ngeq:≱ nless:≮ ngtr:≯ nsim:≁ ncong:≇ asymp:≍ bowtie:⋈
  Join:⋈ smile:⌣ frown:⌢ between:≬ therefore:∴ because:∵ pitchfork:⋔ risingdotseq:≓ fallingdotseq:≒ circeq:≗
  eqcirc:≖ bumpeq:≏ Bumpeq:≎ thicksim:∼ thickapprox:≈ backsim:∽ backsimeq:⋍ trianglelefteq:⊴ trianglerighteq:⊵
  vartriangleleft:⊲ vartriangleright:⊳ lessdot:⋖ gtrdot:⋗ propto:∝ eqsim:≂ shortmid:∣ shortparallel:∥
  rightarrow:→ to:→ leftarrow:← gets:← leftrightarrow:↔ Rightarrow:⇒ Leftarrow:⇐ Leftrightarrow:⇔ mapsto:↦
  longmapsto:⟼ implies:⟹ impliedby:⟸ iff:⟺ longrightarrow:⟶ longleftarrow:⟵ longleftrightarrow:⟷
  Longrightarrow:⟹ Longleftarrow:⟸ Longleftrightarrow:⟺ hookrightarrow:↪ hookleftarrow:↩ rightharpoonup:⇀
  rightharpoondown:⇁ leftharpoonup:↼ leftharpoondown:↽ rightleftharpoons:⇌ leftrightharpoons:⇋ leadsto:⇝
  rightsquigarrow:⇝ leftrightsquigarrow:↭ uparrow:↑ downarrow:↓ updownarrow:↕ Uparrow:⇑ Downarrow:⇓
  Updownarrow:⇕ nearrow:↗ searrow:↘ nwarrow:↖ swarrow:↙ upharpoonright:↾ downharpoonright:⇂ upharpoonleft:↿
  downharpoonleft:⇃ restriction:↾ twoheadrightarrow:↠ twoheadleftarrow:↞ rightarrowtail:↣ leftarrowtail:↢
  Rrightarrow:⇛ Lleftarrow:⇚ curvearrowright:↷ curvearrowleft:↶ circlearrowright:↻ circlearrowleft:↺
  looparrowright:↬ looparrowleft:↫ rightrightarrows:⇉ leftleftarrows:⇇ rightleftarrows:⇄ leftrightarrows:⇆
  nrightarrow:↛ nleftarrow:↚ nRightarrow:⇏ nLeftarrow:⇍ nleftrightarrow:↮ nLeftrightarrow:⇎ multimap:⊸
  dashrightarrow:⇢ dashleftarrow:⇠ upuparrows:⇈ downdownarrows:⇊ Lsh:↰ Rsh:↱`);
add('l', `sum:∑ prod:∏ coprod:∐ bigcup:⋃ bigcap:⋂ bigwedge:⋀ bigvee:⋁ bigoplus:⨁ bigotimes:⨂ bigodot:⨀
  biguplus:⨄ bigsqcup:⨆`);
add('L', `int:∫ iint:∬ iiint:∭ iiiint:⨌ oint:∮ oiint:∯ oiiint:∰ smallint:∫`);

/** A maths symbol's character by its command's name (\alpha → α), its class first (see above); undefined if none. */
export const mathSymbol = (name) => (Object.hasOwn(SYMBOLS, name) ? SYMBOLS[name] : undefined);

// typed as characters: their class (the symbols above, by their character, and ASCII)
const CHAR_CLASS = { '+': 'b', '−': 'b', '=': 'r', '<': 'r', '>': 'r', ':': 'r', ',': 'u', ';': 'u', '.': 'd',
  '!': 'c', '?': 'c', '(': 'p', '[': 'p', ')': 'c', ']': 'c', '|': 'd', '/': 'd', '@': 'o', '"': 'o', '#': 'o' };
for (const v of Object.values(SYMBOLS)) {
  const ch = v.slice(1);
  if (!(ch in CHAR_CLASS) && v[0] !== 'g' && v[0] !== 'G') CHAR_CLASS[ch] = v[0];
}

// \not before these is one character
const NEGATED = { '=': '≠', '<': '≮', '>': '≯', '∈': '∉', '∋': '∌', '⊂': '⊄', '⊃': '⊅', '⊆': '⊈', '⊇': '⊉', '≡': '≢',
  '≤': '≰', '≥': '≱', '∼': '≁', '≃': '≄', '≈': '≉', '≅': '≇', '∣': '∤', '∥': '∦', '∃': '∄', '⊢': '⊬', '⊨': '⊭',
  '≺': '⊀', '≻': '⊁', '→': '↛', '←': '↚', '⇒': '⇏', '⇐': '⇍', '⇔': '⇎', '↔': '↮', '⊑': '⋢', '⊒': '⋣', '≍': '≭' };

// functions: upright, with a thin space after; those with limits put them under, in display
const FUNCTIONS = new Set(('arccos arcsin arctan arccot arcsec arccsc arg cos cosh cot coth csc csch deg dim exp hom '
  + 'ker lg ln log sec sech sin sinh tan tanh sgn tr Tr rank span arsinh arcosh artanh id im Hom End Aut').split(' '));
const LIMIT_FUNCTIONS = { lim: 'lim', liminf: 'lim inf', limsup: 'lim sup', max: 'max', min: 'min', sup: 'sup',
  inf: 'inf', det: 'det', gcd: 'gcd', lcm: 'lcm', Pr: 'Pr', injlim: 'inj lim', projlim: 'proj lim',
  argmax: 'arg max', argmin: 'arg min' };

// accents over (and under) a group: [character, stretches]. The spacing accents (ˆ, not ^ or
// the combining U+0302, which browsers misplace), but a wide hat is the combining one, which
// is the one that stretches; \vec's arrow is made small (CSS: tex-vec)
const ACCENTS = { hat: ['ˆ', false], widehat: ['\u0302', true], check: ['ˇ', false], widecheck: ['ˇ', false],
  tilde: ['˜', false], widetilde: ['˜', false], acute: ['´', false], grave: ['`', false], dot: ['˙', false],
  ddot: ['¨', false], dddot: ['⋯', false], breve: ['˘', false], bar: ['¯', false],
  vec: ['→', false], mathring: ['˚', false], overrightarrow: ['→', true], overleftarrow: ['←', true],
  overleftrightarrow: ['↔', true], Overrightarrow: ['⇒', true], overbrace: ['⏞', true], overparen: ['⏜', true],
  overgroup: ['⏠', true] };
const UNDER_ACCENTS = { underbrace: ['⏟', true], underparen: ['⏝', true], undergroup: ['⏡', true],
  underrightarrow: ['→', true], underleftarrow: ['←', true], underleftrightarrow: ['↔', true], utilde: ['~', true] };
const XARROWS = { xrightarrow: '→', xleftarrow: '←', xRightarrow: '⇒', xLeftarrow: '⇐', xleftrightarrow: '↔',
  xLeftrightarrow: '⇔', xmapsto: '↦', xhookrightarrow: '↪', xhookleftarrow: '↩', xrightharpoonup: '⇀',
  xrightharpoondown: '⇁', xleftharpoonup: '↼', xleftharpoondown: '↽', xrightleftharpoons: '⇌', xtwoheadrightarrow: '↠',
  xlongequal: '=' };

// delimiters after \left, \right, \middle, \big…
const DELIMS = { '(': '(', ')': ')', '[': '[', ']': ']', '<': '⟨', '>': '⟩', '/': '/', '|': '|', '.': '',
  '\\{': '{', '\\}': '}', '\\|': '‖', '\\lbrace': '{', '\\rbrace': '}', '\\langle': '⟨', '\\rangle': '⟩',
  '\\lvert': '|', '\\rvert': '|', '\\vert': '|', '\\Vert': '‖', '\\lVert': '‖', '\\rVert': '‖', '\\mid': '∣',
  '\\lfloor': '⌊', '\\rfloor': '⌋', '\\lceil': '⌈', '\\rceil': '⌉', '\\lbrack': '[', '\\rbrack': ']',
  '\\backslash': '\\', '\\uparrow': '↑', '\\downarrow': '↓', '\\updownarrow': '↕', '\\Uparrow': '⇑',
  '\\Downarrow': '⇓', '\\Updownarrow': '⇕', '\\lgroup': '⟮', '\\rgroup': '⟯', '\\lmoustache': '⎰',
  '\\rmoustache': '⎱', '\\llbracket': '⟦', '\\rrbracket': '⟧', '\\ulcorner': '⌜', '\\urcorner': '⌝',
  '\\llcorner': '⌞', '\\lrcorner': '⌟' };
const BIG = { big: 1.2, Big: 1.623, bigg: 2.047, Bigg: 2.47 };

// spaces, in em (a mu is 1/18 em)
const SPACES = { ',': 3 / 18, ':': 4 / 18, '>': 4 / 18, ';': 5 / 18, '!': -3 / 18, ' ': 1 / 3, thinspace: 3 / 18,
  medspace: 4 / 18, thickspace: 5 / 18, negthinspace: -3 / 18, negmedspace: -4 / 18, negthickspace: -5 / 18,
  enspace: 0.5, enskip: 0.5, quad: 1, qquad: 2, nobreakspace: 1 / 3, space: 1 / 3 };

// what is read and dropped (\color's argument too, below)
const IGNORED = new Set(['nonumber', 'notag', 'displaybreak', 'allowbreak', 'nobreak', 'relax', 'mathstrut', 'strut',
  'protect', 'nolinebreak', 'linebreak', 'hline', 'hdashline', 'centering', 'raggedright', 'noindent', 'par',
  // the xspace package's: in maths, spaces are the maths' own
  'xspace']);

// the maths alphabets: for each kind of character, the Unicode alphabet it takes
const FONTS = {
  mathbf: { latin: 'bold', digit: 'bold', Greek: 'bold' },
  bf: { latin: 'bold', digit: 'bold', Greek: 'bold' },
  boldsymbol: { latin: 'bold-italic', digit: 'bold', Greek: 'bold', greek: 'bold-italic' },
  bm: { latin: 'bold-italic', digit: 'bold', Greek: 'bold', greek: 'bold-italic' },
  mathbfit: { latin: 'bold-italic', digit: 'bold', Greek: 'bold-italic', greek: 'bold-italic' },
  mathit: { latin: 'italic', Greek: 'italic' },
  it: { latin: 'italic', Greek: 'italic' },
  mathrm: { latin: 'normal', Greek: 'normal' },
  rm: { latin: 'normal', Greek: 'normal' },
  mathup: { latin: 'normal', Greek: 'normal', greek: 'normal' },
  mathnormal: null,
  mathcal: { latin: 'script' },
  cal: { latin: 'script' },
  mathscr: { latin: 'script' },
  mathbfcal: { latin: 'bold-script' },
  mathfrak: { latin: 'fraktur' },
  frak: { latin: 'fraktur' },
  mathbffrak: { latin: 'bold-fraktur' },
  mathbb: { latin: 'double-struck', digit: 'double-struck' },
  Bbb: { latin: 'double-struck', digit: 'double-struck' },
  mathsf: { latin: 'sans-serif', digit: 'sans-serif' },
  sf: { latin: 'sans-serif', digit: 'sans-serif' },
  mathbfsf: { latin: 'bold-sans-serif', digit: 'bold-sans-serif', Greek: 'bold-sans-serif' },
  mathsfit: { latin: 'sans-serif-italic' },
  mathtt: { latin: 'monospace', digit: 'monospace' },
  tt: { latin: 'monospace', digit: 'monospace' },
};
const LATIN = { bold: 0x1D400, italic: 0x1D434, 'bold-italic': 0x1D468, script: 0x1D49C, 'bold-script': 0x1D4D0,
  fraktur: 0x1D504, 'double-struck': 0x1D538, 'bold-fraktur': 0x1D56C, 'sans-serif': 0x1D5A0,
  'bold-sans-serif': 0x1D5D4, 'sans-serif-italic': 0x1D608, 'sans-serif-bold-italic': 0x1D63C, monospace: 0x1D670 };
const HOLES = { italic: { h: 'ℎ' }, script: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
  fraktur: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' }, 'double-struck': { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' } };
const DIGIT = { bold: 0x1D7CE, 'double-struck': 0x1D7D8, 'sans-serif': 0x1D7E2, 'bold-sans-serif': 0x1D7EC, monospace: 0x1D7F6 };
const GREEK = { bold: 0x1D6A8, italic: 0x1D6E2, 'bold-italic': 0x1D71C, 'bold-sans-serif': 0x1D756 };
const GREEK_SYMBOLS = '∂ϵϑϰϕϱϖ';

/** `ch` in the alphabet `font` gives it; [character, upright] (upright: mathvariant="normal"). */
function styled(ch, font) {
  if (!font) return [ch, false];
  const cp = ch.codePointAt(0);
  let kind;
  if (/[A-Za-z]/.test(ch)) kind = 'latin';
  else if (/[0-9]/.test(ch)) kind = 'digit';
  else if (cp >= 0x391 && cp <= 0x3A9) kind = 'Greek';
  else if ((cp >= 0x3B1 && cp <= 0x3C9) || GREEK_SYMBOLS.includes(ch)) kind = 'greek';
  const v = kind && font[kind];
  if (!v) return [ch, false];
  if (v === 'normal') return [ch, true];
  if (kind === 'latin') {
    if (HOLES[v]?.[ch]) return [HOLES[v][ch], false];
    return [String.fromCodePoint(LATIN[v] + (cp <= 90 ? cp - 65 : cp - 97 + 26)), false];
  }
  if (kind === 'digit') return DIGIT[v] ? [String.fromCodePoint(DIGIT[v] + cp - 48), false] : [ch, false];
  const base = GREEK[v];
  if (!base) return [ch, false];
  const k = GREEK_SYMBOLS.indexOf(ch);
  return [String.fromCodePoint(base + (k >= 0 ? 51 + k : kind === 'Greek' ? cp - 0x391 : 26 + cp - 0x3B1)), false];
}

// single characters that a bare <mi> would set in italic
const AUTO_ITALIC = /^[A-Za-zΑ-Ωα-ωϑϕϖϰϱϵ∇∂ıȷ]$/u;

// ---------------------------------------------------------------- spacing (TeX's table)

const CLASSES = ['ord', 'op', 'bin', 'rel', 'open', 'close', 'punct', 'inner'];
// a digit: always; a letter: not in script styles (a = 1, b = 2, c = 3: thin, medium, thick)
const TABLE = ['01bc000a', '11bc000a', 'bb00b00b', 'cc00c00c', '00000000', '01bc000a', 'aa0aaaaa', 'a1bca0aa'];
const SPACE_EM = [0, 3 / 18, 4 / 18, 5 / 18];
const LETTER_CLASS = { g: 'ord', G: 'ord', m: 'ord', o: 'ord', d: 'ord', b: 'bin', r: 'rel', p: 'open', c: 'close',
  u: 'punct', i: 'inner', l: 'op', L: 'op' };

const em = (x) => (x ? `${+x.toFixed(4)}em` : '0');

function gap(left, right, style) {
  const code = TABLE[CLASSES.indexOf(left)]?.[CLASSES.indexOf(right)];
  if (!code || code === '0') return 0;
  if (code >= 'a') return style >= 2 ? 0 : SPACE_EM[code.charCodeAt(0) - 96];
  return SPACE_EM[+code];
}

// operators that browsers would stretch on their own: told not to (unless they should)
const STRETCHY = /^[()[\]{}|‖⟨⟩⌈⌉⌊⌋⟦⟧⟮⟯/\\∣∥←-⇿⟰-⟿⤀-⥿]$/u;

function moXml(n, l, r) {
  const attrs = n.attrs || (STRETCHY.test(n.mo) ? ' stretchy="false"' : '');
  return `<mo lspace="${em(l)}" rspace="${em(r)}"${attrs}>${esc(n.mo)}</mo>`;
}

/** A node (an atom, with its scripts) as MathML, its spacing left to the row it is in. */
function nodeXml(n, style) {
  let base = n.mo !== undefined ? moXml(n, 0, 0) : n.x;
  // primes follow the base as they are (the font's ′ is already raised), and scripts them
  if (n.primes) base = `<mrow>${base}<mo lspace="0" rspace="0">${['′', '″', '‴', '⁗'][n.primes - 1] || '′'.repeat(n.primes)}</mo></mrow>`;
  const sup = n.sup;
  if (n.sub === undefined && sup === undefined) return base;
  const under = n.limits === 'always' || (n.limits === 'movable' && style === 0);
  const [a, b, c] = under ? ['munder', 'mover', 'munderover'] : ['msub', 'msup', 'msubsup'];
  if (n.sub !== undefined && sup !== undefined) return `<${c}>${base}${n.sub}${sup}</${c}>`;
  return n.sub !== undefined ? `<${a}>${base}${n.sub}</${a}>` : `<${b}>${base}${sup}</${b}>`;
}

/**
 * A row of nodes as MathML (the children, no <mrow> around them), spaced as TeX spaces a
 * list in `style` (0 display, 1 text, 2 script, 3 scriptscript). `lead`: an ordinary atom
 * comes before it (an aligned column after `&`, so that `&= b` is spaced as `{}= b`).
 */
function rowXml(nodes, style, lead = false) {
  const atoms = [];
  for (const n of nodes) if (!n.skip) atoms.push(n);
  // binary operators with nothing on one side are ordinary (TeX's rules 5 and 6)
  const cls = atoms.map((n) => n.cls);
  let prev = lead ? 'ord' : null;
  for (let k = 0; k < atoms.length; k++) {
    const left = atoms[k].cin || cls[k];
    if (cls[k] === 'bin' && (prev === null || ['bin', 'op', 'rel', 'open', 'punct'].includes(prev))) cls[k] = 'ord';
    if (['rel', 'close', 'punct'].includes(left) && prev === 'bin') cls[k - 1] = 'ord';
    prev = atoms[k].cout || cls[k];
  }
  if (cls.length && cls[cls.length - 1] === 'bin') cls[cls.length - 1] = 'ord';
  const before = new Map();
  const after = new Map();
  const bare = (n) => n && n.mo !== undefined && n.sub === undefined && n.sup === undefined && !n.primes;
  for (let k = lead ? -1 : 0; k < atoms.length - 1; k++) {
    const a = k < 0 ? null : atoms[k];
    const b = atoms[k + 1];
    const w = gap(k < 0 ? 'ord' : a.cout || cls[k], b.cin || cls[k + 1], style);
    if (!w) continue;
    if (bare(a)) after.set(a, (after.get(a) || 0) + w);
    else if (bare(b)) before.set(b, (before.get(b) || 0) + w);
    else before.set(b, -w); // negative: an <mspace> before it
  }
  let out = '';
  for (const n of nodes) {
    if (n.skip) { out += n.x; continue; }
    const w = before.get(n) || 0;
    if (w < 0) out += `<mspace width="${em(-w)}"/>`;
    out += bare(n) ? moXml(n, w > 0 ? w : 0, after.get(n) || 0) : nodeXml(n, style);
  }
  return out;
}

/** A row as one element: itself if it is one, else in an <mrow>. */
function rowEl(nodes, style, lead = false) {
  const x = rowXml(nodes, style, lead);
  return nodes.length === 1 && !lead && !nodes[0].skip ? x : `<mrow>${x}</mrow>`;
}

// ---------------------------------------------------------------- nodes

const mo = (ch, cls, attrs) => ({ cls, mo: ch, attrs });
const node = (x, cls = 'ord') => ({ cls, x });
const space = (w) => ({ skip: true, x: `<mspace width="${em(w)}"/>` });
const unknown = (src) => node(`<mtext class="tex-unknown">${esc(src)}</mtext>`);
/** A macro's error (texmacros.js's marker at src.i): its message, in red. */
function macroError(src) {
  const e = src.s.indexOf(ERR_CLOSE, src.i);
  const end = e < 0 ? src.s.length : e;
  const message = src.s.slice(src.i + 1, end);
  src.i = Math.min(src.s.length, end + 1);
  return node(`<mtext class="tex-error" title="${esc(message)}">${esc(message)}</mtext>`);
}
const nbsp = (s) => s.replace(/\s+/g, ' ');
const scriptStyle = (style) => (style < 2 ? 2 : 3);
const fracStyle = (style) => (style < 2 ? style + 1 : 3);

/** A symbol of class `c` (see SYMBOLS), its character `ch`, in `font`. */
function symbol(c, ch, font) {
  if (c === 'g' || c === 'G' || c === 'm') {
    const [t, upright] = styled(ch, font);
    const normal = upright || (c === 'G' && t === ch);
    return node(`<mi${normal ? ' mathvariant="normal"' : ''}>${esc(t)}</mi>`);
  }
  if (c === 'o') return node(`<mi${AUTO_ITALIC.test(ch) ? ' mathvariant="normal"' : ''}>${esc(ch)}</mi>`);
  if (c === 'l' || c === 'L') {
    const n = mo(ch, 'op', ' largeop="true" movablelimits="false" stretchy="false"');
    n.limits = c === 'l' ? 'movable' : 'never';
    return n;
  }
  return mo(ch, LETTER_CLASS[c] || 'ord');
}

// ---------------------------------------------------------------- the parser

/** Parsing state: the source and where it is read. */
class Src {
  constructor(s) {
    this.s = s;
    this.i = 0;
  }

  get done() { return this.i >= this.s.length; }

  skipSpace() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && /\s/.test(s[this.i])) this.i++;
      if (s[this.i] !== '%') return;
      while (this.i < s.length && s[this.i] !== '\n') this.i++;
    }
  }

  /** The control sequence at i (`\name`, or `\` and one character), not consumed. */
  peekCommand() {
    const s = this.s;
    if (s[this.i] !== '\\') return null;
    let j = this.i + 1;
    if (/[A-Za-z]/.test(s[j] || '')) {
      while (j < s.length && /[A-Za-z]/.test(s[j])) j++;
      return s.slice(this.i + 1, j);
    }
    return s[j] ?? '';
  }

  /** `{…}` (its text, raw) or, failing that, one token; '' at the end. */
  rawArg() {
    this.skipSpace();
    const s = this.s;
    if (s[this.i] === '{') {
      const e = this.balanced(this.i);
      const t = s.slice(this.i + 1, e - (s[e - 1] === '}' ? 1 : 0));
      this.i = e;
      return t;
    }
    if (s[this.i] === '\\') {
      const c = this.peekCommand();
      this.i += 1 + c.length;
      return `\\${c}`;
    }
    return this.done ? '' : s[this.i++];
  }

  /** Where the group opened at `at` ends (past its `}`), or the end of the source. */
  balanced(at) {
    const s = this.s;
    let depth = 0;
    for (let j = at; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return j + 1;
    }
    return s.length;
  }

  /** An optional `[…]`, raw, or null. */
  rawOpt() {
    this.skipSpace();
    if (this.s[this.i] !== '[') return null;
    const e = this.s.indexOf(']', this.i);
    const end = e < 0 ? this.s.length : e;
    const t = this.s.slice(this.i + 1, end);
    this.i = Math.min(this.s.length, end + 1);
    return t;
  }

  /**
   * After a `\\`: its `*` and its `[…]`. amsmath takes the bracket only right after them
   * (a next row may start with [x, y]); LaTeX's own array looks past spaces for it.
   */
  rowOpt(spaces = false) {
    if (this.s[this.i] === '*') this.i++;
    if (spaces || this.s[this.i] === '[') this.rawOpt();
  }
}

// The number \char takes with no braces, as TeX reads it
const CHAR_CODE = /"[0-9A-Fa-f]+|'[0-7]+|`\\?[\s\S]|\d+/y;

/** A dimension (`2pt`, `-1.5em`, `3mu`) in em; null if it is not one. */
function length(t) {
  const m = String(t).trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(em|ex|mu|pt|px|bp|mm|cm|in|pc)$/);
  if (!m) return null;
  return +m[1] * { em: 1, ex: 0.43, mu: 1 / 18, pt: 0.1, px: 0.075, bp: 0.1, mm: 0.2845, cm: 2.845, in: 7.227, pc: 1.2 }[m[2]];
}

/**
 * Reads a list of atoms until what ends it in `mode`: 'group' a `}`; 'cell' a `&`, `\\` or
 * `\end` (a table's cell, or the whole formula); 'left' those or `\right` or `\middle`;
 * 'opt' a `]`; 'dollar' a `$` (maths in \text); 'one' a single atom. Returns the nodes
 * and what stopped it ('}', '&', '\\', 'end', 'right', 'middle', ']', '$', 'one', 'eof'),
 * not consumed.
 */
function parseList(src, ctx, mode) {
  const s = src.s;
  let nodes = [];
  let over = null; // {nodes, kind} before \over, \atop, \choose
  let font = ctx.font;
  const finish = (stop) => {
    if (over) {
      const st = fracStyle(ctx.style);
      const num = rowEl(over.nodes, st);
      const den = rowEl(nodes, st);
      const thick = over.kind === 'over' ? '' : ' linethickness="0"';
      const f = `<mfrac${thick}>${num}${den}</mfrac>`;
      nodes = [over.kind === 'choose' ? fenced('(', f, ')') : node(f, 'inner')];
    }
    return { nodes, stop };
  };
  const push = (n) => { nodes.push(n); };
  const last = () => {
    const n = nodes[nodes.length - 1];
    return n && !n.skip ? n : null;
  };
  /** The node scripts go on: the last one, or a new empty one (`^2` alone, `x^a^b`). */
  const scriptBase = (kind) => {
    let n = last();
    if (!n || (kind === 'sub' ? n.sub !== undefined : n.sup !== undefined)) {
      n = node('<mrow></mrow>');
      push(n);
    }
    return n;
  };
  const inner = { ...ctx, depth: ctx.depth + 1 };
  const cellEnds = mode === 'cell' || mode === 'left' || mode === 'one' || mode === 'cellgroup';

  while (src.i < s.length) {
    if (mode === 'one' && nodes.length) return finish('one');
    const c = s[src.i];
    if (/\s/.test(c)) { src.i++; continue; }
    if (c === '%') { src.skipSpace(); continue; }
    if (c === '}') {
      if (mode !== 'cell' && mode !== 'opt' && mode !== 'dollar') return finish('}');
      src.i++;
      continue;
    }
    if (c === ']' && mode === 'opt') return finish(']');
    if (c === '$' && mode === 'dollar') return finish('$');
    if (c === ERR_OPEN) { push(macroError(src)); continue; }
    if (c === '&') {
      if (cellEnds) return finish('&');
      src.i++;
      continue;
    }
    if (c === '{') {
      src.i++;
      const g = group(src, { ...inner, font }, 'group');
      push(node(rowEl(g, ctx.style)));
      continue;
    }
    if (c === '^' || c === '_') {
      src.i++;
      const kind = c === '^' ? 'sup' : 'sub';
      const b = scriptBase(kind);
      const st = scriptStyle(ctx.style);
      b[kind] = rowEl(arg(src, { ...inner, style: st, font }), st);
      continue;
    }
    if (c === "'") {
      let j = src.i;
      while (s[j] === "'") j++;
      const b = scriptBase('primes');
      b.primes = (b.primes || 0) + j - src.i;
      src.i = j;
      continue;
    }
    if (c === '\\') {
      const name = src.peekCommand();
      if (name === '\\' || name === 'cr' || name === 'newline') {
        if (cellEnds) return finish('\\');
        src.i += 1 + name.length;
        src.rowOpt();
        continue;
      }
      if (name === 'end') {
        if (cellEnds) return finish('end');
        src.i += 4;
        src.rawArg();
        continue;
      }
      if (name === 'right' || name === 'middle') {
        if (mode === 'left') return finish(name);
        src.i += 1 + name.length;
        const d = delimiter(src);
        if (d) push(mo(d, 'ord'));
        continue;
      }
      src.i += 1 + name.length;
      if (name === 'over' || name === 'atop' || name === 'choose' || name === 'above') {
        if (name === 'above') src.rawArg();
        if (!over) {
          over = { nodes, kind: name === 'above' ? 'over' : name };
          nodes = [];
        }
        continue;
      }
      if (name === 'limits' || name === 'nolimits' || name === 'displaylimits') {
        const n = last();
        if (n && (n.limits !== undefined || n.cls === 'op')) n.limits = name === 'limits' ? 'always' : name === 'nolimits' ? 'never' : 'movable';
        continue;
      }
      // a style for the rest of the list
      const styleOf = { displaystyle: 0, textstyle: 1, scriptstyle: 2, scriptscriptstyle: 3 }[name];
      if (styleOf !== undefined) {
        if (ctx.depth >= MAX_DEPTH) continue;
        const r = parseList(src, { ...inner, style: styleOf, font }, mode);
        const attrs = ` displaystyle="${styleOf === 0}" scriptlevel="${Math.max(0, styleOf - 1)}"`;
        push(node(`<mrow${attrs}>${rowXml(r.nodes, styleOf)}</mrow>`));
        return finish(r.stop);
      }
      // a font for the rest of the list (\rm, \bf …)
      if (['rm', 'bf', 'it', 'cal', 'sf', 'tt'].includes(name)) { font = FONTS[name]; continue; }
      if (name === 'color') { src.rawArg(); continue; }
      command(src, name, { ...ctx, font }, { ...inner, font }, push);
      continue;
    }
    // characters
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[src.i + 1] || ''))) {
      // (an argument is one digit: \frac12)
      let j = src.i + 1;
      if (mode !== 'one') {
        while (j < s.length && /[0-9]/.test(s[j])) j++;
        if (s[j] === '.' && /[0-9]/.test(s[j + 1] || '')) { j++; while (j < s.length && /[0-9]/.test(s[j])) j++; }
      }
      const t = s.slice(src.i, j);
      src.i = j;
      push(node(`<mn>${esc(font ? [...t].map((d) => styled(d, font)[0]).join('') : t)}</mn>`));
      continue;
    }
    const cp = s.codePointAt(src.i);
    const ch = String.fromCodePoint(cp);
    if (/\p{L}/u.test(ch)) {
      if (font && /[A-Za-z]/.test(ch)) {
        // a word in one alphabet is one <mi>
        let j = src.i;
        let t = '';
        while (j < s.length && /[A-Za-z]/.test(s[j]) && (mode !== 'one' || j === src.i)) t += styled(s[j++], font)[0];
        const upright = j - src.i === 1 && styled(ch, font)[1];
        src.i = j;
        push(node(`<mi${upright ? ' mathvariant="normal"' : ''}>${esc(t)}</mi>`));
        continue;
      }
      src.i += ch.length;
      const [t, upright] = styled(ch, font);
      const normal = upright || (cp >= 0x391 && cp <= 0x3A9 && t === ch);
      push(node(`<mi${normal && AUTO_ITALIC.test(t) ? ' mathvariant="normal"' : ''}>${esc(t)}</mi>`));
      continue;
    }
    if ('=<>:'.includes(c)) {
      // relations side by side are one operator, as typed (`::=`, `:=`, `<=`)
      let j = src.i;
      while (j < s.length && '=<>:'.includes(s[j])) j++;
      push(mo(s.slice(src.i, j), 'rel'));
      src.i = j;
      continue;
    }
    src.i += ch.length;
    if (c === '~') { push(space(1 / 3)); continue; }
    if (c === '-') { push(mo('−', 'bin')); continue; }
    if (c === '*') { push(mo('∗', 'bin')); continue; }
    if (c === '⁡' || c === '⁢' || c === '​') continue;
    const k = CHAR_CLASS[ch];
    if (k === 'o' || k === 'm') push(symbol(k, ch, font));
    else push(symbol(k || 'd', ch, font));
  }
  return finish('eof');
}

/** The rest of a `{…}` group (its `{` read): its nodes, its `}` consumed. */
function group(src, ctx, mode) {
  if (ctx.depth > MAX_DEPTH) {
    const from = src.i - 1;
    src.i = src.balanced(from);
    return [unknown(src.s.slice(from, src.i))];
  }
  const r = parseList(src, ctx, mode);
  if (r.stop === '}') src.i++;
  return r.nodes;
}

/** A command's argument: a `{…}` group or one atom (`\frac12`, `x^\alpha`). */
function arg(src, ctx) {
  src.skipSpace();
  if (src.s[src.i] === '{') {
    src.i++;
    return group(src, ctx, 'group');
  }
  if (ctx.depth > MAX_DEPTH) {
    const from = src.i;
    src.rawArg();
    return [unknown(src.s.slice(from, src.i))];
  }
  return parseList(src, ctx, 'one').nodes;
}

/** An optional `[…]` argument, parsed as maths; null if there is none. */
function optArg(src, ctx) {
  src.skipSpace();
  if (src.s[src.i] !== '[') return null;
  src.i++;
  if (ctx.depth > MAX_DEPTH) {
    const from = src.i;
    src.rawOpt();
    return [unknown(src.s.slice(from - 1, src.i))];
  }
  const r = parseList(src, ctx, 'opt');
  if (r.stop === ']') src.i++;
  return r.nodes;
}

/** The delimiter after \left, \right, \big…: its character ('' for `.`), or null. */
function delimiter(src) {
  src.skipSpace();
  const s = src.s;
  if (src.done) return null;
  if (s[src.i] === '\\') {
    const c = src.peekCommand();
    const key = `\\${c}`;
    if (Object.hasOwn(DELIMS, key)) { src.i += key.length; return DELIMS[key]; }
    if (Object.hasOwn(SYMBOLS, c)) { src.i += key.length; return SYMBOLS[c].slice(1); }
    return null;
  }
  const ch = String.fromCodePoint(s.codePointAt(src.i));
  src.i += ch.length;
  return Object.hasOwn(DELIMS, ch) ? DELIMS[ch] : ch;
}

const fence = (ch, cls) => mo(ch, cls, ' fence="true" stretchy="true" symmetric="true"');
/** `inner` (MathML) between stretchy delimiters, an inner atom. */
function fenced(open, innerXml, close) {
  const l = open ? moXml(fence(open), 0, 0) : '';
  const r = close ? moXml(fence(close), 0, 0) : '';
  return node(`<mrow>${l}${innerXml}${r}</mrow>`, 'inner');
}

/** A command (its name read) in maths: pushes what it makes. */
function command(src, name, ctx, inner, push) {
  const font = ctx.font;
  const sub = (n) => rowEl(arg(src, inner), n ?? ctx.style);
  if (Object.hasOwn(SPACES, name)) { push(space(SPACES[name])); return; }
  if (name.length === 1 && !/[A-Za-z]/.test(name)) {
    // \{ \} \| \# \$ \% \& \_ and kin
    const map = { '{': ['p', '{'], '}': ['c', '}'], '|': ['d', '‖'], '#': ['o', '#'], $: ['o', '$'], '%': ['o', '%'],
      '&': ['o', '&'], _: ['o', '_'], '/': null, '-': null };
    if (Object.hasOwn(map, name)) {
      if (map[name]) push(symbol(map[name][0], map[name][1], font));
      return;
    }
    if (name === '') { push(mo('\\', 'ord')); return; }
    push(unknown(`\\${name}`));
    return;
  }
  if (Object.hasOwn(SYMBOLS, name)) {
    const v = SYMBOLS[name];
    push(symbol(v[0], v.slice(1), font));
    return;
  }
  if (FUNCTIONS.has(name)) { push(node(`<mi>${name}</mi>`, 'op')); return; }
  if (Object.hasOwn(LIMIT_FUNCTIONS, name)) {
    const n = mo(LIMIT_FUNCTIONS[name], 'op', ' movablelimits="false"');
    n.limits = 'movable';
    push(n);
    return;
  }
  if (Object.hasOwn(FONTS, name)) {
    push(node(rowEl(arg(src, { ...inner, font: FONTS[name] }), ctx.style)));
    return;
  }
  if (IGNORED.has(name)) return;
  switch (name) {
    case 'frac': case 'dfrac': case 'tfrac': case 'cfrac': case 'binom': case 'dbinom': case 'tbinom': {
      const d = name === 'dfrac' || name === 'cfrac' || name === 'dbinom';
      const t = name === 'tfrac' || name === 'tbinom';
      const own = d ? 0 : t ? Math.max(1, ctx.style) : ctx.style;
      const st = fracStyle(own);
      const num = rowEl(arg(src, { ...inner, style: st }), st);
      const den = rowEl(arg(src, { ...inner, style: st }), st);
      const binom = name.endsWith('binom');
      let f = `<mfrac${binom ? ' linethickness="0"' : ''}>${num}${den}</mfrac>`;
      if (d && ctx.style !== 0) f = `<mrow displaystyle="true" scriptlevel="0">${f}</mrow>`;
      if (t && ctx.style === 0) f = `<mrow displaystyle="false">${f}</mrow>`;
      push(binom ? fenced('(', f, ')') : node(f, 'inner'));
      return;
    }
    case 'sqrt': {
      const index = optArg(src, { ...inner, style: 3 });
      const body = sub();
      push(node(index ? `<mroot>${body}${rowEl(index, 3)}</mroot>` : `<msqrt>${body}</msqrt>`));
      return;
    }
    case 'text': case 'textrm': case 'textnormal': case 'mbox': case 'hbox': case 'textup': case 'textmd':
    case 'textbf': case 'textit': case 'emph': case 'textsl': case 'texttt': case 'textsf': case 'fbox': case 'textsc': {
      const cls = { textbf: 'tex-bf', textit: 'tex-it', emph: 'tex-it', textsl: 'tex-it', texttt: 'tex-tt', textsf: 'tex-sf', textsc: 'tex-sc' }[name];
      const n = text(src, inner, cls);
      push(name === 'fbox' ? node(`<mrow class="tex-boxed">${n.x}</mrow>`) : n);
      return;
    }
    case 'operatorname': case 'mathop': case 'mathrel': case 'mathbin': case 'mathord':
    case 'mathopen': case 'mathclose': case 'mathpunct': case 'mathinner': {
      const star = src.s[src.i] === '*';
      if (star) src.i++;
      const op = name.startsWith('operatorname');
      const g = arg(src, op ? { ...inner, font: FONTS.mathrm } : inner);
      const cls = op ? 'op' : name.slice(4) === 'inner' ? 'inner' : name.slice(4);
      // a word, alone: with limits, an <mo>
      const word = op && star && g.length === 1 && /^<mi>([A-Za-z]+)<\/mi>$/.exec(g[0].x || '');
      let n;
      if (word) {
        n = mo(word[1], 'op', ' movablelimits="false"');
      } else if (g.length === 1 && g[0].mo !== undefined && !g[0].sub && !g[0].sup && !g[0].primes) {
        n = { ...g[0], cls };
      } else {
        n = node(rowEl(g, ctx.style), cls);
      }
      if (name === 'mathop' || star) n.limits = n.limits || 'movable';
      push(n);
      return;
    }
    case 'left': {
      const open = delimiter(src);
      const all = [];
      if (open) all.push(fence(open, 'open'));
      let close = null;
      if (ctx.depth <= MAX_DEPTH) {
        for (;;) {
          const r = parseList(src, inner, 'left');
          all.push(...r.nodes);
          if (r.stop === 'middle') {
            src.i += 7;
            const d = delimiter(src);
            if (d) {
              const m = mo(d, 'ord', ' stretchy="true" symmetric="true"');
              m.cin = 'close';
              m.cout = 'open';
              all.push(m);
            }
            continue;
          }
          if (r.stop === 'right') { src.i += 6; close = delimiter(src); }
          break;
        }
      }
      if (close) all.push(fence(close, 'close'));
      push(node(`<mrow>${rowXml(all, ctx.style)}</mrow>`, 'inner'));
      return;
    }
    case 'big': case 'Big': case 'bigg': case 'Bigg': case 'bigl': case 'Bigl': case 'biggl': case 'Biggl':
    case 'bigr': case 'Bigr': case 'biggr': case 'Biggr': case 'bigm': case 'Bigm': case 'biggm': case 'Biggm': {
      const size = BIG[name.replace(/[lrm]$/, '')];
      const d = delimiter(src);
      const cls = { l: 'open', r: 'close', m: 'rel' }[name[name.length - 1]] || 'ord';
      if (d) push(mo(d, cls, ` stretchy="true" symmetric="true" minsize="${size}em" maxsize="${size}em"`));
      return;
    }
    case 'not': {
      if (ctx.depth > MAX_DEPTH) { push(unknown('\\not')); return; }
      src.skipSpace();
      const r = parseList(src, inner, 'one');
      const n = r.nodes[0];
      if (!n) { push(mo('/', 'rel')); return; }
      if (n.mo !== undefined) {
        const t = NEGATED[n.mo] ?? `${n.mo}̸`;
        push({ ...n, mo: t });
      } else {
        push(node(`<mrow class="tex-not">${n.x}</mrow>`, n.cls));
      }
      for (const m of r.nodes.slice(1)) push(m);
      return;
    }
    case 'cancel': case 'bcancel': case 'xcancel': case 'sout':
      push(node(`<mrow class="tex-${name}">${sub()}</mrow>`));
      return;
    case 'overline': case 'underline':
      push(node(`<mrow class="tex-${name}">${sub()}</mrow>`));
      return;
    case 'boxed':
      push(node(`<mrow class="tex-boxed">${sub()}</mrow>`));
      return;
    case 'phantom':
      push(node(`<mphantom>${sub()}</mphantom>`));
      return;
    case 'hphantom':
      push(node(`<mpadded height="0" depth="0"><mphantom>${sub()}</mphantom></mpadded>`));
      return;
    case 'vphantom':
      push(node(`<mpadded width="0"><mphantom>${sub()}</mphantom></mpadded>`));
      return;
    case 'smash':
      src.rawOpt();
      push(node(`<mpadded height="0" depth="0">${sub()}</mpadded>`));
      return;
    case 'rlap': case 'mathrlap': case 'clap': case 'mathclap': case 'llap': case 'mathllap':
      push(node(`<mpadded width="0">${sub()}</mpadded>`));
      return;
    case 'stackrel': case 'overset': case 'underset': {
      const top = arg(src, { ...inner, style: scriptStyle(ctx.style) });
      const g = arg(src, inner);
      const b = rowEl(g, ctx.style);
      const t = rowEl(top, scriptStyle(ctx.style));
      const cls = name === 'stackrel' ? 'rel' : g.length === 1 && !g[0].skip ? g[0].cls : 'ord';
      push(node(name === 'underset' ? `<munder>${b}${t}</munder>` : `<mover>${b}${t}</mover>`, cls));
      return;
    }
    case 'substack': {
      push(table(src, { ...ctx, depth: ctx.depth + 1 }, 'substack', true));
      return;
    }
    case 'begin': {
      const env = src.rawArg().trim();
      push(table(src, inner, env, false));
      return;
    }
    case 'pmod': case 'pod': case 'mod': {
      const n = sub();
      const m = name === 'pod' ? '' : `<mi>mod</mi><mspace width="${em(6 / 18)}"/>`;
      const body = name === 'mod' ? `${m}${n}` : `${moXml(mo('(', 'open'), 0, 0)}${m}${n}${moXml(mo(')', 'close'), 0, 0)}`;
      push(space(ctx.style >= 2 ? 1 / 3 : 1));
      push(node(`<mrow>${body}</mrow>`));
      return;
    }
    case 'bmod':
      push(mo('mod', 'bin'));
      return;
    case 'tag': {
      const star = src.s[src.i] === '*';
      if (star) src.i++;
      const t = src.rawArg();
      push(space(2));
      push(node(`<mtext>${esc(nbsp(star ? t : `(${t})`))}</mtext>`));
      return;
    }
    case 'label':
      src.rawArg();
      return;
    case 'hspace': case 'mspace': case 'hskip': case 'mskip': case 'kern': case 'mkern': case 'hspace*': {
      if (src.s[src.i] === '*') src.i++;
      let t;
      if (name === 'hspace' || name === 'mspace' || src.s[src.i] === '{') t = src.rawArg();
      else {
        src.skipSpace();
        const m = src.s.slice(src.i, src.i + 24).match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:em|ex|mu|pt|px|bp|mm|cm|in|pc)/);
        t = m ? m[0] : '';
        src.i += t.length;
      }
      const w = length(t);
      if (w) push(space(w));
      return;
    }
    case 'textcolor': case 'colorbox':
      src.rawArg();
      push(name === 'colorbox' ? text(src, inner) : node(sub()));
      return;
    case 'fcolorbox':
      src.rawArg();
      src.rawArg();
      push(text(src, inner));
      return;
    case 'href':
      src.rawArg();
      push(node(sub()));
      return;
    case 'unicode': case 'char': {
      // a number, braced or (as TeX reads \char's) not: 65, x41 or "41 (hex), '101 (octal), `A
      src.skipSpace();
      CHAR_CODE.lastIndex = src.i;
      const n = src.s[src.i] !== '{' && CHAR_CODE.exec(src.s);
      if (n) src.i += n[0].length;
      const t = (n ? n[0] : src.rawArg()).trim();
      const cp = t[0] === '`' ? t.replace(/^`\\?/, '').codePointAt(0)
        : /^["x]/i.test(t) ? parseInt(t.slice(1), 16) : t[0] === "'" ? parseInt(t.slice(1), 8) : parseInt(t, 10);
      if (cp > 31 && cp < 0x110000 && !(cp >= 0xD800 && cp < 0xE000)) push(node(`<mi>${esc(String.fromCodePoint(cp))}</mi>`));
      return;
    }
    default:
  }
  if (Object.hasOwn(ACCENTS, name) || Object.hasOwn(UNDER_ACCENTS, name)) {
    const under = Object.hasOwn(UNDER_ACCENTS, name);
    const [ch, stretch] = under ? UNDER_ACCENTS[name] : ACCENTS[name];
    const b = sub();
    const brace = /brace|paren|group/.test(name);
    const cls = name === 'vec' ? 'tex-accent tex-vec' : brace || under ? '' : 'tex-accent';
    const a = `<mo lspace="0" rspace="0" stretchy="${stretch}"${cls ? ` class="${cls}"` : ''}>${esc(ch)}</mo>`;
    const x = under ? `<munder accentunder="true">${b}${a}</munder>` : `<mover accent="true">${b}${a}</mover>`;
    const n = node(x, brace ? 'op' : 'ord');
    if (brace) n.limits = 'always';
    push(n);
    return;
  }
  if (Object.hasOwn(XARROWS, name)) {
    const below = optArg(src, { ...inner, style: scriptStyle(ctx.style) });
    const above = arg(src, { ...inner, style: scriptStyle(ctx.style) });
    const st = scriptStyle(ctx.style);
    const a = `<mo lspace="0" rspace="0" stretchy="true" class="tex-xarrow">${XARROWS[name]}</mo>`;
    const lab = (g) => `<mrow class="tex-xlabel">${rowXml(g, st)}</mrow>`;
    const x = below?.length ? `<munderover>${a}${lab(below)}${lab(above)}</munderover>` : `<mover>${a}${lab(above)}</mover>`;
    push(node(x, 'rel'));
    return;
  }
  push(unknown(`\\${name}`));
}

/** \text{…}: text, upright, its spaces kept, with maths of its own in `$…$`. */
function text(src, ctx, cls) {
  const s = src.s;
  const klass = cls ? ` class="${cls}"` : '';
  src.skipSpace();
  if (s[src.i] !== '{') {
    const t = src.rawArg();
    return node(`<mtext${klass}>${esc(t)}</mtext>`);
  }
  if (ctx.depth > MAX_DEPTH) {
    const from = src.i;
    src.i = src.balanced(from);
    return unknown(s.slice(from, src.i));
  }
  src.i++;
  const parts = [];
  let buf = '';
  const flush = () => {
    if (buf) parts.push(`<mtext${klass}>${esc(nbsp(buf))}</mtext>`);
    buf = '';
  };
  let depth = 0;
  while (src.i < s.length) {
    const c = s[src.i];
    if (c === '}') {
      src.i++;
      if (depth-- === 0) break;
      continue;
    }
    if (c === '{') { depth++; src.i++; continue; }
    if (c === '$') {
      flush();
      src.i++;
      const r = parseList(src, { ...ctx, style: Math.max(1, ctx.style), font: null, depth: ctx.depth + 1 }, 'dollar');
      if (r.stop === '$') src.i++;
      parts.push(rowEl(r.nodes, Math.max(1, ctx.style)));
      continue;
    }
    if (c === '~') { buf += ' '; src.i++; continue; }
    if (c === ERR_OPEN) {
      flush();
      parts.push(macroError(src).x);
      continue;
    }
    if (c === '\\') {
      const name = src.peekCommand();
      src.i += 1 + name.length;
      if ('$%&#_{}'.includes(name) && name) { buf += name; continue; }
      if (name === ' ' || name === ',' || name === ';' || name === ':') { buf += name === ',' ? ' ' : ' '; continue; }
      if (name === 'quad' || name === 'qquad') { buf += name === 'quad' ? ' ' : '  '; continue; }
      if (name === '\\') continue;
      // \xspace (a macro's, used in \text{…}): a space only if a word follows in this text
      if (name === 'xspace') {
        if (/^[\p{L}\p{N}(\[]/u.test(s[src.i] || '') && !/\s$/.test(buf)) buf += ' ';
        continue;
      }
      if (['textbf', 'textit', 'emph', 'texttt', 'textsf', 'textrm', 'text', 'textsl', 'textup', 'textnormal', 'textsc'].includes(name)) {
        flush();
        const k = { textbf: 'tex-bf', textit: 'tex-it', emph: 'tex-it', textsl: 'tex-it', texttt: 'tex-tt', textsf: 'tex-sf', textsc: 'tex-sc' }[name] || cls;
        parts.push(text(src, { ...ctx, depth: ctx.depth + 1 }, k).x);
        continue;
      }
      if (name === 'ldots' || name === 'dots' || name === 'textellipsis') { buf += '…'; continue; }
      flush();
      parts.push(unknown(`\\${name}`).x);
      continue;
    }
    if (c === '-' && s[src.i + 1] === '-') {
      const three = s[src.i + 2] === '-';
      buf += three ? '—' : '–';
      src.i += three ? 3 : 2;
      continue;
    }
    buf += c;
    src.i++;
  }
  flush();
  return node(parts.length === 1 ? parts[0] : `<mrow>${parts.join('')}</mrow>`);
}

// the environments: [left delimiter, right delimiter, column alignment, style of the cells,
// the table's class]; alignment 'rl' alternates (aligned), 'c' centres, 'l' left, '*' from
// the argument (array), and a style of -1 keeps the surrounding one
const ENVS = {
  matrix: ['', '', 'c', 1, 'matrix'], pmatrix: ['(', ')', 'c', 1, 'matrix'], bmatrix: ['[', ']', 'c', 1, 'matrix'],
  Bmatrix: ['{', '}', 'c', 1, 'matrix'], vmatrix: ['|', '|', 'c', 1, 'matrix'], Vmatrix: ['‖', '‖', 'c', 1, 'matrix'],
  smallmatrix: ['', '', 'c', 2, 'small'], array: ['', '', '*', 1, 'array'], subarray: ['', '', '*', 2, 'small'],
  cases: ['{', '', 'l', 1, 'cases'], dcases: ['{', '', 'l', 0, 'cases'], rcases: ['', '}', 'l', 1, 'cases'],
  aligned: ['', '', 'rl', 0, 'aligned'], align: ['', '', 'rl', 0, 'aligned'], 'align*': ['', '', 'rl', 0, 'aligned'],
  alignat: ['', '', 'rl', 0, 'aligned'], 'alignat*': ['', '', 'rl', 0, 'aligned'], alignedat: ['', '', 'rl', 0, 'aligned'],
  flalign: ['', '', 'rl', 0, 'aligned'], 'flalign*': ['', '', 'rl', 0, 'aligned'], split: ['', '', 'rl', 0, 'aligned'],
  eqnarray: ['', '', 'rcl', 0, 'aligned'], 'eqnarray*': ['', '', 'rcl', 0, 'aligned'],
  gathered: ['', '', 'c', 0, 'gathered'], gather: ['', '', 'c', 0, 'gathered'], 'gather*': ['', '', 'c', 0, 'gathered'],
  multline: ['', '', 'c', 0, 'gathered'], 'multline*': ['', '', 'c', 0, 'gathered'],
  equation: ['', '', 'c', 0, 'gathered'], 'equation*': ['', '', 'c', 0, 'gathered'],
  displaymath: ['', '', 'c', 0, 'gathered'], math: ['', '', 'c', -1, 'gathered'],
  substack: ['', '', 'c', -1, 'small'],
};
for (const m of ['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix']) ENVS[`${m}*`] = [...ENVS[m].slice(0, 2), '*', 1, 'matrix'];

/**
 * An environment (its \begin{name} read), or \substack{…} (`braced`), up to its \end (or
 * `}`): a table of rows of cells, as <mtable>; one cell alone as itself.
 */
function table(src, ctx, name, braced) {
  const env = Object.hasOwn(ENVS, name) ? ENVS[name] : null;
  const [open, close, alignSpec, envStyle, kind] = env || ['', '', 'c', 0, 'gathered'];
  const style = envStyle < 0 ? ctx.style : envStyle;
  let align = alignSpec;
  if (align === '*') {
    // array{lcr}, subarray{c}, matrix*[r]
    const spec = name.endsWith('*') ? src.rawOpt() ?? 'c' : src.rawArg();
    align = (spec.replace(/[^lcr]/g, '') || 'c');
  } else if (name.startsWith('alignat') || name === 'alignedat') {
    src.rawArg();
  }
  if (braced) {
    src.skipSpace();
    if (src.s[src.i] === '{') src.i++;
  }
  if (ctx.depth > MAX_DEPTH) {
    const from = src.i;
    const e = braced ? src.balanced(from - 1) : src.s.indexOf(`\\end{${name}}`, from);
    src.i = e < 0 ? src.s.length : braced ? e : e + name.length + 6;
    return unknown(src.s.slice(from, src.i));
  }
  // (the display's own environment, the first one, numbered: its rows' numbers, taken once,
  // and before its rows are read, so that a matrix or cases inside a row does not take them)
  const tags = !braced && ctx.rowTags?.tags ? ctx.rowTags.tags : null;
  if (tags) ctx.rowTags.tags = null;
  const rows = [];
  let row = [];
  const cellCtx = { ...ctx, style, font: null, depth: ctx.depth + 1 };
  for (;;) {
    const r = parseList(src, cellCtx, braced ? 'cellgroup' : 'cell');
    row.push(r.nodes);
    if (r.stop === '&') { src.i++; continue; }
    if (r.stop === '\\') {
      const c = src.peekCommand();
      src.i += 1 + c.length;
      src.rowOpt(name === 'array' || name === 'subarray' || name.startsWith('eqnarray'));
      rows.push(row);
      row = [];
      continue;
    }
    if (r.stop === 'end') { src.i += 4; src.rawArg(); }
    if (r.stop === '}') src.i++;
    break;
  }
  // a last row that is empty (a trailing \\) is no row
  if (!(row.length === 1 && !row[0].length && rows.length)) rows.push(row);
  const label = env ? '' : rowXml([unknown(`\\begin{${name}}`)], style);
  return mtable(rows, { open, close, align, style, kind, label, tags });
}

/** Rows of cells as an <mtable>, or the one cell there is. */
function mtable(rows, { open = '', close = '', align = 'c', style, kind, label = '', tags = null }) {
  if (!tags && rows.length === 1 && rows[0].length === 1 && !open && !close && (kind === 'gathered' || kind === 'aligned')) {
    const x = rowXml(rows[0][0], style);
    const n = node(`<mrow${style === 0 ? ' displaystyle="true"' : ''}>${label}${x}</mrow>`);
    return n;
  }
  const colAlign = (k) => {
    if (align === 'rl') return k % 2 ? 'left' : 'right';
    const a = align[Math.min(k, align.length - 1)];
    return a === 'l' ? 'left' : a === 'r' ? 'right' : 'center';
  };
  let body = '';
  // (numbered: every row as wide, so that the numbers make a column)
  const width = tags ? Math.max(...rows.map((r) => r.length)) : 0;
  for (const [i, r] of rows.entries()) {
    body += '<mtr>';
    // a numbered display's rows: a column on either side, as wide as each other, the number
    // (tags[i], or none) in the right one
    if (tags) body += '<mtd class="tex-eqpad"></mtd>';
    r.forEach((cell, k) => {
      const lead = align === 'rl' ? k % 2 === 1 : align === 'rcl' && k > 0;
      const a = colAlign(k);
      body += `<mtd columnalign="${a}" class="tex-${a}">${rowXml(cell, style, lead && cell.length > 0)}</mtd>`;
    });
    if (tags) body += `${'<mtd></mtd>'.repeat(width - r.length)}<mtd columnalign="right" class="tex-eqpad tex-eqno">${tags[i] ? `<mtext>${esc(tags[i])}</mtext>` : ''}</mtd>`;
    body += '</mtr>';
  }
  const ds = style === 0 ? ' displaystyle="true"' : '';
  const t = `${label}<mtable class="tex-${kind}${tags ? ' tex-numbered' : ''}"${ds}>${body}</mtable>`;
  return open || close ? fenced(open, t, close) : node(label ? `<mrow>${t}</mrow>` : t);
}

/**
 * TeX maths as MathML: `<math>…</math>`, or `<math display="block">…</math>` with `display`.
 * Its one child is <semantics>: the formula (an <mrow>), then the TeX in an <annotation>.
 * Lines (`\\`) outside an environment are gathered (centred), or aligned at their `&`.
 *
 * Macros (texmacros.js): `macros`, a Map name → {nargs, default, body}, the document's, is
 * expanded; a `\newcommand` (`\def`, `\DeclareMathOperator` …) in the formula goes into it, for
 * the formulas after it (as MathJax does), unless `scoped` (LaTeX: a formula is a group). With
 * `strict`, `\newcommand` of a macro already defined is an error, as in LaTeX; with
 * `preamble: false`, `\DeclareMathOperator` is. Without `macros`, a formula's definitions are
 * its own. A macro that runs away is an error, shown in its place.
 */
export function texToMathML(tex, { display = false, macros = null, scoped = false, strict = false, preamble = true, rowTags = null } = {}) {
  let s = String(tex);
  // the document's macros, and those the formula defines (texmacros.js)
  if (hasMacros(s, macros)) s = expandMacros(s, macros || new Map(), { scoped: scoped || !macros, strict, preamble });
  const src = new Src(s);
  const style = display ? 0 : 1;
  const ctx = { style, font: null, depth: 0, rowTags: rowTags ? { tags: rowTags } : null };
  const rows = [];
  let row = [];
  let cell = [];
  for (;;) {
    const r = parseList(src, ctx, 'cell');
    cell.push(...r.nodes);
    if (r.stop === '&') { src.i++; row.push(cell); cell = []; continue; }
    if (r.stop === '\\') {
      const c = src.peekCommand();
      src.i += 1 + c.length;
      src.rowOpt();
      row.push(cell);
      rows.push(row);
      row = [];
      cell = [];
      continue;
    }
    if (r.stop === 'end') { src.i += 4; src.rawArg(); continue; } // a stray \end
    break;
  }
  row.push(cell);
  if (!(row.length === 1 && !cell.length && rows.length)) rows.push(row);
  let body;
  if (rows.length === 1 && rows[0].length === 1) body = rowXml(rows[0][0], style);
  else {
    const aligned = rows.some((r) => r.length > 1);
    body = nodeXml(mtable(rows, { align: aligned ? 'rl' : 'c', style, kind: aligned ? 'aligned' : 'gathered' }), style);
  }
  // the TeX goes along, unseen, as the standard says (and MathJax and KaTeX do): what copies
  // the formula copies it too, and a paste (htmlmd.js) gets the TeX back
  const sem = `<semantics><mrow>${body}</mrow><annotation encoding="application/x-tex">${esc(tex)}</annotation></semantics>`;
  return display ? `<math display="block">${sem}</math>` : `<math>${sem}</math>`;
}

/**
 * A maths environment's body split into its rows, at each `\\` outside braces and inner
 * environments (with what follows it, `*` and `[len]`, dropped); a last row that is empty (a
 * trailing `\\`) is no row, as texmath.js reads it.
 */
export function mathRows(body) {
  const rows = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '%') {
      // a comment (kept in its row): its braces and \\ are none
      const e = body.indexOf('\n', i);
      i = e < 0 ? body.length : e;
    } else if (c === '\\') {
      // (past the name's braces, which would count again)
      const env = /^\\(begin|end)\{[^{}]*\}/.exec(body.slice(i, i + 64));
      if (env) { depth += env[1] === 'begin' ? 1 : -1; i += env[0].length - 1; continue; }
      if (body[i + 1] === '\\' && depth === 0) {
        rows.push(body.slice(from, i));
        let j = i + 2;
        if (body[j] === '*') j++;
        // amsmath takes [len] only right after it: a row may start with [x, y]
        const opt = body.slice(j).match(/^\[[^\]]*\]/);
        if (opt) j += opt[0].length;
        from = j;
        i = j - 1;
        continue;
      }
      i++;
    }
  }
  const tail = body.slice(from);
  if (tail.trim() || !rows.length) rows.push(tail);
  return rows;
}

/** The names of every symbol, function and command known (for tests). */
export const KNOWN = new Set([...Object.keys(SYMBOLS), ...FUNCTIONS, ...Object.keys(LIMIT_FUNCTIONS),
  ...Object.keys(FONTS), ...Object.keys(ACCENTS), ...Object.keys(UNDER_ACCENTS), ...Object.keys(SPACES)]);
