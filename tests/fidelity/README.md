# How close the deck preview is to jimbeamer's PDF

The decks here (`*.jimd`, and the image `figure.png` they share) are a reference corpus for
meditor's preview of jimbeamer slides (`src/jimbeamer.js`, and the deck rules of
`src/deck.css`). `compare.py` builds each one with jimbeamer and LaTeX, renders it with
meditor's preview, and puts the two side by side, slide by slide, so that a change to either
side can be checked against the real thing (#82).

| Deck | What it covers |
|---|---|
| `default.jimd` | beamer's default theme, 4:3 at 11 pt: title page, a section, lists three deep, numbered and lettered lists, description, emphasis and alerts, blocks, theorem and proof, columns, a figure, a pipe table, code, maths, footnotes, overlays and a note, frame options (`t`, `b`, `plain`), an untitled frame, a frame that is too full |
| `wide-10pt.jimd` | 16:9 at 10 pt |
| `fontsize-12pt.jimd` | 4:3 at 12 pt, a title page without subtitle and institute |
| `aspect-1610.jimd`, `aspect-54.jimd` | 16:10 at 9 pt, 5:4 at 14 pt |
| `madrid.jimd` | Madrid: frame titles in a bar, rounded blocks, the infolines footline, the outline |
| `madrid-beaver.jimd` | Madrid in the beaver colour theme, with the footline's short forms |
| `warsaw.jimd` | Warsaw: the shadow theme's headline, shaded frame title and footline |
| `metropolis.jimd` | metropolis (with pdfLaTeX's fonts) |
| `theme-*.jimd` | Berlin and Singapore (miniframes), Frankfurt (smoothbars), Copenhagen (split), Boadilla, CambridgeUS and AnnArbor (infolines, with a headline in the last two): title page, a section, lists, blocks, theorem and proof |
| `color-*.jimd` | the same on the default theme in each of beamer's colour themes: albatross, beaver, beetle, crane, dolphin, dove, fly, lily, orchid, rose, seahorse, spruce, whale, wolverine |
| `font-*.jimd` | the same in the font themes serif, structurebold, structureitalicserif, structuresmallcapsserif |
| `code.jimd` | listings: C and Python, comments and strings, a line that wraps, a listing between paragraphs and in a block, inline code |
| `minted.jimd` | the same with `highlighter: minted` |
| `maths.jimd` | displays in a paragraph, `equation`, `equation*`, `align` (numbered a row), `align*` with two columns, `gather`, `\nonumber`, matrices, cases, inline maths |
| `structure.jimd` | description lists, nested and lettered enumerations, tabulars (ruled, booktabs), a wide pipe table, figures by width and height, theorem-likes, a `center` and what follows it |
| `overlays.jimd` | `\pausex` between items and `\pause` between paragraphs, `\only`, `\uncover`, `\alert<2>`, `@only`, `@uncover`, `@block<2->`: compared with each frame's last overlay |
| `spacing.jimd` | LaTeX's space: `\vspace` between paragraphs (cm, mm, negative, `\baselineskip`, rubber), `\smallskip` & co., `\vfill` on a centred and a `[t]` frame, `\hspace`, `\hfill`, `\quad` & co., `\\[1cm]`, `\newline`, `\rule` |

## Running it

It needs what jimbeamer's `--pdf` needs (a TeX installation with beamer and lmodern;
metropolis for its deck; minted and a working `latexminted` for `minted.jimd`), `pdftoppm`
(poppler), Python 3 with Pillow, Node and Chrome. CI has no LaTeX, so it is not part of the
test suite.

```console
$ PYTHONPATH=~/jimbeamer python3 tests/fidelity/compare.py            # every deck
$ PYTHONPATH=~/jimbeamer python3 tests/fidelity/compare.py tests/fidelity/madrid.jimd
$ python3 tests/fidelity/compare.py --no-pdf                          # the preview again, the last PDF
```

jimbeamer is run as `python -m jimbeamer` with `JIMBEAMER_PYTHON` (default: the Python running
the script), so point `PYTHONPATH` at a checkout, or `JIMBEAMER_PYTHON` at a Python that has it
installed. `-o DIR` writes elsewhere than `tests/fidelity/out/` (ignored by git), `-w PX` sets
the width of a slide (default 640). `CHROME=/path/to/chrome` as for `tests/smoke.mjs`. The
decks are built in parallel.

For each deck it writes `out/<deck>-sheet.png`: the PDF's page on the left, the preview's slide
on the right, and in the margin the slide's number, a rough difference score (the mean
absolute difference in grey, 0–255: lower is closer) and `over` where the preview marks the
slide as overflowing; and `out/<deck>/scores.json`, the scores. The PDF is built with
`-V classoption=handout`, so that a frame is one page whatever its overlays, as the preview
shows it; a deck whose name starts with `overlays` is built as it is, and each frame's last
overlay (from the `.nav` file) is the page compared, the state whose layout the preview's is
to match. A deck that says `highlighter: minted` is built with `-shell-escape`. `shoot.mjs` is
the preview's half on its own: `node tests/fidelity/shoot.mjs OUTDIR WIDTH deck.jimd…`.

