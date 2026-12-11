// meditor's service worker: the page starts at once, and without a network.
//
// What it keeps: the page's own files (SHELL), a copy per deploy, and its fonts (FONTS); and
// nothing else (GitHub's API, the sign-in relay, images elsewhere are never touched). Any other
// page of the site (the old /meditor/ address, a file opened directly) is left to the network,
// so that it never takes the app's place (#32).
//
// Each deploy has a cache of its own, named after its commit (pages.yml stamps it into this
// file, so that each deploy is a new worker). Installing fills it, all at once, from the
// network past the browser's HTTP cache (Pages lets the browser keep a file for 10 minutes: a
// copy of the previous deploy's module would otherwise be cached beside the new ones, #127),
// and checks that the page it got is the deploy's own (a deploy that landed meanwhile fails the
// install, and the next check tries again).
//
// Cache first: the page and its modules come from the cache, never waiting for a network
// (a flaky one, an installed app on a train). A load never mixes two deploys: the page is
// served from the newest worker's cache, and everything it (or its render worker) asks for
// later, modules loaded on first use too, from the cache its page came from. That cache is
// marked with the page's client id (MARK), so that it is found again after the worker was
// stopped, and kept while any page of its deploy is open, a new deploy installed or not. A page
// in the back/forward cache is not among the open ones: brought back, it says which deploy it
// is (HELLO), and is marked again, or told that its deploy is gone (GONE), and reloads.
//
// A new deploy installs in the background (the browser checks this file at each start, and
// the page every hour and when it is shown again: src/ui/install.js), then waits: the page
// says "a new version is ready", and a click on reload lets it take over (SKIP) and reloads.
// The pages open meanwhile keep their deploy until they are reloaded; closing every window of
// the app lets the new one take over too. A page that failed to start does not wait: it lets a
// newer deploy take over at once, and its error notice offers to reload (src/ui/deploy.js, in
// the module graph of errors.js, apart from the page that broke). A worker of the network-first kind (v4 and before)
// is replaced at once, as it replaced itself: the page it served came from the network, so it
// is the new deploy's already.
//
// Fonts are not part of the install, every first visitor would download them (640 KB, most of
// it the maths font); each is kept the first time it is used, in a cache of their own that
// outlives deploys (a font file is never changed in place: a changed one gets a new name, or
// FONTS_CACHE a new version). The installed app (display-mode: standalone) asks for all of them
// at start (CACHE_FONTS), so that it has them offline before it first needs them.

// v5: cache first, per deploy, the fonts apart (#132)
const COMMIT = '__MEDITOR_COMMIT__';
const CACHE = `meditor-v5-${COMMIT}`;
const FONTS_CACHE = 'meditor-fonts-v1';
/** A deploy's cache, of this scheme or an older one (v4 and before: network first, never marked). */
const DEPLOY = /^meditor-v(\d+)-/;
/** Where a deploy's cache marks the clients it serves (a URL of the site that is never a file). */
const MARK = '__meditor-client__/';
/** Messages from the page. */
const SKIP = 'meditor:skip-waiting';
const CACHE_FONTS = 'meditor:cache-fonts';
const HELLO = 'meditor:hello'; // {type, commit}: a page back from the back/forward cache (src/ui/deploy.js)
const GONE = 'meditor:deploy-gone'; // the answer, if its deploy's cache is no longer kept

