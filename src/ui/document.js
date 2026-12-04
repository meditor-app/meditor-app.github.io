// The open document: which it is (a file of a repository, or the scratchpad, and the file on
// this computer the scratchpad may be), what it was opened as, its pasted images, and what is
// told from them (its kind, its name, its draft's key). The editor's textarea holds its text,
// caret and scroll.
//
// All of it is here so that it can become one of several, when several documents are open
// at once (tabs, #80).

import { isMarkdown, isDeck } from '../filetypes.js';
import { $, K, state } from './context.js';

/** The open document (with tabs: the active tab's). */
export const active = {
  loc: null, // { owner, name, ref, path } of the open file, or null for the scratchpad
  doc: { base: '', sha: null, isNew: false },
  pending: new Map(), // pasted images of the open document, not committed yet (see loadPending)
  merging: null, // the GitHub version (sha) the banner shows a merge with; null: it shows something else
};

// state.loc, state.doc and state.pending, as the page reads and sets them, are the open document's
for (const k of ['loc', 'doc', 'pending']) {
  Object.defineProperty(state, k, { get: () => active[k], set: (v) => { active[k] = v; }, enumerable: true });
}

export const WELCOME = `# Welcome to meditor

This is the **scratchpad**: it lives only in this browser. Type on the left, see the page on
the right.

To edit a file on GitHub, choose **open repository…** above, pick a repository and a file,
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

/** The open document is Markdown (the scratchpad is): rendered beside its source, with the toolbar. */
export const isMdDoc = () => !state.loc || isMarkdown(state.loc.path);

/** The open document's name: its path, or the local file's in the scratchpad (if any). */
export const docName = () => (state.loc ? state.loc.path : local?.name ?? null);

/** The open document is a jimbeamer deck (filetypes.js isDeck: by its name or its text). */
export const isDeckDoc = () => isMdDoc() && isDeck(docName(), src().value);

/** How the open document is rendered: the choice made for its kind (Markdown, or a deck). */
export const renderer = () => (isDeckDoc() ? state.deckRenderer : state.renderer);

/** Remember `r` as the renderer of the open document's kind. */
export function setRenderer(r) {
  if (isDeckDoc()) state.deckRenderer = r;
  else state.renderer = r;
}

export const draftKey = (loc) => `${K.draft}${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

export const src = () => $('src');

export const sel = () => ({ text: src().value, start: src().selectionStart, end: src().selectionEnd });

export const isDirty = () => !!state.loc && (state.doc.isNew || src().value !== state.doc.base);

export const docId = () => (state.loc ? draftKey(state.loc) : K.scratch);

/** { id, name, handle (or null), format (decodeFile's), known: {lastModified, text} as last read or written } */
export let local = null;
export let localGen = 0; // counts the changes of `local` in this tab: a restore begun before one is moot

export function setLocal(l) {
  local = l;
  localGen++;
}

/** The local file open has changes not saved to it (only a file that can be saved has). */
export const localDirty = () => !!local?.handle && !state.loc && src().value !== local.known.text;