`code.jimd` loads T1 fonts (`header-includes`): jimbeamer 0.6's listings stop at a `"` in OT1.

## Scores

The mean difference per deck, built with jimbeamer at f37e9e4 (0.6, with #60), before and
after the work on #82's second part:

| Deck | before | after |
|---|---|---|
| default | 4.14 | 2.43 |
| wide-10pt | 4.15 | 3.96 |
| fontsize-12pt | 7.99 | 6.62 |
| aspect-1610 | 1.84 | 1.81 |
| aspect-54 | 5.40 | 4.84 |
| madrid | 4.96 | 4.52 |
| madrid-beaver | 29.61 | 4.47 |
| warsaw | 5.95 | 5.27 |
| metropolis | 4.15 | 3.94 |
| theme-berlin | 39.14 | 4.50 |
| theme-singapore | 32.96 | 3.30 |
| theme-frankfurt | 26.25 | 7.47 |
| theme-copenhagen | 9.31 | 3.19 |
| theme-boadilla | 37.59 | 2.70 |
| theme-cambridgeus | 38.11 | 4.36 |
| theme-annarbor | 35.51 | 5.15 |
| color-albatross | 237.26 | 1.76 |
| color-beaver | 5.34 | 1.90 |
| color-beetle | 101.68 | 0.94 |
| color-crane | 15.94 | 2.63 |
| color-dolphin | 1.95 | 1.52 |
| color-dove | 2.19 | 1.73 |
| color-fly | 101.69 | 0.93 |
| color-lily | 1.91 | 1.50 |
| color-orchid | 13.61 | 3.31 |
| color-rose | 5.52 | 2.06 |
| color-seahorse | 6.92 | 2.00 |
| color-spruce | 5.17 | 2.36 |
| color-whale | 22.57 | 2.52 |
| color-wolverine | 7.55 | 2.61 |
| font-serif | 2.41 | 1.67 |
| font-structurebold | 2.05 | 1.53 |
| font-structureitalicserif | 2.06 | 1.80 |
| font-structuresmallcapsserif | 2.23 | 2.06 |
| code | 2.83 | 2.23 |
| minted | 3.32 | 2.66 |
| maths | 2.78 | 2.25 |
| structure | 5.01 | 4.34 |
| overlays | 3.06 | 1.91 |
| spacing | 4.06 | 3.17 |

## What is known to differ

- Line breaks: TeX justifies and hyphenates, a browser does neither the same way, so a line
  near the edge can break a word earlier (and a paragraph be a line longer). A 12 pt deck's
  long lines run a little wider than LaTeX's.
- Maths: MathML in Latin Modern Math, with the letters in the text's sans serif as beamer sets
  them; the spacing is the browser's. An `align` with several column pairs keeps them
  together (amsmath spreads them across the line); an equation's number is centred on its
  row, where LaTeX sets it on the row's baseline.
- Overlays, notes and the like are shown at once, marked (a `\pause`, an `<2->`, a note's box);
  the PDF has none of the marks, and no note. The layout is the last overlay's, but what that
  state hides is shown (`\only<1>`), and `\alert<2>` is alerted.
- A figure's caption is its alt text, without the alt text's Markdown.
- Space in the middle of a paragraph (`a \vspace{1em} b`, `\bigskip` or `\vfill` mid-line):
  LaTeX adds it under the line it is on, or ends the paragraph there; the preview breaks the
  line where it is written.
- Two tabulars on consecutive lines are one paragraph to LaTeX, side by side; the preview
  stacks them.
- Boxed blocks are within a millimetre or two of the PDF's place on the slide, not exactly on
  it: beamer's rounded boxes and shadows are measured, not computed.
- Themes with a sidebar (Berkeley, PaloAlto, Goettingen, Marburg, Hannover…) or a tree
  headline (Antibes, JuanLesPins, Montpellier) have their colours, blocks and title page but
  not the sidebar or the tree: the frame title is the default outer theme's. Dresden and
  Szeged are drawn as miniframes without their own touches; a theme's options (`secheader`,
  `footline=…`) are not read (jimbeamer passes none).
- The `onlysmall`/`onlylarge` options of the font themes are not read, nor the colour theme
  `structure`'s colour.
