// What went wrong in this tab: the last errors, kept in memory only (nothing is sent anywhere),
// for the error notice and the diagnostics dialog (src/ui/errors.js), and the plain-text report
// a user can copy into an issue, with tokens and other secrets taken out by redact().
//
// Pure, so it is tested headless (tests/errorlog.test.js).

export const MAX_ENTRIES = 50;
export const MAX_MESSAGE = 500; // characters of an entry's message
export const MAX_STACK = 4000; // and of its stack

const R = '[redacted]';

// GitHub's tokens: personal (classic ghp_, fine-grained github_pat_), OAuth (gho_), a GitHub
// App's user tokens and their refresh tokens (ghu_, ghr_), installation tokens (ghs_). Not only
// at a word's start: percent-encoding glues one to a hex digit ('%3Dghr_…'), a name to a '_'.
const GH_TOKEN = /(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{20,})/g;
// an Authorization header's value, wherever it is written down
const AUTH_HEADER = /(\bauthorization\b["']?\s*[:=]\s*["']?)[^"'\n,}]+/gi;
// a scheme and a credential after it ("Bearer x", "token x"): only something that looks like
// a credential, so that "the token is not valid" stays as it is
const AUTH_VALUE = /\b(bearer|token|basic)(\s+)[A-Za-z0-9._~+/-]{16,}=*/gi;
// what OAuth (and auth.js's stored credentials and pending sign-in) keeps under these names
const SECRET_NAMES = 'code|state|access_token|refresh_token|id_token|code_verifier|client_secret|token|refresh|verifier|password|secret';
// in a URL's query or fragment, or a form body: name=value; percent-encoded too, as in a URL
// inside another's query (?, &, #, ;, = as %3F, %26, %23, %3B, %3D)
const PARAM = new RegExp(`((?:[?&#;]|%(?:3F|26|23|3B))\\s*(?:${SECRET_NAMES})(?:=|%3D))(?:(?!%26|%23|%3B)[^&#;\\s"'<>])*`, 'gi');
// in JSON: "name": "value" (or a number)
const JSON_FIELD = new RegExp(`("(?:${SECRET_NAMES})"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|[0-9]+)`, 'gi');
// and percent-encoded: %22name%22%3A%22value%22
const JSON_ENCODED = new RegExp(`(%22(?:${SECRET_NAMES})%22(?:\\s|%20)*(?::|%3A)(?:\\s|%20)*)(?:%22(?:(?!%22)[^"\\s])*%22|[0-9]+)`, 'gi');

/**
 * `text` with credentials taken out: GitHub tokens, Authorization values, OAuth codes,
 * states, verifiers and tokens in URLs and JSON, and each of `secrets` (strings known to be
 * secret: the tokens signed in with, a pending sign-in's verifier) wherever it appears.
 * @param {unknown} text @param {Iterable<string>} [secrets]
 */
export function redact(text, secrets = []) {
  let s = text == null ? '' : String(text);
  for (const x of secrets) {
    if (typeof x === 'string' && x.length >= 8) s = s.split(x).join(R);
  }
  return s
    .replace(GH_TOKEN, R)
    .replace(AUTH_HEADER, `$1${R}`)
    .replace(AUTH_VALUE, `$1$2${R}`)
    .replace(PARAM, `$1${R}`)
    .replace(JSON_FIELD, `$1"${R}"`)
    .replace(JSON_ENCODED, `$1%22${R}%22`);
}

/** `s` cut to `max` characters, saying so. */
export function cap(s, max) {
  return s.length <= max ? s : `${s.slice(0, max)}… (${s.length - max} more characters)`;
}

/**
 * Whatever was thrown (an Error, a DOMException, a string, an object, nothing) as
 * `{name, message, stack}`, strings all.
 */
export function describe(thrown) {
  if (thrown instanceof Error || (thrown && typeof thrown === 'object' && 'message' in thrown)) {
    const name = String(thrown.name || 'Error');
    const message = String(thrown.message ?? '') || name;
    return { name, message, stack: typeof thrown.stack === 'string' ? thrown.stack : '' };
  }
  if (thrown === undefined) return { name: '', message: 'undefined', stack: '' };
  if (typeof thrown === 'object' && thrown !== null) {
    let message;
    try { message = JSON.stringify(thrown); } catch { message = Object.prototype.toString.call(thrown); }
    return { name: '', message: message ?? String(thrown), stack: '' };
  }
  return { name: '', message: String(thrown), stack: '' };
}

const EXTENSION = /\b(?:chrome|moz|safari|safari-web|ms-browser)-extension:\/\//;
const URL_IN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]+/gi;

