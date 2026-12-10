// The open documents (tabs, #80), and the one in front, `active`: which it is (a file of a
// repository, the scratchpad and the file on this computer it may be, or such a file opened
// beside it), what it was opened as, its pasted images, and what is told from them (its kind,
// its name, its draft's key). Each has a textarea of its own (and highlighted copy, see
// highlighting.js), which holds its text, caret, selection and scroll, and its own undo
// history (undo.js); only the one in front is shown, with the ids the page knows them by
// (#src, #srcWrap, #srcHl, #srcHlText). state.loc, .doc, .pending, .repo, .tree and
// .branches are the one in front's. src/ui/tabs.js switches between them.

import { isMarkdown, isDeck, isLatex } from '../filetypes.js';
import { TabList, SCRATCH, locKey, localKey } from '../tabs.js';
import { UndoHistory } from '../undo.js';
import { $, K, state } from './context.js';

/**
 * A document open in a tab. `kind`: 'repo' (a repository's file, `loc`), 'scratch' (the
 * scratchpad; `local` the file on this computer it is, if any) or 'local' (a file on this
 * computer opened beside the scratchpad: `local`, kept under `localId`). `loaded`: its text
 * is in its textarea (a tab restored after a reload is not, until it is first shown). What
 * it keeps while another is in front (`drafts`, `hl`, `banner`, `preview`, `scroll`) is set by
 * src/ui/tabs.js.
 */
export function newDoc(fields = {}) {
  return {
    kind: 'scratch',
    loc: null, // { owner, name, ref, path } of a repository's file
    localId: null,
    doc: { base: '', sha: null, isNew: false },
    pending: new Map(), // pasted images, not committed yet (see loadPending)
    merging: null, // the GitHub version (sha) the banner shows a merge with; null: it shows something else
    local: null, // the file on this computer (see localfiles.js)
    repo: null, // the repository it was opened in (slimRepo), its file list and branches
    tree: null, // { truncated, entries, ref }
    branches: [],
    loaded: false,
    ta: null, // its textarea, in `wrap`, over its highlighted copy (`hlBox`, `hlText`)
    wrap: null,
    hlBox: null,
    hlText: null,
    gutter: null, // its line numbers' gutter (gutter.js)
    digits: 0, // how many digits the gutter is wide for
    lines: null, // while another is in front: where its lines are drawn (scrollsync.js keepLines)
    undo: new UndoHistory(),
    ...fields,
  };
}

/** A document's key: which document it is (tabs.js). */
export const docKey = (d) => (d.kind === 'repo' ? locKey(d.loc) : d.kind === 'local' ? localKey(d.localId) : SCRATCH);

/** The open documents, in the order of their tabs. */
export const tabs = new TabList(docKey);

// Before any document is open (at boot), and while the one in front is closed and the next
// not yet read, the one in front is `blank`, in no tab: the textarea index.html has, which
// the others' are copied from.
export const blank = newDoc({ kind: 'blank', ta: $('src'), wrap: $('srcWrap'), hlBox: $('srcHl'), hlText: $('srcHlText'), gutter: $('srcWrap').querySelector('.lngutter') });
// (what is typed there would be no document's: it takes nothing)
blank.ta.readOnly = true;

/** The document in front. */
export let active = blank;

/** Puts `d` in front (src/ui/tabs.js does all that goes with it). */
export function setActive(d) {
  active = d;
  local = d.local;
}

// state.loc, state.doc and the others, as the page reads and sets them, are the open document's
for (const k of ['loc', 'doc', 'pending', 'repo', 'tree', 'branches']) {
  Object.defineProperty(state, k, { get: () => active[k], set: (v) => { active[k] = v; }, enumerable: true, configurable: true });
}

const sourceHooks = [];
/** Runs `fn(textarea)` on every document's textarea, now and as they are made. */
export function eachSource(fn) {
  sourceHooks.push(fn);
  for (const d of [blank, ...tabs.items]) if (d.ta) fn(d.ta);
}

/** Gives `d` a textarea (and highlighted copy) of its own, blank's copied, hidden until it is in front. */
export function makeSource(d) {
  if (d.ta) return;
  const wrap = blank.wrap.cloneNode(true);
  for (const el of [wrap, ...wrap.querySelectorAll('[id]')]) el.removeAttribute('id');
  wrap.querySelector('[data-mirror]')?.remove(); // (scrollsync.js's hidden copy, if it was in blank's)
  wrap.classList.add('away');
  wrap.classList.remove('coloured');
  d.wrap = wrap;
  d.hlBox = wrap.querySelector('.srchl');
  d.hlText = wrap.querySelector('.srchltext');
  d.ta = wrap.querySelector('textarea');
  d.ta.value = '';
  d.ta.readOnly = false;
  d.hlBox.hidden = true;
  d.hlText.replaceChildren();
  d.hlText.removeAttribute('style');
  d.hlBox.removeAttribute('style');
  wrap.removeAttribute('style');
  d.gutter = wrap.querySelector('.lngutter');
  d.gutter.firstElementChild.replaceChildren();
  d.gutter.firstElementChild.removeAttribute('style');
  d.gutter.firstElementChild.y = undefined;
  d.digits = 0;
  blank.wrap.parentNode.append(wrap);
  for (const fn of sourceHooks) fn(d.ta);
}

