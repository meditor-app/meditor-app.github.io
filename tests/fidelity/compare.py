#!/usr/bin/env python3
"""Side by side: jimbeamer's real PDF and meditor's preview of the same decks, slide by slide.

    python3 tests/fidelity/compare.py [-o OUTDIR] [-w WIDTH] [deck.jimd ...]

For each deck (default: every tests/fidelity/*.jimd) it builds the PDF with jimbeamer and
LaTeX (`-V classoption=handout`, so that a frame is one page whatever its overlays, as the
preview shows it), rasterises each page at WIDTH px (pdftoppm), screenshots each of the
preview's slides at the same width (shoot.mjs, headless Chrome), and writes
OUTDIR/<deck>-sheet.png: the PDF on the left, the preview on the right, a row a slide, with
the slide's number, a rough difference score (mean absolute grey difference, 0-255) and
whether the preview marks the slide as overflowing. See README.md here.

Needs: jimbeamer (JIMBEAMER_PYTHON, default python3, able to `import jimbeamer`, e.g. with
PYTHONPATH pointing at a checkout), latexmk with pdflatex and beamer, pdftoppm (poppler),
Pillow, node and Chrome. Dev-only: CI has no LaTeX.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageStat

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


def build_pdf(deck, work, width):
    """The deck's frames as PNGs, WIDTH px wide, from jimbeamer's PDF.

    A deck is built as a handout (a frame is one page) unless its name starts with
    `overlays`: then it is built as it is, and each frame's last overlay is taken (from the
    .nav file's \\beamer@framepages), the state the preview's layout is to match. A deck that
    says `highlighter: minted` is built with -shell-escape, which minted needs."""
    if work.exists():
        shutil.rmtree(work)
    shutil.copytree(deck.parent, work, ignore=shutil.ignore_patterns('*.py', '*.mjs', '*.md', 'out', '__pycache__'))
    py = os.environ.get('JIMBEAMER_PYTHON', sys.executable)
    tex = work / (deck.stem + '.tex')
    overlays = deck.stem.startswith('overlays')
    opts = [] if overlays else ['-V', 'classoption=handout']
    subprocess.run([py, '-B', '-m', 'jimbeamer', str(work / deck.name), *opts, '-o', str(tex)],
                   check=True, cwd=work)
    minted = re.search(r'^highlighter:\s*minted\s*$', deck.read_text(), re.M)
    r = subprocess.run(['latexmk', '-pdf', '-interaction=nonstopmode', '-halt-on-error',
                        *(['-pdflatex=pdflatex -shell-escape %O %S'] if minted else []), tex.name],
                       cwd=work, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    pdf = work / (deck.stem + '.pdf')
    if r.returncode or not pdf.exists():
        sys.exit(f'{deck.name}: LaTeX failed, see {work / (deck.stem + ".log")}')
    subprocess.run(['pdftoppm', '-png', '-scale-to-x', str(width), '-scale-to-y', '-1', str(pdf), str(work / 'pdf')], check=True)
    pages = sorted(work.glob('pdf-*.png'))
    if overlays:
        nav = (work / (deck.stem + '.nav')).read_text()
        last = [int(b) for _, b in re.findall(r'\\beamer@framepages \{(\d+)\}\{(\d+)\}', nav)]
        keep = {pages[n - 1] for n in last}
        for p in pages:
            if p not in keep:
                p.unlink()
        pages = [pages[n - 1] for n in last]
    return pages


def label(img, text, fill='#000'):
    d = ImageDraw.Draw(img)
    d.text((6, 4), text, fill=fill)


def score(a, b):
    """Mean absolute difference of the two in grey, over the PDF's area."""
    a = a.convert('L')
    b = b.convert('L').crop((0, 0, a.width, a.height))
    if b.size != a.size:
        b = b.resize(a.size)
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean)


def sheet(name, pdfs, previews, info, out, width):
    gap = 16
    rows = []
    for i in range(max(len(pdfs), len(previews))):
        a = Image.open(pdfs[i]).convert('RGB') if i < len(pdfs) else None
        b = Image.open(previews[i]).convert('RGB') if i < len(previews) else None
        if b is not None and b.width != width:
            b = b.resize((width, round(b.height * width / b.width)))
        rows.append((a, b, info[i] if i < len(info) else {}))
    height = sum(max(a.height if a else 0, b.height if b else 0) + gap for a, b, _ in rows) + 30
    img = Image.new('RGB', (2 * width + 3 * gap + 60, height), '#9aa5ad')
    d = ImageDraw.Draw(img)
    d.text((60 + gap, 8), f'{name}: jimbeamer PDF', fill='#000')
    d.text((60 + 2 * gap + width, 8), 'meditor preview', fill='#000')
    y = 30
    scores = []
    for i, (a, b, inf) in enumerate(rows):
        s = score(a, b) if a and b else None
        scores.append(s)
        d.text((6, y + 4), f'{i + 1}', fill='#000')
        if s is not None:
            d.text((6, y + 20), f'{s:.1f}', fill='#000')
        if inf.get('overflow'):
            d.text((6, y + 36), 'over', fill='#a00')
        if a:
            img.paste(a, (60 + gap, y))
        if b:
            img.paste(b, (60 + 2 * gap + width, y))
        y += max(a.height if a else 0, b.height if b else 0) + gap
    img.save(out)
    return scores


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('decks', nargs='*', type=Path)
    ap.add_argument('-o', '--out', type=Path, default=ROOT / 'tests' / 'fidelity' / 'out')
    ap.add_argument('-w', '--width', type=int, default=640)
    ap.add_argument('--no-pdf', action='store_true', help='reuse the PDF pages of the last run')
    args = ap.parse_args()
    decks = [d.resolve() for d in args.decks] or sorted(HERE.glob('*.jimd'))
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    def pages(deck):
        work = out / deck.stem / 'build'
        return deck.stem, sorted(work.glob('pdf-*.png')) if args.no_pdf else build_pdf(deck, work, args.width)
    with ThreadPoolExecutor(os.cpu_count() or 4) as pool:
        pdfs = dict(pool.map(pages, decks))
    subprocess.run(['node', str(HERE / 'shoot.mjs'), str(out), str(args.width), *map(str, decks)], check=True)
    for deck in decks:
        previews = sorted((out / deck.stem).glob('preview-*.png'))
        info = json.loads((out / deck.stem / 'preview.json').read_text())
        scores = sheet(deck.stem, pdfs[deck.stem], previews, info, out / f'{deck.stem}-sheet.png', args.width)
        known = [s for s in scores if s is not None]
        mean = sum(known) / len(known) if known else 0
        note = '' if len(pdfs[deck.stem]) == len(previews) else f'  ({len(pdfs[deck.stem])} PDF pages, {len(previews)} slides)'
        (out / deck.stem / 'scores.json').write_text(json.dumps({'mean': mean, 'slides': scores}))
        print(f'{deck.stem}: mean difference {mean:.2f}{note}  ->  {out / (deck.stem + "-sheet.png")}')


if __name__ == '__main__':
    main()
