// A file on the user's computer, opened into the scratchpad: from the operating system (the
// installed app is a handler for Markdown files: manifest.webmanifest "file_handlers", ui.js
// "local files"), or with "open a local file". With a FileSystemFileHandle (Chrome, Edge) the
// scratchpad's text can be saved back to the file; without one (the <input type=file> other
// browsers have) only its name is known, and the text is downloaded.
//
// Pure: names, texts and File-like objects in, answers out.

/** The kinds of file meditor opens, as showOpenFilePicker takes them (manifest.webmanifest, too). */
export const LOCAL_TYPES = Object.freeze([
  // `.jimd`: a jimbeamer deck, Markdown in every other way (filetypes.js)
  { description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mdx', '.jimd'] } },
  { description: 'Text', accept: { 'text/plain': ['.txt'] } },
]);

/** The same, as an <input type=file accept> (index.html). */
export const LOCAL_ACCEPT = [
  ...LOCAL_TYPES.flatMap((t) => Object.values(t.accept).flat()),
  ...LOCAL_TYPES.flatMap((t) => Object.keys(t.accept)),
].join(',');

/** The page's title while the local file `name` is open. */
export const localTitle = (name) => `${name} — meditor`;

/**
 * The commit button, while a local file is open in the scratchpad: what it says, and its
 * tooltip (with "Ctrl+S", find.js shortcutText makes it ⌘S on a Mac). `local`: {name, handle}; null when the file
 * cannot be saved back (no handle): the button is then the scratchpad's.
 */
export function saveButton(local, dirty) {
  if (!local?.handle) return null; // (the commit button as for the scratchpad)
  return {
    label: 'save',
    title: dirty ? `save your changes to ${local.name} (Ctrl+S)` : `${local.name} has no unsaved changes (Ctrl+S saves it anyway)`,
  };
}

/**
 * Whether the file changed on disk since it was read or written here (`known`: {lastModified,
 * text}, the text as the editor had it then). `file`: a File-like (lastModified, text()), as
 * the handle's getFile() gives it now; its text is compared as the editor holds it (LF, no
 * BOM). A file touched but not changed (the same text) has not changed.
 */
export async function changedOnDisk(known, file) {
  if (!known) return false;
  if (file.lastModified === known.lastModified) return false;
  return editorText(await file.text()) !== known.text;
}

/** A file's text as the editor holds it: LF line endings, no byte-order mark. */
export const editorText = (raw) => String(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/** What a launch with `files` (handles) opens: the first, and a word on the others. */
export function launchPick(files) {
  const list = [...(files || [])];
  if (!list.length) return null;
  const rest = list.length - 1;
  return {
    handle: list[0],
    note: rest ? `Opened ${list[0].name} only: meditor opens one file at a time (${rest} more ${rest === 1 ? 'was' : 'were'} given).` : '',
  };
}
