// The page's one Trusted Types policy, `meditor`, and the only place that hands HTML to the
// DOM. index.html's Content Security Policy has `require-trusted-types-for 'script';
// trusted-types meditor`: in a browser that enforces it (Chromium), assigning a plain string
// to innerHTML (or insertAdjacentHTML, DOMParser, a worker's script URL…) throws, and no other
// policy can be made. So every HTML sink of the page goes through setHtml() / insertHtml()
// below, and a test (tests/app.test.js) checks that no other file of src/ uses one.
//
// The policy itself checks nothing: createHTML is the identity. The HTML's safety is, as
// before, that of what is passed in, which is always one of
//   - markup written here, with every value from outside through escapeHtml (src/escape.js);
//   - a document rendered by the pure renderers (src/markdown.js and the rest), whose raw HTML
//     went through sanitizeHtml; or GitHub's rendering, through sanitizeGithubHtml;
//   - a diff (src/diff.js's diffHtml), which escapes the texts it compares.
// What the policy adds is that this list is now enforced: a new sink that bypasses these
// helpers fails in Chromium (and in the smoke test, tests/smoke.mjs), instead of quietly
// taking whatever string it is given. Pass only such HTML to these helpers.
//
// Script URLs (a worker's, the service worker's) go through scriptUrl(), which lets only this
// site's own files through.
//
// Where there are no Trusted Types (Firefox, Safari, node), strings pass through unchanged.

const policy = globalThis.trustedTypes?.createPolicy('meditor', {
  createHTML: (html) => html, // see above: escaped or sanitised already
  createScriptURL: (url) => {
    const u = new URL(url, document.baseURI);
    if (u.origin !== location.origin) throw new TypeError(`not a script of this site: ${url}`);
    return u.href;
  },
}) ?? null;

/** `html` (escaped or sanitised: see above) as what an HTML sink takes. */
export const trustedHtml = (html) => (policy ? policy.createHTML(html) : html);

/** A script of this site (a worker's) as what a script URL sink takes; throws for another site's. */
export function scriptUrl(url) {
  if (policy) return policy.createScriptURL(String(url));
  if (new URL(url, document.baseURI).origin !== location.origin) throw new TypeError(`not a script of this site: ${url}`);
  return url;
}

/** el.innerHTML = html (escaped or sanitised). */
export function setHtml(el, html) {
  el.innerHTML = trustedHtml(html);
}

/** el.insertAdjacentHTML(where, html) (escaped or sanitised). */
export function insertHtml(el, where, html) {
  el.insertAdjacentHTML(where, trustedHtml(html));
}
