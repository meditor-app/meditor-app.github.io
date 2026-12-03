import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Backups, KEYS, MANIFEST, DEBOUNCE, MIN_GAP, parseDraftKey, gitBlobSha, defaultDeviceName, cleanName, newDeviceId,
  buildManifest, parseManifest, exposure, backupPolicy, warningText, fingerprint, backupRef, deviceRefs, backupDelay, backoff, offerFor, ignoreKey, isDeviceId,
} from '../src/backup.js';
import { GitHub, GitHubError, isBackupRef } from '../src/github.js';
import { merge3, findConflicts, draftLabel } from '../src/diff.js';
import { fakeGit } from './fakegit.js';

// ---------------------------------------------------------------- pure parts

test('draft keys name the repository, branch and path', () => {
  assert.deepEqual(parseDraftKey('meditor:draft:o/r@main:docs/a b.md'), { owner: 'o', name: 'r', ref: 'main', path: 'docs/a b.md' });
  assert.deepEqual(parseDraftKey('meditor:draft:o/r@feature/x:a:b.md'), { owner: 'o', name: 'r', ref: 'feature/x', path: 'a:b.md' });
  assert.equal(parseDraftKey('meditor:scratch'), null);
  assert.equal(parseDraftKey('meditor:draft:nonsense'), null);
});

