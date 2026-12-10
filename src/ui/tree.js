// The file list: the open branch's files, and its branches.

import { escapeHtml } from '../markdown.js';
import { MARKDOWN_EXT } from '../github.js';
import { githubUrl, basename } from '../links.js';
import { treeKey } from '../listkeys.js';
import { filterPaths, highlightParts } from '../quickopen.js';
import { showBackupStatus } from './backups.js';
import { $, K, keyInfo, state } from './context.js';
import { openFileDialog } from './fileops.js';
import { go, notTextKey, notTextReason } from './navigation.js';
import { renderRecent } from './recent.js';
import { closeDrawer } from './view.js';
import { setHtml, insertHtml } from './html.js';

// ---------------------------------------------------------------- the file tree

/** The paths of the open branch with a draft in this browser. */
export function draftPaths() {
  const out = new Set();
  if (!state.repo || !state.tree) return out;
  try {
    const prefix = `${K.draft}${state.repo.owner}/${state.repo.name}@${state.tree.ref}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
    }
  } catch { /* no storage */ }
  return out;
}

/** What an item of the list is, kept over its being drawn anew: 'd:' and a directory, 'f:' and a file. */
const itemKey = (n) => (n.dataset.dir != null ? `d:${n.dataset.dir}` : `f:${n.dataset.path ?? n.dataset.bin}`);
let roving = null; // the key of the list's one Tab stop, once one was focused
let filterTimer = 0;
let openedFor = { key: null, dirs: null }; // the file whose directories were opened for it last, and in which set

/** `text` with the characters at `positions` in <mark>s: built, not parsed (it is a file's name). */
function highlighted(text, positions) {
  const nm = document.createElement('span');
  nm.className = 'nm';
  for (const { text: t, hit } of highlightParts(text, positions)) {
    if (!hit) nm.append(t);
    else {
      const m = document.createElement('mark');
      m.textContent = t;
      nm.append(m);
    }
  }
  return nm;
}

/** An item's controls that are a Tab stop while it is: it, and the ✎, ✕ and ↗ beside it. */
const stopsOf = (node) => [node, ...node.parentElement.querySelectorAll(':scope > .acts button, :scope > .ext')];
let stop = null; // the item that is the Tab stop

/**
 * Makes `node` the list's one Tab stop (the ARIA tree pattern's roving tabindex): it, and the
 * ✎, ✕ and ↗ beside it; every other item (drawn with tabIndex -1) is reached with the arrow keys.
 */
function rove(node) {
  if (stop?.isConnected) for (const n of stopsOf(stop)) n.tabIndex = -1;
  stop = node;
  if (!node) return;
  for (const n of stopsOf(node)) n.tabIndex = 0;
  roving = itemKey(node);
}

// What the list is drawn from, worked out once for a file list (and the Markdown-only choice),
// not at each drawing: in a large repository (50,000 files) that is most of the work. File
// lists are changed in place (a rename, a commit): those that change one say so (treeChanged).
let version = 0;
let model = null;

/** The file list was changed in place (a file renamed, added or deleted): the list is worked out anew. */
export function treeChanged() {
  version++;
}

/** The open branch's files listed (the Markdown ones only, if so chosen), as a list and a set, and their sizes. */
function listed() {
  const t = state.tree;
  if (model && model.entries === t.entries && model.n === t.entries.length && model.mdOnly === state.mdOnly && model.version === version) return model;
  const sizes = new Map();
  const files = [];
  for (const e of t.entries) {
    if (e.type !== 'file' || (state.mdOnly && !MARKDOWN_EXT.test(e.path))) continue;
    files.push(e.path);
    sizes.set(e.path, e.size);
  }
  model = { entries: t.entries, n: t.entries.length, mdOnly: state.mdOnly, version, files, set: new Set(files), sizes, dirs: null, extra: null };
  return model;
}

/**
 * The directories holding the files listed and `extra` (a new file's path, drafts' of files not
 * on the branch), each with its directories and files sorted by name; worked out once for them.
 */
function dirTree(m, extra) {
  const key = extra.join('\n');
  if (m.dirs && m.extra === key) return m.dirs;
  const root = { dirs: new Map(), files: [] };
  for (const p of m.files.concat(extra)) {
    const parts = p.split('/');
    let n = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let sub = n.dirs.get(parts[i]);
      if (!sub) n.dirs.set(parts[i], (sub = { dirs: new Map(), files: [] }));
      n = sub;
    }
    n.files.push(p);
  }
  const sort = (n) => {
    n.dirs = new Map([...n.dirs].sort(([a], [b]) => a.localeCompare(b)));
    n.files.sort((a, b) => basename(a).localeCompare(basename(b)));
    for (const sub of n.dirs.values()) sort(sub);
  };
  sort(root);
  m.dirs = root;
  m.extra = key;
  return root;
}

// the last tree drawn (not a filter's hits): what opening one of its directories draws with
let drawn = null;

export function renderTree() {
  clearTimeout(filterTimer);
  filterTimer = 0;
  renderRecent();
  const repo = state.repo;
  $('filesEmpty').hidden = !!repo;
  $('fileTools').hidden = !repo;
  $('branchBox').hidden = !repo;
  const name = $('repoName');
  name.textContent = repo ? repo.full : '';
  if (repo) name.href = `https://github.com/${repo.full}`;
  $('repoBadge').hidden = !repo || (!repo.private && repo.canPush);
  if (repo) $('repoBadge').textContent = repo.private ? 'private' : 'read-only';
  $('repoBadge').title = repo && !repo.canPush ? 'you cannot push to this repository' : '';
  showBackupStatus();
  const tree = $('tree');
  // (the focus on an item stays on it, drawn anew: a directory opened with →, say)
  const hadFocus = tree.contains(document.activeElement);
  tree.replaceChildren();
  drawn = null;
  if (!repo || !state.tree) return;

  const filter = $('filter').value.trim();
  const m = listed();
  const { sizes } = m;
  const loc = { owner: repo.owner, name: repo.name, ref: state.tree.ref };
  const notText = (path) => notTextReason(path, sizes.get(path), state.notText.get(notTextKey({ ...loc, path })));
  const cur = state.loc?.path;
  // (and those not on the branch: a new file's, drafts')
  const extra = [];
  if (cur && state.doc.isNew && !m.set.has(cur)) extra.push(cur);
  const drafts = draftPaths();
  for (const d of drafts) if (!m.set.has(d) && d !== extra[0]) extra.push(d);
  extra.sort();
  const files = extra.length ? m.files.concat(extra) : m.files;
  const cantChange = !state.user ? 'sign in to rename or delete files' : !repo.canPush ? 'you cannot push to this repository' : '';

  const fileNode = (path, label, positions = []) => {
    const li = document.createElement('li');
    li.className = 'file';
    // a file that is not text is listed, but not opened here (see below)
    const why = notText(path);
    const md = MARKDOWN_EXT.test(path);
    // a file meditor does not edit is just a name: the ↗ beside it opens it on GitHub
    const b = document.createElement(why ? 'span' : 'button');
    b.tabIndex = -1;
    if (why) {
      b.className = 'node bin';
      b.dataset.bin = path;
      b.title = why;
    } else {
      b.type = 'button';
      b.className = 'node' + (path === cur ? ' current' : '') + (md ? '' : ' txt');
      b.dataset.path = path;
      b.title = path;
      if (path === cur) b.setAttribute('aria-current', 'true');
    }
    const icon = why ? '<span class="ic" aria-hidden="true">◦</span>'
      : md ? '<span class="ic" aria-hidden="true">▤</span>' : '<span class="ic" aria-hidden="true">▢</span>';
    setHtml(b, icon);
    b.append(highlighted(label, positions));
    insertHtml(b, 'beforeend', (why ? '<span class="sr-only">, not text</span>' : '')
      + (drafts.has(path) ? '<span class="draft" title="unsaved changes in this browser" aria-hidden="true">●</span><span class="sr-only">, unsaved changes</span>' : ''));
    const acts = document.createElement('span');
    acts.className = 'acts';
    for (const [act, text, title, cls] of [['move', '✎', 'rename or move…', ''], ['delete', '✕', 'delete…', 'del']]) {
      const a = document.createElement('button');
      a.type = 'button';
      a.className = cls;
      a.dataset.act = act;
      a.dataset.path = path;
      a.tabIndex = -1;
      a.textContent = text;
      a.disabled = !!cantChange;
      a.title = cantChange || `${title.replace('…', '')} ${path}…`;
      a.setAttribute('aria-label', a.title);
      acts.append(a);
    }
    li.append(b);
    if (why) {
      li.classList.add('bin');
      const open = document.createElement('a');
      open.className = 'ext';
      open.tabIndex = -1;
      open.href = githubUrl(loc, path);
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = '↗';
      open.title = `${why} Open it on GitHub in a new tab.`;
      open.setAttribute('aria-label', `open ${path} on GitHub (new tab)`);
      li.append(open);
    }
    li.append(acts);
    return li;
  };

  const ul = document.createElement('ul');
  const none = state.mdOnly ? 'Markdown file' : 'file';
  if (filter) {
    // fuzzily, as Ctrl+P matches, the best first; a few hundred at most: a short filter in a
    // large repository matches thousands
    const MAX_HITS = 500;
    const { hits, total } = filterPaths(filter, files, MAX_HITS);
    for (const { path, positions } of hits) ul.append(fileNode(path, path, positions));
    if (total > hits.length) {
      const li = document.createElement('li');
      li.className = 'note';
      li.textContent = `and ${(total - hits.length).toLocaleString()} more: type more of the name`;
      ul.append(li);
    }
    if (!total) setHtml(ul, `<li class="note">no ${none} matches</li>`);
  } else {
    // a directory tree holding the files (the Markdown ones only, if so chosen); a closed
    // directory's items are not drawn
    const root = dirTree(m, extra);
    const curKey = `${repo.full}@${state.tree.ref}:${cur}`;
    if (cur && (curKey !== openedFor.key || state.open !== openedFor.dirs)) {
      // open the directories leading to the current file, as it is opened (closed after,
      // with a click or ←, they stay so)
      openedFor = { key: curKey, dirs: state.open };
      const parts = cur.split('/');
      for (let i = 1; i < parts.length; i++) state.open.add(parts.slice(0, i).join('/'));
    }
    const build = (n, prefix, into) => {
      for (const [d, sub] of n.dirs) {
        const path = prefix ? `${prefix}/${d}` : d;
        const li = document.createElement('li');
        li.className = 'dir';
        li.sub = sub;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'node';
        b.tabIndex = -1;
        b.dataset.dir = path;
        const isOpen = state.open.has(path);
        b.setAttribute('aria-expanded', String(isOpen));
        setHtml(b, `<span class="ic" aria-hidden="true">${isOpen ? '▾' : '▸'}</span><span class="nm">${escapeHtml(d)}/</span>`);
        li.append(b);
        if (isOpen) {
          const inner = document.createElement('ul');
          build(sub, path, inner);
          li.append(inner);
        }
        into.append(li);
      }
      for (const p of n.files) into.append(fileNode(p, basename(p)));
    };
    build(root, '', ul);
    drawn = { tree: state.tree, model: m, build };
    if (!files.length) setHtml(ul, `<li class="note">no ${none}s on this branch</li>`);
  }
  tree.append(ul);
  if (state.tree.truncated) {
    const n = document.createElement('p');
    n.className = 'note';
    n.textContent = 'The repository is too large for GitHub to list in full; some files may be missing. Open them by URL.';
    tree.append(n);
  }
  const nodes = [...tree.querySelectorAll('.node')];
  // the Tab stop: the item focused, while the focus is in the list; else the open file, or the
  // item last focused
  const last = nodes.find((n) => itemKey(n) === roving);
  const keep = (hadFocus && last) || tree.querySelector('.current') || last || nodes[0];
  rove(keep);
  if (hadFocus && keep) keep.focus({ preventScroll: true });
  tree.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  if (hadFocus && keep) keep.scrollIntoView({ block: 'nearest' });
}

/** Opens or closes the directory `d` of the list: its items drawn or taken away, the rest as it is. */
function toggleDir(d) {
  const open = !state.open.has(d);
  if (open) state.open.add(d);
  else state.open.delete(d);
  const b = drawn && drawn.tree === state.tree && drawn.model === model && listed() === drawn.model
    && $('tree').querySelector(`.node[data-dir="${CSS.escape(d)}"]`);
  if (!b) {
    renderTree();
    return;
  }
  const li = b.parentElement;
  b.setAttribute('aria-expanded', String(open));
  b.querySelector('.ic').textContent = open ? '▾' : '▸';
  li.querySelector(':scope > ul')?.remove();
  if (open) {
    const inner = document.createElement('ul');
    drawn.build(li.sub, d, inner);
    li.append(inner);
  } else if (stop && !stop.isConnected) {
    rove(b); // (the Tab stop was in it)
  }
}

/** The keys of the list (listkeys.js treeKey): the arrows, Home, End, F2 and Delete; Enter opens. */
function onTreeKey(e) {
  const node = e.target.closest?.('.node');
  if (!node || e.isComposing) return;
  const li = node.parentElement;
  // a file not opened here: Enter opens it on GitHub, as the ↗ beside it does
  if (node.dataset.bin != null && e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    li.querySelector(':scope > .ext')?.click();
    return;
  }
  const dir = node.dataset.dir;
  const parent = li.parentElement.closest('li.dir');
  const move = li.querySelector(':scope > .acts button[data-act="move"]');
  const r = treeKey(keyInfo(e), { dir: dir != null, open: dir != null && state.open.has(dir), inDir: !!parent, file: !!move && !move.disabled });
  if (!r) return;
  e.preventDefault();
  if (r.toggle) {
    toggleDir(dir);
    return;
  }
  if (r.act) {
    openFileDialog(r.act, move.dataset.path);
    return;
  }
  const nodes = [...$('tree').querySelectorAll('.node')];
  const i = nodes.indexOf(node);
  const to = r.to === 'prev' ? nodes[i - 1] : r.to === 'next' ? nodes[i + 1] : r.to === 'first' ? nodes[0]
    : r.to === 'last' ? nodes.at(-1) : r.to === 'child' ? li.querySelector(':scope > ul > li > .node')
      : parent?.querySelector(':scope > .node');
  if (!to) return;
  rove(to);
  to.focus();
}

/** The file list's events: clicks, keys, and the filter (fuzzy, drawn a moment after typing stops). */
export function initTree() {
  const tree = $('tree');
  tree.addEventListener('click', onTreeClick);
  tree.addEventListener('keydown', onTreeKey);
  // an item clicked (or otherwise focused) is the list's Tab stop from then on
  tree.addEventListener('focusin', (e) => {
    const n = e.target.closest?.('.node');
    if (n && n.tabIndex !== 0) rove(n);
  });
  const filter = $('filter');
  filter.addEventListener('input', () => {
    clearTimeout(filterTimer);
    if (!filter.value.trim()) renderTree(); // (cleared: the tree, at once)
    else filterTimer = setTimeout(renderTree, 120);
  });
  // ↓ from the filter: into the list (drawn first, if typing is still to be)
  filter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    e.preventDefault();
    if (filterTimer) renderTree();
    const first = tree.querySelector('.node');
    if (!first) return;
    rove(first);
    first.focus();
  });
}

function onTreeClick(e) {
  const act = e.target.closest('button[data-act]');
  if (act) {
    openFileDialog(act.dataset.act, act.dataset.path);
    return;
  }
  const b = e.target.closest('button.node');
  if (!b) return;
  if (b.dataset.dir) {
    toggleDir(b.dataset.dir);
    return;
  }
  if (b.dataset.path) closeDrawer();
  // the file list's repository and branch, which are also the open file's (#31)
  if (b.dataset.path && state.repo && state.tree) go({ owner: state.repo.owner, name: state.repo.name, ref: state.tree.ref, path: b.dataset.path });
}

export function renderBranches() {
  const sel = $('branch');
  const ref = state.loc?.ref || state.tree?.ref || state.repo?.defaultBranch;
  const names = state.branches.map((b) => b.name);
  if (ref && !names.includes(ref)) names.unshift(ref);
  sel.replaceChildren(...names.map((n) => {
    const o = document.createElement('option');
    o.value = n;
    o.textContent = n + (n === state.repo?.defaultBranch ? '  (default)' : '');
    return o;
  }));
  sel.value = ref || '';
}
