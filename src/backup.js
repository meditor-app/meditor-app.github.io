// Drafts backed up to GitHub (optional, per repository, off until the user turns it on), so
// that a lost or wiped device loses nothing, and another device can pick the drafts up.
//
// Where: one ref per device and repository, refs/meditor/drafts/<device id>. It is outside
// refs/heads/, so GitHub shows it as no branch, and the repository's real branches are never
// touched (github.js writes no other ref: isBackupRef). Should GitHub refuse that ref (422), the
// branch meditor-drafts/<device id> is used instead, and the page says so.
//
// What: each backup is a commit whose parent is the device's previous backup (so GitHub keeps
// the history), with exactly these files:
//   manifest.json        which drafts there are: the device, and per draft its branch, path,
//                        the version of the file it was made on, when, and its text's blob
//   drafts/<blob sha>    a draft's text (named by its content, so that no name can clash,
//                        and nothing lands under .github/workflows/ or the like)
//   images/<blob sha>    a pasted image of a draft, that its text still links to
// With no draft left, a commit holds the manifest alone: a draft committed (or discarded) here
// is gone from the backup too.
//
// When: about 10 s after the last change to a draft, at most every 30 s, and when the page is
// hidden; never offline or signed out, and not at all when nothing changed since the last
// backup (the manifest's fingerprint is kept). Failures are retried later and later.
//
// The tabs of one browser share its storage (drafts, and the state of the backups kept here),
// so each tab builds the backup from storage, the whole of it: whichever tab writes it, the
// same is written. A lease in storage keeps two tabs from writing at once; should they anyway,
// the ref only ever moves from the commit read just before (no force), and the loser tries
// again, finds the fingerprint written, and stops.
//
// Reading: another device's manifest is untrusted (that device, or anyone who can push to the
// repository, may have written anything there), so parseManifest checks every field and drops
// what does not hold.

import { isSafePath, isSafeRef, isBackupRef, bytesToBase64 } from './github.js';
import { referencedPaths } from './images.js';
import { joinPath, dirname } from './links.js';

export const KEYS = {
  settings: 'meditor:backup', // { repos: { 'owner/name': { on, mode } }, asked: {…}, ignored: {…} }
  device: 'meditor:device', // { id, name }
  state: 'meditor:backup:', // + 'owner/name': the last backup of it, see Backups
  draft: 'meditor:draft:', // drafts.js / src/ui/document.js: 'meditor:draft:owner/name@ref:path'
};

export const MANIFEST = 'manifest.json';
export const DEBOUNCE = 10_000; // after the last change
export const MIN_GAP = 30_000; // between two backups of a repository
export const MAX_BACKOFF = 30 * 60_000;
const LEASE = 60_000;
const LIST_TTL = 2 * 60_000; // how long a list of the other devices' backups is reused
const MAX_MANIFEST = 2 * 1024 * 1024;
const MAX_DRAFTS = 1000;
const MAX_IMAGES = 100;

const SHA = /^[0-9a-f]{40}$/;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

// ---------------------------------------------------------------- the device

export const isDeviceId = (s) => typeof s === 'string' && /^[a-z0-9]{8,40}$/.test(s);