/**
 * Whether an error is noise not worth a word: the ResizeObserver loop warning, a fetch or
 * picker the user (or the page) aborted, a cross-origin "Script error." with nothing to go
 * on, and errors from browser extensions or other sites' scripts (none of whose code is
 * this origin's).
 * @param {{name?: string, message?: string, stack?: string, filename?: string}} e
 * @param {string} origin this page's origin
 */
export function isNoise(e, origin) {
  const message = e.message || '';
  if (/ResizeObserver loop/i.test(message)) return true;
  if (e.name === 'AbortError') return true;
  if (/^(?:Uncaught )?Script error\.?$/i.test(message) && !e.stack) return true;
  if (e.filename && !e.filename.startsWith(origin) && !/^(?:blob|data):/.test(e.filename)) return true;
  if (EXTENSION.test(e.filename || '')) return true;
  // (the frames' addresses only: the message, which a stack starts with, may name any URL)
  const frames = (e.stack || '').split('\n').filter((l) => /^\s*at\s|@/.test(l)).join('\n');
  const urls = frames.match(URL_IN) || [];
  if (urls.length && !urls.some((u) => u.startsWith(origin))) return true;
  return false;
}

/**
 * The last MAX_ENTRIES errors, oldest first. One like an earlier one (same kind, message,
 * stack and action) is not added again: the earlier one counts it, and moves to the end.
 */
export class ErrorLog {
  constructor({ max = MAX_ENTRIES, now = () => Date.now() } = {}) {
    this.max = max;
    this.now = now;
    this.list = [];
    this.total = 0; // every error recorded, repeats too
  }

  /**
   * Records an error (message and stack redacted and capped). Returns the entry, and
   * whether it repeats an earlier one.
   * @param {{message?: string, stack?: string, action?: string, kind?: string, time?: number}} e
   * @param {Iterable<string>} [secrets] see redact()
   * @returns {{entry: {time: number, first: number, message: string, stack: string, action: string, kind: string, count: number}, repeat: boolean}}
   */
  add(e, secrets = []) {
    const time = e.time ?? this.now();
    const message = cap(redact(e.message || '(no message)', secrets), MAX_MESSAGE);
    const stack = cap(redact(e.stack || '', secrets), MAX_STACK);
    const action = cap(redact(e.action || '', secrets), 200);
    const kind = e.kind || 'error';
    this.total++;
    const i = this.list.findIndex((x) => x.kind === kind && x.message === message && x.stack === stack && x.action === action);
    if (i >= 0) {
      const [entry] = this.list.splice(i, 1);
      entry.count++;
      entry.time = time;
      this.list.push(entry);
      return { entry, repeat: true };
    }
    const entry = { time, first: time, message, stack, action, kind, count: 1 };
    this.list.push(entry);
    if (this.list.length > this.max) this.list.splice(0, this.list.length - this.max);
    return { entry, repeat: false };
  }

  entries() { return [...this.list]; }

  clear() {
    this.list = [];
    this.total = 0;
  }
}

/** A time as the report writes it: UTC, to the second. */
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The plain-text report "copy diagnostics" copies: the environment, then the errors, newest
 * first; all of it redacted (again: a token may have been renewed since an entry was made).
 * @param {{entries: object[], build?: string, userAgent?: string, displayMode?: string,
 *   document?: string, online?: boolean, page?: string, now?: number, secrets?: Iterable<string>}} d
 */
export function diagnosticsReport(d) {
  const secrets = [...(d.secrets || [])];
  const lines = [
    'meditor diagnostics',
    `time: ${iso(d.now ?? Date.now())}`,
    `build: ${d.build || 'unknown'}`,
    `browser: ${d.userAgent || 'unknown'}`,
    `display: ${d.displayMode || 'unknown'}`,
    `online: ${d.online === undefined ? 'unknown' : d.online ? 'yes' : 'no'}`,
  ];
  if (d.page) lines.push(`page: ${d.page}`);
  if (d.document) lines.push(`document: ${d.document}`);
  const list = [...d.entries].reverse();
  lines.push('', list.length ? `errors (${list.length}, newest first):` : 'errors: none recorded in this tab');
  for (const e of list) {
    const times = e.count > 1 ? ` (×${e.count}, first ${iso(e.first)})` : '';
    lines.push('', `[${iso(e.time)}] ${e.kind}${e.action ? ` while ${e.action}` : ''}${times}`, `  ${e.message}`);
    if (e.stack) for (const l of e.stack.split('\n')) lines.push(`    ${l.trim()}`);
  }
  return redact(lines.join('\n'), secrets) + '\n';
}
