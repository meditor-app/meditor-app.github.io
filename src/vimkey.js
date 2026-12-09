// The name vim (vim.js) gives a key: a module of its own, small, so that the page can tell
// which keys are vim's before vim.js itself is loaded (src/ui/vim.js). Pure.

/**
 * The name vim gives a key event (`k`: key, ctrlKey, metaKey, altKey), or null for a key
 * it leaves to the page (a shortcut, a modifier alone). Ctrl+R, Ctrl+D, Ctrl+U and Ctrl+[ are
 * vim's; the others (Ctrl+C, Ctrl+S, Ctrl+F…) and, on a Mac, ⌘ ones are the page's. On a
 * Mac (`mac`), a character typed with Option is that character: many layouts have [ ] { } |
 * @ ~ \ only there. Elsewhere Alt+key is a menu's or the browser's (AltGr is Ctrl+Alt).
 */
export function vimKey(k, mac = false) {
  const { key } = k;
  if (!key || k.metaKey) return null;
  if (k.ctrlKey && !k.altKey) {
    const l = /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key([A-Z])$/.exec(k.code || '')?.[1]?.toLowerCase();
    if (key === '[' || k.code === 'BracketLeft') return '<C-[>';
    if (['r', 'd', 'u'].includes(l)) return `<C-${l}>`;
    return null;
  }
  const NAMED = {
    Escape: '<Esc>', Enter: '<CR>', Backspace: '<BS>', Delete: '<Del>', Tab: '<Tab>',
    ArrowLeft: '<Left>', ArrowRight: '<Right>', ArrowUp: '<Up>', ArrowDown: '<Down>', Home: '<Home>', End: '<End>',
  };
  if (NAMED[key]) return NAMED[key];
  if (k.altKey && !k.ctrlKey && !mac) return null;
  return [...key].length === 1 ? key : null;
}
