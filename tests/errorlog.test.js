import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  redact, cap, describe, isNoise, ErrorLog, diagnosticsReport, MAX_ENTRIES, MAX_MESSAGE, MAX_STACK,
} from '../src/errorlog.js';

// realistic shapes (made up): GitHub's prefixes, then 36 characters
const TOKENS = {
  classic: 'ghp_16C7e42F292c6912E7710c838347Ae178B4a',
  oauth: 'gho_16C7e42F292c6912E7710c838347Ae178B4a',
  user: 'ghu_Z3xLq9P0aBcDeFgHiJkLmNoPqRsTuVwXyZ01',
  refresh: 'ghr_1B4a2e77838347a7E420ce178F2E7c6912E1690DBd3EF21FfA1e5e79b0cE4A6b7d3F6c',
  install: 'ghs_16C7e42F292c6912E7710c838347Ae178B4a',
  fine: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
};

test('redact: GitHub tokens of every kind, wherever they are', () => {
  for (const [kind, t] of Object.entries(TOKENS)) {
    for (const text of [t, `token ${t}`, `{"token":"${t}"}`, `Bad credentials for ${t}.`, `x=${t}&y=1`, `(${t})`]) {
      const out = redact(text);
      assert.ok(!out.includes(t), `${kind} left in ${out}`);
      assert.ok(!out.includes(t.slice(4, 20)), `part of ${kind} left in ${out}`);
      assert.match(out, /\[redacted\]/);
    }
  }
});

test('redact: Authorization values, but not the word "token" in a sentence', () => {
  assert.equal(redact('Authorization: Bearer abc.def.ghi-123'), 'Authorization: [redacted]');
  assert.equal(redact('{"Authorization":"token abcdefghijklmnopqrstuvwxyz"}'), '{"Authorization":"[redacted]"}');
  assert.equal(redact('sent Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc'), 'sent Bearer [redacted]');
  assert.equal(redact('used token 0123456789abcdef0123456789abcdef01234567'), 'used token [redacted]');
  // ordinary words stay
  assert.equal(redact('GitHub did not accept this token.'), 'GitHub did not accept this token.');
  assert.equal(redact('the token is not valid; Bearer auth failed'), 'the token is not valid; Bearer auth failed');
  // and so do commit hashes
  const sha = '2e075e66ebf74512df7a7a18b77fb54556e789f9';
  assert.equal(redact(`commit ${sha}`), `commit ${sha}`);
});

test('redact: OAuth codes, states, verifiers and tokens in URLs and JSON', () => {
  const url = 'https://meditor-app.github.io/?code=a1b2c3d4e5f6a7b8c9d0&state=Xy_9-zzQ#repo=me/notes&path=README.md';
  const out = redact(`fetch ${url} failed`);
  assert.equal(out, 'fetch https://meditor-app.github.io/?code=[redacted]&state=[redacted]#repo=me/notes&path=README.md failed');
  assert.equal(redact('POST /token code=abc&redirect_uri=x&code_verifier=V3r1f13r'), 'POST /token code=abc&redirect_uri=x&code_verifier=[redacted]');
  assert.equal(redact('/refresh?refresh_token=r1&access_token=a2'), '/refresh?refresh_token=[redacted]&access_token=[redacted]');
  // what auth.js stores: the credentials, and a sign-in on its way
  const creds = '{"kind":"app","token":"opaque-1","id":"Ab12","expires":1700000000000,"refresh":"opaque-2","refreshExpires":1}';
  const r = redact(creds);
  assert.ok(!r.includes('opaque-1') && !r.includes('opaque-2'), r);
  assert.match(r, /"kind":"app"/);
  assert.match(r, /"id":"Ab12"/);
  const pending = '{"state":"s-123","verifier":"v-456","redirect":"https://meditor-app.github.io/","hash":"#x"}';
  const p = redact(pending);
  assert.ok(!p.includes('s-123') && !p.includes('v-456'), p);
  assert.match(p, /"redirect":"https:\/\/meditor-app\.github\.io\/"/);
  assert.equal(redact('{"code": "abc", "refresh_token":"def", "access_token" : 12345}'), '{"code": "[redacted]", "refresh_token":"[redacted]", "access_token" : "[redacted]"}');
  assert.equal(redact('{"code_verifier":"a\\"b"}'), '{"code_verifier":"[redacted]"}');
});

test('redact: tokens glued to a word or percent-encoded, and encoded parameters and JSON (#129)', () => {
  for (const t of Object.values(TOKENS)) {
    for (const text of [`refresh_token%3D${t}`, `x_${t}`, `%22${t}%22`, `a${t}`]) {
      const out = redact(text);
      assert.ok(!out.includes(t.slice(4, 20)), `left in ${out}`);
    }
  }
  assert.equal(redact('redirect=https%3A%2F%2Fx.org%2F%3Fcode%3Dabc123%26state%3Dxyz%26ok%3D1'),
    'redirect=https%3A%2F%2Fx.org%2F%3Fcode%3D[redacted]%26state%3D[redacted]%26ok%3D1');
  assert.equal(redact('body=%7B%22refresh_token%22%3A%22opaque-9%22%2C%22kind%22%3A%22app%22%7D'),
    'body=%7B%22refresh_token%22%3A%22[redacted]%22%2C%22kind%22%3A%22app%22%7D');
  // and what is no secret stays
  assert.equal(redact('see %3Fpage%3D2%26q%3Dcode'), 'see %3Fpage%3D2%26q%3Dcode');
});

