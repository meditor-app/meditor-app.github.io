// The render worker: renders the preview off the page's thread, so that typing in a long
// document does not wait for its page (src/ui/preview.js starts it, as a module worker).
//
//   page → worker   {seq, kind: 'local'|'jimbeamer', text, doc}
//   worker → page   {seq, html, blocks} (renderjob.js), or {seq, error}
//
// No DOM here (a worker has none): only the pure renderers. What the HTML's links and images
// resolve to, the page works out when it gets it back.

import * as jimbeamer from './jimbeamer.js';
import { renderJob, useJimbeamer } from './renderjob.js';

useJimbeamer(jimbeamer); // (the page loads it only for a deck; here it is wanted at once)

self.addEventListener('message', ({ data }) => {
  const { seq } = data;
  try {
    const { html, blocks } = renderJob(data);
    // the blocks are the HTML, cut up: no need to send it twice
    self.postMessage(blocks ? { seq, blocks } : { seq, html });
  } catch (e) {
    self.postMessage({ seq, error: String(e?.message || e) });
  }
});
