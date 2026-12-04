// The file list: the open branch's files, and its branches.

import { escapeHtml } from '../markdown.js';
import { MARKDOWN_EXT } from '../github.js';
import { githubUrl, basename } from '../links.js';
import { showBackupStatus } from './backups.js';
import { $, K, state } from './context.js';
import { openFileDialog } from './fileops.js';
import { go, notTextKey, notTextReason } from './navigation.js';
import { renderRecent } from './recent.js';
import { closeDrawer } from './view.js';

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

export function renderTree() {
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
  tree.replaceChildren();
  if (!repo || !state.tree) return;

  const filter = $('filter').value.trim().toLowerCase();
  const sizes = new Map();
  const files = [];
  for (const e of state.tree.entries) {
    if (e.type !== 'file' || (state.mdOnly && !MARKDOWN_EXT.test(e.path))) continue;
    files.push(e.path);
    sizes.set(e.path, e.size);
  }
  const loc = { owner: repo.owner, name: repo.name, ref: state.tree.ref };
  const notText = (path) => notTextReason(path, sizes.get(path), state.notText.get(notTextKey({ ...loc, path })));
  const cur = state.loc?.path;
  if (cur && state.doc.isNew && !files.includes(cur)) files.push(cur);
  const drafts = draftPaths();
  for (const d of drafts) if (!files.includes(d)) files.push(d);
  const cantChange = !state.user ? 'sign in to rename or delete files' : !repo.canPush ? 'you cannot push to this repository' : '';

  const fileNode = (path, label) => {
    const li = document.createElement('li');
    li.className = 'file';
    // a file that is not text is listed, but not opened here (see below)
    const why = notText(path);
    const md = MARKDOWN_EXT.test(path);
    // a file meditor does not edit is just a name: the ↗ beside it opens it on GitHub
    const b = document.createElement(why ? 'span' : 'button');
    if (why) {
      b.className = 'node bin';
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
    b.innerHTML = `${icon}<span class="nm">${escapeHtml(label)}</span>`
      + (why ? '<span class="sr-only">, not text</span>' : '')
      + (drafts.has(path) ? '<span class="draft" title="unsaved changes in this browser" aria-hidden="true">●</span><span class="sr-only">, unsaved changes</span>' : '');
    const acts = document.createElement('span');
    acts.className = 'acts';
    for (const [act, text, title, cls] of [['move', '✎', 'rename or move…', ''], ['delete', '✕', 'delete…', 'del']]) {
      const a = document.createElement('button');
      a.type = 'button';
      a.className = cls;
      a.dataset.act = act;
      a.dataset.path = path;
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
    const hits = files.filter((p) => p.toLowerCase().includes(filter)).sort();
    // a few hundred at most: a short filter in a large repository matches thousands
    const MAX_HITS = 500;
    for (const p of hits.slice(0, MAX_HITS)) ul.append(fileNode(p, p));
    if (hits.length > MAX_HITS) {
      const li = document.createElement('li');
      li.className = 'note';
      li.textContent = `and ${(hits.length - MAX_HITS).toLocaleString()} more: type more of the name`;
      ul.append(li);
    }
    if (!hits.length) ul.innerHTML = `<li class="note">no ${none} matches</li>`;
  } else {
    // a directory tree holding the files (the Markdown ones only, if so chosen)
    const root = { dirs: new Map(), files: [] };
    for (const p of files) {
      const parts = p.split('/');
      let n = root;
      for (const d of parts.slice(0, -1)) {
        if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] });
        n = n.dirs.get(d);
      }
      n.files.push(p);
    }
    if (cur) {
      // open the directories leading to the current file
      const parts = cur.split('/');
      for (let i = 1; i < parts.length; i++) state.open.add(parts.slice(0, i).join('/'));
    }
    const build = (n, prefix, into) => {
      for (const [d, sub] of [...n.dirs].sort(([a], [b]) => a.localeCompare(b))) {
        const path = prefix ? `${prefix}/${d}` : d;
        const li = document.createElement('li');
        li.className = 'dir';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'node';
        b.dataset.dir = path;
        const isOpen = state.open.has(path);
        b.setAttribute('aria-expanded', String(isOpen));
        b.innerHTML = `<span class="ic" aria-hidden="true">${isOpen ? '▾' : '▸'}</span><span class="nm">${escapeHtml(d)}/</span>`;
        li.append(b);
        if (isOpen) {
          const inner = document.createElement('ul');
          build(sub, path, inner);
          li.append(inner);
        }
        into.append(li);
      }
      for (const p of n.files.sort((a, b) => basename(a).localeCompare(basename(b)))) into.append(fileNode(p, basename(p)));
    };
    build(root, '', ul);
    if (!files.length) ul.innerHTML = `<li class="note">no ${none}s on this branch</li>`;
  }
  tree.append(ul);
  if (state.tree.truncated) {
    const n = document.createElement('p');
    n.className = 'note';
    n.textContent = 'The repository is too large for GitHub to list in full; some files may be missing. Open them by URL.';
    tree.append(n);
  }
  tree.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
}

export function onTreeClick(e) {
  const act = e.target.closest('button[data-act]');
  if (act) {
    openFileDialog(act.dataset.act, act.dataset.path);
    return;
  }
  const b = e.target.closest('button.node');
  if (!b) return;
  if (b.dataset.dir) {
    const d = b.dataset.dir;
    if (state.open.has(d)) state.open.delete(d);
    else state.open.add(d);
    renderTree();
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
