// The render worker's queue (src/ui/preview.js): one job at a time, the newest waiting. Pure.
//
// Typing makes a job at every keystroke, faster than a long document renders. Only one is
// with the worker at a time; while it is, a newer job waits, and replaces any that was
// waiting before it (nobody wants the text as it was two keystrokes ago). So the preview
// follows the text as fast as the worker can render, and never falls behind by a queue.
//
// Each job has a sequence number; a reply is taken only for the job in flight (an answer from
// a worker that was given up on, or a duplicate, is dropped). The reply to a job that newer
// text has overtaken is still shown, being nearer than what the page shows, unless the newer
// job is for another document (`doc`): that would flash the old one's page in the new one's
// place.

export class RenderQueue {
  /** @param {(msg: object) => void} post sends {seq, ...job} to the worker */
  constructor(post) {
    this.post = post;
    this.seq = 0;
    this.inflight = null; // {seq, job}
    this.next = null; // {seq, job}
    this.waiters = []; // {seq, resolve}
  }

  /**
   * Render `job` ({doc, ...} and whatever the worker reads). The promise resolves once this
   * job's result, or a newer one's, has been shown (`settle`).
   * @returns {{seq: number, done: Promise<void>}}
   */
  request(job) {
    const seq = ++this.seq;
    const done = new Promise((resolve) => this.waiters.push({ seq, resolve }));
    if (this.inflight) this.next = { seq, job };
    else this.send({ seq, job });
    return { seq, done };
  }

  send(entry) {
    this.inflight = entry;
    this.post({ ...entry.job, seq: entry.seq });
  }

  /**
   * A reply from the worker. Returns the job it answers if the page should show it, else
   * null; either way the next job, if one waits, goes to the worker.
   * @returns {object|null}
   */
  receive(msg) {
    if (!this.inflight || msg?.seq !== this.inflight.seq) return null;
    const { job } = this.inflight;
    this.inflight = null;
    const next = this.next;
    this.next = null;
    if (next) this.send(next);
    return next && next.job.doc !== job.doc ? null : job;
  }

  /** The result of job `seq` has been shown (or failed): who waited for it, or an older one, goes on. */
  settle(seq) {
    const keep = [];
    for (const w of this.waiters) (w.seq <= seq ? w.resolve() : keep.push(w));
    this.waiters = keep;
  }

  /** Whether a job is with the worker. */
  get busy() {
    return !!this.inflight;
  }

  /**
   * The worker is gone: the newest job not answered ({seq, job}, or null), for the page to
   * do itself; nothing more is sent, nor any late reply taken.
   */
  abandon() {
    const last = this.next || this.inflight;
    this.inflight = null;
    this.next = null;
    this.post = () => {};
    return last;
  }
}
