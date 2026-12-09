// The keys that move about the tab strip and the file list (#130): what a key does there,
// worked out from where the focus is. Pure; src/ui/tabs.js and src/ui/tree.js move the focus.

/** A key with no modifier (Shift aside, which the keys here ignore), or null. */
const plain = (k) => (k.ctrlKey || k.metaKey || k.altKey ? null : k.key);

/**
 * The tab strip (the ARIA tabs pattern, activated by hand: showing a tab reads its file):
 * ←/→ move the focus to the tab before or after, around the ends; Home and End to the first
 * and last; Delete closes the focused tab. `at`: the focused tab's index, of `count`.
 * @param {{key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean}} k (as context.js keyInfo gives it)
 * @returns {{focus: number} | {close: true} | null}
 */
export function tabListKey(k, at, count) {
  if (count < 1 || at < 0) return null;
  switch (plain(k)) {
    case 'ArrowLeft': return { focus: (at - 1 + count) % count };
    case 'ArrowRight': return { focus: (at + 1) % count };
    case 'Home': return { focus: 0 };
    case 'End': return { focus: count - 1 };
    case 'Delete': return { close: true };
    default: return null;
  }
}

/**
 * The file list (the ARIA tree pattern's keys): ↑/↓ the item above or below (no wrapping),
 * Home and End the first and last; → opens a closed directory, or goes into an open one (its
 * first item); ← closes an open directory, or goes up to the item's directory. F2 renames
 * a file, Delete deletes it. `item`: the focused one — a directory (`dir`, `open`), whether it
 * is inside one (`inDir`), whether it is a file that can be renamed or deleted (`file`).
 * @returns {{to: 'prev'|'next'|'first'|'last'|'child'|'parent'} | {toggle: true} | {act: 'move'|'delete'} | null}
 */
export function treeKey(k, item) {
  const key = plain(k);
  switch (key) {
    case 'ArrowUp': return { to: 'prev' };
    case 'ArrowDown': return { to: 'next' };
    case 'Home': return { to: 'first' };
    case 'End': return { to: 'last' };
    case 'ArrowRight':
      if (!item.dir) return null;
      return item.open ? { to: 'child' } : { toggle: true };
    case 'ArrowLeft':
      if (item.dir && item.open) return { toggle: true };
      return item.inDir ? { to: 'parent' } : null;
    case 'F2': return item.file ? { act: 'move' } : null;
    case 'Delete': return item.file ? { act: 'delete' } : null;
    default: return null;
  }
}