test('blob shas are git\'s', async () => {
  assert.equal(await gitBlobSha(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  assert.equal(await gitBlobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
  assert.equal(await gitBlobSha(new TextEncoder().encode('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('the device: a random id, and a name from the browser', () => {
  const id = newDeviceId();
  assert.ok(isDeviceId(id) && id.length === 16);
  assert.notEqual(id, newDeviceId());
  assert.equal(defaultDeviceName({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' }), 'Chrome on Linux');
  assert.equal(defaultDeviceName({ userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0' }), 'Firefox on Android');
  assert.equal(defaultDeviceName({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' }), 'Safari on iOS');
  assert.equal(defaultDeviceName({ userAgentData: { brands: [{ brand: 'Microsoft Edge' }, { brand: 'Chromium' }], platform: 'Windows' } }), 'Edge on Windows');
  assert.equal(defaultDeviceName({}), 'a browser');
  assert.equal(cleanName('  my\nlaptop\u202e  '), 'my laptop');
  assert.equal(cleanName('x'.repeat(100)).length, 60);
});

test('backup refs are outside refs/heads/, or a branch of their own, and nothing else is written', () => {
  assert.equal(backupRef('abcdefgh12345678'), 'refs/meditor/drafts/abcdefgh12345678');
  assert.equal(backupRef('abcdefgh12345678', 'branch'), 'refs/heads/meditor-drafts/abcdefgh12345678');
  assert.throws(() => backupRef('../main'));
  for (const r of ['refs/heads/main', 'refs/heads/meditor-drafts/x', 'refs/meditor/drafts/abcdefgh/../../heads/main', 'heads/main', 'refs/tags/v1']) {
    assert.equal(isBackupRef(r), false, r);
  }
  assert.deepEqual(deviceRefs([
    { ref: 'refs/meditor/drafts/aaaaaaaa', sha: 'a'.repeat(40) },
    { ref: 'refs/heads/meditor-drafts/aaaaaaaa', sha: 'b'.repeat(40) },
    { ref: 'refs/heads/meditor-drafts/bbbbbbbb', sha: 'c'.repeat(40) },
    { ref: 'refs/meditor/drafts/BAD!', sha: 'd'.repeat(40) },
    { ref: 'refs/meditor/drafts/cccccccc', sha: 'not a sha' },
  ]).map((d) => [d.id, d.mode]), [['aaaaaaaa', 'refs'], ['bbbbbbbb', 'branch']]);
});

test('when to back up: 10 s after the last change, at most every 30 s, later after failures', () => {
  assert.equal(backupDelay({ now: 100_000, changedAt: 100_000, lastTry: 0 }), DEBOUNCE);
  assert.equal(backupDelay({ now: 104_000, changedAt: 100_000, lastTry: 0 }), DEBOUNCE - 4000);
  assert.equal(backupDelay({ now: 100_000, changedAt: 99_000, lastTry: 95_000 }), 95_000 + MIN_GAP - 100_000);
  assert.equal(backupDelay({ now: 100_000, changedAt: 0, lastTry: 0 }), 0);
  assert.deepEqual([1, 2, 3, 4, 20].map(backoff), [30_000, 60_000, 120_000, 240_000, 30 * 60_000]);
  assert.equal(backupDelay({ now: 100_000, changedAt: 0, lastTry: 100_000, failures: 3 }), 120_000);
  // the page is hidden: now, but not before a failure's backoff is over
  assert.equal(backupDelay({ now: 100_000, changedAt: 99_000, lastTry: 95_000, hidden: true }), 0);
  assert.equal(backupDelay({ now: 100_000, changedAt: 99_000, lastTry: 95_000, failures: 2, hidden: true }), 55_000);
});

const DEV = { id: 'otherdevice01', name: 'Firefox on Android' };
const sha = (c) => c.repeat(40);

test('a manifest round-trips, and its fingerprint ignores when it was written', async () => {
  const drafts = [
    { ref: 'main', path: 'b.md', base: sha('1'), at: 5, blob: sha('b'), size: 3, images: [] },
    { ref: 'main', path: 'docs/a.md', base: null, at: 7, blob: sha('a'), size: 4, images: [{ path: 'docs/images/a-1.png', rel: 'images/a-1.png', type: 'image/png', blob: sha('c'), size: 9 }] },
    { ref: 'dev', path: 'c.md', at: 9, blob: sha('d'), size: 1, images: [] },
  ];
  const m = buildManifest(DEV, drafts, 123);
  assert.deepEqual(m.drafts.map((d) => `${d.ref}:${d.path}`), ['dev:c.md', 'main:b.md', 'main:docs/a.md']);
  assert.equal('base' in m.drafts[0], false); // not known
  const back = parseManifest(JSON.stringify(m), { id: DEV.id });
  assert.deepEqual(back.device, DEV);
  assert.equal(back.written, 123);
  assert.deepEqual(back.drafts, m.drafts);
  assert.equal(await fingerprint(m), await fingerprint(buildManifest(DEV, drafts, 999)));
  assert.notEqual(await fingerprint(m), await fingerprint(buildManifest({ ...DEV, name: 'x' }, drafts, 123)));
});

test('a corrupt or hostile manifest from another device is ignored, or the parts that do not hold', () => {
  const good = { ref: 'main', path: 'a.md', at: 1, blob: sha('a'), images: [] };
  const wrap = (drafts, extra = {}) => JSON.stringify({ meditor: 'drafts-backup', format: 1, device: DEV, drafts, ...extra });
  for (const bad of ['', 'not json', 'null', '[]', '{"format":1}', wrap([good], { format: 2 }), wrap([good], { device: { id: '../x' } }), wrap('x'), 'x'.repeat(3e6)]) {
    assert.equal(parseManifest(bad), null, bad.slice(0, 40));
  }
  // a manifest under another device's ref than its own
  assert.equal(parseManifest(wrap([good]), { id: 'someoneelse1' }), null);
  const m = parseManifest(wrap([
    good,
    null, 7, 'x',
    { ...good, path: '../../etc/passwd' },
    { ...good, path: 'a/./b.md' },
    { ...good, ref: 'main:evil' },
    { ...good, blob: 'zzz' },
    { ...good, at: 'yesterday' },
    { ...good, at: -1 },
    { ...good, base: 'nope' },
    { ...good, path: 'b.md', at: 2, images: [
      { path: 'images/b.png', rel: 'images/b.png', blob: sha('c'), type: 'text/html' }, // kept, without the type
      { path: 'README.md', rel: 'README.md', blob: sha('c') }, // not an image
      { path: 'other/x.png', rel: 'images/x.png', blob: sha('c') }, // not where its link says
      { path: 'x.png', rel: 'https://evil.example/x.png', blob: sha('c') },
      { path: 'x.png', rel: '../x.png', blob: sha('c') },
      { path: 'y.png', rel: 'y.png', blob: 'nope' },
    ] },
    { ...good, at: 0.5, blob: sha('9') }, // an older draft of a.md: the newer one stays
  ], { device: { id: DEV.id, name: 'evil\u0000\n<b>name</b>'.repeat(10) } }));
  assert.deepEqual(m.drafts.map((d) => d.path), ['a.md', 'b.md']);
  assert.equal(m.drafts[0].blob, sha('a'));
  assert.deepEqual(m.drafts[1].images, [{ path: 'images/b.png', rel: 'images/b.png', blob: sha('c'), type: '', size: 0 }]);
  assert.ok(m.device.name.length <= 60 && !/[\n\u0000]/.test(m.device.name));
});

test('what another device\'s draft is offered for', () => {
  const dev = (id, drafts) => ({ id, manifest: { device: { id, name: id }, drafts } });
  const d = (at, blob, ref = 'main', path = 'a.md') => ({ ref, path, at, blob, images: [] });
  const devices = [
    dev('self0000', [d(100, sha('1'))]),
    dev('older000', [d(5, sha('2'))]),
    dev('newer000', [d(50, sha('3')), d(60, sha('4'), 'main', 'b.md')]),
    dev('newest00', [d(70, sha('5'), 'dev')]),
    { id: 'broken00', manifest: null },
  ];
  const ask = (o) => offerFor(devices, { selfId: 'self0000', ref: 'main', path: 'a.md', localBlob: sha('0'), ...o });
  assert.equal(ask({ localAt: 0 }).id, 'newer000');
  assert.equal(ask({ localAt: 50 }), null); // not newer than the draft here
  assert.equal(ask({ localAt: 0, localBlob: sha('3') }).id, 'older000'); // the same text as here
  assert.equal(ask({ localAt: 0, ignored: { [ignoreKey('newer000', 'main', 'a.md')]: 50 } }).id, 'older000');
  assert.equal(ask({ localAt: 0, ignored: { [ignoreKey('newer000', 'main', 'a.md')]: 40 } }).id, 'newer000'); // newer than ignored
  // chosen from the list: offered even if older
  assert.equal(ask({ localAt: 50, pick: { id: 'older000' } }).id, 'older000');
  assert.equal(ask({ localAt: 0, pick: { id: 'self0000' } }).id, 'newer000');
});

test('a merge with another device\'s draft marks conflicts the commit dialog sees', () => {
  const label = draftLabel('Firefox on Android <x>\n');
  assert.equal(label, 'draft from Firefox on Android x');
  const r = merge3('a\nb\nc\n', 'a\nmine\nc\n', 'a\ntheirs\nc\n', { theirsLabel: label });
  assert.match(r.text, />>>>>>> draft from Firefox on Android x\n/);
  assert.equal(findConflicts(r.text).length, 1);
  assert.equal(merge3('a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nC\n', { theirsLabel: label }).text, 'A\nb\nC\n');
});

// ---------------------------------------------------------------- backing up

function storage() {
  const m = new Map();
  return {
    m,
    get(k, d = null) { return m.has(k) ? JSON.parse(m.get(k)) : d; },
    set(k, v) { m.set(k, JSON.stringify(v)); return true; },
    del(k) { m.delete(k); },
  };
}

/** A browser (`store` shared by its tabs) on a fake GitHub; `gh` null: signed out. */
function browser(git, { store = storage(), images = {}, signedIn = true, deviceId = 'laptop0000000001', online = true } = {}) {
  let t = 1_000_000;
  const timers = [];
  const env = {
    store,
    clock: { get now() { return t; }, set now(v) { t = v; } },
    timers,
    online,
    gh: signedIn ? new GitHub('T', (u, i) => git.fetch(u, i)) : null,
  };
  if (!store.get(KEYS.device)) store.set(KEYS.device, { id: deviceId, name: 'Chrome on Linux' });
  env.b = new Backups({
    store,
    keys: () => [...store.m.keys()],
    gh: () => env.gh,
    images: async (key) => images[key] || [],
    now: () => t,
    online: () => env.online,
    timers: {
      set: (f, ms) => { const x = { f, at: t + ms }; timers.push(x); return x; },
      clear: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); },
    },
  });
  /** Moves the clock on by `ms`, running the timers that come due. */
  env.advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const x = timers[0];
      if (!x || x.at > end) break;
      timers.shift();
      t = Math.max(t, x.at);
      x.f();
      await env.b.running.get('o/r');
      await new Promise((r) => setTimeout(r, 0));
    }
    t = end;
  };
  return env;
}

const KEY = (path, ref = 'main') => `meditor:draft:o/r@${ref}:${path}`;
const REF = 'refs/meditor/drafts/laptop0000000001';
const writes = (git) => git.calls.filter((c) => c.method !== 'GET');

test('off by default, and per repository', async () => {
  const git = fakeGit();
  const { b, store } = browser(git);
  store.set(KEY('a.md'), { text: 'draft', sha: sha('1'), at: 5 });
  assert.equal(b.isOn('o/r'), false);
  assert.equal(b.status('o/r').state, 'off');
  assert.equal(await b.run('o/r'), 'off');
  b.changedKey(KEY('a.md'));
  assert.equal(git.calls.length, 0);
  b.setOn('O/R', true); // names are not case-sensitive on GitHub
  assert.equal(b.isOn('o/r'), true);
  assert.equal(b.isOn('o/other'), false);
  assert.deepEqual(b.repos(), ['o/r']);
});

test('backups are a chain of commits on the device\'s ref, written only when something changed', async () => {
  const git = fakeGit();
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const env = browser(git, { images: { [KEY('docs/a.md')]: [
    { path: 'docs/images/a-1.png', rel: 'images/a-1.png', type: 'image/png', bytes: png },
    { path: 'docs/images/gone.png', rel: 'images/gone.png', type: 'image/png', bytes: png }, // no longer linked
  ] } });
  const { b, store } = env;
  store.set(KEY('docs/a.md'), { text: '# A\n\n![](images/a-1.png)\n', sha: sha('1'), at: 5 });
  store.set(KEY('b.md', 'feature/x'), { text: 'new file\n', sha: null, at: 6 });
  store.set('meditor:draft:o/other@main:c.md', { text: 'another repository', sha: sha('2'), at: 7 });
  store.set('meditor:scratch', { text: 'scratch', at: 1 });
  b.setOn('o/r', true);
  await env.advance(0);
  const c1 = git.refs.get(REF);
  assert.ok(c1);
  assert.deepEqual(git.commits.get(c1).parents, []);
  const files = git.files(c1);
  const m = JSON.parse(files[MANIFEST]);
  assert.deepEqual(m.device, { id: 'laptop0000000001', name: 'Chrome on Linux' });
  assert.deepEqual(m.drafts.map((d) => [d.ref, d.path, d.base]), [['feature/x', 'b.md', null], ['main', 'docs/a.md', sha('1')]]);
  assert.equal(files[`drafts/${m.drafts[1].blob}`], '# A\n\n![](images/a-1.png)\n');
  assert.deepEqual(m.drafts[1].images.map((i) => i.path), ['docs/images/a-1.png']);
  assert.ok(`images/${m.drafts[1].images[0].blob}` in files);
  assert.equal(Object.keys(files).length, 4); // manifest, two texts, one image: nothing of o/other, nor the scratchpad
  assert.ok(![...git.refs.keys()].some((r) => r.startsWith('refs/heads/')));
  assert.equal(b.status('o/r').state, 'ok');

  // nothing changed: nothing is asked of GitHub at all
  const n = git.calls.length;
  b.changedKey(KEY('docs/a.md'));
  await env.advance(60_000);
  assert.equal(git.calls.length, n);

  // a change: debounced, then a commit on top of the last, sending only the new text
  store.set(KEY('b.md', 'feature/x'), { text: 'new file, more\n', sha: null, at: 8 });
  b.changedKey(KEY('b.md', 'feature/x'));
  await env.advance(DEBOUNCE - 1);
  assert.equal(git.refs.get(REF), c1);
  await env.advance(1);
  const c2 = git.refs.get(REF);
  assert.notEqual(c2, c1);
  assert.deepEqual(git.commits.get(c2).parents, [c1]);
  const blobs = writes(git).slice(-5).filter((c) => c.path.endsWith('/git/blobs'));
  assert.equal(blobs.length, 2); // the manifest and the changed text; not the image, not docs/a.md

  // at most every 30 s
  store.set(KEY('b.md', 'feature/x'), { text: 'again\n', sha: null, at: 9 });
  b.changedKey(KEY('b.md', 'feature/x'));
  await env.advance(DEBOUNCE);
  assert.equal(git.refs.get(REF), c2);
  await env.advance(MIN_GAP);
  const c3 = git.refs.get(REF);
  assert.deepEqual(git.commits.get(c3).parents, [c2]);

  // every draft committed: a backup of the manifest alone
  store.del(KEY('b.md', 'feature/x'));
  store.del(KEY('docs/a.md'));
  b.changed('o/r');
  await env.advance(MIN_GAP);
  const c4 = git.refs.get(REF);
  assert.deepEqual(Object.keys(git.files(c4)), [MANIFEST]);
  assert.deepEqual(JSON.parse(git.files(c4)[MANIFEST]).drafts, []);
  assert.deepEqual(git.commits.get(c4).parents, [c3]);
});

test('never signed out or offline; failures are retried later and later', async () => {
  const git = fakeGit();
  const env = browser(git, { signedIn: false });
  env.store.set(KEY('a.md'), { text: 'x', sha: sha('1'), at: 5 });
  env.b.setOn('o/r', true);
  await env.advance(0);
  assert.equal(git.calls.length, 0);
  assert.equal(env.b.status('o/r').state, 'waiting');
  env.gh = new GitHub('T', (u, i) => git.fetch(u, i));
  env.online = false;
  env.b.kick();
  await env.advance(0);
  assert.equal(git.calls.length, 0);
  env.online = true;
  // GitHub fails: retried after 30 s, then 1 min, …
  let down = true;
  env.gh = new GitHub('T', async (u, i) => { if (down) throw new TypeError('Failed to fetch'); return git.fetch(u, i); });
  env.b.kick();
  await env.advance(0);
  assert.equal(env.b.status('o/r').state, 'failed');
  assert.match(env.b.status('o/r').error, /Failed to fetch/);
  assert.equal(env.b.state('o/r').failures, 1);
  await env.advance(MIN_GAP);
  assert.equal(env.b.state('o/r').failures, 2);
  await env.advance(MIN_GAP);
  assert.equal(env.b.state('o/r').failures, 2); // waits a minute now
  down = false;
  await env.advance(MIN_GAP);
  assert.equal(env.b.status('o/r').state, 'ok');
  assert.equal(env.b.state('o/r').failures, 0);
  assert.ok(git.refs.get(REF));
});

test('two tabs: one writes at a time, and a ref moved meanwhile is built on, not forced', async () => {
  const git = fakeGit();
  const store = storage();
  const t1 = browser(git, { store });
  const t2 = browser(git, { store });
  store.set(KEY('a.md'), { text: 'one', sha: sha('1'), at: 5 });
  t1.b.setOn('o/r', true);
  await t1.advance(0);
  const c1 = git.refs.get(REF);
  // the other tab finds the backup made: nothing to do
  t2.b.changed('o/r');
  assert.equal(await t2.b.run('o/r'), 'same');
  // a lease held by the other tab: this one waits
  store.set(KEY('a.md'), { text: 'two', sha: sha('1'), at: 6 });
  store.set(`${KEYS.state}o/r`, { ...t1.b.state('o/r'), lease: { tab: 'other', until: t2.clock.now + 60_000 } });
  assert.equal(await t2.b.run('o/r'), 'busy');
  store.set(`${KEYS.state}o/r`, { ...t1.b.state('o/r'), lease: null });
  // the ref moved since this browser's last backup (another tab's write it did not record)
  const moved = git.put(REF, { [MANIFEST]: '{}' }, c1);
  assert.equal(await t2.b.run('o/r'), 'done');
  const c3 = git.refs.get(REF);
  assert.deepEqual(git.commits.get(c3).parents, [moved]);
  assert.match(git.files(c3)[`drafts/${git.gitSha('two')}`], /two/); // sent again: not known to be there
});

test('where GitHub refuses a ref outside refs/heads/, a branch meditor-drafts/<device> is used', async () => {
  const git = fakeGit({ rejectCustomRefs: true });
  const env = browser(git);
  env.store.set(KEY('a.md'), { text: 'x', sha: sha('1'), at: 5 });
  env.b.setOn('o/r', true);
  await env.advance(0);
  assert.equal(git.refs.get(REF), undefined);
  assert.ok(git.refs.get('refs/heads/meditor-drafts/laptop0000000001'));
  assert.equal(env.b.mode('o/r'), 'branch');
  assert.equal(env.b.status('o/r').ref, 'refs/heads/meditor-drafts/laptop0000000001');
  // and it goes on there
  env.store.set(KEY('a.md'), { text: 'y', sha: sha('1'), at: 6 });
  env.b.changed('o/r');
  await env.advance(MIN_GAP);
  const c = git.refs.get('refs/heads/meditor-drafts/laptop0000000001');
  assert.equal(git.commits.get(c).parents.length, 1);
  // and is deleted from there
  await env.b.remove('o', 'r');
  assert.equal(git.refs.size, 0);
});

test('another device\'s drafts are read (once per backup) and offered; a corrupt manifest is ignored', async () => {
  const git = fakeGit();
  const laptop = browser(git);
  laptop.store.set(KEY('a.md'), { text: 'from the laptop\n', sha: sha('1'), at: 50 });
  laptop.store.set(KEY('b.md'), { text: 'b\n', sha: sha('1'), at: 50 });
  laptop.b.setOn('o/r', true);
  await laptop.advance(0);
  git.put('refs/meditor/drafts/brokendevice0001', { [MANIFEST]: '{"meditor":"drafts-backup","format":1,"device":{"id":"brokendevice0001"},"drafts":[{"ref":"main","path":"a.md","at":1e15,"blob":"zz"}]' });
  git.put('refs/meditor/drafts/liar000000000001', { [MANIFEST]: JSON.stringify(buildManifest({ id: 'laptop0000000001', name: 'impostor' }, [], 1)) });

  const phone = browser(git, { deviceId: 'phone00000000001' });
  phone.b.setOn('o/r', true);
  const devices = await phone.b.devices('o', 'r');
  assert.deepEqual(devices.map((d) => [d.id, !!d.manifest]).sort(), [['brokendevice0001', false], ['laptop0000000001', true], ['liar000000000001', false]]);
  const reads = git.calls.length;
  await phone.b.devices('o', 'r'); // reused for a while
  assert.equal(git.calls.length, reads);
  await phone.b.devices('o', 'r', { fresh: true }); // the refs again, but no manifest again
  assert.deepEqual(git.calls.slice(reads).map((c) => c.path.replace(/\?.*/, '')), ['/repos/o/r/git/matching-refs/meditor/drafts', '/repos/o/r/git/matching-refs/heads/meditor-drafts']);

  const o = await phone.b.offer({ owner: 'o', name: 'r', ref: 'main', path: 'a.md' }, 'base text\n', 0);
  assert.equal(o.id, 'laptop0000000001');
  assert.equal(o.device.name, 'Chrome on Linux');
  assert.deepEqual(await new GitHub('T', (u, i) => git.fetch(u, i)).getBlob('o', 'r', o.draft.blob), { text: 'from the laptop\n', format: { eol: '\n', bom: false, utf8: true } });
  // the same text here already, or a newer draft here: nothing
  assert.equal(await phone.b.offer({ owner: 'o', name: 'r', ref: 'main', path: 'a.md' }, 'from the laptop\n', 0), null);
  assert.equal(await phone.b.offer({ owner: 'o', name: 'r', ref: 'main', path: 'a.md' }, 'mine\n', 60), null);
  phone.b.ignore('laptop0000000001', 'main', 'a.md', 50);
  assert.equal(await phone.b.offer({ owner: 'o', name: 'r', ref: 'main', path: 'a.md' }, 'base text\n', 0), null);
  // the laptop is lost: its backup is deleted from the phone
  await phone.b.remove('o', 'r', 'laptop0000000001');
  assert.equal(git.refs.has(REF), false);
  assert.equal((await phone.b.devices('o', 'r')).some((d) => d.id === 'laptop0000000001'), false);
});

test('the client writes no ref but a backup ref, and says when GitHub refuses a hidden ref', async () => {
  const git = fakeGit({ rejectCustomRefs: true });
  const gh = new GitHub('T', (u, i) => git.fetch(u, i));
  const files = [{ path: MANIFEST, content: Buffer.from('{}').toString('base64') }];
  for (const ref of ['refs/heads/main', 'main', 'refs/meditor/drafts/../../heads/main']) {
    await assert.rejects(gh.writeSnapshot('o', 'r', ref, { message: 'm', files, parent: null }), GitHubError);
    await assert.rejects(gh.deleteBackupRef('o', 'r', ref), GitHubError);
  }
  assert.equal(git.calls.length, 0);
  await assert.rejects(gh.writeSnapshot('o', 'r', REF, { message: 'm', files, parent: null }), (e) => e.status === 422 && e.body.refRefused);
  assert.equal(await gh.refSha('o', 'r', REF), null);
  await gh.deleteBackupRef('o', 'r', REF); // not there: no error
});

test('at start, a backup deleted (or moved) on GitHub is written again in full, without an edit; checked once per load', async () => {
  const git = fakeGit();
  const store = storage();
  const first = browser(git, { store });
  store.set(KEY('a.md'), { text: 'kept\n', sha: sha('1'), at: 5 });
  first.b.setOn('o/r', true);
  await first.advance(0);
  const c1 = git.refs.get(REF);
  assert.ok(c1);

  // the next load, nothing deleted: one look at the ref, nothing written; a second kick looks no more
  const second = browser(git, { store });
  second.clock.now = first.clock.now + 60_000;
  let n = git.calls.length;
  second.b.kick();
  await second.advance(0);
  assert.deepEqual(git.calls.slice(n).map((c) => `${c.method} ${c.path}`), ['GET /repos/o/r/git/matching-refs/meditor/drafts/laptop0000000001']);
  n = git.calls.length;
  second.b.kick();
  await second.advance(MIN_GAP);
  assert.equal(git.calls.length, n);

  // another device deletes it; the next load writes it again, the text too
  git.refs.delete(REF);
  const third = browser(git, { store });
  third.clock.now = second.clock.now + 60_000;
  third.b.kick();
  await third.advance(0);
  const c2 = git.refs.get(REF);
  assert.ok(c2 && c2 !== c1);
  assert.deepEqual(git.commits.get(c2).parents, []);
  assert.equal(git.files(c2)[`drafts/${git.gitSha('kept\n')}`], 'kept\n');

  // someone else wrote it: written again on top of that, never forced
  const other = git.put(REF, { [MANIFEST]: '{}' });
  const fourth = browser(git, { store });
  fourth.clock.now = third.clock.now + 60_000;
  fourth.b.kick();
  await fourth.advance(0);
  const c3 = git.refs.get(REF);
  assert.deepEqual(git.commits.get(c3).parents, [other]);
  assert.equal(git.files(c3)[`drafts/${git.gitSha('kept\n')}`], 'kept\n');

  // signed out or offline: not even a look
  git.refs.delete(REF);
  const off = browser(git, { store, signedIn: false });
  off.clock.now = fourth.clock.now + 60_000;
  n = git.calls.length;
  off.b.kick();
  await off.advance(0);
  off.online = false;
  off.gh = new GitHub('T', (u, i) => git.fetch(u, i));
  off.b.kick();
  await off.advance(0);
  assert.equal(git.calls.length, n);
  off.online = true;
  off.b.kick();
  await off.advance(0);
  assert.ok(git.refs.get(REF));
});

test('repositories others can read: no suggestion, a warning, and a second step to turn backups on', async () => {
  assert.deepEqual(backupPolicy({ private: true, visibility: 'private' }), { suggest: true, confirm: false, warning: null });
  assert.deepEqual(backupPolicy({ private: false, visibility: 'public' }), { suggest: false, confirm: true, warning: 'public' });
  // an enterprise's internal repository is "private" to GitHub, but everyone in it can read it
  assert.deepEqual(backupPolicy({ private: true, visibility: 'internal' }), { suggest: false, confirm: true, warning: 'internal' });
  // nothing said: only private: true counts as private
  assert.equal(exposure({}), 'public');
  assert.equal(exposure(null), 'public');
  assert.equal(exposure({ private: 'yes' }), 'public');
  assert.equal(warningText(null), '');
  assert.match(warningText('public'), /anyone can read/);
  assert.match(warningText('internal'), /everyone in the enterprise/);
  // what the API says becomes the repository's visibility
  const gh = new GitHub('T', async (url) => ({
    ok: true, status: 200, headers: new Map(),
    json: async () => ({ owner: { login: 'o' }, name: url.endsWith('/i') ? 'i' : 'p', full_name: 'o/x', private: url.endsWith('/i'), visibility: url.endsWith('/i') ? 'internal' : undefined, default_branch: 'main', permissions: { push: true } }),
  }));
  assert.equal((await gh.repo('o', 'i')).visibility, 'internal');
  assert.equal((await gh.repo('o', 'p')).visibility, 'public');
});
