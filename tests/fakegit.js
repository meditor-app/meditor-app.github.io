// A fake of the parts of GitHub's Git Data API that draft backups use (blobs, trees, commits,
// refs, matching refs, a file of a commit through the contents API), for one repository
// (`o/r`, or opts.repo), with state, so that several clients (tabs, devices) can share it. Used by
// tests/backup.test.js and tests/github.test.js.

import { createHash } from 'node:crypto';

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
const gitSha = (bytes) => sha1(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));

/**
 * @param {{rejectCustomRefs?: boolean, repo?: string}} [opts] GitHub refusing refs outside refs/heads/ and
 *   refs/tags/ (to test the fallback to a branch)
 */
export function fakeGit(opts = {}) {
  const blobs = new Map(); // sha -> Buffer
  const trees = new Map(); // sha -> [{path, sha}]
  const commits = new Map(); // sha -> {tree, parents, message, n}
  const refs = new Map(); // 'refs/…' -> commit sha
  const calls = [];
  let n = 0;
  const ok = (body, status = 200) => ({ status, body });
  const no = (status, message) => ({ status, body: { message } });
  const descends = (c, from) => {
    const seen = new Set();
    const todo = [c];
    while (todo.length) {
      const x = todo.pop();
      if (x === from) return true;
      if (seen.has(x) || !commits.has(x)) continue;
      seen.add(x);
      todo.push(...commits.get(x).parents);
    }
    return false;
  };
  const fileAt = (commit, path) => {
    const t = commits.get(commit) && trees.get(commits.get(commit).tree);
    return t?.find((e) => e.path === path) || null;
  };

  function handle(method, path, body) {
    const R = `/repos/${opts.repo || 'o/r'}`;
    if (path !== R && !path.startsWith(`${R}/`)) return null;
    const p = path.slice(R.length);
    let m;
    if (method === 'POST' && p === '/git/blobs') {
      const bytes = Buffer.from(body.content, 'base64');
      const sha = gitSha(bytes);
      blobs.set(sha, bytes);
      return ok({ sha }, 201);
    }
    if (method === 'GET' && (m = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(p))) {
      const b = blobs.get(m[1]);
      return b ? ok({ sha: m[1], encoding: 'base64', content: b.toString('base64'), size: b.length }) : no(404, 'Not Found');
    }
    if (method === 'POST' && p === '/git/trees') {
      if (body.base_tree) return no(422, 'base_tree is not expected here');
      for (const e of body.tree) if (!blobs.has(e.sha)) return no(422, `tree.sha ${e.sha} is not a valid blob`);
      const entries = body.tree.map((e) => ({ path: e.path, sha: e.sha })).sort((a, b) => (a.path < b.path ? -1 : 1));
      const sha = sha1(`tree ${JSON.stringify(entries)}`);
      trees.set(sha, entries);
      return ok({ sha }, 201);
    }
    if (method === 'POST' && p === '/git/commits') {
      if (!trees.has(body.tree)) return no(422, 'Tree SHA does not exist');
      for (const x of body.parents) if (!commits.has(x)) return no(422, 'Parent SHA does not exist');
      const sha = sha1(`commit ${++n} ${body.tree} ${body.parents.join(' ')}`);
      commits.set(sha, { tree: body.tree, parents: body.parents, message: body.message, n });
      return ok({ sha, html_url: `https://github.com/o/r/commit/${sha}` }, 201);
    }
    if (method === 'POST' && p === '/git/refs') {
      if (!/^refs\/.+\/.+/.test(body.ref)) return no(422, 'Reference name is invalid');
      if (opts.rejectCustomRefs && !/^refs\/(heads|tags)\//.test(body.ref)) return no(422, 'Reference name is invalid');
      if (refs.has(body.ref)) return no(422, 'Reference already exists');
      if (!commits.has(body.sha)) return no(422, 'Object does not exist');
      refs.set(body.ref, body.sha);
      return ok({ ref: body.ref, object: { sha: body.sha } }, 201);
    }
    if ((m = /^\/git\/refs\/(.+)$/.exec(p))) {
      const ref = `refs/${decodeURIComponent(m[1])}`;
      if (!refs.has(ref)) return no(422, 'Reference does not exist');
      if (method === 'DELETE') {
        refs.delete(ref);
        return { status: 204 };
      }
      if (method === 'PATCH') {
        if (!commits.has(body.sha)) return no(422, 'Object does not exist');
        if (!body.force && !descends(body.sha, refs.get(ref))) return no(422, 'Update is not a fast forward');
        refs.set(ref, body.sha);
        return ok({ ref, object: { sha: body.sha } });
      }
    }
    if (method === 'GET' && (m = /^\/git\/matching-refs\/(.+)$/.exec(p))) {
      const prefix = `refs/${decodeURIComponent(m[1])}`;
      return ok([...refs].filter(([r]) => r.startsWith(prefix)).map(([ref, sha]) => ({ ref, object: { sha, type: 'commit' } })));
    }
    if (method === 'GET' && (m = /^\/contents\/([^?]+)\?ref=([0-9a-f]{40})$/.exec(p))) {
      const e = fileAt(m[2], decodeURIComponent(m[1]));
      if (!e) return no(404, 'Not Found');
      const b = blobs.get(e.sha);
      return ok({ type: 'file', path: e.path, sha: e.sha, size: b.length, encoding: 'base64', content: b.toString('base64') });
    }
    return null; // not this fake's
  }

  /** A `fetch` for the GitHub client; `other` answers what this fake does not know. */
  const fetch = async (url, init = {}, other = null) => {
    const path = url.replace('https://api.github.com', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    const r = handle(init.method, path, body) || (other && other(init.method, path, body)) || no(404, 'Not Found');
    return {
      ok: r.status < 300, status: r.status, headers: new Map(Object.entries(r.headers || {})),
      json: async () => r.body, text: async () => JSON.stringify(r.body),
    };
  };

  return {
    fetch, handle, calls, blobs, trees, commits, refs,
    /** The files of a commit: path -> text. */
    files(commit) {
      const t = trees.get(commits.get(commit).tree);
      return Object.fromEntries(t.map((e) => [e.path, blobs.get(e.sha).toString('utf8')]));
    },
    /** Puts a commit with these files (path -> text) on `ref` (another device, say). */
    put(ref, files, parent = refs.get(ref)) {
      const entries = Object.entries(files).map(([path, text]) => {
        const bytes = Buffer.from(text);
        const sha = gitSha(bytes);
        blobs.set(sha, bytes);
        return { path, sha };
      });
      const tree = sha1(`tree ${JSON.stringify(entries)}`);
      trees.set(tree, entries);
      const sha = sha1(`commit ${++n} ${tree}`);
      commits.set(sha, { tree, parents: parent ? [parent] : [], message: 'put', n });
      refs.set(ref, sha);
      return sha;
    },
    gitSha: (text) => gitSha(Buffer.from(text)),
  };
}
