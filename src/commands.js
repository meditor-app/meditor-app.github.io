// The command palette (`>` in go to…, Ctrl+P) and the shortcut list (`?` in it, or Ctrl+/, or
// ? outside a text field): what meditor can do, with its keys. Pure: the commands as data,
// their keys as macOS or the others write them, and the matching. src/ui/palette.js says what
// each one does on the page (the same code its button, menu item or key runs), and whether it
// can be done now; src/ui/quickswitch.js lists them.

import { fuzzyMatch } from './quickopen.js';
import { commandHeld } from './find.js';

// ---------------------------------------------------------------- keys
//
// A key is written as its chords, separated by spaces (pressed one after the other), each its
// modifiers and key joined by '+': Mod is the one that makes shortcuts (Ctrl, ⌘ on macOS: see
// find.js commandHeld), Ctrl is Control itself (⌃ on macOS too), Alt (⌥) and Shift (⇧).

const MAC_MODS = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Mod: '⌘' };
const MAC_ORDER = ['Ctrl', 'Alt', 'Shift', 'Mod']; // as macOS's menus write them: ⌃⌥⇧⌘

/** A key (see above) as written on macOS (`mac`: '⇧⌘Z') or elsewhere ('Ctrl+Shift+Z'). */
export function formatKeys(spec, mac = false) {
  return String(spec).split(' ').filter(Boolean).map((chord) => {
    const parts = chord.length > 1 ? chord.split(/\+(?=.)/) : [chord];
    const key = parts.pop();
    if (!mac) return [...parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)), key].join('+');
    return MAC_ORDER.filter((m) => parts.includes(m)).map((m) => MAC_MODS[m]).join('') + key;
  }).join(' ');
}

/** The keys of command `c` as written on this platform: a string per alternative. */
export const keysOf = (c, mac = false) => ((mac && c.mac) || c.keys || []).map((k) => formatKeys(k, mac));

/**
 * Whether a key opens the shortcut list: Ctrl+/ (⌘/ on macOS), Shift or not (on a layout where
 * '/' needs Shift, as German's Shift+7, it is still '/'); or `?` alone where it types nothing:
 * `typing` says the focus is in a text field (vim's normal mode has its own ? there).
 */
export function shortcutListKey(e, mac, typing = false) {
  if (e.altGraph || e.altKey) return false;
  if (commandHeld(e, mac)) return e.key === '/' || e.key === '?';
  return !typing && !e.ctrlKey && !e.metaKey && e.key === '?';
}

// ---------------------------------------------------------------- the commands
//
// id: what palette.js knows it by; label: as listed (a setting's is its name, ticked or not);
// keys (and mac, where macOS's differ in more than Mod): see above; hint: a line on what it
// does or when; info: a key with no command to run from the list (it works where it is
// pressed: in the text, in the find bar).

/** @typedef {{id: string, label: string, group: string, keys?: string[], mac?: string[], hint?: string, info?: boolean, setting?: boolean}} Command */

