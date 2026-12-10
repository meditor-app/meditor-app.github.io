# meditor — project conventions

A static web page (GitHub Pages) for editing Markdown files in GitHub repositories: source
and rendered side by side, commits and pull requests through the GitHub REST API. Styled
after quedit (`~/quedit`), whose palette and panel layout it shares.

## Hard constraints

- **No runtime dependencies. No CDN. No build step.** `index.html` loads native ES modules
  from `src/`; Pages serves exactly those files.
- **No server** beyond `worker/relay.js`, a stateless Cloudflare Worker that only trades
  OAuth codes and refresh tokens for tokens (it holds the GitHub App's client secret).
  Everything else talks to `api.github.com` from the browser. Tokens are kept in the browser
  and sent nowhere but `api.github.com` (and, for renewal/revocation, the relay).
- `node --test tests/*.test.js` must pass with **zero `node_modules`**. So must
  `node tests/smoke.mjs` (CI's `smoke` job): the site as pages.yml's copy step builds it, in
  headless Chrome, with GitHub's API faked.
- **Only `src/ui.js` and `src/ui/*.js` touch the DOM.** `ui.js` is `boot()`, which wires the
  page's controls to the modules in `src/ui/`, one per part of the page (shared state and
  helpers in `ui/context.js`; the open document in `ui/document.js`). Rendering, API calls,
  auth, routing, edit commands and diffing are pure modules with headless tests; so is the
  relay (`tests/relay.test.js`).
- Raw HTML from documents (and from GitHub's renderer) goes through `sanitizeHtml` before it
  reaches the DOM, which HTML reaches only through `setHtml`/`insertHtml` in `src/ui/html.js`
  (the page's one Trusted Types policy; the CSP makes any other sink throw in Chromium). It must check URLs *after* decoding entities, prefix ids and names with
  `user-content-`, and keep only GitHub's classes; `tests/sanitize.test.js` runs a corpus of
  known XSS vectors (`tests/xss-vectors.js`) — add to it rather than weaken it.
- `index.html` carries a Content Security Policy (a `<meta>`; Pages cannot send headers): no
  inline scripts, styles or handlers, and network access only to this site, `api.github.com`
  and the relay. A new relay address or API host must be added there too (a test checks the
  relay).
- The rendered page's top-level blocks carry `data-line` (source line); scroll sync and task
  box toggling depend on it.
- Keep rendering off the typing path: a long document's preview is rendered in
  `src/render-worker.js` (a module worker that imports only pure modules; the page renders
  itself when there is no worker), and only the top-level blocks an edit changed are
  replaced (`src/renderjob.js`). The renderers get no callbacks there: links and images are
  resolved on the page once the HTML is back (`fixRelative` in `src/ui/preview.js`).
- It installs as an app (`manifest.webmanifest`, `sw.js`: cache first, a cache per deploy,
  see its header). A new file in `src/` must also go into `SHELL` in `sw.js` (`FONTS` for a
  font; a test checks), and a new top-level file the page needs must be
  copied in `.github/workflows/pages.yml`. The PNG icons are rendered from `icons/icon.svg`
  and `icons/icon-maskable.svg` with `rsvg-convert`: `icon-192.png`, `icon-512.png` and
  `github-app-logo.png` (512 px, uploaded by hand in the GitHub App's settings) from the first,
  which is cropped to the tile; `icon-maskable-512.png` and `apple-touch-icon.png` (180 px), which
  keep the margin their platforms cut into, from the second.

## Hosting

The site is `https://meditor-app.github.io/`, published from the repository
`meditor-app/meditor-app.github.io` (the organization's own site), so
that the origin is meditor's alone: local storage (the sign-in tokens, drafts) is shared by
every page of an origin (#12). **Never add another GitHub Pages site to `meditor-app`.** The
old address, `ondrik.github.io/meditor/`, is gone; `meditor-app.github.io/meditor/` (the
address before the move to the root) is the forwarding page in `meditor/`, kept so that
bookmarks and apps installed from there still find their way.

## Workflow

`master` is protected: every change goes through a pull request (opened as a draft), CI's
`test` job must pass, and Ondra merges by hand on GitHub. Never push to `master`, and never
merge a pull request. Merging deploys the site (GitHub Pages builds from `master`).
