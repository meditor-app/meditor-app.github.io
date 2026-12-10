// Repositories: the user's, listed in the open… dialog, and one opened by its URL.

import { escapeHtml } from '../markdown.js';
import { parseGitHubUrl, splitRefPath, ago } from '../links.js';
import { auth, installUrl } from './account.js';
import { $, K, store, state } from './context.js';
import { go } from './navigation.js';
import { renderRecent } from './recent.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- repositories

// The list of the user's repositories takes GitHub several requests to produce, so the last
// one is kept in this browser and shown at once, then refreshed in the background once per
// visit (or on ↻). It is dropped on signing in or out, and when the app's repositories change.

// whether the list was loaded from GitHub this visit (a property: signing in says so too)
export const repoList = { reposFresh: false };
let reposLoading = null;

export function forgetRepos() {
  state.repos = null;
  repoList.reposFresh = false;
  store.del(K.repos);
}

function cachedRepos() {
  const c = store.get(K.repos);
  if (!c || !state.user || c.login !== state.user.login || c.kind !== auth.kind || !Array.isArray(c.repos)) return null;
  return c;
}

/** Fetch the list from GitHub (one fetch at a time) and keep it. */
function loadRepos() {
  if (reposLoading) return reposLoading;
  const login = state.user.login;
  reposLoading = state.gh.repos().then((repos) => {
    if (state.user?.login !== login) return;
    state.repos = repos;
    repoList.reposFresh = true;
    store.set(K.repos, { login, kind: auth.kind, at: Date.now(), repos });
  }).finally(() => { reposLoading = null; });
  return reposLoading;
}

function showReposAge() {
  const c = cachedRepos();
  $('reposAge').textContent = c ? `updated ${ago(c.at, Date.now())}` : '';
}

export async function refreshRepos(quiet) {
  const btn = $('reposRefresh');
  btn.disabled = true;
  if (!quiet || !state.repos) $('repoNote').textContent = 'loading your repositories…';
  try {
    await loadRepos();
    if ($('repoNote').textContent === 'loading your repositories…') $('repoNote').textContent = '';
  } catch (e) {
    // with a list on screen already, a failed background refresh is not worth an alarm
    if (!quiet || !state.repos) $('repoNote').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
  if ($('repoDlg').open) {
    renderRepoList();
    showReposAge();
  }
}

export async function openRepoDialog() {
  const dlg = $('repoDlg');
  $('repoUrl').value = '';
  $('repoFilter').value = '';
  $('repoNote').textContent = state.user ? '' : 'Sign in to list your repositories, including private ones.';
  $('repoListBox').hidden = !state.user;
  $('repoInstall').hidden = auth.kind !== 'app';
  $('repoInstallLink').href = installUrl();
  renderRecent();
  dlg.showModal();
  $('repoUrl').focus();
  if (!state.user) return;
  if (!state.repos) state.repos = cachedRepos()?.repos ?? null;
  renderRepoList();
  showReposAge();
  if (!repoList.reposFresh) refreshRepos(true);
}

// owner/name in alphabetical order, ignoring case
const byName = (a, b) => a.full.localeCompare(b.full, 'en', { sensitivity: 'base' });

export function renderRepoList() {
  const list = $('repoList');
  if (!state.repos) { list.replaceChildren(); return; }
  const f = $('repoFilter').value.trim().toLowerCase();
  const hits = state.repos
    .filter((r) => !f || r.full.toLowerCase().includes(f) || r.description.toLowerCase().includes(f))
    .sort(byName)
    .slice(0, 200);
  list.replaceChildren(...hits.map((r) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.repo = r.full;
    setHtml(b, `<span class="full">${escapeHtml(r.full)}</span>${r.private ? '<span class="badge">private</span>' : ''}${r.canPush ? '' : '<span class="badge">read-only</span>'}<span class="desc">${escapeHtml(r.description)}</span>`);
    li.append(b);
    return li;
  }));
  if (!hits.length) $('repoNote').textContent = 'No repository matches.';
  else if ($('repoNote').textContent === 'No repository matches.') $('repoNote').textContent = '';
}

export async function openByUrl(input) {
  const p = parseGitHubUrl(input);
  if (!p) {
    $('repoNote').textContent = 'That is not a GitHub repository URL or owner/name.';
    return false;
  }
  if (!p.rest) {
    go({ owner: p.owner, name: p.name });
    return true;
  }
  let branches = [];
  try {
    $('repoNote').textContent = 'looking up the branch…';
    branches = (await state.gh.branches(p.owner, p.name)).map((b) => b.name);
  } catch (e) {
    $('repoNote').textContent = e.message;
    return false;
  }
  const { ref, path } = splitRefPath(p.rest, branches);
  // any file (one that is not text says so); a directory opens its README
  go({ owner: p.owner, name: p.name, ref, path: path || undefined });
  return true;
}