/** @type {Command[]} */
export const COMMANDS = [
  // go to
  { id: 'quick.file', group: 'go', label: 'go to a file', keys: ['Mod+P'] },
  { id: 'quick.heading', group: 'go', label: 'go to a heading of this document', keys: ['Mod+P #'] },
  { id: 'repo.open', group: 'go', label: 'open a repository…', keys: ['Mod+O'] },
  { id: 'file.local', group: 'go', label: 'open a file on this computer…' },
  { id: 'file.new', group: 'go', label: 'new file…', hint: 'in this repository' },
  { id: 'tab.next', group: 'go', label: 'next tab', keys: ['Ctrl+Tab', 'Ctrl+PageDown'], mac: ['Ctrl+Tab', 'Ctrl+PageDown', 'Alt+Mod+→'] },
  { id: 'tab.prev', group: 'go', label: 'previous tab', keys: ['Ctrl+Shift+Tab', 'Ctrl+PageUp'], mac: ['Ctrl+Shift+Tab', 'Ctrl+PageUp', 'Alt+Mod+←'] },
  { id: 'tab.nth', group: 'go', label: 'the first … ninth tab (9: the last)', keys: ['Alt+1…9'], mac: ['Ctrl+1…9'], info: true },
  { id: 'tab.close', group: 'go', label: 'close this tab', keys: ['Mod+W'], hint: 'the key in the installed app only: in a browser, it closes the browser’s tab' },
  { id: 'tabs.keys', group: 'go', label: 'in the tabs: move between them, open one, close one', keys: ['← →', 'Home End', 'Enter', 'Delete'], hint: 'with a tab focused', info: true },
  { id: 'tree.keys', group: 'go', label: 'in the file list: move, close or open a directory, open a file', keys: ['↑ ↓', '← →', 'Home End', 'Enter'], hint: 'with the list focused; ↓ from its filter goes into it', info: true },
  { id: 'tree.edit', group: 'go', label: 'in the file list: rename, delete the file', keys: ['F2', 'Delete'], hint: 'with a file focused', info: true },
  { id: 'link.next', group: 'go', label: 'next broken link' },
  { id: 'change.next', group: 'go', label: 'next change', hint: 'the next lines changed since the file was opened, saved or committed, with their old text' },
  { id: 'change.prev', group: 'go', label: 'previous change' },
  { id: 'change.show', group: 'edit', label: 'show the change at the caret', hint: 'the old text of the lines changed there, to revert them' },
  // the file
  { id: 'save', group: 'file', label: 'commit…, or save', keys: ['Mod+S'], hint: 'a repository’s file: the commit dialog; the scratchpad or a file on this computer: saved' },
  { id: 'download', group: 'file', label: 'download the file' },
  { id: 'export.html', group: 'file', label: 'export as a web page (.html)', hint: 'the rendered page as one HTML file, images included' },
  { id: 'export.print', group: 'file', label: 'print, or save as PDF…' },
  { id: 'share', group: 'file', label: 'share a link…' },
  { id: 'history', group: 'file', label: 'draft history', hint: 'earlier versions of this draft, and the drafts you discarded' },
  { id: 'file.history', group: 'file', label: 'file history', hint: 'the commits on GitHub that changed this file: view, compare, restore one as a draft' },
  { id: 'drafts.export', group: 'file', label: 'export drafts', hint: 'every draft as one JSON file' },
  { id: 'drafts.import', group: 'file', label: 'import drafts…' },
  // editing
  { id: 'find', group: 'edit', label: 'find', keys: ['Mod+F'] },
  { id: 'replace', group: 'edit', label: 'find and replace', keys: ['Mod+H', 'Mod+Alt+F'], mac: ['Alt+Mod+F'] },
  { id: 'find.options', group: 'edit', label: 'match case, whole words, regular expression', keys: ['Alt+C', 'Alt+W', 'Alt+R'], mac: ['Ctrl+Alt+C', 'Ctrl+Alt+W', 'Ctrl+Alt+R'], hint: 'in the find bar', info: true },
  { id: 'find.next', group: 'edit', label: 'next match, previous match', keys: ['F3', 'Shift+F3'], hint: 'with the find bar open', info: true },
  { id: 'undo', group: 'edit', label: 'undo', keys: ['Mod+Z'] },
  { id: 'redo', group: 'edit', label: 'redo', keys: ['Mod+Shift+Z', 'Mod+Y'], mac: ['Mod+Shift+Z'] },
  { id: 'paste.plain', group: 'edit', label: 'paste as plain text', keys: ['Mod+Shift+V'], info: true },
  { id: 'suggest', group: 'edit', label: 'suggest a link’s file or heading', keys: ['Ctrl+Space'], info: true },
  { id: 'indent', group: 'edit', label: 'indent, outdent; in a table, the next or previous cell', keys: ['Tab', 'Shift+Tab'], info: true },
  { id: 'fmt.bold', group: 'format', label: 'bold', keys: ['Mod+B'] },
  { id: 'fmt.italic', group: 'format', label: 'italic', keys: ['Mod+I'] },
  { id: 'fmt.strike', group: 'format', label: 'strikethrough' },
  { id: 'fmt.code', group: 'format', label: 'inline code', keys: ['Mod+E'] },
  { id: 'fmt.h1', group: 'format', label: 'heading 1', keys: ['Mod+1'] },
  { id: 'fmt.h2', group: 'format', label: 'heading 2', keys: ['Mod+2'] },
  { id: 'fmt.h3', group: 'format', label: 'heading 3', keys: ['Mod+3'] },
  { id: 'fmt.ul', group: 'format', label: 'bulleted list' },
  { id: 'fmt.ol', group: 'format', label: 'numbered list' },
  { id: 'fmt.task', group: 'format', label: 'task list' },
  { id: 'fmt.quote', group: 'format', label: 'quote' },
  { id: 'fmt.link', group: 'format', label: 'link', keys: ['Mod+K'] },
  { id: 'fmt.image', group: 'format', label: 'image' },
  { id: 'fmt.codeblock', group: 'format', label: 'code block' },
  { id: 'fmt.table', group: 'format', label: 'insert a table' },
  { id: 'fmt.rule', group: 'format', label: 'horizontal rule' },
  { id: 'table.format', group: 'format', label: 'format table', hint: 'pad the columns to their widest cell' },
  { id: 'table.addRow', group: 'format', label: 'table: add row below' },
  { id: 'table.addColumn', group: 'format', label: 'table: add column after' },
  { id: 'table.removeRow', group: 'format', label: 'table: delete row' },
  { id: 'table.removeColumn', group: 'format', label: 'table: delete column' },
  // view
  { id: 'view.edit', group: 'view', label: 'show the source only' },
  { id: 'view.split', group: 'view', label: 'show both, side by side' },
  { id: 'view.preview', group: 'view', label: 'show the rendered page only' },
  { id: 'present', group: 'view', label: 'present the slides', keys: ['F5'], hint: 'a deck full screen, a slide at a time: → or Space on, ← back, N the time and notes, Esc leaves' },
  { id: 'view.equal', group: 'view', label: 'make the source and the rendered page equally wide' },
  { id: 'files', group: 'view', label: 'show / hide the file list' },
  { id: 'theme', group: 'view', label: 'switch light / dark theme' },
  { id: 'render.local', group: 'view', label: 'render with meditor (live)' },
  { id: 'render.github', group: 'view', label: 'render with GitHub (exact)' },
  { id: 'render.jimbeamer', group: 'view', label: 'render with jimbeamer' },
  // settings
  { id: 'set.highlight', group: 'settings', label: 'colours', hint: 'syntax colours in the source', setting: true },
  { id: 'set.substitute', group: 'settings', label: 'autocorrect', hint: 'let the system replace quotes, dashes and words', setting: true },
  { id: 'set.lineNumbers', group: 'settings', label: 'line numbers', setting: true },
  { id: 'set.changeMarks', group: 'settings', label: 'change marks', hint: 'beside the lines changed since the file was opened, saved or committed', setting: true },
  { id: 'set.vim', group: 'settings', label: 'vim keys', hint: 'vim’s normal, insert and visual modes', setting: true },
  { id: 'set.syncScroll', group: 'settings', label: 'sync scroll', hint: 'keep the two panels at the same place', setting: true },
  { id: 'set.overlays', group: 'settings', label: 'step overlays', hint: 'a deck’s frames one slide at a time', setting: true },
  { id: 'text.larger', group: 'settings', label: 'larger text', hint: 'in the source' },
  { id: 'text.smaller', group: 'settings', label: 'smaller text', hint: 'in the source' },
  { id: 'set.proportional', group: 'settings', label: 'proportional font', hint: 'the source in the page’s font, not a monospaced one', setting: true },
  { id: 'width.0', group: 'settings', label: 'line width: the panel’s', hint: 'the source’s lines as long as the panel is wide' },
  { id: 'width.100', group: 'settings', label: 'line width: 100 characters' },
  { id: 'width.80', group: 'settings', label: 'line width: 80 characters' },
  { id: 'width.72', group: 'settings', label: 'line width: 72 characters' },
  // meditor
  { id: 'account', group: 'meditor', label: 'sign in, or out…' },
  { id: 'install', group: 'meditor', label: 'install meditor as an app' },
  { id: 'diagnostics', group: 'meditor', label: 'diagnostics…', hint: 'the errors recorded in this tab' },
  { id: 'shortcuts', group: 'meditor', label: 'keyboard shortcuts', keys: ['Mod+/', '?'], hint: '? where it types nothing' },
];

