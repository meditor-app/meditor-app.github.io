// Speed checks that a busy or slow machine does not fail, while a real regression still
// does. Wall-clock limits in milliseconds fail when other processes share the CPU (with a
// load of 28, 5,000 lines of JavaScript took 335 ms against a limit of 300). So:
//
// - time is CPU time, not the wall clock's, so that waiting while other processes run
//   does not count (that also skews ratios: a long run is interrupted more often than a
//   short one). A thread's CPU time counts in clock ticks (a millisecond, or four), the
//   process's also counts its other threads (the garbage collector's helpers), and the
//   wall clock counts waiting: each is at least the time the work took, so the time is
//   the least of them. A short piece of work is run several times in a row, so that what
//   is measured takes a few milliseconds;
// - assertLinear times the same work on an input of size n and, k times, on one of size
//   n/k: linear takes about as long, quadratic k times as long, exponential far more;
// - with `fast`, it also times the work against a plain regular-expression scan of the
//   same text, which catches a slowdown by a constant factor on any machine;
// - each time is the best of a few after a warm-up (the JIT has compiled the code by then,
//   and the fastest is the one the garbage collector and the caches were kind to), the
//   functions compared take turns, and a check that fails is measured again, with more runs,
//   before it counts: noise does not repeat, a regression does.
//
// Wall-clock time is kept only as a guard against hangs.
//
// TIMING_LOG=1 node --test … prints every measurement, for setting the limits.

import assert from 'node:assert/strict';

/** No single run may take longer than this (ms of wall-clock time), however busy the machine. */
const CEILING = 30000;

/** CPU time (ms) of this process, and of this thread (Node 23.9+). */
const cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
const threadCpu = process.threadCpuUsage
  && (() => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; });

/** How coarsely `threadCpu()` counts (ms): its largest step while spinning (if it moves). */
const TICK = threadCpu && (() => {
  let step = 0;
  const end = performance.now() + 100;
  for (let i = 0, c = threadCpu(); i < 5; i++) {
    let d;
    while (!(d = threadCpu() - c)) if (performance.now() > end) return Infinity;
    step = Math.max(step, d);
    c += d;
  }
  return step;
})();

/** What is measured takes at least this long (ms). */
const MEASURE = 3;

/** The time (ms) one call of `f` takes, over `times` calls in a row. */
function timeOf(f, times) {
  const [w, c, t] = [performance.now(), cpu(), threadCpu?.()];
  for (let i = 0; i < times; i++) f();
  const wall = performance.now() - w;
  if (wall > CEILING) assert.fail(`took ${(wall / 1000).toFixed(1)} s`);
  return Math.min(wall, cpu() - c, threadCpu ? threadCpu() - t + TICK : Infinity) / times;
}

/** Times `fs`; `verdict(ms)` says what is wrong, or nothing. Retries before failing. */
function check(label, fs, verdict, { reps = 2, tries = 3 } = {}) {
  // a warm-up, which also says how many calls in a row take MEASURE ms
  const times = fs.map((f) => Math.min(1000, Math.ceil(MEASURE / Math.max(timeOf(f, 1), 0.005))));
  for (let i = 1; ; i++) {
    // the best of reps · i rounds, taking turns
    const ms = fs.map(() => Infinity);
    for (let r = 0; r < reps * i; r++) fs.forEach((f, j) => { ms[j] = Math.min(ms[j], timeOf(f, times[j])); });
    const wrong = verdict(ms);
    if (process.env.TIMING_LOG) console.error(`${label}: ${ms.map((m) => m.toFixed(3)).join(' / ')} ms${wrong ? ` (${wrong})` : ''}`);
    if (!wrong) return;
    if (i === tries) assert.fail(`${label}: ${wrong} (in all of ${tries} tries)`);
  }
}

/** The reference work: tokenize `text` with a regular expression, as a highlighter might. */
function scan(text) {
  let h = 0;
  for (const m of text.matchAll(/\w+|\s+|[^\w\s]+/g)) h = (h * 31 + m[0].length + m.index) | 0;
  return h;
}

/**
 * Asserts that `make(size)()` takes time about linear in `size`: one run of `make(n)` must
 * take at most `limit` times as long as `k` runs of `make(n / k)`, which do the same amount
 * of work if it is linear (and allocate as much: the garbage collector treats them alike),
 * while quadratic work takes k (20) times as long, exponential far more. `make(size)` builds
 * the input and returns the work to time. With `runs` = 1, `make(n)` must take at most
 * `limit` times as long as one run of `make(n / k)`: time that is bounded, not linear.
 *
 * With `fast`, `make(size)` returns [work, text], `text` being the input the work reads,
 * and `make(n)` must also take at most `fast` times as long as tokenizing that text with a
 * regular expression: this catches a slowdown by a constant factor. Set `fast` to about
 * three times the most TIMING_LOG (above) shows, busy machine or not: room for a different
 * machine or Node.
 */
export function assertLinear(label, make, { n, k = 20, runs = k, limit = 4, fast, ...opts }) {
  const [small, big] = [make(Math.round(n / k)), make(n)].map((m) => (fast ? m : [m]));
  const fs = [() => { for (let i = 0; i < runs; i++) small[0](); }, big[0]];
  if (fast) fs.push(() => scan(big[1]));
  check(label, fs, ([s, b, r]) => (b > limit * s
    ? `${k}× the input took ${(runs * b / s).toFixed(1)}× as long (${(s / runs).toFixed(2)} → ${b.toFixed(1)} ms), more than ${limit * runs}×`
    : fast && b > fast * r
      ? `took ${(b / r).toFixed(1)}× as long as a scan of its input (${b.toFixed(1)} against ${r.toFixed(1)} ms), more than ${fast}×`
      : null), opts);
}
