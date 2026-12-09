// A file on the user's computer, opened into the scratchpad (or, the scratchpad holding one
// already, into a tab of its own): from the operating system (the installed app is a handler
// for Markdown files: manifest.webmanifest "file_handlers", src/ui/localfiles.js), or with
// "open a local file". With a FileSystemFileHandle (Chrome, Edge) the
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
 * The commit button, in the scratchpad (no repository's file open): what it says, and its
 * tooltip (with "Ctrl+S", find.js shortcutText makes it ⌘S on a Mac). It does what Ctrl+S
 * does there: saves a local file back where it can (`local`: {name, handle}, a handle), else
 * saves the text as a file (`picker`: the browser has showSaveFilePicker), else downloads it.
 */
export function saveButton(local, dirty, picker) {
  if (local?.handle) {
    return {
      label: 'save',
      title: dirty ? `save your changes to ${local.name} (Ctrl+S)` : `${local.name} has no unsaved changes (Ctrl+S saves it anyway)`,
    };
  }
  const what = local ? local.name : 'the scratchpad';
  const commit = 'to commit, open a file from a repository';
  return picker
    ? { label: 'save as…', title: `save ${what} as a file on this computer (Ctrl+S); ${commit}` }
    : { label: 'download', title: `download ${what} (Ctrl+S); ${commit}` };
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

/** At most so many files of one launch are opened (a tab each). */
export const MAX_LAUNCH = 20;

/**
 * What a launch with `files` (handles) opens: each in a tab of its own (the first in the
 * scratchpad, if it holds no file), up to MAX_LAUNCH, and a word on those left out.
 */
export function launchPick(files) {
  const list = [...(files || [])];
  if (!list.length) return null;
  const rest = list.length - MAX_LAUNCH;
  return {
    handles: list.slice(0, MAX_LAUNCH),
    note: rest > 0 ? `Opened the first ${MAX_LAUNCH} files only (${rest} more ${rest === 1 ? 'was' : 'were'} given).` : '',
  };
}

// ---------------------------------------------------------------- kept over a reload
//
// The scratchpad's file is kept for the next visit (src/ui/localfiles.js): its handle, name,
// format and `known` in IndexedDB (a record), and in local storage a small hint, {id, name,
// at}, that other tabs see change ('storage' events) and that says, without opening the
// database, whether there is a file to look for at all. `at` is the time of the scratchpad's
// draft as last stored by a tab that had the file.

/** A stored hint, or null if it is not one. */
export function asHint(v) {
  return v && typeof v === 'object' && typeof v.id === 'string' && typeof v.name === 'string'
    ? { id: v.id, name: v.name, at: typeof v.at === 'number' ? v.at : 0 } : null;
}

/**
 * Whether the scratchpad is (still) the file kept for it:
 *   'none'    no file is kept (no hint), or the database could not be read (`record`
 *             undefined): nothing to take, and nothing to forget;
 *   'drop'    what is kept is stale: the record is gone or another's, or the scratchpad was
 *             replaced meanwhile (by a tab without the file, an import, the bin), as its
 *             stored text is neither the file's as last read or saved (`known.text`) nor the
 *             draft a tab with the file last stored (`hint.at`): forget it;
 *   'wait'    what is kept holds, but this tab shows other text than is stored (another tab's
 *             change, not taken here): it does not take the file, not yet;
 *   'restore' the scratchpad is the file's: take it.
 * `stored`: the scratchpad's draft ({text, at}) or null; `shown`: the text in the editor.
 */
export function restoreRule({ hint, record, stored, shown }) {
  if (!hint || record === undefined) return 'none';
  if (!record || record.id !== hint.id || !record.known || !stored) return 'drop';
  if (stored.text !== record.known.text && !(hint.at && (stored.at || 0) === hint.at)) return 'drop';
  return shown === stored.text ? 'restore' : 'wait';
}

const extOf = (name) => (/\.[^./\\]+$/.exec(name)?.[0] || '').toLowerCase();
const extsOf = (type) => Object.values(type.accept).flat();

/**
 * The name "save as" suggests: the local file's (`local`), the repository file's (`path`), or
 * the scratchpad's: `scratchpad.jimd` for a deck, so that it opens as one again.
 */
export function suggestedName({ local = null, path = null, deck = false } = {}) {
  if (local?.name) return local.name;
  if (path) return path.slice(path.lastIndexOf('/') + 1);
  return deck ? 'scratchpad.jimd' : 'scratchpad.md';
}

/**
 * showSaveFilePicker's options for `name`: if it is a kind of file meditor opens, those kinds,
 * its own first (the dialog starts with it); else none, so that any name goes as given.
 */
export function saveOptions(name) {
  const o = { id: 'meditor-local', suggestedName: name };
  const ext = extOf(name);
  const own = LOCAL_TYPES.find((t) => extsOf(t).includes(ext));
  if (own) o.types = [own, ...LOCAL_TYPES.filter((t) => t !== own)];
  return o;
}

/**
 * Why a file opened here cannot be saved back (the browser has no File System Access API:
 * Safari, Firefox; Brave has it switched off unless its flag is on), for the status line.
 */
export function noSaveBackText(brave = false) {
  return brave
    ? 'Brave keeps web pages from writing files unless brave://flags/#file-system-access-api is enabled (then relaunch Brave and open the file again); until then Ctrl+S downloads a copy.'
    : 'This browser does not let web pages write files, so it cannot be saved back to it: Ctrl+S downloads a copy (Chrome and Edge can save back).';
}
