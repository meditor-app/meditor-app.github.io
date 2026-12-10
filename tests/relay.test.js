import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/relay.js';

const ENV = { GITHUB_CLIENT_ID: 'Iv1.abc', GITHUB_CLIENT_SECRET: 's3cret', ALLOWED_ORIGINS: 'https://meditor-app.github.io, http://localhost:8000' };
const ORIGIN = 'https://meditor-app.github.io';

let realFetch;
let sent;
beforeEach(() => {
  realFetch = globalThis.fetch;
  sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    if (url.startsWith('https://api.github.com/applications/')) return new Response(null, { status: 204 });
    const b = JSON.parse(init.body);
    const data = b.code === 'bad' ? { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' } : { access_token: 'ghu_x', token_type: 'bearer' };
    return new Response(JSON.stringify(data), { status: 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const req = (path, body, origin = ORIGIN, method = 'POST') => new Request(`https://relay.example${path}`, {
  method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined,
});

test('trades a code for a token, adding the secret', async () => {
  const res = await handle(req('/token', { code: 'c', redirect_uri: 'https://meditor-app.github.io/', code_verifier: 'v' }), ENV);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual(await res.json(), { access_token: 'ghu_x', token_type: 'bearer' });
  assert.equal(sent[0].url, 'https://github.com/login/oauth/access_token');
  assert.deepEqual(sent[0].body, { client_id: 'Iv1.abc', client_secret: 's3cret', code: 'c', redirect_uri: 'https://meditor-app.github.io/', code_verifier: 'v' });
});

test('refreshes and revokes', async () => {
  await handle(req('/refresh', { refresh_token: 'r' }), ENV);
  assert.deepEqual(sent[0].body, { client_id: 'Iv1.abc', client_secret: 's3cret', grant_type: 'refresh_token', refresh_token: 'r' });
  const res = await handle(req('/revoke', { access_token: 'ghu_x' }), ENV);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(sent[1].method, 'DELETE');
  assert.equal(sent[1].headers.Authorization, `Basic ${btoa('Iv1.abc:s3cret')}`);
});

test('passes GitHub errors on as 400', async () => {
  const res = await handle(req('/token', { code: 'bad' }), ENV);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'bad_verification_code');
});

test('serves only the allowed pages, and only POST', async () => {
  const other = await handle(req('/token', { code: 'c' }, 'https://evil.example'), ENV);
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.equal(sent.length, 0);
  const pre = await handle(req('/token', null, 'http://localhost:8000', 'OPTIONS'), ENV);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal((await handle(req('/token', null, ORIGIN, 'GET'), ENV)).status, 405);
  assert.equal((await handle(req('/nope', {}), ENV)).status, 404);
  assert.equal((await handle(req('/token', {}), ENV)).status, 400);
  assert.equal((await handle(req('/token', { code: 'c' }), { ...ENV, GITHUB_CLIENT_SECRET: '' })).status, 500);
});

test('answers a body that is not a small JSON object with 400, not a crash', async () => {
  // #32: `null` made handle() throw, and Cloudflare answered 500 without CORS headers
  const raw = (body) => new Request('https://relay.example/token', {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body,
  });
  const bodies = ['null', '1', '"x"', 'true', '[]', '["c"]', '{', '', JSON.stringify({ code: 'c', pad: 'x'.repeat(17000) })];
  for (const body of bodies) {
    const res = await handle(raw(body), ENV);
    assert.equal(res.status, 400, body.slice(0, 20));
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.deepEqual(await res.json(), { error: 'bad_request' });
  }
  assert.equal(sent.length, 0);
});

test('tells GitHub saying no (400) from GitHub being unavailable (502)', async () => {
  const answers = [
    [() => new Response('<html>Unicorn!</html>', { status: 503 }), 502],
    [() => new Response(JSON.stringify({ message: 'Server Error' }), { status: 500 }), 502],
    [() => new Response('not json', { status: 200 }), 502],
    [() => { throw new TypeError('network'); }, 502],
    [() => new Response(JSON.stringify({ error: 'bad_refresh_token' }), { status: 200 }), 400],
  ];
  for (const [answer, status] of answers) {
    globalThis.fetch = async () => answer();
    const res = await handle(req('/refresh', { refresh_token: 'r' }), ENV);
    assert.equal(res.status, status);
    assert.equal(typeof (await res.json()).error, 'string');
  }
});

test('takes only what meditor sends: JSON, token-like strings, a redirect on the page itself (#35)', async () => {
  const raw = (path, body, type) => new Request(`https://relay.example${path}`, {
    method: 'POST', headers: { Origin: ORIGIN, ...(type ? { 'Content-Type': type } : {}) }, body: JSON.stringify(body),
  });
  // not sent as JSON (a form, or no type): refused before parsing
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', '', 'application/jsonx']) {
    assert.equal((await handle(raw('/token', { code: 'c' }, type), ENV)).status, 400, type);
  }
  assert.equal((await handle(raw('/token', { code: 'c' }, 'application/json; charset=utf-8'), ENV)).status, 200);
  // codes and tokens: GitHub's characters only
  const bad = ['a b', 'x'.repeat(513), 'c&client_id=evil', '<script>', ''];
  for (const v of bad) {
    assert.equal((await handle(req('/token', { code: v }), ENV)).status, 400, v);
    assert.equal((await handle(req('/refresh', { refresh_token: v }), ENV)).status, 400, v);
    assert.equal((await handle(req('/revoke', { access_token: v }), ENV)).status, 400, v);
    assert.equal((await handle(req('/token', { code: 'c', code_verifier: v }), ENV)).status, 400, v);
  }
  assert.equal((await handle(req('/token', { code: 'c', code_verifier: 5 }), ENV)).status, 400);
  // redirect_uri: on the origin of the page that asks, or absent
  for (const r of ['https://evil.example/', 'http://meditor-app.github.io/', 'javascript:alert(1)', 'not a url', 7]) {
    assert.equal((await handle(req('/token', { code: 'c', redirect_uri: r }), ENV)).status, 400, String(r));
  }
  assert.equal(sent.length, 1);
  assert.equal((await handle(req('/token', { code: 'c', redirect_uri: 'https://meditor-app.github.io/?x#y' }), ENV)).status, 200);
  assert.equal((await handle(req('/token', { code: 'ab12_-.~', code_verifier: 'v'.repeat(128) }), ENV)).status, 200);
});

test('answers 429 when the rate limit for the address is used up, and asks GitHub nothing', async () => {
  const keys = [];
  let left = 2;
  const env = { ...ENV, LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: left-- > 0 }; } } };
  const fromIp = (ip) => new Request('https://relay.example/refresh', {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ refresh_token: 'r' }),
  });
  assert.equal((await handle(fromIp('192.0.2.1'), env)).status, 200);
  assert.equal((await handle(fromIp('192.0.2.1'), env)).status, 200);
  const res = await handle(fromIp('192.0.2.1'), env);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await res.json()).error, 'rate_limited');
  assert.deepEqual(keys, ['192.0.2.1', '192.0.2.1', '192.0.2.1']);
  assert.equal(sent.length, 2);
  // preflights and other pages are not counted
  await handle(req('/token', null, ORIGIN, 'OPTIONS'), env);
  await handle(req('/token', { code: 'c' }, 'https://evil.example'), env);
  assert.equal(keys.length, 3);
});

test('wrangler.toml: production allows only the site; localhost is the dev worker\'s', async () => {
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(new URL('../worker/wrangler.toml', import.meta.url), 'utf8');
  const [prod, dev] = toml.replace(/^#.*\n/gm, '').split(/^\[env\.dev\]$/m);
  assert.match(prod, /^ALLOWED_ORIGINS = "https:\/\/meditor-app\.github\.io"$/m);
  assert.doesNotMatch(prod, /localhost/);
  assert.match(prod, /^\[\[ratelimits\]\]\nname = "LIMITER"/m);
  assert.match(dev, /^name = "meditor-auth-dev"$/m);
  assert.match(dev, /^ALLOWED_ORIGINS = "http:\/\/localhost:8000"$/m);
});
