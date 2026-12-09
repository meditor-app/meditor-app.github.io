// The small menu under a toolbar button.

import { $, el } from './context.js';

// ---------------------------------------------------------------- menus
//
// A small menu under a toolbar button (the table button in a table, download, share, a
// panel's settings under its gear, the source's ⋯ on a phone): its items are buttons. Arrows move between them, Esc or a
// click elsewhere closes it. A checkable one (a setting) is ticked or not, and stays open
// when picked, its tick following the setting.

export let menuFor = null;
let hints = 0;

/**
 * Opens the menu of `items` ({label, title, disabled, run}; {label, title, checked, run}: a
 * setting, `checked` a function that says whether it is on; {separator: true}; {note}: a
 * line of text; or {label, choices: [{label, title, checked, run}]}: one of several, a row of
 * them, the menu kept open as one is picked) under `button`, or closes it if open. An item's
 * `hint` is a line under its label, in small print.
 */
export function openMenu(button, items, viaKeyboard = false) {
  const m = $('menu');
  if (menuFor === button && !m.hidden) {
    closeMenu();
    return;
  }
  closeMenu(false);
  const ticks = []; // (each checkable item's tick, all redrawn when one is picked: a choice moves)
  const tickAll = () => { for (const t of ticks) t(); };
  m.replaceChildren(...items.map((it) => {
    if (it.choices) {
      // {label, choices: [{label, title, checked, run}]}: one of several, in a row
      const row = el('div', 'menuchoices');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', it.label);
      const name = el('span', 'mchlabel', it.label);
      name.setAttribute('aria-hidden', 'true');
      if (it.title) row.title = it.title;
      row.append(name, ...it.choices.map((c) => {
        const b = el('button', '', c.label);
        b.type = 'button';
        b.setAttribute('role', 'menuitemradio');
        if (c.title) b.title = c.title;
        b.setAttribute('aria-label', `${it.label}: ${c.ariaLabel ?? c.label}`);
        b.addEventListener('mousedown', (e) => e.preventDefault());
        ticks.push(() => b.setAttribute('aria-checked', String(!!c.checked())));
        b.addEventListener('click', () => {
          c.run();
          tickAll();
        });
        return b;
      }));
      return row;
    }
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
    const b = el('button', '', it.hint ? '' : it.label);
    b.type = 'button';
    if (it.hint) { // the label over a line that says what it does: named by the label alone
      const hint = el('span', 'mhint', it.hint);
      hint.id = `menuhint${++hints}`;
      const text = el('span', 'mtext');
      text.append(el('span', 'mlabel', it.label), hint);
      b.append(text);
      b.setAttribute('aria-label', it.label);
      b.setAttribute('aria-describedby', hint.id);
    }
    if (it.title) b.title = it.title;
    b.disabled = !!it.disabled;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's selection
    if (it.checked) {
      b.setAttribute('role', 'menuitemcheckbox');
      b.classList.add('check');
      ticks.push(() => b.setAttribute('aria-checked', String(!!it.checked())));
      b.addEventListener('click', () => {
        it.run();
        tickAll();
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
  tickAll();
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