const SHELL = [
  './',
  'manifest.webmanifest',
  'src/app.css',
  'src/deck.css',
  'src/latex.css',
  'src/print.css',
  'src/main.js',
  'src/ui.js',
  'src/ui/account.js',
  'src/ui/backups.js',
  'src/ui/brokenlinks.js',
  'src/ui/changes.js',
  'src/ui/commit.js',
  'src/ui/context.js',
  'src/ui/deploy.js',
  'src/ui/document.js',
  'src/ui/download.js',
  'src/ui/draftexport.js',
  'src/ui/drafthistory.js',
  'src/ui/filehistory.js',
  'src/ui/editor.js',
  'src/ui/errors.js',
  'src/ui/fileops.js',
  'src/ui/findbar.js',
  'src/ui/fmtbar.js',
  'src/ui/gutter.js',
  'src/ui/highlighting.js',
  'src/ui/html.js',
  'src/ui/idb.js',
  'src/ui/install.js',
  'src/ui/keepdrafts.js',
  'src/ui/localfiles.js',
  'src/ui/menus.js',
  'src/ui/merge.js',
  'src/ui/navigation.js',
  'src/ui/paste.js',
  'src/ui/preview.js',
  'src/ui/present.js',
  'src/ui/previewevents.js',
  'src/ui/palette.js',
  'src/ui/quickswitch.js',
  'src/ui/recent.js',
  'src/ui/repocache.js',
  'src/ui/repos.js',
  'src/ui/scrollsync.js',
  'src/ui/share.js',
  'src/ui/sharedtext.js',
  'src/ui/srcmenu.js',
  'src/ui/steps.js',
  'src/ui/suggest.js',
  'src/ui/tabs.js',
  'src/ui/texincludes.js',
  'src/ui/tree.js',
  'src/ui/typography.js',
  'src/ui/view.js',
  'src/ui/vim.js',
  'src/markdown.js',
  'src/overlays.js',
  'src/present.js',
  'src/highlight.js',
  'src/emoji.js',
  'src/entities.js',
  'src/github.js',
  'src/auth.js',
  'src/config.js',
  'src/errorlog.js',
  'src/links.js',
  'src/sharelink.js',
  'src/sharetext.js',
  'src/edit.js',
  'src/diff.js',
  'src/changemarks.js',
  'src/find.js',
  'src/linetops.js',
  'src/mdsyntax.js',
  'src/filetypes.js',
  'src/fork.js',
  'src/images.js',
  'src/drafts.js',
  'src/history.js',
  'src/filehistory.js',
  'src/transfer.js',
  'src/nav.js',
  'src/tabs.js',
  'src/undo.js',
  'src/vim.js',
  'src/vimkey.js',
  'src/linkassist.js',
  'src/completions.js',
  'src/jimbeamer.js',
  'src/latex.js',
  'src/tikz.js',
  'src/latexwords.js',
  'src/bibtex.js',
  'src/quickopen.js',
  'src/listkeys.js',
  'src/commands.js',
  'src/typography.js',
  'src/fmtstrip.js',
  'src/backup.js',
  'src/htmlmd.js',
  'src/mathmd.js',
  'src/table.js',
  'src/export.js',
  'src/texmath.js',
  'src/texmacros.js',
  'src/localfile.js',
  'src/renderjob.js',
  'src/renderqueue.js',
  'src/render-worker.js',
  'icons/icon.svg',
  'icons/icon-192.png',
];

const FONTS = [
  'src/fonts/latinmodern-math.woff2',
  'src/fonts/lmsans10-regular.woff2',
  'src/fonts/lmsans10-bold.woff2',
  'src/fonts/lmsans10-oblique.woff2',
  'src/fonts/lmmono10-regular.woff2',
  'src/fonts/lmsans12-regular.woff2',
  'src/fonts/lmsans12-oblique.woff2',
  'src/fonts/lmsans9-regular.woff2',
  'src/fonts/lmsans8-regular.woff2',
  'src/fonts/lmroman10-regular.woff2',
  'src/fonts/lmroman10-italic.woff2',
  'src/fonts/lmroman10-bold.woff2',
];

const scope = () => new URL(self.registration.scope);
const fresh = (u) => new Request(new URL(u, scope()), { cache: 'reload' });
const markUrl = (id) => new URL(MARK + encodeURIComponent(id), scope()).href;
const isFont = (url) => FONTS.some((f) => new URL(f, scope()).href === url.href);

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(fresh));
    // the page cached must be this deploy's (stamped by pages.yml; a checkout's is not)
    const page = await (await cache.match(new URL('./', scope()).href))?.text();
    const sha = page?.match(/data-sha="([0-9a-f]{40})"/)?.[1];
    if (/^[0-9a-f]{40}$/.test(COMMIT) && sha && sha !== COMMIT) {
      await caches.delete(CACHE);
      throw new Error(`the site is ${sha}, not ${COMMIT}: deployed while this one installed`);
    }
    // replacing a network-first worker (v4 and before): at once, as it would have
    const old = (await caches.keys()).some((k) => DEPLOY.test(k) && +k.match(DEPLOY)[1] < 5);
    if (old) await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(prune().then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => {
  if (e.data === SKIP) self.skipWaiting();
  else if (e.data === CACHE_FONTS) e.waitUntil(cacheFonts());
  else if (e.data?.type === HELLO && e.source) e.waitUntil(hello(e.source, String(e.data.commit ?? '')));
});

