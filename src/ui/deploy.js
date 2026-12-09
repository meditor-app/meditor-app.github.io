// The deploy this page is, as far as the service worker (sw.js) is concerned: what holds even
// when the rest of the page does not. Imported by errors.js, a module graph of its own that
// index.html loads before main.js, so nothing here may import ui.js or what it imports (a
// deploy whose page fails to start must still be able to get out of it).
//
// - A page that failed to start (an error before boot() finished: a module that threw or did
//   not load) lets a newer deploy take over at once, if the worker has one or finds one now,
//   and its error notice offers to reload into it. Otherwise a broken deploy would stay until
//   every window of the app was closed: sw.js serves it from the cache, and the usual offer of
//   an update (src/ui/install.js) is part of the page that broke.
// - A page brought back from the back/forward cache tells the worker which deploy it is
//   (HELLO). sw.js keeps a deploy's cache while a page of it is open, but cannot see a page in
//   that cache: if it dropped the cache meanwhile, it answers GONE, and the page reloads (into
//   the deploy in front) rather than load what it loads on first use from another deploy.

export const SKIP = 'meditor:skip-waiting';
export const HELLO = 'meditor:hello';
export const GONE = 'meditor:deploy-gone';

const sw = navigator.serviceWorker;
const $ = (id) => document.getElementById(id);

/** The commit this page was deployed from (pages.yml stamps it; '' in a checkout). */
const commit = () => $('build')?.dataset.sha ?? '';

if (sw) {
  addEventListener('pageshow', (e) => {
    if (e.persisted && sw.controller) sw.controller.postMessage({ type: HELLO, commit: commit() });
  });
  sw.addEventListener('message', (e) => {
    if (e.data === GONE) location.reload();
  });
}

let rescuing = false;

/**
 * The page failed to start: a newer deploy the worker has (or finds now) takes over, and the
 * error notice offers to reload into it.
 */
export function rescue() {
  if (!sw || rescuing) return;
  rescuing = true;
  sw.getRegistration().then((reg) => {
    if (!reg) return;
    const offer = () => {
      const b = $('errUpdate');
      if (!b) return;
      b.hidden = false;
      b.onclick = () => location.reload();
    };
    const take = (w) => {
      if (w.state === 'activated') {
        offer();
        return;
      }
      w.addEventListener('statechange', () => { if (w.state === 'activated') offer(); });
      w.postMessage(SKIP);
    };
    const follow = (w) => {
      if (!w) return;
      if (w.state === 'installed') take(w);
      else w.addEventListener('statechange', () => { if (w.state === 'installed') take(w); });
    };
    follow(reg.waiting);
    follow(reg.installing);
    reg.addEventListener('updatefound', () => follow(reg.installing));
    reg.update().catch(() => {});
  }, () => {});
}
