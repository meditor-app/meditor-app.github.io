// The small menu under a toolbar button.

import { $, el } from './context.js';

// ---------------------------------------------------------------- menus
//
// A small menu under a toolbar button (the table button in a table, download, share, the
// source's settings on a phone): its items are buttons. Arrows move between them, Esc or a
// click elsewhere closes it. A checkable one (a setting) is ticked or not, and stays open
// when picked, its tick following the setting.

export let menuFor = null;

/**
 * Opens the menu of `items` ({label, title, disabled, run}; {label, title, checked, run}: a
 * setting, `checked` a function that says whether it is on; {separator: true}; or {note}: a
 * line of text) under `button`, or closes it if open.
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
    if (it.separator) {
      const hr = el('div', 'menusep');
      hr.setAttribute('role', 'separator');
      return hr;
    }
    const b = el('button', '', it.label);
    b.type = 'button';
    if (it.title) b.title = it.title;
    b.disabled = !!it.disabled;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's selection
    if (it.checked) {
      b.setAttribute('role', 'menuitemcheckbox');
      b.classList.add('check');
      const tick = () => b.setAttribute('aria-checked', String(!!it.checked()));
      tick();
      b.addEventListener('click', () => {
        it.run();
        tick();
      });
    } else {
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => {
        closeMenu(false);
        it.run();
      });
    }
    return b;
  }));
  m.classList.toggle('checks', items.some((it) => it.checked)); // (a column for the ticks)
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
