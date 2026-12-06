// A link with the text itself in it: the document, compressed, in the address's fragment
// (which the browser never sends to a server), so that whoever opens the link gets the text
// as it was, in a tab of its own (src/ui/sharedtext.js), with no repository or account.
//
//   #text=t1.<data>&name=<file name>&from=<owner>/<repo>@<ref>:<path>
//
// <data>: the text as UTF-8, deflated (CompressionStream 'deflate-raw'), in base64url; `t1.`
// names this format, so that another can follow. `from` (the repository file it was shared
// from, if any) is only said, never opened by itself.
//
// Pure: no DOM (CompressionStream, Blob and atob are in Node, too).

import { basename } from './links.js';
import { isOwner, isRepoName, isSafeRef, isSafePath } from './github.js';

const VERSION = 't1';

/** At most this many bytes of text are taken from a link (a "zip bomb" stops there). */
export const MAX_SHARED_TEXT = 5 * 1024 * 1024;
/** Longer links than this may be cut by some chat apps and mail. */
export const LONG_LINK = 8000;
/** Browsers take addresses up to about this long (Chrome's limit is 2 MB). */
export const MAX_LINK = 2 * 1024 * 1024;

/** What is wrong with a link's text: `message` says it to the user. */
export class SharedTextError extends Error {}

// ---------------------------------------------------------------- base64url

function toBase64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new SharedTextError('The link’s text is damaged (not base64url): was the link cut short or changed?');
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- compression

async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/**
 * Inflates `bytes`, but no further than `max` bytes: the input goes in in small pieces, and
 * what comes out is counted as it does, so that a small link that inflates to gigabytes stops
 * at the limit instead of filling the memory.
 */
async function inflate(bytes, max) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  let stop = false;
  const feeding = (async () => {
    for (let i = 0; i < bytes.length && !stop; i += 1024) await writer.write(bytes.subarray(i, i + 1024));
    if (!stop) await writer.close();
  })();
  feeding.catch(() => {}); // (its error, if any, is the reader's too)
  const parts = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) {
        stop = true;
        reader.cancel().catch(() => {});
        writer.abort().catch(() => {});
        throw new SharedTextError(`The link’s text is too large: meditor opens up to ${max / 1024 / 1024} MB of shared text.`);
      }
      parts.push(value);
    }
    await feeding;
  } catch (e) {
    if (e instanceof SharedTextError) throw e;
    throw new SharedTextError('The link’s text is damaged (it does not decompress): was the link cut short or changed?');
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- the text

/** `text` as a link's data (`t1.` and the rest). */
export async function encodeText(text) {
  return `${VERSION}.${toBase64url(await deflate(new TextEncoder().encode(String(text))))}`;
}

/**
 * The text of a link's `data`; throws a SharedTextError when it is not one (another format,
 * damaged, not UTF-8, larger than `max` bytes).
 */
export async function decodeText(data, { max = MAX_SHARED_TEXT } = {}) {
  const s = String(data ?? '');
  const dot = s.indexOf('.');
  const version = dot < 0 ? '' : s.slice(0, dot);
  if (version !== VERSION) {
    throw new SharedTextError(/^t\d+$/.test(version) ? 'The link was made by a newer meditor: reload the page (or update the app) to open it.'
      : 'The link’s text is damaged: was the link cut short or changed?');
  }
  if (s.length > MAX_LINK) throw new SharedTextError('The link is too long to be one meditor made.');
  const bytes = await inflate(fromBase64url(s.slice(dot + 1)), max);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    throw new SharedTextError('The link’s text is not UTF-8 text.');
  }
}

// ---------------------------------------------------------------- the fragment

const q = (s) => encodeURIComponent(s).replace(/%2F/g, '/').replace(/%40/g, '@').replace(/%3A/g, ':');

/** The file name a link names (a name alone, at most 255 characters), or `fallback`. */
export function sharedName(name, fallback = 'shared.md') {
  const n = basename(String(name ?? '')).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  return n && n !== '.' && n !== '..' ? n : fallback;
}

/** A repository's file (`from`, {owner, name, ref, path}) as a link says it, `owner/repo@ref:path`. */
export const formatFrom = (loc) => `${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

/** `owner/repo@ref:path` as a location, or null if it is not one. */
export function parseFrom(s) {
  const m = /^([^/@]+)\/([^/@]+)@([^:]+):(.+)$/.exec(String(s ?? ''));
  if (!m || !isOwner(m[1]) || !isRepoName(m[2]) || !isSafeRef(m[3]) || !isSafePath(m[4])) return null;
  return { owner: m[1], name: m[2], ref: m[3], path: m[4] };
}

/** The fragment of a link with the text `data` (encodeText's), named `name`, from `from` (or null). */
export function textFragment({ data, name, from = null }) {
  let s = `#text=${data}&name=${q(sharedName(name))}`;
  if (from) s += `&from=${q(formatFrom(from))}`;
  return s;
}

/**
 * What a fragment with a text says: {data, name, from} (`from` null unless it is a
 * repository's file; `data` not decoded yet: decodeText), or null when it has no text.
 */
export function parseTextFragment(hash) {
  const p = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const data = p.get('text');
  if (data === null) return null;
  return { data, name: sharedName(p.get('name')), from: parseFrom(p.get('from')) };
}

/**
 * The link with `text` in it: {url, length, long (some apps may cut it), tooLong (browsers
 * will not open it)}. `base`: the page's address (origin and path).
 */
export async function textLink(base, { text, name, from = null }) {
  const url = String(base).replace(/#.*$/, '') + textFragment({ data: await encodeText(text), name, from });
  return { url, length: url.length, long: url.length > LONG_LINK, tooLong: url.length > MAX_LINK };
}

/** A link's length, as the menu says it: "940 characters", "12k characters". */
export function linkSize(n) {
  if (n < 1000) return `${n} characters`;
  if (n < 1_000_000) return `${n < 10_000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') : Math.round(n / 1000)}k characters`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M characters`;
}
