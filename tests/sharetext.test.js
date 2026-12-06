// A link with the text itself in it: encoding, decoding (and what it refuses), the fragment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeText, decodeText, textFragment, parseTextFragment, textLink, sharedName, parseFrom, formatFrom,
  linkSize, SharedTextError, LONG_LINK, MAX_LINK,
} from '../src/sharetext.js';
import { parseFragment } from '../src/links.js';
import { shareMenu } from '../src/sharelink.js';
import { renderMarkdown } from '../src/markdown.js';

const BASE = 'https://meditor-app.github.io/';
const from = { owner: 'o', name: 'r', ref: 'feat/x', path: 'docs/a b@c:d.md' };

test('the text goes there and back: Unicode, empty, large', async () => {
  for (const t of ['', 'a', '# Příliš žluťoučký kůň 🐎\n\n- [ ] 日本語\n', '\u0000﻿\t\n', 'x'.repeat(3_000_000)]) {
    const data = await encodeText(t);
    assert.match(data, /^t1\.[A-Za-z0-9_-]*$/);
    assert.equal(await decodeText(data), t);
  }
  // Markdown compresses well: a README-like text takes a fraction of its length
  const md = Array.from({ length: 200 }, (_, i) => `## Section ${i}\n\nSome text about section ${i}, with a [link](https://example.com/${i}).\n`).join('\n');
  assert.ok((await encodeText(md)).length < md.length / 4);
});

test('line endings: CRLF comes back as LF', async () => {
  assert.equal(await decodeText(await encodeText('a\r\nb\rc\n')), 'a\nb\nc\n');
});