test('redact: secrets known to the page, wherever they appear; short ones are not taken', () => {
  assert.equal(redact('xx my-secret-value yy my-secret-value', ['my-secret-value']), 'xx [redacted] yy [redacted]');
  assert.equal(redact('a b c', ['a', '', null]), 'a b c');
  assert.equal(redact(undefined), '');
  assert.equal(redact(42), '42');
});

test('cap', () => {
  assert.equal(cap('abc', 5), 'abc');
  assert.equal(cap('abcdefgh', 5), 'abcde… (3 more characters)');
});

test('describe: whatever was thrown', () => {
  const e = new TypeError('x is not a function');
  assert.deepEqual(describe(e), { name: 'TypeError', message: 'x is not a function', stack: e.stack });
  assert.deepEqual(describe('just a string'), { name: '', message: 'just a string', stack: '' });
  assert.deepEqual(describe(undefined), { name: '', message: 'undefined', stack: '' });
  assert.deepEqual(describe(null), { name: '', message: 'null', stack: '' });
  assert.deepEqual(describe({ status: 500 }), { name: '', message: '{"status":500}', stack: '' });
  assert.equal(describe({ name: 'AbortError', message: 'The user aborted a request.' }).name, 'AbortError');
  assert.equal(describe(Object.assign(new Error(''), { name: 'NotFoundError' })).message, 'NotFoundError');
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(describe(cyclic).message, '[object Object]');
});

test('isNoise: the ResizeObserver loop, aborts, other origins and extensions', () => {
  const origin = 'https://meditor-app.github.io';
  const ours = `TypeError: x\n    at f (${origin}/src/ui/editor.js:10:5)`;
  assert.equal(isNoise({ message: 'ResizeObserver loop completed with undelivered notifications.' }, origin), true);
  assert.equal(isNoise({ message: 'ResizeObserver loop limit exceeded' }, origin), true);
  assert.equal(isNoise({ name: 'AbortError', message: 'signal is aborted without reason' }, origin), true);
  assert.equal(isNoise({ message: 'Script error.' }, origin), true);
  assert.equal(isNoise({ message: 'boom', filename: 'chrome-extension://abc/content.js' }, origin), true);
  assert.equal(isNoise({ message: 'boom', filename: 'https://evil.example/x.js' }, origin), true);
  assert.equal(isNoise({ message: 'boom', stack: 'Error: boom\n    at x (chrome-extension://abc/inject.js:1:1)' }, origin), true);
  assert.equal(isNoise({ message: 'boom', stack: 'x@moz-extension://abc/inject.js:1:1' }, origin), true);
  // the page's own
  assert.equal(isNoise({ name: 'TypeError', message: 'x', stack: ours }, origin), false);
  assert.equal(isNoise({ message: 'boom', filename: `${origin}/src/ui.js` }, origin), false);
  // no frames to go on (thrown from a timer set in the console, say): kept
  assert.equal(isNoise({ message: 'boom', stack: 'Error: boom\n    at <anonymous>:1:30' }, origin), false);
  // an address in the message is not a frame
  assert.equal(isNoise({ message: 'Could not load https://api.github.com/x', stack: `Error: Could not load https://api.github.com/x\n    at g (${origin}/src/github.js:1:1)` }, origin), false);
  assert.equal(isNoise({ message: 'Failed to fetch https://api.github.com/x', stack: 'TypeError: Failed to fetch https://api.github.com/x' }, origin), false);
});

test('ErrorLog: a ring of the last 50, oldest first', () => {
  let t = 1000;
  const log = new ErrorLog({ now: () => t++ });
  for (let i = 0; i < 60; i++) log.add({ message: `error ${i}`, kind: 'error' });
  const list = log.entries();
  assert.equal(list.length, MAX_ENTRIES);
  assert.equal(list[0].message, 'error 10');
  assert.equal(list.at(-1).message, 'error 59');
  assert.equal(log.total, 60);
  // a copy: changing it changes nothing
  list.length = 0;
  assert.equal(log.entries().length, MAX_ENTRIES);
  log.clear();
  assert.deepEqual(log.entries(), []);
  assert.equal(log.total, 0);
});