// ---------------------------------------------------------------- matching

/**
 * The commands for `query`: `shortcuts`, only those with keys (the shortcut list), else only
 * those that can be run. Matched (fuzzyMatch) against the label, else against the keys as
 * written here ('ctrl+b' finds bold), the label's matches ranking first; an empty query lists
 * them all, in order.
 * @returns {{cmd: Command, positions: number[], keys: string[]}[]}
 */
export function filterCommands(query, commands = COMMANDS, { mac = false, shortcuts = false } = {}) {
  const q = String(query ?? '').trim();
  const out = [];
  commands.forEach((cmd, i) => {
    if (shortcuts ? !cmd.keys?.length : cmd.info) return;
    const keys = keysOf(cmd, mac);
    if (!q) {
      out.push({ cmd, positions: [], keys, score: 0, i });
      return;
    }
    const m = fuzzyMatch(q, cmd.label);
    if (m) {
      out.push({ cmd, positions: m.positions, keys, score: m.score, i });
      return;
    }
    // the keys: as written here, or with the modifiers spelt out (on macOS, 'cmd+b' for ⌘B)
    const spelt = keys.concat(mac ? (cmd.mac || cmd.keys || []).map((k) => k.replace(/Mod/g, 'Cmd').replace(/Alt/g, 'Opt')) : []);
    const best = Math.max(...spelt.map((k) => fuzzyMatch(q, k)?.score ?? -Infinity));
    if (best > -Infinity) out.push({ cmd, positions: [], keys, score: best - 1000, i });
  });
  out.sort((a, b) => b.score - a.score || a.i - b.i);
  return out.map(({ cmd, positions, keys }) => ({ cmd, positions, keys }));
}