/** A random id for this browser (not tied to the account): 16 letters and digits. */
export function newDeviceId(random = (a) => crypto.getRandomValues(a)) {
  const bytes = random(new Uint8Array(16));
  return Array.from(bytes, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}

/** "Chrome on Linux", from navigator.userAgentData if there is one, else the user agent. */
export function defaultDeviceName(nav = {}) {
  const ua = String(nav.userAgent || '');
  const brands = (nav.userAgentData?.brands || []).map((b) => b.brand);
  const browser = brands.find((b) => /Edge|Opera|Brave|Vivaldi/.test(b))?.replace(/^Microsoft /, '')
    || (brands.includes('Google Chrome') && 'Chrome') || (brands.includes('Chromium') && 'Chromium')
    || (/Edg\//.test(ua) && 'Edge') || (/OPR\//.test(ua) && 'Opera') || (/Firefox\//.test(ua) && 'Firefox')
    || (/Chrome\//.test(ua) && 'Chrome') || (/Safari\//.test(ua) && 'Safari') || 'a browser';
  const p = nav.userAgentData?.platform || ua;
  const os = (/Android/i.test(p) && 'Android') || (/iPhone|iPad|iOS/i.test(p) && 'iOS') || (/CrOS|Chrome OS/i.test(p) && 'ChromeOS')
    || (/Mac/i.test(p) && 'macOS') || (/Win/i.test(p) && 'Windows') || (/Linux|X11/i.test(p) && 'Linux') || '';
  return os ? `${browser} on ${os}` : browser;
}

/** A device name as shown and stored: one line, no control characters, at most 60 characters. */
export function cleanName(s) {
  return String(s ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

// ---------------------------------------------------------------- drafts and blobs

/** 'meditor:draft:owner/name@ref:path' → {owner, name, ref, path}, or null. Git refs hold no ':'. */
export function parseDraftKey(key) {
  if (typeof key !== 'string' || !key.startsWith(KEYS.draft)) return null;
  const m = /^([^/@:]+)\/([^/@:]+)@([^:]+):(.+)$/.exec(key.slice(KEYS.draft.length));
  return m && { owner: m[1], name: m[2], ref: m[3], path: m[4] };
}

const utf8 = (s) => new TextEncoder().encode(s);

/** Git's id of a blob with these bytes (or this text): what GitHub will call it. */
export async function gitBlobSha(data) {
  const bytes = typeof data === 'string' ? utf8(data) : data;
  const head = utf8(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- the manifest

/**
 * The manifest of a backup: `device` {id, name}, and the drafts, each {ref, path, base (the
 * blob it was made on; null: a new file; absent: not known), at, blob, size, images}.
 */
export function buildManifest(device, drafts, written) {
  return {
    meditor: 'drafts-backup',
    format: 1,
    device: { id: device.id, name: cleanName(device.name) },
    written,
    drafts: [...drafts].sort((a, b) => (a.ref + '\n' + a.path < b.ref + '\n' + b.path ? -1 : 1)).map((d) => ({
      ref: d.ref,
      path: d.path,
      ...(d.base === undefined ? {} : { base: d.base }),
      at: d.at,
      blob: d.blob,
      size: d.size,
      images: d.images.map((i) => ({ path: i.path, rel: i.rel, type: i.type || '', blob: i.blob, size: i.size })),
    })),
  };
}

/** What decides whether a backup is needed: the manifest without the time it was written. */
export const fingerprint = (manifest) => gitBlobSha(JSON.stringify({ ...manifest, written: 0 }));

const finiteTime = (t) => typeof t === 'number' && Number.isFinite(t) && t >= 0;

/** An image of another device's draft, checked: it must sit where its link from the draft says. */
function checkImage(i, draftPath) {
  if (!i || typeof i !== 'object' || !SHA.test(i.blob) || typeof i.rel !== 'string' || i.rel.length > 300) return null;
  if (!isSafePath(i.path) || !IMAGE_EXT.test(i.path) || /^[a-z][a-z0-9+.-]*:|^\/|\\/i.test(i.rel)) return null;
  let at;
  try { at = joinPath(dirname(draftPath), i.rel); } catch { at = null; }
  if (at !== i.path) return null;
  return { path: i.path, rel: i.rel, blob: i.blob, type: /^image\/[a-z0-9.+-]{1,40}$/.test(i.type) ? i.type : '', size: Number.isSafeInteger(i.size) && i.size >= 0 ? i.size : 0 };
}

/**
 * A manifest as read from another device's backup (text, untrusted), checked: null when it is
 * none (not JSON, not a backup, another format, or of another device than its ref says);
 * drafts that do not hold are left out, as are all but the newest of one file.
 */
export function parseManifest(text, { id } = {}) {
  if (typeof text !== 'string' || text.length > MAX_MANIFEST) return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== 'object' || m.meditor !== 'drafts-backup' || m.format !== 1) return null;
  if (!m.device || !isDeviceId(m.device.id) || (id && m.device.id !== id)) return null;
  if (!Array.isArray(m.drafts)) return null;
  const byFile = new Map();
  for (const d of m.drafts.slice(0, MAX_DRAFTS)) {
    if (!d || typeof d !== 'object') continue;
    if (!isSafeRef(d.ref) || d.ref.includes(':') || d.ref.length > 250 || !isSafePath(d.path) || d.path.length > 1000) continue;
    if (!SHA.test(d.blob) || !finiteTime(d.at)) continue;
    if (d.base !== undefined && d.base !== null && !SHA.test(d.base)) continue;
    const images = (Array.isArray(d.images) ? d.images.slice(0, MAX_IMAGES) : []).map((i) => checkImage(i, d.path)).filter(Boolean);
    const draft = {
      ref: d.ref, path: d.path, ...(d.base === undefined ? {} : { base: d.base }), at: d.at, blob: d.blob,
      size: Number.isSafeInteger(d.size) && d.size >= 0 ? d.size : 0, images,
    };
    const k = `${d.ref}\n${d.path}`;
    if (!byFile.has(k) || byFile.get(k).at < draft.at) byFile.set(k, draft);
  }
  return {
    device: { id: m.device.id, name: cleanName(m.device.name) || 'another device' },
    written: finiteTime(m.written) ? m.written : 0,
    drafts: [...byFile.values()],
  };
}

// ---------------------------------------------------------------- refs

/** The ref of a device's backups: 'refs' (refs/meditor/drafts/<id>) or, where GitHub refuses that, 'branch'. */
export function backupRef(id, mode = 'refs') {
  if (!isDeviceId(id)) throw new Error(`${id} is not a device id`);
  return mode === 'branch' ? `refs/heads/meditor-drafts/${id}` : `refs/meditor/drafts/${id}`;
}

/** The devices with a backup, from matching-refs answers ({ref, sha}): {id, mode, ref, sha}. */
export function deviceRefs(refs) {
  const out = new Map();
  for (const r of refs || []) {
    if (!isBackupRef(r?.ref) || !SHA.test(r.sha || '')) continue;
    const id = r.ref.slice(r.ref.lastIndexOf('/') + 1);
    const mode = r.ref.startsWith('refs/heads/') ? 'branch' : 'refs';
    // a device with both (it fell back to a branch at some point): the hidden ref wins
    if (!out.has(id) || mode === 'refs') out.set(id, { id, mode, ref: r.ref, sha: r.sha });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- when

/** How long to wait after `failures` failures in a row: 30 s, 1 min, 2 min, … up to 30 min. */
export const backoff = (failures) => (failures ? Math.min(MAX_BACKOFF, MIN_GAP * 2 ** (failures - 1)) : 0);

/** How long to wait before backing up, after a change at `changedAt` (backoff after failures). */
export function backupDelay({ now, changedAt, lastTry = 0, failures = 0, hidden = false }) {
  const wait = backoff(failures);
  const due = hidden
    ? lastTry + wait
    : Math.max(changedAt + DEBOUNCE, lastTry + MIN_GAP, lastTry + wait);
  return Math.max(0, due - now);
}

// ---------------------------------------------------------------- what to offer

/** The key under which an ignored draft of another device is remembered. */
export const ignoreKey = (deviceId, ref, path) => `${deviceId}\n${ref}\n${path}`;

/**
 * The draft of the file `ref`/`path` that another device has and this one should be offered,
 * or null: the newest whose text is not the one here (`localBlob`) and that is newer than this
 * browser's own draft (`localAt`; 0: none), unless it was ignored at that time or later.
 * `pick` ({id}): the user chose that device's draft from the list, so it is offered anyway.
 * @param {{id: string, manifest: ReturnType<typeof parseManifest>}[]} devices
 */
export function offerFor(devices, { selfId, ref, path, localBlob, localAt = 0, ignored = {}, pick = null }) {
  let best = null;
  for (const dev of devices) {
    if (!dev.manifest || dev.id === selfId) continue;
    const d = dev.manifest.drafts.find((x) => x.ref === ref && x.path === path);
    if (!d || d.blob === localBlob) continue;
    const picked = pick && pick.id === dev.id;
    if (!picked && (d.at <= localAt || (ignored[ignoreKey(dev.id, ref, path)] || -1) >= d.at)) continue;
    if (picked) return { device: dev.manifest.device, id: dev.id, draft: d };
    if (!best || d.at > best.draft.at) best = { device: dev.manifest.device, id: dev.id, draft: d };
  }
  return best;
}

// ---------------------------------------------------------------- who can read the backups

/**
 * Who can read a repository's backups, from its slimRepo: 'private' (those who can read the
 * repository), 'internal' (everyone in the enterprise; GitHub calls such a repository private
 * too) or 'public' (anyone).
 */
export function exposure(repo) {
  if (repo?.visibility === 'internal') return 'internal';
  return repo?.private === true ? 'private' : 'public';
}

/**
 * How backups are offered for a repository: `suggest` (the banner on its first draft may
 * suggest them), `confirm` (turning them on takes a second, explicit step) and `warning`
 * (what the dialog, and the line in the file list once they are on, must warn about: null,
 * 'public' or 'internal'). A repository that is not private still may be backed up, but never
 * by a single click: the drafts would be there for anyone (or the enterprise) to read.
 */
export function backupPolicy(repo) {
  const who = exposure(repo);
  const open = who !== 'private';
  return { suggest: !open, confirm: open, warning: open ? who : null };
}

/** The warning of backupPolicy, in words. */
export function warningText(kind) {
  if (kind === 'internal') {
    return 'This repository is internal: everyone in the enterprise can read the backups — the text of your drafts — and GitHub may keep them even after they are deleted.';
  }
  if (kind === 'public') {
    return 'This repository is public: anyone can read the backups — the text of your drafts — and GitHub may keep them even after they are deleted.';
  }
  return '';
}

// ---------------------------------------------------------------- the backups of one browser

/**
 * Backs up the drafts of the repositories it is turned on for, and reads other devices' backups.
 *
 * @param {object} o
 * @param {{get(k: string, d?: any): any, set(k: string, v: any): boolean, del(k: string): void}} o.store local storage
 * @param {() => Iterable<string>} o.keys the keys in local storage
 * @param {() => import('./github.js').GitHub|null} o.gh the signed-in client, or null
 * @param {(draftKey: string) => Promise<{path: string, rel: string, type?: string, bytes: Uint8Array}[]>} o.images
 *   the pasted images kept for a draft
 * @param {(repo: string, status: object) => void} [o.onStatus] a repository's backup changed state
 */
export class Backups {
  constructor({ store, keys, gh, images = async () => [], now = () => Date.now(), online = () => true,
    timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t) }, onStatus = () => {}, nav = {},
    tab = newDeviceId() }) {
    Object.assign(this, { store, keys, gh, images, now, online, timers, onStatus, nav, tab });
    this.timer = new Map(); // repo -> timer
    this.changedAt = new Map(); // repo -> when a draft of it last changed (in any tab)
    this.running = new Map(); // repo -> the backup being written
    this.lists = new Map(); // repo -> { at, devices } (other devices' backups)
    this.manifests = new Map(); // commit sha -> parsed manifest (or null): a commit never changes
    this.verified = new Set(); // repos whose ref was found where this browser last wrote it, since this load
  }

  // ------------------------------------------------------------ settings

  /** This browser: {id, name}, made up the first time. */
  device() {
    let d = this.store.get(KEYS.device);
    if (!d || !isDeviceId(d.id)) {
      d = { id: newDeviceId(), name: defaultDeviceName(this.nav) };
      this.store.set(KEYS.device, d);
    }
    return { id: d.id, name: cleanName(d.name) || defaultDeviceName(this.nav) };
  }

  /** Renames this browser (the next backup says so). */
  setDeviceName(name) {
    const d = this.device();
    this.store.set(KEYS.device, { ...d, name: cleanName(name) || defaultDeviceName(this.nav) });
    for (const repo of this.repos()) this.changed(repo);
  }

  settings() {
    const s = this.store.get(KEYS.settings, null);
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    return { repos: obj(s?.repos), asked: obj(s?.asked), ignored: obj(s?.ignored) };
  }

  #saveSettings(f) {
    const s = this.settings();
    f(s);
    this.store.set(KEYS.settings, s);
  }

  /** Whether the drafts of `repo` ('owner/name') are backed up (off unless turned on). */
  isOn(repo) { return this.settings().repos[repo.toLowerCase()]?.on === true; }

  /** The repositories backed up. */
  repos() { return Object.entries(this.settings().repos).filter(([, v]) => v?.on === true).map(([k]) => k); }

  mode(repo) { return this.settings().repos[repo.toLowerCase()]?.mode === 'branch' ? 'branch' : 'refs'; }

  /** Turns the backups of `repo` on (a first backup soon) or off. */
  setOn(repo, on) {
    const r = repo.toLowerCase();
    this.#saveSettings((s) => {
      if (on) s.repos[r] = { on: true, mode: s.repos[r]?.mode === 'branch' ? 'branch' : 'refs' };
      else delete s.repos[r];
      s.asked[r] = true;
    });
    if (on) {
      this.changedAt.set(r, -Infinity);
      this.#schedule(r, 0);
    } else {
      this.timers.clear(this.timer.get(r));
      this.timer.delete(r);
    }
    this.#status(r);
  }

  /** Whether the user was offered backups of `repo` already (once). */
  asked(repo) { return !!this.settings().asked[repo.toLowerCase()]; }

  setAsked(repo) { this.#saveSettings((s) => { s.asked[repo.toLowerCase()] = true; }); }

  /** The user ignores another device's draft (until there is a newer one). */
  ignore(deviceId, ref, path, at) {
    this.#saveSettings((s) => {
      s.ignored[ignoreKey(deviceId, ref, path)] = at;
      const keys = Object.keys(s.ignored);
      for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete s.ignored[k];
    });
  }

  // ------------------------------------------------------------ state

  /** What is known of the last backup of `repo` (shared by the tabs). */
  state(repo) {
    const s = this.store.get(KEYS.state + repo.toLowerCase(), null);
    return s && typeof s === 'object' ? s : {};
  }

  #setState(repo, patch) {
    const s = { ...this.state(repo), ...patch };
    this.store.set(KEYS.state + repo.toLowerCase(), s);
    return s;
  }

  /** How the backup of `repo` stands, for the page: {on, state, at, error, retryAt, mode, ref}. */
  status(repo) {
    const r = repo.toLowerCase();
    if (!this.isOn(r)) return { on: false, state: 'off' };
    const s = this.state(r);
    const mode = this.mode(r);
    const base = { on: true, at: s.at || 0, mode, ref: backupRef(this.device().id, mode), error: s.error || null };
    if (this.running.has(r)) return { ...base, state: 'running' };
    if (s.error) return { ...base, state: 'failed', retryAt: (s.lastTry || 0) + backoff(s.failures || 1) };
    if (!this.gh()?.signedIn) return { ...base, state: 'waiting', error: 'signed out' };
    if (!this.online()) return { ...base, state: 'waiting', error: 'offline' };
    if (this.timer.has(r)) return { ...base, state: 'pending' };
    return { ...base, state: s.commit ? 'ok' : 'pending' };
  }

  #status(repo) { this.onStatus(repo, this.status(repo)); }

  // ------------------------------------------------------------ scheduling

  /** A draft (stored under `key`) changed, in this tab or another. */
  changedKey(key) {
    const k = parseDraftKey(key);
    if (k) this.changed(`${k.owner}/${k.name}`);
  }

  /** A draft of `repo` changed: back it up in a while. */
  changed(repo) {
    const r = repo.toLowerCase();
    if (!this.isOn(r)) return;
    this.changedAt.set(r, this.now());
    this.#plan(r);
  }

  #plan(repo, hidden = false) {
    const s = this.state(repo);
    const changedAt = this.changedAt.get(repo) ?? -Infinity;
    this.#schedule(repo, backupDelay({ now: this.now(), changedAt, lastTry: s.lastTry || 0, failures: s.failures || 0, hidden }));
  }

  #schedule(repo, ms) {
    this.timers.clear(this.timer.get(repo));
    this.timer.set(repo, this.timers.set(() => {
      this.timer.delete(repo);
      this.run(repo).catch(() => {});
    }, ms));
    this.#status(repo);
  }

  /**
   * Signed in, back online, or started: every repository backed up is checked (soon), and,
   * once per load, whether its ref is still there (see #run).
   */
  kick() {
    for (const r of this.repos()) {
      if (!this.changedAt.has(r)) this.changedAt.set(r, -Infinity);
      this.#plan(r);
    }
  }

  /** The page is being hidden: back up now what waits (as far as there is time). */
  flush() {
    for (const r of this.repos()) {
      if (!this.timer.has(r)) continue;
      const s = this.state(r);
      const ms = backupDelay({ now: this.now(), changedAt: 0, lastTry: s.lastTry || 0, failures: s.failures || 0, hidden: true });
      if (ms > 0) continue;
      this.timers.clear(this.timer.get(r));
      this.timer.delete(r);
      this.run(r).catch(() => {}); // at once: a timer may never fire in a page being hidden
    }
  }

  // ------------------------------------------------------------ writing

  /** The drafts of `owner/name` in this browser, with their images, ready for a backup. */
  async collect(owner, name) {
    const prefix = `${KEYS.draft}${owner}/${name}@`.toLowerCase();
    const out = [];
    for (const key of [...this.keys()]) {
      if (!key.toLowerCase().startsWith(prefix)) continue;
      const k = parseDraftKey(key);
      const v = this.store.get(key);
      if (!k || !v || typeof v.text !== 'string') continue;
      const bytes = utf8(v.text);
      const used = referencedPaths(v.text, k.path);
      const images = [];
      for (const i of await this.images(key).catch(() => [])) {
        if (!used.has(i.path) || !i.bytes) continue;
        images.push({ path: i.path, rel: i.rel, type: i.type || '', bytes: i.bytes, size: i.bytes.length, blob: await gitBlobSha(i.bytes) });
      }
      out.push({
        ref: k.ref, path: k.path, base: v.sha, at: v.at || 0, text: v.text, bytes, size: bytes.length,
        blob: await gitBlobSha(bytes), images,
      });
    }
    return out;
  }

  /**
   * Backs up the drafts of `repo` now, if it is on, signed in and online, no other tab is at
   * it, and anything changed since the last backup. Resolves to what happened: 'off', 'wait',
   * 'busy', 'same', 'done' or 'failed'.
   */
  async run(repo) {
    const r = repo.toLowerCase();
    if (this.running.has(r)) return this.running.get(r).then(() => this.run(r));
    const p = this.#run(r);
    this.running.set(r, p);
    this.#status(r);
    try {
      return await p;
    } finally {
      this.running.delete(r);
      this.#status(r);
    }
  }

  async #run(repo) {
    if (!this.isOn(repo)) return 'off';
    const gh = this.gh();
    if (!gh?.signedIn || !this.online()) return 'wait'; // kick() when that changes
    const now = this.now();
    const st = this.state(repo);
    if (st.lease && st.lease.tab !== this.tab && st.lease.until > now) {
      this.#schedule(repo, Math.min(st.lease.until - now, 15_000) + 50);
      return 'busy';
    }
    this.#setState(repo, { lease: { tab: this.tab, until: now + LEASE } });
    const [owner, name] = repo.split('/');
    try {
      const device = this.device();
      const drafts = await this.collect(owner, name);
      const manifest = buildManifest(device, drafts, now);
      const fp = await fingerprint(manifest);
      if (fp === this.state(repo).hash && this.state(repo).commit) {
        // Once per load: is the backup still where this browser last wrote it? Deleted (from
        // another device, say) or moved (written by someone else, or a backup this browser did
        // not get to record), it is written again in full, on top of whatever is there now:
        // this browser's drafts are what its backup should hold.
        if (!this.verified.has(repo)) {
          const at = await gh.refSha(owner, name, backupRef(device.id, this.mode(repo)));
          this.verified.add(repo);
          if (at !== this.state(repo).commit) this.#setState(repo, { hash: null, commit: null, blobs: [] });
        }
        if (this.state(repo).hash === fp) {
          this.#setState(repo, { failures: 0, error: null });
          return 'same';
        }
      }
      let resend = false; // send every blob, the last backup's too
      for (let attempt = 0; ; attempt++) {
        const mode = this.mode(repo);
        const ref = backupRef(device.id, mode);
        const was = this.state(repo);
        try {
          const parent = await gh.refSha(owner, name, ref);
          // blobs the last backup holds need not be sent again (if the ref is still that one)
          const known = new Set(parent && parent === was.commit && !resend ? was.blobs || [] : []);
          const files = [{ path: MANIFEST, content: bytesToBase64(utf8(JSON.stringify(manifest, null, 1))) }];
          const add = (path, blob, bytes) => {
            if (files.some((f) => f.path === path)) return;
            files.push(known.has(blob) ? { path, sha: blob } : { path, sha: blob, content: bytesToBase64(bytes) });
          };
          for (const d of drafts) {
            add(`drafts/${d.blob}`, d.blob, d.bytes);
            for (const i of d.images) add(`images/${i.blob}`, i.blob, i.bytes);
          }
          const n = drafts.length;
          const res = await gh.writeSnapshot(owner, name, ref, {
            message: `meditor: drafts of ${device.name} (${n === 1 ? '1 draft' : `${n} drafts`})`,
            files,
            parent,
          });
          this.#setState(repo, {
            hash: fp, commit: res.sha, at: this.now(), blobs: Object.values(res.blobs), lastTry: this.now(), failures: 0, error: null,
          });
          this.lists.delete(repo);
          this.verified.add(repo);
          return 'done';
        } catch (e) {
          if (attempt >= 2) throw e;
          if (e.body?.moved) continue; // another tab wrote it meanwhile: build on that
          // GitHub refused a ref outside refs/heads/: a branch of the device's own, then
          if (e.body?.refRefused && mode === 'refs') {
            this.#saveSettings((s) => { if (s.repos[repo]) s.repos[repo].mode = 'branch'; });
            continue;
          }
          // a blob of the last backup is not there (any more): send them all
          if (e.status === 422 && !resend) {
            resend = true;
            continue;
          }
          throw e;
        }
      }
    } catch (e) {
      const failures = (this.state(repo).failures || 0) + 1;
      this.#setState(repo, { failures, error: String(e?.message || e).slice(0, 300), lastTry: this.now() });
      this.#plan(repo);
      return 'failed';
    } finally {
      const s = this.state(repo);
      if (s.lease?.tab === this.tab) this.#setState(repo, { lease: null });
    }
  }

  /**
   * Deletes the backup of device `id` (this browser's when omitted) of `owner/name` from
   * GitHub: the ref `mode` says (else the one this browser uses, or both for another device).
   */
  async remove(owner, name, id = this.device().id, mode = null) {
    const gh = this.gh();
    const self = id === this.device().id;
    const modes = mode ? [mode] : self ? [this.mode(`${owner}/${name}`)] : ['refs', 'branch'];
    for (const m of modes) await gh.deleteBackupRef(owner, name, backupRef(id, m));
    if (self) this.store.del(KEYS.state + `${owner}/${name}`.toLowerCase());
    this.lists.delete(`${owner}/${name}`.toLowerCase());
  }

  // ------------------------------------------------------------ reading

  /**
   * The devices with a backup of `owner/name` (this one included, `self`), each with its
   * manifest (null: none could be read, or it did not hold). The list is reused for a while,
   * and a manifest read once per commit.
   * @returns {Promise<{id: string, mode: string, ref: string, sha: string, self: boolean, manifest: object|null}[]>}
   */
  async devices(owner, name, { fresh = false } = {}) {
    const repo = `${owner}/${name}`.toLowerCase();
    const cached = this.lists.get(repo);
    if (!fresh && cached && this.now() - cached.at < LIST_TTL) return cached.devices;
    const gh = this.gh();
    const [a, b] = await Promise.all([
      gh.matchingRefs(owner, name, 'meditor/drafts'),
      gh.matchingRefs(owner, name, 'heads/meditor-drafts'),
    ]);
    const self = this.device().id;
    const devices = [];
    for (const d of deviceRefs([...a, ...b])) {
      if (!this.manifests.has(d.sha)) {
        let m = null;
        try {
          const f = await gh.getFile(owner, name, MANIFEST, d.sha);
          m = f && typeof f.text === 'string' ? parseManifest(f.text, { id: d.id }) : null;
        } catch (e) {
          if (!e?.status || e.status >= 500 || e.status === 403) throw e; // try again later
        }
        this.manifests.set(d.sha, m);
      }
      devices.push({ ...d, self: d.id === self, manifest: this.manifests.get(d.sha) });
    }
    this.lists.set(repo, { at: this.now(), devices });
    return devices;
  }

  /** What to offer for the file `loc` (see offerFor), given its text here and its draft's time. */
  async offer(loc, localText, localAt, pick = null) {
    const devices = await this.devices(loc.owner, loc.name);
    return offerFor(devices, {
      selfId: this.device().id, ref: loc.ref, path: loc.path, localBlob: await gitBlobSha(localText), localAt,
      ignored: this.settings().ignored, pick,
    });
  }
}