test('ErrorLog: a repeat counts on the earlier entry, which moves to the end', () => {
  let t = 0;
  const log = new ErrorLog({ now: () => (t += 10) });
  const a = log.add({ message: 'same', stack: 's', action: 'committing', kind: 'error' });
  assert.equal(a.repeat, false);
  log.add({ message: 'other', kind: 'error' });
  const b = log.add({ message: 'same', stack: 's', action: 'committing', kind: 'error' });
  assert.equal(b.repeat, true);
  assert.equal(b.entry, a.entry);
  assert.equal(b.entry.count, 2);
  assert.equal(b.entry.first, 10);
  assert.equal(b.entry.time, 30);
  assert.deepEqual(log.entries().map((e) => e.message), ['other', 'same']);
  // differing in kind, stack or action: an entry of its own
  assert.equal(log.add({ message: 'same', stack: 's', action: 'committing', kind: 'rejection' }).repeat, false);
  assert.equal(log.add({ message: 'same', stack: 't', action: 'committing', kind: 'error' }).repeat, false);
  assert.equal(log.add({ message: 'same', stack: 's', action: 'saving', kind: 'error' }).repeat, false);
  assert.equal(log.entries().length, 5);
  assert.equal(log.total, 6);
});

test('ErrorLog: entries are redacted and capped as they are added', () => {
  const log = new ErrorLog();
  const { entry } = log.add({
    message: `Bad credentials ${TOKENS.user} ${'m'.repeat(MAX_MESSAGE * 2)}`,
    stack: `Error\n at ${'s'.repeat(MAX_STACK * 2)}`,
    action: `opening https://x/?code=abc123&state=zz`,
  }, ['m'.repeat(10)]);
  assert.ok(!entry.message.includes(TOKENS.user));
  assert.ok(entry.message.length < MAX_MESSAGE + 40, entry.message.length);
  assert.ok(entry.stack.length < MAX_STACK + 40, entry.stack.length);
  assert.equal(entry.action, 'opening https://x/?code=[redacted]&state=[redacted]');
  assert.equal(entry.kind, 'error');
  assert.equal(log.add({}).entry.message, '(no message)');
});

test('the diagnostics report: environment, then the errors newest first, redacted again', () => {
  let t = Date.UTC(2026, 11, 6, 12, 0, 0);
  const log = new ErrorLog({ now: () => t });
  log.add({ message: 'first', kind: 'caught', action: 'committing' });
  t += 1000;
  log.add({ message: `uses ${TOKENS.fine}`, stack: 'Error: x\n    at f (https://meditor-app.github.io/src/ui.js:1:2)', kind: 'error' });
  t += 1000;
  log.add({ message: 'first', kind: 'caught', action: 'committing' });
  // a secret learnt after the entry was made (a renewed token): taken out of the report too
  log.list[0].message += ' late-secret-0001';
  const text = diagnosticsReport({
    entries: log.entries(),
    build: '2e075e66ebf74512df7a7a18b77fb54556e789f9 (2026-12-03)',
    userAgent: 'Mozilla/5.0 Test',
    displayMode: 'browser',
    online: true,
    page: 'https://meditor-app.github.io/',
    document: `repository file me/notes @ main: README.md?code=zzz; signed in`,
    now: t,
    secrets: ['late-secret-0001'],
  });
  assert.match(text, /^meditor diagnostics\ntime: 2026-12-06T12:00:02Z\nbuild: 2e075e66ebf74512df7a7a18b77fb54556e789f9 \(2026-12-03\)\nbrowser: Mozilla\/5\.0 Test\ndisplay: browser\nonline: yes\n/);
  assert.match(text, /document: repository file me\/notes @ main: README\.md\?code=\[redacted\]; signed in/);
  assert.match(text, /errors \(2, newest first\):/);
  assert.ok(text.indexOf('caught while committing (×2, first 2026-12-06T12:00:00Z)') < text.indexOf('] error'), text);
  assert.match(text, /\n {4}at f \(https:\/\/meditor-app\.github\.io\/src\/ui\.js:1:2\)/);
  assert.ok(!text.includes('github_pat_') && !text.includes('late-secret'), text);
  assert.match(diagnosticsReport({ entries: [], now: 0 }), /errors: none recorded in this tab/);
  assert.match(diagnosticsReport({ entries: [], now: 0 }), /online: unknown/);
});

test('the page records errors from the start: errors.js is loaded before main.js, and knows where the sign-in is kept', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['src/ui/errors.js', 'src/main.js']);
  // it imports nothing of the page that could fail with it (only pure modules)
  const errors = readFileSync(new URL('../src/ui/errors.js', import.meta.url), 'utf8');
  // (and deploy.js, which imports nothing: the way out of a deploy that fails to start)
  for (const [, from] of errors.matchAll(/^import .* from '([^']+)';$/gm)) assert.match(from, /^(?:\.\.\/[a-z]+|\.\/deploy)\.js$/, from);
  assert.doesNotMatch(readFileSync(new URL('../src/ui/deploy.js', import.meta.url), 'utf8'), /^import /m);
  // the keys K in context.js gives a sign-in on its way and an old token
  const ctx = readFileSync(new URL('../src/ui/context.js', import.meta.url), 'utf8');
  for (const k of ['pending', 'oldToken']) {
    const key = ctx.match(new RegExp(`\\n  ${k}: '([^']+)'`))[1];
    assert.ok(errors.includes(`'${key}'`), `errors.js does not redact ${key}`);
  }
});
