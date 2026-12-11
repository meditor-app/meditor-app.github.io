// The render worker: renders the preview off the page's thread, so that typing in a long
// document does not wait for its page (src/ui/preview.js starts it, as a module worker).
//
//   page → worker   {seq, kind: 'local'|'jimbeamer'|'latex', text, doc, words, files?, path?}
//   worker → page   {seq, html, blocks, includes?} (renderjob.js), or {seq, error}
//                   {of: seq, words}: the word count of job `seq`'s text (if it asked)
//
// No DOM here (a worker has none): only the pure renderers. What the HTML's links and images
// resolve to, the page works out when it gets it back.
//
// The word count (edit.js countWords) reads the whole text, tens of milliseconds in a long
// document, as long as rendering it or longer once only the blocks edited are rendered: so it
// waits until no newer job has come for a moment (WORDS_DELAY), as typing pauses, and is sent
// on its own (#132).

import * as jimbeamer from './jimbeamer.js';
import * as latex from './latex.js';
import * as tikz from './tikz.js';
import { renderJob, useJimbeamer, useLatex, useTikz } from './renderjob.js';
import { countWords } from './edit.js';

useJimbeamer(jimbeamer); // (the page loads it only for a deck; here it is wanted at once)
useLatex(latex); // (and latex.js only for a .tex file)
useTikz(tikz); // (and tikz.js only for one with a picture)

const WORDS_DELAY = 250; // ms

let counting = null; // the word count waiting to be made

self.addEventListener('message', ({ data }) => {
  const { seq } = data;
  clearTimeout(counting);
  counting = null;
  try {
    const { html, blocks, includes } = renderJob(data);
    // the blocks are the HTML, cut up: no need to send it twice
    self.postMessage({ seq, ...(blocks ? { blocks } : { html }), ...(includes ? { includes } : {}) });
  } catch (e) {
    self.postMessage({ seq, error: String(e?.message || e) });
  }
  if (data.words) counting = setTimeout(() => self.postMessage({ of: seq, words: countWords(data.text) }), WORDS_DELAY);
});