const dropHooks = [];
/** Runs `fn(textarea)` as a document's textarea goes (its tab is closed). */
export function onDropSource(fn) {
  dropHooks.push(fn);
}

/** Lets go of `d`'s textarea (its tab is closed). */
export function dropSource(d) {
  if (d.ta) for (const fn of dropHooks) fn(d.ta);
  d.wrap?.remove();
  d.ta = d.wrap = d.hlBox = d.hlText = d.gutter = null;
  d.loaded = false;
}

export const WELCOME = `# Welcome to meditor

This is the **scratchpad**: it lives only in this browser. Type Markdown in the source, and
the rendered page follows as you type.

To edit a file on GitHub, choose **open…** above, pick a repository and a file,
edit, and **commit…** (\`Ctrl+S\`). You can commit straight to the branch or open a pull
request.

- Public repositories open without signing in.
- For private ones, and to commit, **sign in** (top right).
- Unsaved changes are kept in this browser as drafts, file by file, until you commit them.

## Markdown, quickly

| you type | you get |
| --- | --- |
| \`**bold**\`, \`*italic*\`, \`~~struck~~\` | **bold**, *italic*, ~~struck~~ |
| \`[a link](https://github.com)\` | [a link](https://github.com) |
| \`- [ ] a task\` | a box you can tick, here too |

- [x] write the README
- [ ] proof-read it

> [!TIP]
> \`Ctrl+B\`, \`Ctrl+I\`, \`Ctrl+K\` format the selection; \`Tab\` indents a list item;
> \`Enter\` continues a list.
`;

/**
 * The name the open document's kind is told by (filetypes.js), as a repository file's is: its
 * path; a shared text's name (src/ui/sharedtext.js); null for the scratchpad and the files on
 * this computer, which are Markdown whatever their name (.md or .txt, as the dialogs offer).
 */
export const typedPath = () => (state.loc ? state.loc.path : local?.shared ? local.name : null);

/** The open document is Markdown (the scratchpad is): rendered beside its source, with the toolbar. */
export const isMdDoc = () => { const p = typedPath(); return !p || isMarkdown(p); };

/** The open document's name: its path, or the local file's in the scratchpad (if any). */
export const docName = () => (state.loc ? state.loc.path : local?.name ?? null);

/** The open document is a jimbeamer deck (filetypes.js isDeck: by its name or its text). */
export const isDeckDoc = () => isMdDoc() && isDeck(docName(), src().value);

/** The open document is a LaTeX file (.tex): rendered beside its source too, by latex.js. */
export const isTexDoc = () => { const p = typedPath(); return !!p && isLatex(p); };

/** The open document has a rendered page: Markdown (a deck too), or LaTeX. */
export const hasPreview = () => isMdDoc() || isTexDoc();

/** How the open document is rendered: the choice made for its kind (Markdown, or a deck); LaTeX's own. */
export const renderer = () => (isTexDoc() ? 'latex' : isDeckDoc() ? state.deckRenderer : state.renderer);

/** Remember `r` as the renderer of the open document's kind (LaTeX has no other). */
export function setRenderer(r) {
  if (isTexDoc()) return;
  if (isDeckDoc()) state.deckRenderer = r;
  else state.renderer = r;
}

export const draftKey = (loc) => `${K.draft}${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

export const src = () => active.ta;

export const sel = () => {
  const ta = src();
  // (vim's normal mode selects the character under its cursor: the toolbar's commands act at the cursor)
  const end = ta.dataset.vim === 'normal' ? ta.selectionStart : ta.selectionEnd;
  return { text: ta.value, start: ta.selectionStart, end };
};

/** A repository's file has changes not committed (the one in front, or `d`). */
export const isDirty = (d = active) => !!d.loc && !!d.ta && (d.doc.isNew || d.ta.value !== d.doc.base);

/** Where a local file's tab keeps its text, as a draft (the scratchpad's file: in K.scratch). */
export const localDraftKey = (id) => `${K.localDraft}${id}`;

/** The key the open document's (or `d`'s) draft is kept under. */
export const docId = (d = active) => (d.loc ? draftKey(d.loc) : d.kind === 'local' ? localDraftKey(d.localId) : K.scratch);

/**
 * The open document's file on this computer (the scratchpad's, or a local file's tab's):
 * { id, name, handle (or null), format (decodeFile's), known: {lastModified, text} as last read or written }
 */
export let local = null;
export let localGen = 0; // counts the changes of `local` in this tab: a restore begun before one is moot

export function setLocal(l) {
  local = l;
  active.local = l;
  localGen++;
}

/** The local file open (or `d`'s) has changes not saved to it (only a file that can be saved has). */
export const localDirty = (d = active) => !!d.local?.handle && !d.loc && !!d.ta && d.ta.value !== d.local.known.text;