/**
 * A page back from the back/forward cache, of deploy `commit`: while it was there, it was not
 * among the clients, so its mark may have been dropped, and its deploy's cache with it. Marked
 * again if that cache is still kept; else told so, to reload (not to mix deploys).
 */
async function hello(client, commit) {
  served.delete(client.id);
  let name = await markedCache(client.id);
  if (!name) {
    const k = `meditor-v5-${commit}`;
    if ((await caches.keys()).includes(k)) name = k;
  }
  if (name) await mark(client.id, name);
  else client.postMessage(GONE);
}

/** Every font, into their cache (those it lacks). */
async function cacheFonts() {
  const cache = await caches.open(FONTS_CACHE);
  await Promise.all(FONTS.map(async (f) => {
    const req = fresh(f);
    if (await cache.match(req)) return;
    const res = await fetch(req).catch(() => null);
    if (res?.ok) await cache.put(req, res);
  }));
}

const served = new Map(); // client id -> the name of the cache it is served from (as MARK says)

/** The cache that client `id` is served from: its page's, or this deploy's. */
async function cacheOf(id) {
  if (!id) return CACHE;
  if (served.has(id)) return served.get(id);
  const name = (await markedCache(id)) ?? CACHE;
  served.set(id, name);
  return name;
}

/** The cache marked as client `id`'s, or null. */
async function markedCache(id) {
  for (const k of await caches.keys()) {
    if (DEPLOY.test(k) && await (await caches.open(k)).match(markUrl(id))) return k;
  }
  return null;
}

/** Client `id` (a page, a worker it started) is served from cache `name`, from now on. */
function mark(id, name) {
  served.set(id, name);
  return caches.open(name).then((c) => c.put(markUrl(id), new Response(''))).catch(() => {});
}

/**
 * Forgets the marks of clients that are gone, and the caches of deploys that no open page uses
 * any more (all of the older kind); not this deploy's, nor the fonts'.
 */
async function prune() {
  const live = new Set((await self.clients.matchAll({ includeUncontrolled: true, type: 'all' })).map((c) => c.id));
  for (const [id] of served) if (!live.has(id)) served.delete(id);
  for (const k of await caches.keys()) {
    if (!k.startsWith('meditor-') || k === FONTS_CACHE) continue;
    if (!DEPLOY.test(k)) {
      if (k.startsWith('meditor-fonts-')) await caches.delete(k); // (an older version of the fonts')
      continue;
    }
    const cache = await caches.open(k);
    const marks = (await cache.keys()).filter((r) => r.url.startsWith(new URL(MARK, scope()).href));
    const gone = marks.filter((r) => !live.has(decodeURIComponent(r.url.slice(r.url.lastIndexOf('/') + 1))));
    if (k !== CACHE && gone.length === marks.length) await caches.delete(k);
    else await Promise.all(gone.map((r) => cache.delete(r)));
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // the page itself, whatever its query (?code=… on the way back from signing in); any other
    // page of the site is left alone
    const root = new URL('./', scope());
    if (url.pathname !== root.pathname && url.pathname !== root.pathname + 'index.html') return;
    const page = answer(req, root.href, CACHE);
    if (e.resultingClientId) e.waitUntil(mark(e.resultingClientId, CACHE).then(prune));
    e.respondWith(page);
    return;
  }
  if (url.href.startsWith(new URL(MARK, scope()).href)) return;
  if (isFont(url)) {
    e.respondWith(answer(req, req, FONTS_CACHE));
    return;
  }
  // a module, a sheet, an image of the site: from the cache its page came from; a worker the
  // page starts (the render worker) is served from it too
  const name = cacheOf(e.clientId);
  if (e.resultingClientId) e.waitUntil(name.then((n) => mark(e.resultingClientId, n)));
  e.respondWith(name.then((n) => answer(req, req, n)));
});

/**
 * The copy kept in cache `name` under `key`; or, if there is none, the network's, kept there
 * (unless `name` is an older deploy's, which a newer file would mix with: then only passed on).
 */
async function answer(req, key, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(key, { ignoreSearch: req.mode === 'navigate' });
  if (hit) return hit;
  const res = await fetch(req, { cache: 'no-cache' });
  if (res.ok && (name === CACHE || name === FONTS_CACHE)) await cache.put(key, res.clone()).catch(() => {});
  return res;
}
