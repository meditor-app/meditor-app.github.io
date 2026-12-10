// The account: signing in to GitHub (through the app, or with a token) and out.

import { escapeHtml } from '../markdown.js';
import { GitHub } from '../github.js';
import { Auth, credentialStore, keepSignIn, signInReturn } from '../auth.js';
import { GITHUB_APP } from '../config.js';
import { backups } from './backups.js';
import { updateCommitButton } from './commit.js';
import { $, K, state, toast } from './context.js';
import { report } from './errors.js';
import { saveDraftNow, showKeepState } from './keepdrafts.js';
import { forgetPrivate } from './repocache.js';
import { repoList, forgetRepos } from './repos.js';
import { renderTree } from './tree.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- account

export const credStore = credentialStore(() => localStorage, () => sessionStorage);
export const auth = new Auth(GITHUB_APP, credStore);
export const installUrl = () => `https://github.com/apps/${GITHUB_APP.slug}/installations/new`;

/** Whoever the stored credentials say, checked with GitHub. */
export async function useCredentials() {
  const gh = new GitHub(auth);
  state.user = await gh.user();
  state.gh = gh;
  forgetPrivate(state.user.login); // (what another account read of its private repositories: not shown to this one)
  // keep the cached repository list: it is checked against the user, and refreshed anyway
  state.repos = null;
  repoList.reposFresh = false;
  showAccount();
}

export async function signInWithToken(token, remember) {
  const user = await new GitHub(token).user();
  credStore.remember = remember;
  auth.usePat(token);
  state.gh = new GitHub(auth);
  state.user = user;
  forgetPrivate(user.login);
  forgetRepos();
  showAccount();
}

export async function signInWithGitHub() {
  saveDraftNow();
  const { url, pending } = await auth.begin(location.href);
  sessionStorage.setItem(K.pending, JSON.stringify({ ...pending, hash: location.hash }));
  location.assign(url);
}

/**
 * Back from github.com: either signed in (?code=…&state=…), or meditor was installed on more
 * repositories (?installation_id=…&setup_action=…). Returns where to go next.
 */
export async function finishSignIn() {
  if (!signInReturn(location.search, null)) return;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(K.pending) || 'null'); sessionStorage.removeItem(K.pending); } catch { /* none */ }
  const back = signInReturn(location.search, pending);
  // drop the query: the code is single-use and should not stay in the address or history
  history.replaceState(null, '', location.pathname + (pending?.hash || location.hash));
  if (back.kind === 'ignore') return; // an error that answers no sign-in of this tab
  if (back.kind === 'error') {
    toast(`GitHub did not sign you in: ${escapeHtml(back.message)}`, 8000, { error: true });
    return;
  }
  if (back.kind === 'code') {
    let issued = false;
    try {
      credStore.remember = true;
      await auth.complete(back.code, back.state, pending);
      issued = true;
      forgetRepos();
      await useCredentials();
      const inst = await state.gh.request('GET', '/user/installations?per_page=1').catch(() => null);
      if (inst && inst.total_count === 0) {
        toast(`Signed in as <b>${escapeHtml(state.user.login)}</b>. Now <a href="${escapeHtml(installUrl())}">choose the repositories</a> meditor may edit.`, 15000);
      } else {
        toast(`Signed in as <b>${escapeHtml(state.user.login)}</b>.`);
      }
    } catch (e) {
      // A code GitHub would not take leaves things as they were. After it, an outage keeps the
      // new token (boot tries the user check again); GitHub refusing it revokes it.
      report(e, 'signing in with GitHub');
      if (issued && !keepSignIn(e)) auth.signOut();
      toast(escapeHtml(e.message), 8000, { error: true });
    }
    return;
  }
  // setup_action=install|update: meditor can see a different set of repositories now
  forgetRepos();
  toast(auth.kind === 'app'
    ? 'meditor can now see the repositories you chose. Open one with “open…”.'
    : 'meditor is installed. Sign in with GitHub to use it.', 8000);
}

export function signOut() {
  const was = auth.signOut();
  signedOut();
  toast(was?.kind === 'pat'
    ? 'Signed out. The token is forgotten by this browser; revoke it on GitHub if you no longer need it.'
    : 'Signed out.');
}

function signedOut() {
  state.gh = new GitHub(null);
  state.user = null;
  // what was read of private repositories is not left readable here (#132)
  forgetPrivate();
  forgetRepos();
  for (const url of state.images.values()) URL.revokeObjectURL(url);
  state.images.clear();
  showAccount();
}

/** Another tab signed out, or signed in as someone else: follow it. */
export async function accountChanged() {
  const was = state.user;
  signedOut(); // at once, so nothing is committed under the old name meanwhile
  if (!auth.creds) {
    if (was) toast('Signed out in another tab.');
    return;
  }
  try {
    await useCredentials();
  } catch (e) {
    report(e, 'following a sign-in from another tab');
    if (keepSignIn(e)) state.gh = new GitHub(auth);
  }
}

export function showAccount() {
  const b = $('account');
  if (state.user) {
    setHtml(b, `<img src="${escapeHtml(state.user.avatar_url)}&amp;s=40" alt=""> <span class="login">${escapeHtml(state.user.login)}</span>`);
    b.title = 'signed in to GitHub; click to sign out';
  } else {
    b.textContent = 'sign in';
    b.title = 'sign in to GitHub';
  }
  updateCommitButton();
  renderTree(); // whether files can be renamed or deleted
  if (state.user) backups.kick();
}

export function openSignin() {
  $('tokenInput').value = '';
  $('signinError').hidden = true;
  $('signout').hidden = !state.user;
  const who = $('whoBox');
  who.hidden = !state.user;
  if (state.user) {
    const how = auth.kind === 'app'
      ? `with GitHub · <a href="${escapeHtml(installUrl())}" target="_blank" rel="noopener">choose repositories ↗</a>`
      : 'with a personal access token';
    setHtml(who, `<img src="${escapeHtml(state.user.avatar_url)}&amp;s=56" alt=""><span>Signed in as <b>${escapeHtml(state.user.login)}</b> ${how}</span>`);
  }
  $('appBox').hidden = !auth.enabled || !!state.user;
  $('installLink').href = installUrl();
  $('patBox').open = !auth.enabled && !state.user;
  $('patBox').hidden = !!state.user;
  showKeepState();
  $('signinDlg').showModal();
}
