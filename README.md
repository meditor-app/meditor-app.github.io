<img src="icons/icon.svg" width="72" align="right" alt="">

# meditor

Edit the Markdown files of your GitHub repositories in the browser: the source on one side,
the rendered page on the other, and a commit (or a pull request) when you are done. The
repository's other text files — code, configuration, `.gitignore`, `Makefile` — can be
edited too, with syntax colours. In the spirit of [prose.io](https://prose.io), as one
static page.

**→ <https://meditor-app.github.io/>**

![meditor editing its own README: the file list, the Markdown source and the rendered page side by side](docs/screenshot.png)

No installation, no dependencies: the page talks to `api.github.com` directly from your
browser. The only server-side piece is a tiny relay that completes *Sign in with GitHub*.

## Using it

- **Open a repository** with *open…* (`Ctrl+O`): pick one of yours, or paste a GitHub URL or
  `owner/name`. A link to a file (`https://github.com/owner/name/blob/main/docs/x.md`) opens
  that file, a link to a directory its README (or another Markdown file in it). A repository
  opens on its README (or another Markdown file). The file list on the left shows all the
  branch's files (*md* shows the Markdown ones only); switch branches above it (a file the
  other branch lacks gives way to its README), create a file with *＋ new*. Hover over a
  file for *✎* (rename or move it) and *✕* (delete it): each is one commit to the branch, and
  the file's draft and its place among the recent files go with it. *filter files* matches
  as `Ctrl+P` does (`gdmd` finds `docs/guide.md`), the best first, the matched letters marked.
  By keyboard the list is one `Tab` stop: `↑` / `↓`, `Home` / `End` move in it, `→` opens a
  directory (or goes into it), `←` closes it (or goes up to it), `Enter` opens a file, `F2`
  renames it and `Delete` deletes it; `↓` in the filter goes into the list.
- **What can be edited**: any text file up to 2 MB in UTF-8 (committed with the line endings
  and byte-order mark it had). Markdown is edited beside its
  rendered page, with the formatting toolbar; any other text file takes the whole width, with
  syntax colours if its language is one meditor knows (by its extension, its name —
  `Makefile`, `Dockerfile`, `.gitignore`, `.editorconfig`… — or a script's `#!` line):
  JavaScript/TypeScript (JSX, TSX), JSON, YAML, TOML, INI, shell, Python, Ruby, Lua, SQL,
  C/C++, C#, Java, Kotlin, Swift, Go, Rust, HTML/XML/SVG (with the scripts and styles in a
  page), CSS/SCSS/Less, Makefile, Dockerfile, diff. Others (`.txt`, `.csv`, `LICENSE`) are
  plain text. There, `Tab` indents by the file's own unit (spaces or a tab) and `Enter`
  keeps the line's indentation. Files that are not text — images, archives, fonts, PDFs,
  anything with NUL bytes or not in UTF-8 — and larger ones are listed, greyed out: clicking
  one does nothing, and the ↗ beside it opens it on github.com in a new tab.