test('what is not a text is refused, with a word', async () => {
  const good = await encodeText('hello, world');
  const bad = [
    '', 'hello', 'x1.abc', `t1.${good.slice(3)}!`, `t1.${good.slice(3, -3)}`, 't1.A', // not base64url, cut short
    `t1.${good.slice(3)}AAAA`, // something after the end
    `t1.${btoa(String.fromCharCode(...new Uint8Array(16).fill(255))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`, // not deflate
  ];
  for (const d of bad) await assert.rejects(decodeText(d), SharedTextError, d);
  await assert.rejects(decodeText(`t2.${good.slice(3)}`), /newer meditor/);
  // valid deflate, but not UTF-8
  const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
  const s = new Blob([latin1]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const raw = new Uint8Array(await new Response(s).arrayBuffer());
  const data = `t1.${btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  await assert.rejects(decodeText(data), /not UTF-8/);
});

test('the size is capped as it inflates: a small link to a huge text stops there', async () => {
  const bomb = await encodeText('a'.repeat(40_000_000)); // 40 MB of text, in a link of ~50 kB
  assert.ok(bomb.length < 100_000);
  const t0 = Date.now();
  await assert.rejects(decodeText(bomb), /too large: meditor opens up to 5 MB/);
  assert.ok(Date.now() - t0 < 2000, 'it went on inflating');
  await assert.rejects(decodeText(await encodeText('b'.repeat(2000)), { max: 1000 }), /too large/);
  assert.equal(await decodeText(await encodeText('b'.repeat(1000)), { max: 1000 }), 'b'.repeat(1000));
});

test('the fragment: the text, its name, where it came from', async () => {
  const data = await encodeText('# Hi\n');
  const frag = textFragment({ data, name: 'notes 1.md', from });
  assert.equal(frag, `#text=${data}&name=notes%201.md&from=o/r@feat/x:docs/a%20b@c:d.md`);
  assert.deepEqual(parseTextFragment(frag), { data, name: 'notes 1.md', from });
  assert.deepEqual(parseTextFragment(`#text=${data}`), { data, name: 'shared.md', from: null });
  // not a repository's address, and a repository's is not one
  assert.equal(parseFragment(frag), null);
  assert.equal(parseTextFragment('#repo=o/r&path=a.md'), null);
  assert.equal(parseTextFragment(''), null);
  assert.equal(parseTextFragment('#local=abc'), null);
  // a name is a name alone; a `from` that is not a repository's file is none
  assert.equal(parseTextFragment(`#text=${data}&name=../../etc/passwd`).name, 'passwd');
  assert.equal(parseTextFragment(`#text=${data}&name=..`).name, 'shared.md');
  assert.equal(parseTextFragment(`#text=${data}&name=a%0Ab%00.md`).name, 'ab.md');
  assert.equal(parseTextFragment(`#text=${data}&name=${'x'.repeat(300)}`).name.length, 255);
  for (const bad of ['o/r', 'o/r@main', 'o/r@main:', 'o/r@main:../a.md', 'o o/r@main:a.md', 'javascript:alert(1)']) {
    assert.equal(parseTextFragment(`#text=${data}&from=${encodeURIComponent(bad)}`).from, null, bad);
  }
  assert.deepEqual(parseFrom(formatFrom(from)), from);
});

test('the link, and its length', async () => {
  const l = await textLink(`${BASE}#repo=x/y`, { text: '# Hi\n', name: 'a.md' });
  assert.ok(l.url.startsWith(`${BASE}#text=t1.`) && l.url.endsWith('&name=a.md'));
  assert.equal(l.length, l.url.length);
  assert.equal(l.long, false);
  assert.equal(l.tooLong, false);
  assert.equal(await decodeText(parseTextFragment(new URL(l.url).hash).data), '# Hi\n');
  // random text does not compress: long, then too long
  let seed = 1;
  const rnd = (n) => Array.from({ length: n }, () => String.fromCharCode(33 + ((seed = (seed * 16807) % 2147483647) % 90))).join('');
  const long = await textLink(BASE, { text: rnd(LONG_LINK), name: 'x.md' });
  assert.ok(long.long && !long.tooLong);
  const huge = await textLink(BASE, { text: rnd(MAX_LINK), name: 'x.md' });
  assert.ok(huge.tooLong);
  assert.deepEqual([940, 1000, 1234, 12_345, 999_499, 2_100_000].map(linkSize),
    ['940 characters', '1k characters', '1.2k characters', '12k characters', '999k characters', '2.1M characters']);
});

test('the share menu: the link with the text, for any document', () => {
  const text = { url: `${BASE}#text=t1.x&name=a.md`, length: 1234, long: false, tooLong: false };
  // the scratchpad, a local file: that alone
  const scratch = shareMenu({ base: BASE, text });
  assert.deepEqual(scratch.items.map((i) => [i.label, i.url, !!i.disabled]), [['link with this text (1.2k characters)', text.url, false]]);
  assert.equal(scratch.note, '');
  // a new file: no links to it yet
  const loc = { owner: 'o', name: 'r', ref: 'main', path: 'a.md' };
  const repo = { owner: 'o', name: 'r', full: 'o/r', private: false, visibility: 'public', defaultBranch: 'main' };
  assert.deepEqual(shareMenu({ base: BASE, loc, committed: false, repo, text }).items.map((i) => i.label), ['link with this text (1.2k characters)']);
  // a file on GitHub: its links, then the text
  assert.deepEqual(shareMenu({ base: BASE, loc, repo, text }).items.map((i) => i.label), ['meditor link', 'GitHub link', 'link with this text (1.2k characters)']);
  // long: said; too long: not offered
  assert.match(shareMenu({ base: BASE, text: { ...text, length: 9000, long: true } }).items[0].title, /may cut a link this long \(9k characters\)/);
  const tooLong = shareMenu({ base: BASE, text: { ...text, length: 2_200_000, long: true, tooLong: true } }).items[0];
  assert.ok(tooLong.disabled);
  assert.match(tooLong.title, /too long for a link/);
  // private: the text is in the link, whoever opens it
  const priv = { ...repo, private: true, visibility: 'private' };
  assert.match(shareMenu({ base: BASE, loc, repo: priv, text }).note, /^o\/r is private: its links work only for people who can read it\. The link with this text holds the text itself: anyone with the link can read it\.$/);
  assert.match(shareMenu({ base: BASE, loc, committed: false, repo: priv, text }).note, /^o\/r is private, but the link with this text holds the text itself/);
  assert.match(shareMenu({ base: BASE, loc, repo: priv }).note, /these links work only/);
});

test('a shared text renders inert: no handlers, no javascript: links', async () => {
  const evil = '<img src=x onerror="alert(1)">\n\n[click](javascript:alert(2))\n\n<a href="javascript:alert(3)">x</a> <svg onload=alert(4)></svg>\n\n<script>alert(5)</script>\n';
  const text = await decodeText(parseTextFragment(new URL((await textLink(BASE, { text: evil, name: 'evil.md' })).url).hash).data);
  assert.equal(text, evil);
  const html = renderMarkdown(text);
  assert.doesNotMatch(html, /onerror|onload|javascript:|<script/i);
});
