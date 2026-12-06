// The small menu under a toolbar button.

import { $, el } from './context.js';

// ---------------------------------------------------------------- menus
//
// A small menu under a toolbar button (the table button in a table, download): its items are
// buttons. Arrows move between them, Esc or a click elsewhere closes it.

export let menuFor = null;

/**
 * Opens the menu of `items` ({label, title, disabled, run}, or {note}: a line of text) under
 * `button`, or closes it if open.
 */
export function openMenu(button, items, viaKeyboard = false) {
  const m = $('menu');
  if (menuFor === button && !m.hidden) {
    closeMenu();
    return;
  }
  closeMenu(false);
  m.replaceChildren(...items.map((it) => {
    if (it.note) {
      const p = el('p', 'menunote', it.note);
      p.setAttribute('role', 'none');
      return p;
    }
    const b = el('button', '', it.label);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    if (it.title) b.title = it.title;
    b.disabled = !!it.disabled;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's selection
    b.addEventListener('click', () => {
      closeMenu(false);
      it.run();
    });
    return b;
  }));
  m.hidden = false;
  menuFor = button;
  button.setAttribute('aria-expanded', 'true');
  const r = button.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  m.style.top = `${Math.round(r.bottom + 4)}px`;
  if (viaKeyboard) m.querySelector('button:not(:disabled)')?.focus();
}

export function closeMenu(refocus = true) {
  const m = $('menu');
  if (m.hidden) return;
  const had = m.contains(document.activeElement);
  m.hidden = true;
  m.replaceChildren();
  menuFor?.setAttribute('aria-expanded', 'false');
  if (refocus && had) menuFor?.focus();
  menuFor = null;
}

export function onMenuKey(e) {
  const items = [...$('menu').querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = items.length;
    items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % n]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenu();
  } else if (e.key === 'Tab') closeMenu(false);
}
