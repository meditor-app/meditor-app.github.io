// What LaTeX's text is made of, shared by the two renderers that read it: jimbeamer.js (a
// deck's or a jimbeamer document's raw LaTeX) and latex.js (a .tex file): the text symbols
// and accents, the languages babel knows by a tag, and the words it puts on the page in them.
//
// Pure data (no DOM), and small: loaded with whichever of the two is first needed.

// `lang:` (a BCP 47 tag, or babel's own name) as babel's name, as jimbeamer's BABEL_LANGUAGES.
export const BABEL = {
  en: 'english', 'en-us': 'american', 'en-gb': 'british', 'en-au': 'australian', 'en-ca': 'canadian', 'en-nz': 'newzealand',
  cs: 'czech', sk: 'slovak', pl: 'polish', sl: 'slovene', hr: 'croatian', sr: 'serbian', hu: 'magyar', ro: 'romanian',
  de: 'ngerman', 'de-at': 'naustrian', 'de-ch': 'nswissgerman', nl: 'dutch', fr: 'french', it: 'italian', es: 'spanish',
  ca: 'catalan', gl: 'galician', eu: 'basque', pt: 'portuguese', 'pt-br': 'brazilian', sv: 'swedish', da: 'danish', nb: 'norsk',
  no: 'norsk', nn: 'nynorsk', fi: 'finnish', is: 'icelandic', et: 'estonian', lt: 'lithuanian', lv: 'latvian', ga: 'irish',
  tr: 'turkish', el: 'greek', ru: 'russian', uk: 'ukrainian',
};

// The words babel puts on the page, in the languages it is most likely asked for. Every
// language has the first six; English, Czech and Slovak (latex.js's) all of them: a word a
// language lacks is English's.
const W = (abstract, contents, part, chapter, figure, proof, more = {}) => ({ abstract, contents, part, chapter, figure, proof, ...more });
export const WORDS = {
  english: W('Abstract', 'Contents', 'Part', 'Chapter', 'Figure', 'Proof', {
    table: 'Table', references: 'References', bibliography: 'Bibliography', appendix: 'Appendix',
    figures: 'List of Figures', tables: 'List of Tables', section: 'Section', equation: 'Equation',
    months: 'January February March April May June July August September October November December'.split(' '),
  }),
  czech: W('Abstrakt', 'Obsah', 'Část', 'Kapitola', 'Obrázek', 'Důkaz', {
    table: 'Tabulka', references: 'Reference', bibliography: 'Literatura', appendix: 'Příloha',
    figures: 'Seznam obrázků', tables: 'Seznam tabulek', section: 'Sekce', equation: 'Rovnice',
    months: 'ledna února března dubna května června července srpna září října listopadu prosince'.split(' '),
  }),
  slovak: W('Abstrakt', 'Obsah', 'Časť', 'Kapitola', 'Obrázok', 'Dôkaz', {
    table: 'Tabuľka', references: 'Referencie', bibliography: 'Literatúra', appendix: 'Dodatok',
    figures: 'Zoznam obrázkov', tables: 'Zoznam tabuliek', section: 'Sekcia', equation: 'Rovnica',
    months: 'januára februára marca apríla mája júna júla augusta septembra októbra novembra decembra'.split(' '),
  }),
  ngerman: W('Zusammenfassung', 'Inhaltsverzeichnis', 'Teil', 'Kapitel', 'Abbildung', 'Beweis'),
  french: W('Résumé', 'Table des matières', 'Partie', 'Chapitre', 'Figure', 'Démonstration'),
  spanish: W('Resumen', 'Índice', 'Parte', 'Capítulo', 'Figura', 'Demostración'),
  italian: W('Sommario', 'Indice', 'Parte', 'Capitolo', 'Figura', 'Dimostrazione'),
  polish: W('Streszczenie', 'Spis treści', 'Część', 'Rozdział', 'Rysunek', 'Dowód'),
  portuguese: W('Resumo', 'Conteúdo', 'Parte', 'Capítulo', 'Figura', 'Demonstração'),
};
for (const [k, v] of [['ngerman', ['naustrian', 'nswissgerman', 'german']], ['english', ['american', 'british', 'australian', 'canadian', 'newzealand']], ['portuguese', ['brazilian']]]) {
  for (const n of v) WORDS[n] = WORDS[k];
}

// LaTeX's text symbols (outside maths): \name → its character ('' for what only spaces or
// breaks the text, which a page does not show).
export const TEXT_SYMBOLS = {
  ldots: '…', dots: '…', textellipsis: '…', LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2ε', quad: ' ', qquad: '  ',
  enspace: ' ', thinspace: ' ', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textless: '<',
  textgreater: '>', textbar: '|', textbraceleft: '{', textbraceright: '}', textunderscore: '_', textendash: '–', textemdash: '—',
  textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', copyright: '©', textcopyright: '©',
  textregistered: '®', texttrademark: '™', S: '§', P: '¶', dag: '†', ddag: '‡', textdagger: '†', textbullet: '•', checkmark: '✓',
  ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  textdegree: '°', pounds: '£', euro: '€', EUR: '€', textrightarrow: '→', textleftarrow: '←', noindent: '', relax: '',
  indent: '', protect: '', nobreak: '',
  xspace: '', ignorespaces: '', leavevmode: '', strut: '', null: '', clearpage: '', newpage: '',
};

// LaTeX's text accents: \x{letter} → the combining character put after the letter (NFC then
// composes them: \v{c} is č).
export const TEXT_ACCENTS = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
  v: '̌', u: '̆', H: '̋', c: '̧', k: '̨', r: '̊', d: '̣', b: '̱' };
