// meditor's service worker: lets the installed app start without a network.
//
// It keeps a copy of the page's own files (and nothing else: GitHub's API, the sign-in
// relay and images are never cached). Network first, so an update to the site is picked up
// on the next start whenever online; the copy is only used when the network fails (or, for
// the page itself, is slow to answer: online, but stalled).
//
// Pages lets the browser keep each file for 10 minutes, so the files are fetched past the
// browser's HTTP cache (asked again, which costs little when they have not changed): a copy
// of the previous deploy's module would otherwise be kept beside the new ones, and an import
// of one from the other can fail offline. For the same reason each deploy has a cache of its
// own, filled anew when it installs: pages.yml stamps the commit into the name.

// v4: drops copies of other pages that v3 kept as the app shell (#32)
const CACHE = 'meditor-v4-__MEDITOR_COMMIT__';
/** How long the page itself waits for the network before the copy is shown. */
const NETWORK_WAIT = 3000;
const SHELL = [
  './',
  'manifest.webmanifest',
  'src/app.css',
  'src/deck.css',
  'src/print.css',
  'src/main.js',
  'src/ui.js',
  'src/ui/account.js',
  'src/ui/backups.js',
  'src/ui/brokenlinks.js',
  'src/ui/commit.js',
  'src/ui/context.js',
  'src/ui/document.js',
  'src/ui/download.js',
  'src/ui/draftexport.js',
  'src/ui/drafthistory.js',
  'src/ui/editor.js',
  'src/ui/errors.js',
  'src/ui/fileops.js',
  'src/ui/findbar.js',
  'src/ui/fmtbar.js',
  'src/ui/gutter.js',
  'src/ui/highlighting.js',
  'src/ui/idb.js',
  'src/ui/install.js',
  'src/ui/keepdrafts.js',
  'src/ui/localfiles.js',
  'src/ui/menus.js',
  'src/ui/merge.js',
  'src/ui/navigation.js',
  'src/ui/paste.js',
  'src/ui/preview.js',
  'src/ui/previewevents.js',
  'src/ui/palette.js',
  'src/ui/quickswitch.js',
  'src/ui/recent.js',
  'src/ui/repos.js',
  'src/ui/scrollsync.js',
  'src/ui/share.js',
  'src/ui/sharedtext.js',
  'src/ui/srcmenu.js',
  'src/ui/steps.js',
  'src/ui/suggest.js',
  'src/ui/tabs.js',
  'src/ui/tree.js',
  'src/ui/typography.js',
  'src/ui/view.js',
  'src/ui/vim.js',
  'src/markdown.js',
  'src/overlays.js',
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
  'src/find.js',
  'src/linetops.js',
  'src/mdsyntax.js',
  'src/filetypes.js',
  'src/fork.js',
  'src/images.js',
  'src/drafts.js',
  'src/history.js',
  'src/transfer.js',
  'src/nav.js',
  'src/tabs.js',
  'src/undo.js',
  'src/vim.js',
  'src/vimkey.js',
  'src/linkassist.js',
  'src/jimbeamer.js',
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
  'icons/icon.svg',
  'icons/icon-192.png',
];

self.addEventListener('install', (e) => {
  const fresh = SHELL.map((u) => new Request(new URL(u, self.location), { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  let key = req;
  if (req.mode === 'navigate') {
    // the page itself, whatever its query (?code=… on the way back from signing in); any other
    // page of the site (the old /meditor/ address, a file opened directly) is left alone, so
    // that it never takes the app's place in the cache
    const root = new URL('./', self.registration.scope);
    if (url.pathname !== root.pathname && url.pathname !== root.pathname + 'index.html') return;
    key = new Request(root);
  }
  const got = fetch(req, { cache: 'no-cache' });
  // the copy kept (written before the worker may be stopped)
  e.waitUntil(got.then((res) => {
    if (!res.ok) return null;
    const copy = res.clone();
    return caches.open(CACHE).then((c) => c.put(key, copy));
  }).catch(() => {}));
  const copy = () => caches.match(key, { ignoreSearch: true });
  const answer = got.catch(() => copy().then((hit) => hit || Response.error()));
  if (req.mode !== 'navigate') {
    e.respondWith(answer);
    return;
  }
  e.respondWith(new Promise((ok) => {
    const slow = setTimeout(() => copy().then((hit) => { if (hit) ok(hit); }), NETWORK_WAIT);
    answer.then((res) => {
      clearTimeout(slow);
      ok(res);
    });
  }));
});