- **Tabs**: every document you open — from the file list, `Ctrl+P`, the recent files, a link
  in the rendered page, the *open…* dialog or the address — gets a tab above the panels (one
  open already comes to the front), so you can edit several at once, from any repositories
  and branches. Each tab keeps its caret, selection, scroll positions and undo history
  (`Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+Y` are the tab's own), and its rendered page for a while.
  A ● marks a file with changes not committed (or not saved to its file). Switch with a click,
  `Ctrl+Tab` / `Ctrl+Shift+Tab` or `Ctrl+PageDown` / `Ctrl+PageUp` (a browser keeps some of
  these for its own tabs; the installed app gets them all), `Alt+1`…`Alt+9` (`^1`…`^9` on a
  Mac, also `⌥⌘→` / `⌥⌘←`), 9 being the last; or `Tab` to the tabs, `←` / `→` (`Home`,
  `End`) to one and `Enter`. × or a middle click closes a tab (in the installed app also
  `Ctrl+W`; `Delete` on a focused tab): its draft stays, and the file opens with it again. Closing the
  last shows the scratchpad (*＋* brings back a closed scratchpad). The tabs are this window's:
  a reload brings them back (each read again only when shown), and a new window or the app
  started again begins with the last window's. A file whose draft another window changes
  meanwhile offers that window's text when its tab is next shown. On a phone the tabs are a
  list of the open documents above the panel, with × beside it.
- **Edit** on the left, read on the right. The two panels scroll together (*sync scroll*, in
  the rendered panel's settings);
  links between documents of the repository open in the editor, and images from the
  repository show, private ones included. Tick a task box in the rendered page and the
  `[ ]` in the source ticks with it. Double-click a word in the rendered page and the cursor
  goes to it in the source (on a phone, the source is shown).
  - **Paste or drop an image** into the source: it goes next to the document
    (`images/<document>-1.png`, or the dropped file's own name), its link goes in at the
    cursor, and it is committed with the document, in the same commit. Until then it is
    kept with the draft in this browser; delete the link and it is left out.
  - **Paste a link onto text**: select some words and paste a URL (`http://` or
    `https://`) and they become `[the words](url)`. Pasted onto a link that is there already
    — some or all of its text selected, the whole `[text](url)`, or just the cursor in its
    text — or into an `<https://…>` autolink, it replaces the link's URL (its title stays).
    Pasted over a bare URL, or inside code, it just replaces the selection. (Reference
    links, `[text][ref]`, are left as they are: their URL is elsewhere.)
  - **Paste formatted text as Markdown**: what you copy from a web page, Google Docs or Word
    goes in as Markdown — headings, bold, italic, struck, code and code blocks (with their
    language), links, images, lists (nested, numbered, tasks), quotes, tables, rules and line
    breaks; styles, scripts and the editors' own markup are left out, and characters that
    Markdown would read are escaped. `Ctrl+Shift+V` (`⌘⇧V`) pastes the plain text instead,
    as does a paste into a code block or of text without formatting; `Ctrl+Z` takes a paste
    back out in one step. Other text files always get the plain text.
  - **Links complete themselves**: after `](` (or `![…](`, `[name]: `, `<img src="`) the
    repository's files are listed, relative to the document, directories first (images
    first for an image); after `#` the anchors of the document's headings, or of another
    document's if this browser has a draft of it. `↑` / `↓` choose, `Enter` or `Tab` (or a
    click) takes one, `Esc` closes the list, `Ctrl+Space` opens it. The status bar counts
    the links and images that lead to no file of the branch, or to no heading: click the
    count to go to the next one.
  - **More completes itself**, in the same list with the same keys: `:` and two letters list
    emoji shortcodes, each with its emoji (`:tada:` goes in, as GitHub writes it; not in
    code, a URL, `10:30` or `Note: this`); `[^` the document's footnotes (at a line's start,
    the ones referenced but not yet defined); `[text][` its reference labels, matched as
    CommonMark matches them. In a jimbeamer deck, `@` at a line's start lists its
    directives, and `\` with a letter the deck's own macros (`\newcommand`, `\def` …) and
    jimbeamer's. `Ctrl+Space` asks with less typed (`:` or `\` alone).
  - `Ctrl+B` bold, `Ctrl+I` italic, `Ctrl+E` code, `Ctrl+K` link, `Ctrl+1/2/3` headings
  - `Enter` continues a list or a quote (on an empty item it ends the list; in a fenced code
    block it keeps the line's indentation instead); `Tab` / `Shift+Tab` indent and outdent
  - **Tables**: in a table, `Tab` / `Shift+Tab` go to the next / previous cell (selecting
    its text) and pad the columns to line up; `Tab` in the last cell adds a row, as does
    `Enter` at the end of the last row, and `Enter` on an empty last row leaves the table
    (`Shift+Enter`, and `Enter` anywhere else, just break the line). The *table* button,
    with the cursor in a table, offers *format table* (pad the columns, counting wide
    characters such as 日本 as two, and keeping the `:--`, `:-:`, `--:` alignment), *add row
    below*, *add column after*, *delete row* and *delete column*; elsewhere it inserts a new
    table. A `|` inside a cell, code included, is written `\|`, as on GitHub. Pasted tables
    come in padded too.
  - **Go to a file or a heading** with *go to…* (`Ctrl+P`, `⌘P` on macOS): type some
    letters of a file's name, in order but not necessarily together (`dset` finds
    `docs/setup.md`), and `Enter` (or a click) opens it; the recent files come first. Start
    with `#` (or `@`, or choose *headings*) to go to a heading of the open document instead:
    the cursor goes to it, and both panels scroll there. `↑` / `↓` choose, `Esc` closes.
    Files that are not text are left out; with no repository open, the recent files are
    listed.
  - `Ctrl+F` (or *find*, the magnifier in the source panel's header) finds in the source,
    `Ctrl+H` also replaces: `Enter` / `Shift+Enter` (or `F3`)
    for the next / previous match, toggles for matching case, whole words and regular
    expressions (`Alt+C`, `Alt+W`, `Alt+R`; the replacement may use `$1`); *replace all*
    is undone by one `Ctrl+Z`. On macOS: `⌘F` finds, `⌥⌘F` replaces, `⌃⌥C`, `⌃⌥W`, `⌃⌥R`
    toggle the options (`Ctrl+H` stays delete-backward)
  - the source panel's settings are in the menu under the gear (⚙) in its header, each with a
    line that says what it does, ticked while on, and remembered:
  - the Markdown in the source is lightly coloured, and the code in fenced blocks in its
    language (` ```js `); *colours* turns it off
  - *autocorrect*, unticked, keeps what you type as typed: no smart
    quotes or dashes, no text replacements (macOS's "omw" → "On my way!"), no
    autocorrection, which would corrupt Markdown and LaTeX. Spelling is still underlined,
    and a suggestion picked from the context menu still goes in
  - *line numbers*: each line of the source
    numbered where it begins, however it wraps, the caret's line (the status bar's *Ln*)
    picked out; a click on a number selects its line, a drag the lines it passes over
  - *change marks*: beside the source's lines (between the numbers and the text, or at the
    text's edge with the numbers off), what changed since the file was opened, saved or
    committed, as VS Code and GitHub's editor mark it: a solid green bar for lines added, a
    dashed blue one for lines changed (over all the rows a line wraps onto), a red triangle
    between two lines where lines were removed. A repository's file is compared with its text
    on GitHub, a file on this computer with the file as last opened or saved; the scratchpad
    alone, and a new file, have no marks. A click on a mark shows the old lines, with *revert*,
    which puts them back (`Ctrl+Z` undoes it), and ↑ ↓ to the previous and next change; from
    the keyboard, the palette's *next change*, *previous change* and *show the change at the
    caret*. The marks are worked out once typing pauses, so they follow an edit a moment later
  - *vim keys*: Vim's keys in the source (off unless ticked; with a
    keyboard). The source starts in normal mode, with a block cursor; `i`, `a`, `o`… type as
    usual (link completion, autocorrect and input methods too) until `Esc` or `Ctrl+[`. The
    line under the source shows the mode, the keys of a command being typed, and is the
    command line for `:`, `/` and `?`; the first time vim is turned on, it says there how
    to type and where to turn it off, until a key goes to vim. A command and what it typed are one undo step (`u`,
    `Ctrl+R`, and `Ctrl+Z` as ever). meditor's own shortcuts (`Ctrl+S`, `Ctrl+P`, `Ctrl+F`,
    `Ctrl+Z`, `Ctrl+C`…, and `⌘` ones) keep working; vim takes `Ctrl+R`, `Ctrl+D`, `Ctrl+U`
    and `Ctrl+[`. A drag of the mouse, and select all (`Ctrl+A`), select in visual mode. What
    it has:
    - modes: insert (`i a I A o O gi`), visual (`v`, `V`, `gv`, `o`), replace (`r`, `R`)
    - motions, with counts: `h j k l w W b B e E ge gE 0 ^ $ g_ _ + - | gg G {n}G f F t T ; ,
      % {n}% { } H M L`, `/ ? n N * #`, `Ctrl+D` `Ctrl+U`, `zz zt zb`
    - operators, with motions, counts and text objects: `d c y > < g~ gu gU`, and `dd cc yy >>
      << D C Y x X s S J gJ ~ p P gp gP .`; objects `iw aw iW aW i" a" i' a'`, ``i` a` ``,
      `i( a( ib ab i[ a[ i{ a{ iB aB i< a< ip ap`; in visual mode also `u U ~ r J p`
    - registers: `"a`–`"z` (`"A`–`"Z` append), `"0` (the last yank), `"1`–`"9` (deletes of
      lines), `"-`, `"_`, and `"+` / `"*`, the system clipboard
    - ex commands: `:w` (what `Ctrl+S` does), `:q` (closes the tab; its draft stays), `:wq`,
      `:x`, `:{n}`, `:[range]s/pattern/replacement/[gin]` (ranges `%`, `n,m`, `.`, `$`,
      `'<,'>`; `&`, `\1`, `\r`, `\u`, `\U`… in the replacement), `:&&`, `:[range]d`, `:y`,
      `:>`, `:<`, `:j`, `:noh`, `:reg`, `:set nu` / `nonu` (the line numbers), `ic`, `scs`
    - search patterns are JavaScript regular expressions (as in the find bar), with Vim's
      `\<`, `\>`, `\c` and `\C`
    - not there: visual block mode (`Ctrl+V`), macros (`q`, `@`), marks (`m`, `` ` ``,
      `'`), the jump list (`Ctrl+O`, `Ctrl+I`), `gj`/`gk` by screen rows (they move by lines),
      `it`/`at`, `Ctrl+A`/`Ctrl+X`, insert mode's own keys (`Ctrl+W`, `Ctrl+R`…), `:s`'s `c`
      flag, search highlighting, `.vimrc` and mappings
  - on a desktop narrower than 1400 px, *share* and *find* are their icons alone (their names
    in a tooltip), so that a long document name has room; on a phone, the panel's header keeps
    the document's name, *share* and a *⋯* menu, which holds *find and replace*, *draft
    history*, a repository file's *file history* and the settings above
  - the rendered panel's gear holds *sync scroll* and, for a jimbeamer deck, *step overlays*:
    on, a frame's slides one at a time, as in the PDF; off (the default), all at once, marked
    where they are (on a phone, which shows one panel at a time, neither)
  - *source / both / rendered* choose the panels; *files* hides the file list; drag the gaps
    between panels to resize them (double-click to reset); once the source and the rendered
    page are no longer equally wide, a button after *rendered* (and *make the source and the
    rendered page equally wide* in the command palette) makes them so again
- **Rendering**: *meditor (live)* renders as you type, GitHub-flavoured: tables, task lists,
  strikethrough, autolinks, footnotes, alerts (`> [!NOTE]`), front matter, emoji shortcodes
  (`:tada:`), syntax colours in code blocks (the languages above), and HTML (sanitised much
  like GitHub does). Images are shown from `https:` addresses (and the repository's own),
  not from plain `http:` ones, which the page's security policy blocks.
  Math (`$…$`, `$$…$$`, ```` ```math ````) is typeset as close to LaTeX as a browser gets
  without TeX: the TeX becomes MathML, which the browser lays out (stacked fractions,
  radicals, limits under a sum in display, stretchy brackets, matrices, `aligned`), with
  TeX's spacing, in LaTeX's own maths font (Latin Modern Math); its source is the tooltip.
  As with GitHub's MathJax, a `\newcommand` (`\renewcommand`, `\def`, `\DeclareMathOperator`
  …) in one formula holds for the formulas after it on the page.
  Mermaid diagrams are shown as their source, set apart: GitHub draws them with a script this
  page does not load. *GitHub (exact)* asks GitHub to render it, which is exactly what
  github.com shows but costs one API request per pause in typing; its maths and diagrams are
  left to github.com's own scripts, so they are shown as here (typeset, and as source).
- **jimbeamer decks and documents** — Markdown for LaTeX Beamer slides, or (with
  `documentclass: article`, `report`, `book`, …) for a LaTeX document, written for
  [jimbeamer](https://github.com/ondrik/jimbeamer) (0.6) — are told by their name (`.jimd`),
  by the modeline `<!-- vim: set filetype=jimbeamer: -->`, or by what only jimbeamer has in
  the first 80 lines outside code: a line opening with an `@directive` or `@end` (a
  document's `@abstract` among them), a `===` line, a `\pausex` (as jimbeamer's own vim files
  tell them; `documentclass:` alone is not enough, since pandoc reads it too). Their source
  is coloured as that vim file colours it: the metadata blocks, `{.fragile #label}`,
  `@directives`, raw LaTeX and maths, `==highlight==` and its green `=+=` and red `=-=`,
  `[text]{.macro}`, footnotes, `%` comments. *jimbeamer* (chosen by itself for these files;
  the choice is remembered apart from Markdown's) shows a deck as its slides, in the shape
  (`aspectratio: 16:9` or `169`) and type size its metadata asks for: the title page, the
  outline, section slides, frame titles, blocks and theorems, columns, notes, footnotes at
  the foot of the slide, the branch of `@if` / `@ifnot` the metadata selects (the other one
  dimmed), maths typeset as Markdown's is, pipe tables ruled as booktabs rules them (across
  the line, wrapping, when a row is wider than 72 characters), and the common LaTeX macros and
  environments (tables, lists, `align`). Overlays are shown all at once by default: `\pausex`
  and overlays (`@only<2->`) are marked where they are, not played. *step overlays*
  in the rendered panel's settings (there for a deck, and remembered) plays them as the PDF does,
  a frame's slides one at a time: `\pause`, `\only` (no room taken when hidden), `\uncover`,
  `\onslide`, `\visible`, `\invisible`, `\alt`, `\temporal`, `\alert<2>` and `\textbf<2>`,
  `\item<2->` and `[<+->]`, `@only` / `@uncover` / `@block<2>` …, with beamer's specifications
  (`2`, `2-`, `-3`, `1,3`, `+-`, `.(1)`, `| alert@+`). A frame with overlays gets a small
  ‹ 2/4 › on its corner (not printed or exported), and ← → or PageUp / PageDown step the frame
  in the middle of the preview when the preview has the focus; a frame starts at its last
  slide, and keeps the slide chosen while you type. **present** (the toolbar's ▶ button
  for a deck, F5, or the palette) shows the slides full screen (over the whole window where
  the browser refuses that), one at a time, as large as the screen allows at the deck's
  shape, from the slide the caret is in: → Space PageDown Enter or a click step on, overlays
  included; ← Backspace PageUp step back; Home / End; a swipe on a phone; N shows a strip with
  the slide's number, the time since the start and its `@note` (not on the slide); Esc, or
  leaving full screen, ends it with the preview at the slide shown last. A document is shown as Markdown is (the preview's
  colours, type and width; printed, on portrait pages), with what its class makes of it:
  `\maketitle`'s block, the `@abstract`, the contents (`toc: true`),
  numbered sections (chapters in a book), numbered theorems and figures, columns side by side,
  `@note` as a box, footnotes at the end, and the words of its `lang:` ("Obsah", "Obrázek 1"). What
  jimbeamer refuses or reports is marked where it is: a `===` slide block in a document, and
  what only a slide means there (`\pause`, `\alert`, `@only`, an overlay such as `\item<2>`,
  `\begin{frame}`; the conversion would stop at them, writing nothing), a footnote with no definition, one in a heading (left out).
  The deck's own macros are LaTeX's: `\newcommand`, `\renewcommand`, `\providecommand` (with
  `[n]` arguments and a `[default]` for the first), `\DeclareMathOperator`, `\def` (plain
  `#1#2` parameters) and `\let`, written in `header-includes`, in `@preamble` blocks or in the
  body, are expanded in maths and in prose alike (a `\renewcommand` of a known command wins).
  As in LaTeX, a definition holds from where it is written to the end of its frame (in a
  document, its environment; `\gdef` beyond), one in a formula for that formula only, a macro
  used before its definition is unknown, a second `\newcommand` and a `\DeclareMathOperator`
  outside the preamble are errors, and a definition line shows nothing. What jimbeamer and
  LaTeX make of a definition in the body is marked: a `[2]{(#1, #2)}` that jimbeamer reads as a
  bracketed span (so LaTeX gets `\newcommand{\pair}2`), and a `#1` in a frame that is not
  `{.fragile}` (LaTeX stops there: write `##1`, or define it in `@preamble`). A macro that never
  stops (`\def\a{\a\a}`), or makes too much, is an error in its place: expansion stops at 100
  levels and 20,000 tokens. Not read: delimited parameters (`\def\a#1.{…}`), `\edef`'s
  expansion of its body (it is a `\def` here), `\newenvironment`, `\makeatletter` names, the
  meaning of LaTeX's own commands (a `\newcommand` of one LaTeX already has is not refused).
  Other LaTeX it does not know (a macro from a package, a `tikzpicture`) is shown as it is
  written; a slide whose content would not fit is marked. A slide looks as beamer sets it,
  measured against jimbeamer's PDF (`tests/fidelity`): Latin Modern Sans at beamer's sizes
  (in its design for each size), its margins, bullets, numbered squares, blocks, theorems,
  tabulars and title page, the body centred as beamer centres it (a frame too full set under
  its title, running off the bottom), and beamer's themes as their parts make them: the colour
  themes (`colortheme`, read with the theme's own), the font themes (`fonttheme`), the inner
  themes' blocks and the outer themes' frame titles, headlines and footlines (infolines,
  miniframes, smoothbars, split, shadow; metropolis; a sidebar or tree theme approximately).
  Overlays are all shown, marked, laid out as the last overlay is; `align`, `gather` and their
  kin are numbered a row. LaTeX's space is kept, to scale:
  `\vspace` (a line of its own puts it between paragraphs), `\hspace` (both starred, negative
  too), `\vfill` (pushing what follows down the slide), `\hfill` (to the end of its line),
  `\smallskip`/`\medskip`/`\bigskip`, `\\[len]`, `\newline`, `\quad` & co., `\rule`,
  `\phantom`, in any unit, `\baselineskip`, `0.5\textwidth` & co., or glue at its natural size
  (`1em plus 2pt`; in a document, in ems of its type); a length it cannot read (`\mylen`) is
  shown as written. It approximates what `jimbeamer --pdf` makes — the PDF is the judge.
- **LaTeX files** (`.tex`, `.ltx`) are rendered beside their source too, by a LaTeX reader of
  meditor's own (no TeX engine runs here: it is best effort, made to make an article, a
  report or a thesis chapter readable, not to match the PDF). It reads the preamble (the
  class: chapters or not; babel's or polyglossia's language — English, Czech and Slovak words
  such as *Obsah*, *Obrázek*, *Důkaz*; `\title`, `\author`, `\date`; `\newtheorem`;
  `\newcommand`, `\def`, `\let`, `\DeclareMathOperator`, `\newenvironment`, xparse's
  `\NewDocumentCommand` and `\NewDocumentEnvironment` (arguments `m o O{…} s t d D g G r R`, with
  `\IfNoValueTF`, `\IfValueTF`, `\IfBooleanTF`), `@` in names between `\makeatletter` and
  `\makeatother`, used in text and maths; `\xspace` adds its space),
  and in the body: paragraphs, accents (`\v{c}`, `\'e`, `\r{u}` …), quotes, dashes, ties,
  `\textbf` and the other fonts and `{\bf …}` switches, sizes, `\verb`, footnotes (at the end, a
  report's at each chapter's), `\url` and `\href` (safe links only), headings numbered as LaTeX
  numbers them (`\part` to `\paragraph`, starred ones not, `\appendix` in letters), a linked
  `\tableofcontents`, `\listoffigures`, `\label` and `\ref`, `\eqref`, `\autoref`, `\cref`,
  `\pageref` (forward too; an unknown one is `??`), itemize, enumerate (1. (a) i. A., enumitem's
  `label=`), description, quote, verse, center, minipage, verbatim, lstlisting and minted
  (coloured when the language is known), theorems and proofs (∎), figures and tables with
  numbered captions and subfigures, `\includegraphics` (from the repository, next to the .tex
  file; with no extension, the one the repository has; a PDF or EPS image, which a browser
  cannot show, as a box with its name), tabular and its kin (rules, `\multicolumn`, booktabs),
  the bibliography (`thebibliography` and `\cite`; BibTeX's `\bibliography{refs}`, below), and maths through the same typesetter as
  Markdown's (`$…$`, `\[…\]`, equation, align, gather, multline, eqnarray, numbered, with
  `\tag` and `\nonumber`).

  A main file's chapters are read in its page: `\input{chapter}` (and TeX's `\input chapter`),
  `\include` (a page break; `\includeonly{a,b}` in the preamble leaves the others out, as a faint
  box), `\subfile` (the subfiles package: the body of the subfile's document, its preamble
  not), and the import package's `\import{dir}{file}`, `\subimport` and their `-from` kin, nested
  (a chapter may include others). Everything runs through them as through one file: numbers,
  labels and references, the contents, footnotes, the bibliography, and macros (the main
  preamble's apply in the chapters, a chapter's from where it is defined on). Paths are TeX's:
  from the main file's directory whatever file the command is in (within an `\import`, from the
  import's directory first; `\subimport`'s from the current one), `.tex` added to a name
  without an extension, never above the repository's root. Each file comes from the same
  repository and branch, as you see it: its tab's text if it is open in one (switch back to the
  main file and its page follows), else your draft of it, else the branch's, read from GitHub
  once (by its blob, kept in this browser like the files you open: opening the document again
  reads nothing) and only if the file list has it — nothing is read that no include reaches.
  While a chapter is being read its place says so; a file the repository does not have is a
  box marked *not found*, a file that includes itself (or files nested more than 16 deep) a
  marked error. A chapter's blocks scroll with the line of its `\input` in the source, and a
  double-click on one opens that chapter at its line. A file on this computer, or a shared
  text, has no repository: there `\input` and `\include` are links that open the file. A
  chapter file opened on its own is rendered alone, without its main file's macros and numbers.

  A package or class of the repository's own is read for its definitions:
  `\usepackage{mymacros}` (with options, several at once, `\RequirePackage` in a package) reads
  `mymacros.sty` if the repository has it next to the main file (as TeX finds it) or at its
  root, once; `\documentclass{mythesis}` reads `mythesis.cls`, and its `\LoadClass{report}`
  gives the document report's chapters. As TeX reads a package, `@` is a letter in it; its
  macros, environments, `\newtheorem`s and `\newif`s apply to the document, its text shows
  nothing, and its redefinitions of what the reader does itself (a class's `\section`,
  `\maketitle`, `\thesection`, the abstract) are not taken. A standard package (`amsmath`,
  `hyperref`, …: not in the file list) is no file of the repository's: nothing is read for it and
  nothing shown. Conditionals (`\ifdefined`, `\if@draft` … `\fi`) are not evaluated: the
  definitions in both branches are made, the last one standing.

  BibTeX's bibliography is made in the page: `\bibliography{refs,more}` (and biblatex's
  `\addbibresource{refs.bib}` with `\printbibliography`) reads its `.bib` files as a chapter is
  read (from the main file's directory, `.bib` added; your tab's text, your draft, or the
  branch's, once), and lists in its place the entries the document cites (`\nocite{key}` adds
  one, `\nocite{*}` all) in one plain style: authors, title, journal or proceedings in italics,
  volume(number), pages, publisher, year, the DOI and URL as links. `\bibliographystyle` sets the
  order and the labels: sorted by author, year and title (plain, abbrv, alpha, splncs04 …) or as
  cited (unsrt, ieeetr, IEEEtran …); numbers, alpha's `[Len21]`, or none in an author–year list
  (plainnat, apalike …, and biblatex's `style=authoryear`); first names in full (plain),
  as initials (abbrv, ieeetr) or "Lengál, O." (splncs04). The reader is BibTeX's: `@string`s and
  `#`, `{…}` and `"…"` values, months, "Last, First" and "First von Last" names, accents and
  other TeX in the fields, `{Protected}` capitals (plain lower-cases the rest of a title),
  `crossref`; a broken entry is skipped. Each citation is a link to its entry, and its tooltip
  is the entry in full; `\citet` (Author [1], or Author (2021)), `\citep`, `\citeauthor`,
  `\citeyear`, `\textcite`, `\parencite`, `\autocite`, several keys, notes before and after; a
  key no entry has is LaTeX's **[?]** (its tooltip names it). Under the heading (References, or
  Bibliography in a book; Reference and Literatura in Czech) the `.bib` files it comes from are
  links that open them here, and a file that is missing says so. If the repository has the
  `.bbl` BibTeX made of the main file (`thesis.bbl`, committed), that is what is listed: what
  LaTeX prints, exactly, natbib's author–year labels included.

  **TikZ pictures** are drawn, as SVG, for what automata and simple diagrams use (in a figure,
  `\input` from a `.tikz` file, in `\resizebox` or `\scalebox`, or `\tikz` in a line):
  `\draw`, `\path`, `\fill`, `\filldraw`, `\node`, `\coordinate`, `\foreach` (nested; lists,
  `1,...,5` ranges, `\x/\y`, `count`), scopes, `\tikzset` and `\tikzstyle` (in the preamble
  too), `\definecolor`; coordinates in cm or with units, polar `(30:2)`, nodes and their
  anchors (`q0.north`, `q0.30`), `+(…)` and `++(…)`, `(a |- b)`, calc's `($(a)!0.5!(b)$)`;
  `--`, `-|`, `|-`, `.. controls ..`, `to` and `edge` (`bend left`, `in`/`out`, `looseness`,
  `loop above` …), `circle`, `ellipse`, `rectangle`, `arc`, `grid`, `cycle`, and nodes on
  paths (`midway`, `pos`, `above` …, `auto` and `swap`, `sloped`); circle, rectangle and
  ellipse nodes (`draw`, `fill`, `text`, `inner sep`, `minimum size`, `rounded corners`,
  `font=\small`, `align` with `\\`, `label`); the automata library's `state`, `initial`
  (`initial text`, `initial where`) and `accepting` (a double circle, or `by arrow`); the
  positioning library's `right=of q0`, `above right=2cm of q0`, `on grid`, and the old
  `right of=`; arrow tips (`->`, `<->`, `-latex`, `-{Stealth}`, `>=stealth`, `shorten >`),
  line widths, dashes, opacity, `scale`, `x`, `y`, shifts and `rotate`. Lines meet a node at
  its border, a label sits beside its edge as TikZ puts it. A node's text is set from its
  LaTeX (maths italic, `q_{12}`, Greek and symbols); its width is estimated, not measured.
  Black is the page's ink and white its ground, and red, blue, green, orange and violet are
  the theme's own, so a picture reads in the dark theme too; a colour mixed with white
  (`blue!20`) is that colour, translucent. Not drawn: `\matrix`, pics, plots, `let`,
  decorations, shadings, clipping, `tikz-cd`, pgfplots; a picture that is mostly that keeps its
  placeholder, one that is partly that is drawn and says so in its tooltip. The TikZ renderer
  (`src/tikz.js`) is loaded only when a document has a picture.

  What it does not know degrades: an unknown command shows its
  arguments' text (dotted, its name in the tooltip), an unknown environment its content, a
  picture it cannot draw a placeholder; a missing `\end` runs to the end as in LaTeX, a stray one is marked. The
  source is coloured as LaTeX (commands, environments, maths, comments), and the Markdown
  toolbar is hidden.
- **Download and export**: *download* (an icon on a phone) saves the file as it is; for a
  Markdown or LaTeX file it opens a menu with the file, *web page (.html)* and *print or
  PDF…*. The web page is one file with the rendered page, styled as here (light, or dark
  when the reader's system is), with no scripts: links into the repository point to
  github.com, a public repository's images to their raw URLs, and a private one's images
  (and pasted images not yet committed) are put into the file itself. Mermaid diagrams are
  in it as their source, as in the live preview. *Print or PDF…* prints the rendered page
  alone, in light colours whatever the theme, without splitting code blocks, tables or
  images across pages. A jimbeamer deck (shown as its slides) prints on landscape pages,
  one slide per page, each as large as fits the page and centred (a jimbeamer document, on
  portrait pages like any other); the browser's print
  dialog saves it as a PDF too.
- **Share a link**: the share icon beside *on GitHub ↗* copies a link to the file — a
  *meditor link* that opens it here (with its branch, unless that is the default one), or
  the *GitHub link* — and, with the caret further down, links to that line (meditor puts the
  caret there; GitHub's link goes to the heading above it, in a Markdown file). On a phone or
  tablet the system's share sheet takes the link instead. A private repository's links work
  only for those who can read it, and the menu says so.
- **Share the text itself**: *link with this text* in the same menu, for any document (the
  scratchpad, a local file, a new file, your unsaved edits), puts the text, compressed, in
  the link's `#` part, which the browser never sends to a server. Whoever opens it gets the
  text in a tab of its own (never over anything open), kept in their browser until they
  *save as…* or *download* it, with a button that opens the repository's file it came from
  beside it. The menu says how long the link is: some chat apps and mail cut links longer
  than about 8 000 characters, and browsers will not open ones over 2 MB. Anyone with the
  link can read the text, even from a private repository. A README of 40 kB makes a link of
  about 23 000 characters.
- **Commit** with *commit…* (`Ctrl+S`): see the changes, write a message, and commit straight
  to the branch, or to a new branch with a pull request opened for you. If the file changed on
  GitHub meanwhile, GitHub refuses the commit rather than lose that change; *merge with
  GitHub's version* puts your changes on top of the latest version (see *Drafts* below), and
  you commit again.
- **Several files in one commit**: the commit dialog lists every file of the branch with a
  draft in this browser. The open one is checked; check the others to commit them with it
  (each with its own diff, pasted images and line endings), in one commit and one pull
  request. A draft made before its file changed on GitHub is not offered there: open it
  first, and merge it with GitHub's version.
- **Propose a change** to a repository you cannot push to: *fork and propose* forks it to
  your account (or uses the fork you have), commits the file to a new branch of the fork and
  opens a pull request. meditor then goes on in the fork, on that branch, so what you commit
  next goes to the same pull request. Signed in with GitHub, meditor must be installed on the
  fork too (or on all your repositories); if it is not, it says so and links to the page
  where you add it.
- **Drafts**: unsaved changes are kept in your browser, per file and branch, until committed —
  close the tab, come back, they are still there (the file list marks them with ●). If the
  file changed on GitHub since, *merge with GitHub's version* merges the two, as git does:
  changes to different lines both go in, and where both changed the same (or neighbouring)
  lines the text gets a conflict, `<<<<<<< mine` … `=======` … `>>>>>>> GitHub (1a2b3c4)`.
  The banner counts the conflicts and *next conflict* selects one; meditor commits only once
  none is left. (*Ctrl+Z* undoes the merge.)
  - **Keeping them**: drafts are stored as you type, and at once when the page goes into the
    background (a phone may close it there without warning). A browser may clear a site's
    data when it runs short of space (Safari also after weeks unused), unless the site may
    keep it. Once there is a draft, meditor asks the browser to keep its data (*persistent
    storage*; Firefox asks you); if it says no, meditor asks again a week later, or when it
    runs as an installed app. The account dialog (*sign in*, or your name, top right) says
    which it is, and has a button to ask again.
  - **History and the bin**: while you edit, meditor keeps the draft as it was every five
    minutes (the last 12 versions), and before a merge, a restore or another tab's text
    replaces it. *Discard* (and *discard it* for a draft made before the file changed on
    GitHub, or deleting a file that has a draft) puts the draft into a bin, with its pasted
    images, for 30 days; the message that says so has an *undo*. The clock button above the
    source (or *draft history & bin…* in the account dialog) lists the open document's
    versions — *changes* shows what restoring one would change, *restore this version* puts
    it in the editor, and `Ctrl+Z` takes it out again — and the bin, across files: open the
    file, restore its draft (a draft there now takes its place in the bin), or delete it for
    good. A committed draft does not go into the bin (it is on GitHub); its versions go 30
    days later. Renaming or moving a file takes its versions along, as it does its draft;
    what is in the bin stays under the old path, where it was discarded. All of it stays in
    this browser (IndexedDB).
  - **The file's history on GitHub**: *file history* (in the command palette, `Ctrl+P` then
    `>`; *the file's commits…* in the draft history dialog; the ⋯ menu on a phone) lists the
    commits of the branch that changed the open file, newest first, 30 at a time (*older
    commits* for more): each one's message, author, date and short SHA, a link to it on
    GitHub. `↑`/`↓` (`Home`, `End`, `PageUp`, `PageDown`) choose one, `Esc` closes. For the
    chosen commit, *its changes* shows what it changed in the file, *against now* what
    restoring it would change in the text now, *its text* the file as it left it; *restore as
    draft* puts that text in the editor as an edit — `Ctrl+Z` takes it out again — which
    becomes the draft, to commit or not: nothing is committed by itself. Where GitHub's list
    ends, meditor looks at the oldest commit: if it renamed the file, *older commits, as*
    the old name goes on under it; otherwise the line under the list says the file
    was added there (or that a rename may not be followed, when GitHub does not say). A
    commit that deleted the file says so; a version that is not text, or too large, is not
    shown. A file not committed yet has no history. The versions read are kept while the
    dialog is open (by commit, and their texts by blob SHA), and nothing of them after.
  - **Export and import**: *export drafts* in the account dialog downloads every draft, the
    scratchpad and the pasted images as one file, `meditor-drafts-YYYY-MM-DD.json` (nothing
    of your sign-in), to keep aside or to carry to another browser; *import drafts…* there
    reads one, and shows what it holds beside what you have: new, identical, or different
    from your draft (with the changes). New ones come in; a different one only if you tick
    it, and yours then goes into the bin.
- **Backups on GitHub** (optional, per repository, off until you turn it on): drafts live in
  this browser only, so a lost or wiped computer loses them. *back up drafts…* at the top of
  the file list (offered for repositories you can push to; the first draft of a private
  repository suggests it once) turns on backups of that repository's drafts in this browser. What is
  written, and where:
  - one ref per browser and repository, `refs/meditor/drafts/<id>` — not a branch, so
    github.com lists it nowhere and nothing runs on it. `<id>` is a random name of this
    browser (not of your account); the dialog shows it, and lets you name the browser
    ("Chrome on Linux" by default). Should GitHub refuse such a ref, the branch
    `meditor-drafts/<id>` is used instead, and the dialog says so. Your branches are never
    touched.
  - each backup is a commit on that ref, on top of the previous one, holding
    `manifest.json` (the browser's id and name, and per draft its branch, path, the version of
    the file it was made on and when), the text of each draft of the repository (all
    branches) as `drafts/<blob sha>`, and the images pasted into them as `images/<blob
    sha>`. With no draft left, the manifest alone.
  - a backup follows about 10 s after a change (at most every 30 s, and when the page is
    hidden), only when signed in and online, and only when something changed. The line at
    the top of the file list says when the last one was made, or why it failed (it is tried
    again, later and later). Once each time meditor starts, it checks that the backup is
    still on GitHub: if it was deleted (or written over), it is written again, whole.

  The backups are **as private as the repository**: whoever can read it can read them. For a
  public repository that is anyone (for an internal one, everyone in the enterprise), and
  GitHub may keep the commits even after the ref is deleted: such a repository is never
  suggested, its dialog warns, and turning backups on there takes a second, explicit *yes*.
  Backups turned on before a repository was made public go on, but the dialog and the line
  in the file list (*public! · backed up …*) say so. On
  another computer with backups of the repository turned on, opening a file that has a newer
  draft there offers it: *use it*, *merge it with mine* (as git would, with conflicts marked
  `>>>>>>> draft from <name>`) or *ignore*; the dialog also lists the other devices' drafts,
  to open them. **Deleting backups**: turning backups off asks whether to delete this
  browser's ref from GitHub too; the dialog deletes another (a lost) device's backup (if
  that device is still in use, it writes its backup again when it next starts); or
  delete the ref yourself (`git push origin --delete refs/meditor/drafts/<id>`). GitHub may
  keep the commits until it collects them.
- **Without a repository** the editor is a scratchpad kept in the browser. *Open a local
  file* (below the file list, or *a file from this computer…* in the *open…* dialog,
  with a repository open too) opens a file from your computer into it, keeping what the
  scratchpad held among its earlier versions; the file's name then names the document (a
  `.jimd` file is shown as a jimbeamer deck). In Chrome and Edge, **save** (where *commit* is)
  or Ctrl+S (⌘S) writes your changes back to the file, in its own line endings: the browser
  asks whether meditor may change it, and meditor asks before it overwrites a file that
  another program changed meanwhile, and says so if the file was moved or deleted (then
  *save as…* saves it elsewhere). A ● marks changes not saved yet, and closing the window
  asks first. In other browsers, download the result.
  A file opened while the scratchpad holds one already gets a **tab of its own**, which
  saves back the same way, and is there after a reload with any unsaved changes (kept as
  its draft); closing it with unsaved changes asks first, and closed, it is forgotten (its
  unsaved text, if any, goes into the bin of *draft history…*, from where *restore* puts it
  into the scratchpad).
  The scratchpad stays the file's when you reload the page, restart the app, or open a
  repository and come back, until you open another file into it, save it as another, or
  choose *forget* in the download menu (▾); after a restart the browser asks again, at the
  first save, whether meditor may change the file. Should the scratchpad's text be replaced
  meanwhile by something else (a tab without the file, an import, a draft from the bin), it
  is no longer the file's. The scratchpad is one for all of meditor's tabs and windows, and so
  is its file: a tab that opens a file into it (or saves it as one) takes it, and the others
  let go of theirs, saying so, and take the new one if they show the same text.
  **Save as**: in Chrome and Edge, Ctrl+S in a scratchpad that is no file's yet (or the
  button that reads *commit…* for a repository's file, *save as…* there), or *save as…* in
  the download menu, asks where to save it (as `scratchpad.md`, or `.jimd` for a
  deck); the scratchpad is then that file's, and Ctrl+S saves it there. For a repository's
  file, *save as…* saves a copy on your computer, and the file stays the repository's. Other
  browsers have no such dialog: there Ctrl+S (and that button, *download* there) downloads
  the scratchpad.
- The address names the file in front (`#repo=owner/name&ref=main&path=README.md`), so it
  can be bookmarked or shared, and the back button goes back to the tab before. `&line=12`
  after it opens the file with the caret on line 12. `#text=…` is a shared text (see above):
  it opens in a tab, and the address then names that tab (`#local=…`).
- **When something goes wrong**: an error nobody expected shows a notice that stays until
  you dismiss it. Its *details…* (or the version at the right of the status bar, or
  *diagnostics…* in the sign-in dialog) lists the errors recorded in this tab, and *copy
  diagnostics* copies a report for an issue: the errors, meditor's version, the browser, the
  kind of document open (not its name), with tokens, sign-in codes and the like taken out.
  An error's message may name a repository or a file: look the report over before posting
  it. Nothing is sent anywhere.

## Installing it as an app

meditor can be installed like a desktop (or phone) application: its own window and icon,
started from the dock or the applications menu, and it opens without a network — the
scratchpad, drafts and recent files work offline; opening and committing files need GitHub.
It starts from its own copy of the site, so a new version arrives in the background: a
message then offers to reload into it (your drafts are kept).

- **Chrome, Edge** (Windows, macOS, Linux, ChromeOS, Android): the **install app** button in
  meditor's top bar, or the install icon at the right of the address bar.
- **Safari** (macOS 14+): *File → Add to Dock*. **iPhone / iPad**: *Share → Add to Home Screen*.
- **Firefox** has no app install on desktop; use it as a page.

The installed app is the same site: it updates itself whenever it starts online, and shares
the sign-in, drafts and recent files with the page in the same browser.

### Opening files from your computer

Installed with Chrome or Edge (desktop, version 102 or later), meditor is one of the apps
that open Markdown files (`.md`, `.markdown`, `.mdx`, jimbeamer's `.jimd`) and text files
(`.txt`). It is offered, not made the default: choose it when you want it.

- **macOS**: `open -a meditor README.md` in a terminal, or in the Finder *Open With →
  meditor* (*Get Info → Open with → Change All…* makes it the default for that kind).
- **Windows**: *Open with → meditor* in the Explorer's context menu.
- **Linux**: *Open With → meditor* in the file manager, or `xdg-open` once it is the
  default for the type.

The first time, Chrome asks whether meditor may open files of that kind (*Allow*; it
remembers the answer), and the first save whether it may change the file. The file opens
as *open a local file* does — into the scratchpad, or, if that holds a file already, in a
tab of its own — and saves back with **save** or Ctrl+S (see *Without a repository* above),
also after the app was closed and started again. With meditor already open, the file goes
to the open window (Chrome 110 and later; older ones open another window). Given several
files at once (`open -a meditor a.md b.md`), meditor opens each in a tab (up to 20).

An app installed before meditor handled files learns of it by itself: when the app starts,
Chrome reads its manifest again (at most once a day, or after Chrome restarts), and applies
the change once every meditor window is closed. So start meditor, close it, and the next
time it is among the apps for Markdown files (`chrome://web-app-internals` shows the
update). Reinstalling it does the same at once. Safari and Firefox do not let web apps
open files from the system; there, use *open a local file*.

Saving back to a file, and *save as…*, need the browser's File System Access API: Chrome
and Edge have it; Safari and Firefox do not, and **Brave** has it switched off. In Brave,
enable `brave://flags/#file-system-access-api` and relaunch it. Without it a file still
opens, but Ctrl+S downloads a copy (meditor says so).

## Signing in

**Sign in with GitHub** (top right) goes through meditor's GitHub App: GitHub asks you to
allow it, and you choose which repositories meditor may see. It can read and change files
and open pull requests there, and nothing else. The permission renews itself every eight
hours while you use meditor; withdraw it under *GitHub → Settings → Applications*.

Alternatively, paste a **personal access token** (under *use a personal access token
instead*): a [fine-grained token](https://github.com/settings/personal-access-tokens/new)
with *Contents: Read and write* (and *Pull requests: Read and write*), or a
[classic token](https://github.com/settings/tokens/new?scopes=repo&description=meditor) with
the `repo` scope.

Either way the token stays in your browser and is sent only to `api.github.com`. Public
repositories can be read without signing in, at GitHub's anonymous rate of 60 requests an
hour.

### Why there is a relay

A static page cannot finish GitHub's sign-in by itself: trading the one-time code for a
token needs the app's client secret, which cannot be published in a page, and github.com does
not accept that request from a page anyway (no CORS). [`worker/relay.js`](worker/relay.js), a
small Cloudflare Worker, does just that step (and token renewal): it adds the secret, asks
GitHub, and hands the answer back. It stores and logs nothing, and serves only the pages
listed in `ALLOWED_ORIGINS`. Because any program can claim to be such a page, it also takes
only what meditor sends (a small JSON body of codes and tokens, and a return address on the
page's own origin) and answers each address at most 30 times a minute. This is the same
arrangement as prose.io's Gatekeeper.

### Why its own address

The sign-in tokens live in the browser's local storage, which every page of the same
*origin* can read. meditor is therefore published from an organization of its own,
`meditor-app`, whose GitHub Pages origin (`meditor-app.github.io`) hosts nothing else: the
repository is `meditor-app/meditor-app.github.io`, the organization's own site. It used to
live at `ondrik.github.io/meditor/`, shared with the other pages of that account, and then
at `meditor-app.github.io/meditor/`, which now forwards to the root.

### Setting up Sign in with GitHub

Needed once, by whoever deploys meditor. Until it is done the page offers tokens only.

1. **Register a GitHub App** at <https://github.com/settings/apps/new>:
   - *GitHub App name*: e.g. `meditor`; *Homepage URL*: `https://meditor-app.github.io/`
   - *Callback URL*: `https://meditor-app.github.io/`; add a second one,
     `http://localhost:8000/`, for development
   - *Expire user authorization tokens*: on. *Request user authorization (OAuth) during
     installation*: **off**. *Enable Device Flow*: off.
   - *Setup URL*: `https://meditor-app.github.io/`, with *Redirect on update* on
   - *Webhook*: uncheck *Active*
   - *Repository permissions*: **Contents: Read and write**, **Pull requests: Read and
     write** (Metadata: Read-only is added by itself)
   - *Where can this GitHub App be installed?*: *Any account*, so that others can use it

   Then, on the app's page, note the **Client ID** and the app's URL name (the *slug*, as in
   `github.com/apps/<slug>`), and **generate a client secret**.
2. **Deploy the relay** (a free Cloudflare account is enough): set `GITHUB_CLIENT_ID` in
   `worker/wrangler.toml`, then from `worker/`:
   ```
   npx wrangler login
   npx wrangler secret put GITHUB_CLIENT_SECRET     # paste the client secret
   npx wrangler deploy                             # prints https://meditor-auth.<you>.workers.dev
   ```
   That relay serves only `https://meditor-app.github.io`. To sign in from a copy on
   `http://localhost:8000`, deploy the second one, `meditor-auth-dev`, the same way with
   `--env dev` on both commands; a page served from `localhost:8000` uses it by itself
   (`relayFor` in `src/config.js`).
3. **Point the page at them** in `src/config.js` (client ID, slug, relay URL), and push.

## Problems and ideas

Report bugs and suggest features in the
[issue tracker](https://github.com/meditor-app/meditor/issues). For a rendering problem,
include the Markdown that renders wrongly (and how GitHub renders it, if different); for
anything else that went wrong, paste what *copy diagnostics* copies (see *When something goes
wrong*).
Security problems (anything that lets a document or another site get at your GitHub
sign-in) are better reported privately, through
[a security advisory](https://github.com/meditor-app/meditor/security/advisories/new).

## Development

```
python3 -m http.server 8000     # then open http://localhost:8000/
node --test tests/*.test.js     # no npm install needed
node tests/smoke.mjs            # the page in headless Chrome (CHROME=… to pick one), GitHub faked
PYTHONPATH=~/jimbeamer python3 tests/fidelity/compare.py   # decks: the preview beside jimbeamer's PDF (needs LaTeX)
```

The page is `index.html` plus native ES modules in `src/`; there is no build step, and the
same files are what GitHub Pages serves.

| file | what |
| --- | --- |
| `src/markdown.js` | GitHub-flavoured Markdown → HTML, and the HTML sanitiser |
| `src/highlight.js` | syntax colours for code, line by line, with GitHub's class names |
| `src/mdsyntax.js` | the colours of the source panel: Markdown (and jimbeamer's), and code through `highlight.js` |
| `src/jimbeamer.js` | a jimbeamer deck as slides, or a jimbeamer document as a page: frames or numbered sections, directives, footnotes, raw LaTeX and maths, approximated in HTML |
| `src/texmath.js` | TeX maths → MathML (for Markdown's math and jimbeamer's): symbols, alphabets, scripts and limits, fractions, fences, environments, with TeX's spacing |
| `src/texmacros.js` | a document's own TeX macros (`\newcommand`, `\def`, `\DeclareMathOperator`, xparse's `\NewDocumentCommand` …): defined and expanded as TeX does, within bounds |
| `src/latex.js` | a LaTeX file as a page: its macros expanded, headings, lists, floats, theorems, tables, maths, footnotes, numbered, its references filled in at the end, the files and the packages of its own it includes read in place; best effort, loaded when a .tex file is first rendered |
| `src/bibtex.js` | BibTeX's `.bib` files read (forgiving, linear), and the bibliography BibTeX would make of the entries a LaTeX document cites, ordered and labelled by its style, as LaTeX for latex.js |
| `src/latexwords.js` | LaTeX's text symbols and accents, and babel's words in a few languages, shared by jimbeamer.js and latex.js |
| `src/fonts/` | Latin Modern Math, the maths font, and Latin Modern Sans and Mono, a deck's (see *Credits*) |
| `tests/fidelity/` | decks to compare the preview with jimbeamer's PDF, and the script that does (see its README) |
| `src/filetypes.js` | which files are Markdown (a jimbeamer deck or document among them), LaTeX, other text (in which language) or not text |
| `src/emoji.js` | the emoji shortcodes (`:tada:`) |
| `src/github.js` | the REST API calls (files, trees, branches, commits, pull requests) |
| `src/auth.js` | signing in: the GitHub App's OAuth flow (with PKCE), token renewal, tokens |
| `src/config.js` | the GitHub App's client ID and slug, and the relay's URL |
| `worker/relay.js` | the sign-in relay (Cloudflare Worker) |
| `src/links.js` | the address fragment, GitHub URLs, relative links inside a document |
| `src/sharelink.js` | the links the share menu hands out: in meditor (and to a line), on GitHub (and to a line or heading) |
| `src/sharetext.js` | a link with the text in it: deflated, base64url, in the fragment (`#text=t1.…`); decoding capped at 5 MB |
| `src/edit.js` | the formatting commands, as pure functions on text + selection; what a paste of a URL does |
| `src/htmlmd.js` | pasted HTML (a web page, Google Docs, Word) → Markdown, with its own small HTML parser |
| `src/table.js` | GFM tables: finding the one at the cursor, padding its columns, moving between cells, rows and columns |
| `src/export.js` | the rendered page as a web page of its own: the styles it needs from the page's sheets, its links and images |
| `src/linetops.js` | where the source's lines are drawn, as an edit moves them; the lines in sight |
| `src/find.js` | find and replace, the keyboard shortcuts, and finding a word of the page in the source |
| `src/quickopen.js` | the quick switcher (`Ctrl+P`): fuzzy matching of file names, and the outline |
| `src/completions.js` | what the completion list offers besides links: emoji shortcodes, footnote and reference labels, a deck's directives and macros; when (not in code, not in prose's colons) |
| `src/backup.js` | backing up drafts to GitHub (optional): the manifest, checking other devices' manifests, when to back up, what to offer |
| `src/diff.js` | line diffs (Myers', quick on a long file with a few changes): the one shown before committing, the change marks', and the three-way merge |
| `src/changemarks.js`, `src/ui/changes.js` | the change marks: the hunks of the text against its base, those in sight, the next and previous, the edit that reverts one; drawn beside the lines, the popover with the old text |
| `src/drafts.js` | drafts in local storage, shared by the tabs; which drafts a commit takes |
| `src/history.js` | when a draft's earlier version is kept, how long versions and the bin last; draft keys |
| `src/transfer.js` | exporting the drafts to a file, and reading one back strictly |
| `src/fork.js` | proposing a change through a fork: fork, branch, commit, pull request |
| `src/localfile.js` | files from your computer: the kinds opened, saving back, a launch's files |
| `src/render-worker.js`, `src/renderjob.js`, `src/renderqueue.js` | the preview rendered off the page's thread: the worker, the job (the HTML cut into its top-level blocks, and which of them an edit changed), one job at a time with the newest waiting |
| `src/ui.js` | `boot()`: starts the page and wires its controls; with `src/ui/`, the only modules that touch the DOM |
| `src/errorlog.js`, `src/ui/errors.js` | what went wrong: the last 50 errors, in memory only, and `redact()`, which takes tokens and secrets out of text; the listeners for uncaught errors (loaded before the rest of the page), `report()` for those caught, the error notice and the diagnostics dialog |
| `src/ui/context.js` | what the page's modules share: the state, local storage, the drafts, the status bar, toasts |
| `src/ui/html.js` | the one way HTML (and a worker's script) gets into the page: the Trusted Types policy `meditor` |
| `src/tabs.js`, `src/ui/tabs.js` | tabs: the open documents as a list (what is kept of it, the keys that switch tabs); the tab strip, switching (what each tab keeps), closing, keeping them over a reload |
| `src/undo.js` | undo and redo, a history per open document (the browser's is one for the whole page) |
| `src/vim.js`, `src/ui/vim.js` | Vim's keys (the *vim* setting): the modes, motions, operators, registers and ex commands as a machine over the text and cursor; the keys of the source taken to it, its edits applied, its mode line and command line |
| `src/ui/document.js` | the open documents and the one in front: which file each is, its textarea, what it was opened as, its kind, name and draft key |
| `src/ui/navigation.js` | the address: opening a repository's file or the scratchpad, showing it, the banner |
| `src/ui/account.js` | signing in to GitHub and out |
| `src/ui/repos.js` | the user's repositories in the open… dialog, a repository opened by its URL |
| `src/ui/tree.js`, `src/ui/recent.js` | the file list and the branches; the recent files |
| `src/ui/quickswitch.js` | the quick switcher (`Ctrl+P`) |
| `src/ui/editor.js` | the editor: edits, what follows each, its keys, the toolbar's commands, autocorrect |
| `src/ui/highlighting.js` | the source's colours and find marks |
| `src/ui/gutter.js` | the source's line numbers |
| `src/ui/findbar.js` | find and replace |
| `src/ui/suggest.js`, `src/ui/brokenlinks.js` | completion (links, emoji, footnotes, a deck's directives …); the broken links' count |
| `src/ui/paste.js` | pasting and dropping: images (kept with the draft), links, formatted text |
| `src/ui/menus.js` | the small menu under a toolbar button |
| `src/overlays.js`, `src/ui/steps.js` | a deck's overlays stepped through, a frame's slides one at a time: beamer's specifications read, and the preview's stepper |
| `src/present.js`, `src/ui/present.js` | presenting a deck: full screen, a slide at a time, its overlays stepped through; the keys, swipes and the strip of notes (loaded on first use) |
| `src/ui/preview.js`, `src/ui/previewevents.js` | rendering the preview (a long document in the render worker), replacing only the blocks that changed; clicks, copies and double-clicks in it |
| `src/ui/texincludes.js` | the files a LaTeX file includes: from their tabs, drafts or the repository (read once, by blob), as its rendering needs them (a package only if the repository has it) |
| `src/ui/scrollsync.js` | where the source's lines are drawn: scroll sync, line numbers, the caret kept in sight |
| `src/ui/keepdrafts.js` | storing drafts as they are typed, persistent storage, other tabs' drafts |
| `src/ui/drafthistory.js`, `src/ui/draftexport.js` | the drafts' earlier versions and the bin; their export and import |
| `src/filehistory.js`, `src/ui/filehistory.js` | a file's history on GitHub: its commits read, where the list ends (added, or renamed from), what each commit changed; the dialog (loaded on first use), restoring a version as a draft |
| `src/ui/idb.js` | the IndexedDB database (images, versions, the bin, the files on this computer) |
| `src/ui/commit.js`, `src/ui/merge.js` | the commit dialog and committing; merging with GitHub's latest version |
| `src/ui/backups.js` | backups of the drafts on GitHub, and other devices' drafts |
| `src/ui/fileops.js` | renaming, moving, deleting files, and new ones |
| `src/ui/download.js` | download, and export as a web page or print |
| `src/ui/share.js` | the share menu: a link copied, or handed to the share sheet |
| `src/ui/srcmenu.js` | the panels' settings in the menus under their gears; on a phone, the source header's find, history and settings in its ⋯ menu |
| `src/ui/sharedtext.js` | a text shared with a link, opened in a tab of its own (a local file's tab with no file) |
| `src/ui/localfiles.js` | files on this computer, opened into the scratchpad (or a tab of their own) and saved back |
| `src/ui/view.js`, `src/ui/install.js` | the panels, their sizes, the theme; installing as an app |
| `src/app.css` | the look, shared with [quedit](https://quantum.fit.vut.cz/quedit/) |
| `src/deck.css` | jimbeamer's slides and documents, linked when a deck is first rendered |
| `src/latex.css` | a LaTeX file's page, linked when one is first rendered |
| `src/print.css` | printing (`media="print"`: the page does not wait for it) |
| `manifest.webmanifest`, `sw.js` | installing as an app, and starting offline |
| `icons/` | the logo (`icon.svg`) and its PNG renderings for app icons |

### Credits

The maths font, `src/fonts/latinmodern-math.woff2`, is [Latin Modern
Math](https://www.gust.org.pl/projects/e-foundry/lm-math) 1.959 by B. Jackowski, P. Strzelczyk
and P. Pianowski (GUST e-foundry), under the GUST Font License
(`src/fonts/GUST-FONT-LICENSE.txt`, an instance of the LaTeX Project Public License; its
README beside it). It is TeX Live's `latinmodern-math.otf`, unchanged but repackaged as WOFF2
(with fontTools: every glyph and table, the MATH table among them); the original is on
[CTAN](https://ctan.org/pkg/lm-math).

A deck's type, `src/fonts/lmsans10-{regular,bold,oblique}.woff2` and
`src/fonts/lmmono10-regular.woff2`, is [Latin
Modern](https://www.gust.org.pl/projects/e-foundry/latin-modern) 2.004 (LM Sans 10 and LM
Mono 10) by B. Jackowski and J. M. Nowacki (GUST e-foundry), under the same GUST Font License
(its README, `src/fonts/README-Latin-Modern.txt`). They are TeX Live's OpenType files cut down
with fontTools to Latin (Basic, Latin-1, Extended-A and a few more: Czech's and Slovak's
letters among them) and common punctuation, without hinting, as WOFF2, 66 kB in all; the
originals are on [CTAN](https://ctan.org/pkg/lm).

### Deploying

`.github/workflows/pages.yml` runs the tests and the smoke test on every push and pull
request, and publishes `master` to GitHub Pages. Enable it once in the repository's
*Settings → Pages → Source: GitHub Actions*. It stamps the commit it publishes into the page:
the bottom right of the status bar shows its short hash and date (`2e075e6 · 2026-12-03`),
linked to the commit on GitHub; a page served from a checkout says *dev build*.
