// The recent files, as the file list and the open… dialog list them.

import { escapeHtml } from '../markdown.js';
import { dirname, basename, addRecent, removeRecent, ago } from '../links.js';
import { $, K, store, state } from './context.js';
import { go } from './navigation.js';
import { closeDrawer } from './view.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- recent files
//
// The files opened lately, newest first, kept in this browser (local storage, like the
// drafts: nothing about them is sent anywhere).

export function rememberRecent(loc) {
  store.set(K.recent, addRecent(store.get(K.recent, []), loc, Date.now()));
  renderRecent();
}

export function renderRecent() {
  const list = store.get(K.recent, []);
  const now = Date.now();
  const cur = state.loc;
  const same = (r) => cur && r.owner === cur.owner && r.name === cur.name && r.ref === cur.ref && r.path === cur.path;
  for (const ul of document.querySelectorAll('[data-recent]')) {
    ul.replaceChildren(...list.map((r) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open' + (same(r) ? ' current' : '');
      open.dataset.loc = JSON.stringify(r);
      open.title = `${r.owner}/${r.name} @ ${r.ref} : ${r.path}`;
      const dir = dirname(r.path);
      setHtml(open, `<span class="nm">${escapeHtml(basename(r.path))}</span>`
        + `<span class="where">${escapeHtml(`${r.owner}/${r.name}${dir ? '/' + dir : ''} @ ${r.ref}`)} · ${escapeHtml(ago(r.at, now))}</span>`);
      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'forget';
      forget.dataset.forget = JSON.stringify(r);
      forget.title = 'remove from the recent files';
      forget.setAttribute('aria-label', 'remove from the recent files');
      forget.textContent = '×';
      li.append(open, forget);
      return li;
    }));
  }
  for (const w of document.querySelectorAll('.recentwrap')) w.hidden = !list.length;
  $('recentBox').hidden = !list.length || !state.repo;
}

export function onRecentClick(e) {
  const f = e.target.closest('button[data-forget]');
  if (f) {
    store.set(K.recent, removeRecent(store.get(K.recent, []), JSON.parse(f.dataset.forget)));
    renderRecent();
    return;
  }
  const b = e.target.closest('button[data-loc]');
  if (!b) return;
  const dlg = b.closest('dialog');
  if (dlg) dlg.close();
  closeDrawer();
  go(JSON.parse(b.dataset.loc));
}
