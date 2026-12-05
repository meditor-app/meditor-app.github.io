# How close the deck preview is to jimbeamer's PDF

The decks here (`*.jimd`, and the image `figure.png` they share) are a reference corpus for
meditor's preview of jimbeamer slides (`src/jimbeamer.js`, and the deck rules of
`src/app.css`). `compare.py` builds each one with jimbeamer and LaTeX, renders it with
meditor's preview, and puts the two side by side, slide by slide, so that a change to either
side can be checked against the real thing (#82).

| Deck | What it covers |
|---|---|
| `default.jimd` | beamer's default theme, 4:3 at 11 pt: title page, a section, lists three deep, numbered and lettered lists, description, emphasis and alerts, blocks, theorem and proof, columns, a figure, a pipe table, code, maths, footnotes, overlays and a note, frame options (`t`, `b`, `plain`), an untitled frame, a frame that is too full |
| `wide-10pt.jimd` | 16:9 at 10 pt |
| `fontsize-12pt.jimd` | 4:3 at 12 pt, a title page without subtitle and institute |
| `madrid.jimd` | Madrid: frame titles in a bar, rounded blocks, the infolines footline, the outline |
| `warsaw.jimd` | Warsaw: the shadow theme's headline, shaded frame title and footline |
| `metropolis.jimd` | metropolis (with pdfLaTeX's fonts) |
| `spacing.jimd` | LaTeX's space: `\vspace` between paragraphs (cm, mm, negative, `\baselineskip`, rubber), `\smallskip` & co., `\vfill` on a centred and a `[t]` frame, `\hspace`, `\hfill`, `\quad` & co., `\\[1cm]`, `\newline`, `\rule` |

## Running it

It needs what jimbeamer's `--pdf` needs (a TeX installation with beamer and lmodern;
metropolis for its deck), `pdftoppm` (poppler), Python 3 with Pillow, Node and Chrome. CI has
no LaTeX, so it is not part of the test suite.

```console
$ PYTHONPATH=~/jimbeamer python3 tests/fidelity/compare.py            # every deck
$ PYTHONPATH=~/jimbeamer python3 tests/fidelity/compare.py tests/fidelity/madrid.jimd
$ python3 tests/fidelity/compare.py --no-pdf                          # the preview again, the last PDF
```

jimbeamer is run as `python -m jimbeamer` with `JIMBEAMER_PYTHON` (default: the Python running
the script), so point `PYTHONPATH` at a checkout, or `JIMBEAMER_PYTHON` at a Python that has it
installed. `-o DIR` writes elsewhere than `tests/fidelity/out/` (ignored by git), `-w PX` sets
the width of a slide (default 640). `CHROME=/path/to/chrome` as for `tests/smoke.mjs`.

For each deck it writes `out/<deck>-sheet.png`: the PDF's page on the left, the preview's slide
on the right, and in the margin the slide's number, a rough difference score (the mean
absolute difference in grey, 0–255: lower is closer) and `over` where the preview marks the
slide as overflowing. The PDF is built with `-V classoption=handout`, so that a frame is one
page whatever its overlays, as the preview shows it. `shoot.mjs` is the preview's half on its
own: `node tests/fidelity/shoot.mjs OUTDIR WIDTH deck.jimd…`.

## What is known to differ

- Line breaks: TeX justifies and hyphenates, a browser does neither the same way, so a line
  near the edge can break a word earlier (and a paragraph be a line longer).
- Maths: MathML in Latin Modern Math, with the letters in the text's sans serif as beamer sets
  them; an `align`'s rows are not numbered, and the spacing is the browser's.
- Overlays, notes and the like are shown at once, marked (a `\pause`, an `<2->`, a note's box);
  the PDF has none of the marks, and no note.
- A figure's caption is its alt text, without the alt text's Markdown.
- Space in the middle of a paragraph (`a \vspace{1em} b`, `\bigskip` or `\vfill` mid-line):
  LaTeX adds it under the line it is on, or ends the paragraph there; the preview breaks the
  line where it is written.
- Themes other than these are approximated by the nearest of them; colour themes and font
  themes are not read.
