// Installing meditor as an app, and its service worker.

import { $, toast } from './context.js';
import { SKIP } from './deploy.js';
import { scriptUrl } from './html.js';

// ---------------------------------------------------------------- installing as an app
//
// The browser offers to install the page (manifest.webmanifest) when it qualifies; Chrome
// and Edge let the page offer it too, with a button, through beforeinstallprompt. Other
// browsers install from their own menu (Safari: Share → Add to Dock / Home Screen).

let installPrompt = null;

export function initInstall() {
  initWorker();
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('install').hidden = false;
  });
  addEventListener('appinstalled', () => {
    installPrompt = null;
    $('install').hidden = true;
    toast('meditor is installed: start it from your applications like any other.');
    cacheFonts();
  });
  $('install').addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    $('install').hidden = true;
  });
}

// ---------------------------------------------------------------- the service worker
//
// sw.js serves the page from the cache of the deploy it was installed with (its header says
// how). It is registered once the page has loaded and is idle, so that a first visit's own
// files come first and the worker's install (all of the page's files again) after them; only
// over https (Pages), never from a checkout served for development, which it would keep
// serving stale. A page it already controls (localhost too, if registered by hand, as the smoke
// test does) watches for a new deploy: when one has installed, a toast offers to reload into it.

const CACHE_FONTS = 'meditor:cache-fonts';
const CHECK_EVERY = 60 * 60 * 1000; // how often a page left open asks whether there is a new deploy

let updating = false; // this page asked the new worker to take over: reload when it has

function initWorker() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const register = () => {
    const go = () => {
      sw.register(scriptUrl('sw.js')).then(watch, () => { /* offline start just will not work */ });
    };
    if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 5000 });
    else setTimeout(go, 1000);
  };
  if (location.protocol === 'https:') {
    if (document.readyState === 'complete') register();
    else addEventListener('load', register, { once: true });
  } else if (sw.controller) {
    sw.getRegistration().then((reg) => reg && watch(reg), () => {});
  }
  // A worker took over: the one this page asked to (reload into its deploy), or one another
  // window asked to (this page keeps its own deploy until it is reloaded). Not when this page had
  // none (the first visit's worker, done installing), nor when it replaced a worker of the older,
  // network-first kind, whose page came from the network, new already.
  let quiet = !sw.controller;
  globalThis.caches?.keys().then((ks) => { if (ks.some((k) => /^meditor-v[0-4]-/.test(k))) quiet = true; }, () => {});
  sw.addEventListener('controllerchange', () => {
    if (updating) {
      location.reload();
      return;
    }
    if (quiet) {
      quiet = false;
      return;
    }
    if (sw.controller) offerReload('meditor was updated in another window.', () => location.reload());
  });
  // the installed app keeps every font for offline use (others: each as it is first used)
  if (matchMedia('(display-mode: standalone)').matches) cacheFonts();
}

function cacheFonts() {
  navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage(CACHE_FONTS), () => {});
}

let watched = null;

/** Offers the deploy that `reg` installed, now and whenever one installs; checks for one now and then. */
function watch(reg) {
  if (watched === reg) return;
  watched = reg;
  const offer = (w) => {
    // (a worker that replaces an older kind takes over at once: offered only if it still waits)
    setTimeout(() => {
      if (reg.waiting === w && navigator.serviceWorker.controller) {
        offerReload('A new version of meditor is ready.', () => {
          updating = true;
          w.postMessage(SKIP);
        });
      }
    }, 1000);
  };
  const follow = (w) => w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
  if (reg.waiting) offer(reg.waiting);
  follow(reg.installing); // (one on its way already)
  reg.addEventListener('updatefound', () => follow(reg.installing));
  let checked = Date.now();
  const check = () => {
    checked = Date.now();
    reg.update().catch(() => {});
  };
  setInterval(check, CHECK_EVERY);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - checked > CHECK_EVERY / 6) check();
  });
}

function offerReload(text, reload) {
  toast(`${text} Your drafts are kept.`, 60000, { action: ['reload', reload] });
}
