// The dashboard server on ephemeral ports, with gh and triage injected; nothing touches the network.
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { loadConfig } from '../engine/config.mjs';
import { serve } from '../engine/server.mjs';
import { paths } from '../engine/state.mjs';

const REPO = resolve(import.meta.dirname, '..').replaceAll('\\', '/');
const put = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };

function mkEnv(config = {}) {
  const project = mkdtempSync(`${tmpdir()}/forja-srv-`).replaceAll('\\', '/');
  put(`${project}/.forja/config.json`, { repo: 'o/r', approvers: ['Owner'], ...config });
  const cfg = loadConfig(project, { pluginRoot: REPO });
  return { project, cfg, P: paths(cfg) };
}

const call = (port, method, path, { body, headers = {}, host = '127.0.0.1' } = {}) => new Promise((ok, no) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const r = http.request({ host, port, method, path, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, res => {
    let text = '';
    res.on('data', c => { text += c; });
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
  });
  r.on('error', no);
  r.end(data);
});

async function withServer(config, opts, fn) {
  const E = mkEnv(config), s = await serve(E.cfg, { port: 0, ...opts });
  try { await fn(s, E); } finally { await s.close(); }
}

test('server falls back to next free port', async () => {
  const E = mkEnv(), blocker = net.createServer();
  await new Promise(r => blocker.listen(0, '127.0.0.1', r));
  const busy = blocker.address().port, s = await serve(E.cfg, { port: busy });
  try {
    assert.ok(s.port > busy && s.port <= busy + 20, `port ${s.port} for busy ${busy}`);
    const info = JSON.parse(readFileSync(`${E.cfg.paths.state}/server.json`, 'utf8'));
    assert.deepEqual(Object.keys(info), ['pid', 'port', 'host', 'startedAt']);
    assert.equal(info.pid, process.pid);
    assert.equal(info.port, s.port);
    assert.equal(info.host, '127.0.0.1');
    assert.equal((await call(s.port, 'GET', '/api/jobs')).status, 200);
  } finally { await s.close(); blocker.close(); }
  assert.equal(existsSync(`${E.cfg.paths.state}/server.json`), false);
});

test('api/config hides nothing secret and lists tiers', async () => {
  const config = { vendors: { codex: { enabled: true, bin: '/secret/bin/codex' } }, privacy: { denyRead: ['**/.env*'], promptRules: ['no secrets'] }, reviewers: { a11y: { agent: 'x.md' } } };
  await withServer(config, {}, async (s, E) => {
    const r = await call(s.port, 'GET', '/api/config'), c = r.json();
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(c), ['repo', 'approvers', 'language', 'defaultBranch', 'deploy', 'tiers', 'reviewKinds', 'vendors', 'strings']);
    assert.equal(c.repo, 'o/r');
    assert.deepEqual([c.defaultBranch, c.deploy], ['main', false]);
    assert.deepEqual(c.approvers, ['Owner']);
    assert.deepEqual(c.tiers.map(x => Object.keys(x)), [['id', 'describe', 'approval'], ['id', 'describe', 'approval'], ['id', 'describe', 'approval']]);
    assert.deepEqual(c.tiers.map(x => x.id), ['A', 'B', 'C']);
    assert.ok(c.reviewKinds.includes('security') && c.reviewKinds.includes('a11y'));
    assert.deepEqual(c.vendors, ['claude', 'codex']);
    assert.equal(typeof c.strings, 'object');
    assert.doesNotMatch(JSON.stringify({ ...c, strings: undefined }), /denyRead|promptRules|no secrets|token|\/secret\/bin/i);
  });
  await withServer({ defaultBranch: 'trunk', checks: { deploy: 'npm run ship' } }, {}, async s => {
    const c = (await call(s.port, 'GET', '/api/config')).json();
    assert.deepEqual([c.defaultBranch, c.deploy], ['trunk', true]);
    assert.doesNotMatch(JSON.stringify(c), /npm run ship/);
  });
});

test('post command from foreign origin is refused', async () => {
  await withServer({}, {}, async (s, E) => {
    const body = { jobId: '5', action: 'approve' }, mine = `http://127.0.0.1:${s.port}`;
    const foreign = await call(s.port, 'POST', '/api/commands', { body, headers: { origin: 'http://evil.example' } });
    assert.equal(foreign.status, 403);
    const cross = await call(s.port, 'POST', '/api/commands', { body, headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(cross.status, 403);
    const host = await call(s.port, 'GET', '/api/jobs', { headers: { host: 'evil.example' } });
    assert.equal(host.status, 403);
    assert.equal(existsSync(E.P.commands), false);

    const ok = await call(s.port, 'POST', '/api/commands', { body: { ...body, note: 'go' }, headers: { origin: mine } });
    assert.equal(ok.status, 201);
    const [c] = JSON.parse(readFileSync(E.P.commands, 'utf8'));
    assert.deepEqual({ ...c, at: 0, id: 0 }, { id: 0, jobId: '5', action: 'approve', note: 'go', status: 'pending', at: 0 });
    const again = await call(s.port, 'POST', '/api/commands', { body, headers: { origin: mine } });
    assert.deepEqual(again.json(), { id: c.id, deduped: true });
    assert.equal((await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'aprovar' }, headers: { origin: mine } })).status, 400);
    assert.equal((await call(s.port, 'POST', '/api/commands', { body: { jobId: '../x', action: 'redo' }, headers: { origin: mine } })).status, 400);
    const drop = await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'drop' }, headers: { origin: mine } });
    assert.equal(drop.status, 201);
    assert.deepEqual(JSON.parse(readFileSync(E.P.commands, 'utf8')).map(x => [x.jobId, x.action, x.note]).at(-1), ['5', 'drop', '']);
    assert.equal((await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'drop' }, headers: { origin: mine } })).json().deduped, true);
  });
});

test('serves the page, job docs and runner heartbeat', async () => {
  const page = `${mkdtempSync(`${tmpdir()}/forja-page-`)}/index.html`;
  writeFileSync(page, '<h1>hi</h1>');
  await withServer({}, { page }, async (s, E) => {
    put(`${E.P.docs}/7.json`, { issue: 7, stage: 'build' });
    put(E.P.runner, { pid: process.pid, at: new Date().toISOString(), waiting: [] });
    const home = await call(s.port, 'GET', '/');
    assert.equal(home.status, 200);
    assert.equal(home.headers['set-cookie'], undefined);
    assert.equal(home.text, '<h1>hi</h1>');
    assert.deepEqual((await call(s.port, 'GET', '/api/jobs')).json(), [{ issue: 7, stage: 'build' }]);
    assert.equal((await call(s.port, 'GET', '/api/runner')).json().alive, true);
    assert.equal((await call(s.port, 'GET', '/api/nope')).status, 404);
  });
  await withServer({}, { page: `${page}.missing` }, async s => assert.equal((await call(s.port, 'GET', '/')).status, 404));
});

test('issues, queue and triage go through the injected gh and triage', async () => {
  const calls = [], list = [
    { number: 7, title: 'Add search', body: 'Depends on: #3', updatedAt: '2026-01-02', labels: [{ name: 'bug' }] },
    { number: 8, title: 'Add export', body: '', updatedAt: '2026-01-01', labels: [{ name: 'forja' }] },
  ];
  const gh = async args => {
    calls.push(args);
    if (args[1] === 'list' && args.includes('--search')) return '[]';
    if (args[1] === 'list') return JSON.stringify(list);
    if (args[1] === 'create') return 'https://github.com/o/r/issues/42\n';
    throw new Error('unexpected');
  };
  const triage = async text => ({ tier: text.startsWith('Add search') ? 'B' : 'A', bucket: 'factory', reason: 'r' });
  await withServer({}, { gh, triage }, async (s, E) => {
    const og = { origin: `http://127.0.0.1:${s.port}` };
    const view = (await call(s.port, 'GET', '/api/issues')).json();
    assert.deepEqual(view.items.map(i => [i.number, i.state]), [[7, 'free'], [8, 'forja']]);
    assert.equal((await call(s.port, 'POST', '/api/queue', { body: { number: 8, action: 'add' }, headers: og })).status, 409);
    assert.equal((await call(s.port, 'POST', '/api/queue', { body: { number: 99, action: 'add' }, headers: og })).status, 404);
    const q = await call(s.port, 'POST', '/api/queue', { body: { number: 7, action: 'add' }, headers: og });
    assert.equal(q.status, 200);
    assert.deepEqual(JSON.parse(readFileSync(E.P.queue, 'utf8')), [7]);
    assert.deepEqual(q.json().items.map(i => [i.number, i.deps]), [[7, [{ n: 3, open: false }]]]);
    assert.equal((await call(s.port, 'GET', '/api/issues')).json().items[0].state, 'queue');

    const t = await call(s.port, 'POST', '/api/triage', { body: { title: 'Add search', body: 'x' }, headers: og });
    assert.equal(t.json().tier, 'B');
    const made = await call(s.port, 'POST', '/api/issues', { body: { title: 'Add dark mode', body: 'please', intake: true }, headers: og });
    assert.deepEqual(made.json(), { number: 42, url: 'https://github.com/o/r/issues/42' });
    assert.ok(calls.some(a => a[1] === 'create' && a.includes('--label') && a.includes('forja')));
    assert.equal((await call(s.port, 'POST', '/api/issues', { body: { title: 'short', body: '', intake: true }, headers: og })).status, 400);
  });
});

test('every POST route refuses a foreign origin before touching gh or state', async () => {
  const calls = [];
  await withServer({}, { gh: async a => { calls.push(a); return '[]'; }, triage: async () => ({ tier: 'A' }) }, async (s, E) => {
    const headers = { origin: 'http://evil.example' };
    const bodies = { '/api/queue': { number: 7, action: 'add' }, '/api/issues': { title: 'Add dark mode', body: '', intake: true }, '/api/triage': { title: 'Add dark mode' }, '/api/commands': { jobId: '5', action: 'approve' } };
    for (const [path, body] of Object.entries(bodies)) assert.equal((await call(s.port, 'POST', path, { body, headers })).status, 403, path);
    assert.equal((await call(s.port, 'POST', '/api/queue', { body: bodies['/api/queue'], headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.deepEqual(calls, []);
    assert.equal(existsSync(E.P.queue), false);
    assert.equal(existsSync(E.P.commands), false);
  });
});

test('post body over the cap is refused with 413', async () => {
  await withServer({}, {}, async (s, E) => {
    const headers = { origin: `http://127.0.0.1:${s.port}` };
    const big = await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'redo', note: 'x'.repeat(5000) }, headers });
    assert.equal(big.status, 413);
    assert.equal(existsSync(E.P.commands), false);
    const bigQueue = await call(s.port, 'POST', '/api/queue', { body: { number: 1, action: 'add', pad: 'x'.repeat(5000) }, headers });
    assert.equal(bigQueue.status, 413);
    assert.equal((await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'redo', note: 'ok' }, headers })).status, 201);
  });
});

test('a non-local host requires the token and sets/accepts the port-scoped cookie', async t => {
  const E = mkEnv(), page = `${mkdtempSync(`${tmpdir()}/forja-tok-`)}/index.html`;
  writeFileSync(page, '<h1>hi</h1>');
  let s;
  try { s = await serve(E.cfg, { port: 0, host: '127.0.0.2', page }); } catch (e) { if (e.code === 'EADDRNOTAVAIL') return t.skip('127.0.0.2 is not available here'); throw e; }
  try {
    const at = (path, o = {}) => call(s.port, o.method ?? 'GET', path, { host: '127.0.0.2', ...o });
    const cookieName = `forja_token_${s.port}`;
    const wantCookie = `${cookieName}=${s.token}; HttpOnly; SameSite=Strict; Path=/`;
    assert.match(s.token, /^[0-9a-f]{48}$/);
    assert.equal(readFileSync(`${E.cfg.paths.state}/.server-token`, 'utf8').trim(), s.token);
    assert.equal((await at('/api/jobs')).status, 401);
    assert.equal((await at('/api/jobs?t=wrong')).status, 401);
    assert.equal((await at('/api/jobs', { headers: { 'x-forja-token': 'wrong' } })).status, 401);
    const flipped = s.token.slice(0, -1) + (s.token.endsWith('0') ? '1' : '0');
    assert.equal((await at(`/api/jobs?t=${flipped}`)).status, 401);
    assert.equal((await at('/api/jobs', { headers: { 'x-forja-token': flipped } })).status, 401);
    assert.equal((await at(`/api/jobs?t=${encodeURIComponent('\u00e9'.repeat(s.token.length))}`)).status, 401);
    assert.equal((await at('/api/events')).status, 401);

    const wrongCookie = await at('/api/jobs', { headers: { cookie: `${cookieName}=${flipped}` } });
    assert.equal(wrongCookie.status, 401);
    assert.equal(wrongCookie.headers['set-cookie'], undefined);
    assert.equal((await at('/api/jobs', { headers: { cookie: `${cookieName}=wrong` } })).status, 401);
    assert.equal((await at('/api/jobs', { headers: { cookie: `forja_token=${s.token}` } })).status, 401);
    assert.equal((await at('/api/jobs', { headers: { cookie: `forja_token_${s.port + 1}=${s.token}` } })).status, 401);
    assert.equal((await at('/api/jobs', { headers: { cookie: `other_${cookieName}=${s.token}` } })).status, 401);

    const first = await at(`/?t=${s.token}`);
    assert.equal(first.status, 200);
    assert.deepEqual(first.headers['set-cookie'], [wantCookie]);

    const qAuth = await at(`/api/jobs?t=${s.token}`);
    assert.equal(qAuth.status, 200);
    assert.deepEqual(qAuth.headers['set-cookie'], [wantCookie]);

    const hAuth = await at('/api/jobs', { headers: { 'x-forja-token': s.token } });
    assert.equal(hAuth.status, 200);
    assert.deepEqual(hAuth.headers['set-cookie'], [wantCookie]);

    const cHome = await at('/', { headers: { cookie: `${cookieName}=${s.token}` } });
    assert.equal(cHome.status, 200);
    assert.equal(cHome.headers['set-cookie'], undefined);
    assert.equal((await at('/api/jobs', { headers: { cookie: `forja_token_${s.port + 1}=other; ${cookieName}=${s.token}; b=2` } })).status, 200);

    const body = { jobId: '5', action: 'approve' };
    assert.equal((await at('/api/commands', { method: 'POST', body })).status, 401);
    assert.equal((await at('/api/commands', { method: 'POST', body, headers: { 'x-forja-token': s.token, origin: 'http://evil.example' } })).status, 403);
    assert.equal((await at('/api/commands', { method: 'POST', body, headers: { 'x-forja-token': s.token, origin: `http://127.0.0.2:${s.port}` } })).status, 201);
    assert.equal((await at('/api/commands', { method: 'POST', body: { jobId: '6', action: 'approve' }, headers: { cookie: `${cookieName}=${s.token}`, origin: `http://127.0.0.2:${s.port}` } })).status, 201);
  } finally { await s.close(); }
});

test('non-local host skips Set-Cookie for tokens outside [A-Za-z0-9_-]+ while keeping header/query auth', async t => {
  const E = mkEnv(), raw = 'bad;token=1';
  put(`${E.cfg.paths.state}/.server-token`, `${raw}\n`);
  let s;
  try { s = await serve(E.cfg, { port: 0, host: '127.0.0.2' }); } catch (e) { if (e.code === 'EADDRNOTAVAIL') return t.skip('127.0.0.2 is not available here'); throw e; }
  try {
    const at = (path, o = {}) => call(s.port, o.method ?? 'GET', path, { host: '127.0.0.2', ...o });
    assert.equal(s.token, raw);
    assert.equal((await at('/api/jobs')).status, 401);
    const q = await at(`/api/jobs?t=${encodeURIComponent(raw)}`);
    assert.equal(q.status, 200);
    assert.equal(q.headers['set-cookie'], undefined);
    const h = await at('/api/jobs', { headers: { 'x-forja-token': raw } });
    assert.equal(h.status, 200);
    assert.equal(h.headers['set-cookie'], undefined);
  } finally { await s.close(); }
});

test('a board lock held too long answers 503 and the server keeps running', async () => {
  await withServer({}, {}, async (s, E) => {
    put(`${E.P.commands}.lock`, '');
    const r = await call(s.port, 'POST', '/api/commands', { body: { jobId: '5', action: 'approve' } });
    assert.equal(r.status, 503);
    assert.match(r.json().error, /busy/i);
    assert.equal((await call(s.port, 'GET', '/api/jobs')).status, 200);
  });
});

test('HTML and JSON responses include clickjacking and nosniff headers', async () => {
  const page = `${mkdtempSync(`${tmpdir()}/forja-hdr-`)}/index.html`;
  writeFileSync(page, '<h1>hi</h1>');
  await withServer({}, { page }, async s => {
    const html = await call(s.port, 'GET', '/');
    assert.equal(html.status, 200);
    assert.equal(html.headers['x-frame-options'], 'DENY');
    assert.equal(html.headers['content-security-policy'], "frame-ancestors 'none'");
    assert.equal(html.headers['x-content-type-options'], 'nosniff');
    const api = await call(s.port, 'GET', '/api/jobs');
    assert.equal(api.status, 200);
    assert.equal(api.headers['x-content-type-options'], 'nosniff');
    const miss = await call(s.port, 'GET', '/api/nope');
    assert.equal(miss.status, 404);
    assert.equal(miss.headers['x-content-type-options'], 'nosniff');
  });
});

test('malformed URL returns 400 and watcher/SSE errors recover without crashing', async () => {
  const watchers = [];
  const watch = (dir, cb) => {
    const w = new EventEmitter();
    w.dir = dir;
    w.closed = 0;
    w.close = () => { w.closed++; };
    w.trigger = f => cb('change', f);
    watchers.push(w);
    return w;
  };
  await withServer({}, { watch, watchRetry: 30 }, async (s, E) => {
    const bad = await call(s.port, 'GET', '//a:b/');
    assert.equal(bad.status, 400);

    await new Promise((ok, no) => {
      const r = http.request({ host: '127.0.0.1', port: s.port, method: 'GET', path: '/api/events' }, res => {
        res.once('data', () => { r.destroy(); ok(); });
      });
      r.on('error', () => {});
      r.end();
      setTimeout(() => no(new Error('sse timeout')), 3000).unref();
    });
    watchers[1].trigger('commands.json');
    await new Promise(r => setTimeout(r, 220));

    assert.equal(watchers.length, 2);
    watchers[0].emit('error', Object.assign(new Error('EMFILE'), { code: 'EMFILE' }));
    watchers[0].emit('error', Object.assign(new Error('EMFILE'), { code: 'EMFILE' }));
    watchers[1].emit('error', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    assert.equal(watchers[0].closed, 1);
    assert.equal(watchers[1].closed, 1);
    assert.equal((await call(s.port, 'GET', '/api/jobs')).status, 200);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(watchers.length, 4);
    const rearmedState = watchers.slice(2).find(w => w.dir === E.cfg.paths.state);
    assert.ok(rearmedState);

    let sseChunk = '';
    await new Promise((ok, no) => {
      const r = http.request({ host: '127.0.0.1', port: s.port, method: 'GET', path: '/api/events' }, res => {
        res.on('data', c => {
          sseChunk += c;
          if (sseChunk.includes('event: commands')) { r.destroy(); ok(); }
        });
        rearmedState.trigger('commands.json');
      });
      r.on('error', () => {});
      r.end();
      setTimeout(() => no(new Error('re-armed sse timeout')), 3000).unref();
    });
    assert.match(sseChunk, /event: commands/);
  });

  let tries = 0;
  await withServer({}, { watch: () => { tries++; throw new Error('EMFILE'); }, watchRetry: 30 }, async s => {
    assert.equal((await call(s.port, 'GET', '/api/jobs')).status, 200);
    assert.ok(tries >= 2);
  });
  const triesAfterClose = tries;
  await new Promise(r => setTimeout(r, 80));
  assert.equal(tries, triesAfterClose);
});

test('mutateQueue performs full read-modify-write inside the queue lock', { timeout: 60e3 }, async () => {
  const list = [{ number: 7, title: 'Add search', body: '', updatedAt: '2026-01-02', labels: [] }];
  let ghHook = null;
  const gh = async args => {
    if (ghHook) { const fn = ghHook; ghHook = null; fn(); }
    if (args[1] === 'list') return JSON.stringify(list);
    throw new Error('unexpected');
  };
  await withServer({}, { gh }, async (s, E) => {
    const og = { origin: `http://127.0.0.1:${s.port}` };
    put(E.P.queue, []);
    ghHook = () => put(E.P.queue, [7]);
    const dup = await call(s.port, 'POST', '/api/queue', { body: { number: 7, action: 'add' }, headers: og });
    assert.equal(dup.status, 409);

    put(E.P.queue, [7, 8]);
    put(`${E.P.queue}.lock`, String(process.pid));
    const worker = new Worker(
      `const fs = require('node:fs'), { workerData: d } = require('node:worker_threads');
       setTimeout(() => { fs.writeFileSync(d.queue, JSON.stringify([9, 7, 8])); fs.rmSync(d.lock, { force: true }); }, 150);`,
      { eval: true, workerData: { queue: E.P.queue, lock: `${E.P.queue}.lock` } }
    );
    const done = new Promise((ok, no) => { worker.once('exit', ok); worker.once('error', no); });
    const res = await call(s.port, 'POST', '/api/queue', { body: { number: 8, action: 'remove' }, headers: og });
    await done;
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(readFileSync(E.P.queue, 'utf8')), [9, 7]);
  });
});

test('api/runner checks liveness asynchronously, caches within TTL, keeps last value on error, falls back to sync alive when uncached, and returns 500 on unexpected failure', async () => {
  let calls = 0, mode = 'ok';
  const alive = () => {
    calls++;
    if (mode === 'throw') throw new Error('boom');
    if (mode === 'reject') return Promise.reject(new Error('timeout'));
    if (mode === 'false') return Promise.resolve(false);
    return new Promise(r => setTimeout(() => r(true), 10));
  };
  const noWatch = () => ({ on() {}, close() {} });
  await withServer({}, { alive, watch: noWatch }, async (s, E) => {
    const t1 = new Date().toISOString();
    put(E.P.runner, { pid: process.pid, at: t1, waiting: [] });
    const [a, b] = await Promise.all([call(s.port, 'GET', '/api/runner'), call(s.port, 'GET', '/api/runner')]);
    assert.equal(a.json().alive, true);
    assert.equal(b.json().alive, true);
    assert.equal(calls, 1);

    const c = await call(s.port, 'GET', '/api/runner');
    assert.equal(c.json().alive, true);
    assert.equal(calls, 1);

    mode = 'false';
    put(E.P.runner, { pid: process.pid, at: new Date(Date.now() + 1000).toISOString(), waiting: [] });
    assert.equal((await call(s.port, 'GET', '/api/runner')).json().alive, false);
    assert.equal(calls, 2);

    mode = 'reject';
    put(E.P.runner, { pid: process.pid, at: new Date(Date.now() + 2000).toISOString(), waiting: [] });
    const kept = await call(s.port, 'GET', '/api/runner');
    assert.equal(kept.status, 200);
    assert.equal(kept.json().alive, false);
    assert.equal(calls, 3);

    put(E.P.runner, { pid: process.pid + 1, at: '2000-01-01T00:00:00Z', waiting: [] });
    const uncachedDead = await call(s.port, 'GET', '/api/runner');
    assert.equal(uncachedDead.status, 200);
    assert.equal(uncachedDead.json().alive, false);
    assert.equal(calls, 4);

    put(E.P.runner, { pid: process.pid, at: new Date(Date.now() + 3000).toISOString(), waiting: [] });
    const uncachedLive = await call(s.port, 'GET', '/api/runner');
    assert.equal(uncachedLive.status, 200);
    assert.equal(uncachedLive.json().alive, true);
    assert.equal(calls, 5);

    mode = 'throw';
    put(E.P.runner, { pid: process.pid + 2, at: new Date(Date.now() + 4000).toISOString(), waiting: [] });
    const err = await call(s.port, 'GET', '/api/runner');
    assert.equal(err.status, 500);
    assert.equal(err.headers['x-content-type-options'], 'nosniff');
    assert.equal(typeof err.json().error, 'string');
    assert.equal(calls, 6);
  });
});

test('commands.json and /api/commands prune old and excess finished commands while keeping active ones', async () => {
  await withServer({}, {}, async (s, E) => {
    const old = new Date(Date.now() - 8 * 86400e3).toISOString(), fresh = new Date().toISOString();
    const seed = [
      { id: 'p0', jobId: '1', action: 'approve', status: 'pending', at: old },
      { id: 'r0', jobId: '2', action: 'deploy', status: 'running', at: old },
      { id: 'stale', jobId: '3', action: 'approve', status: 'done', at: old, doneAt: old },
      ...Array.from({ length: 205 }, (_, i) => ({ id: `d${i}`, jobId: '4', action: 'approve', status: 'done', at: fresh, doneAt: fresh })),
    ];
    put(E.P.commands, seed);
    const got = (await call(s.port, 'GET', '/api/commands')).json();
    assert.equal(got.length, 202);
    assert.deepEqual(got.slice(0, 3).map(c => c.id), ['p0', 'r0', 'd5']);
    const post = await call(s.port, 'POST', '/api/commands', { body: { jobId: '9', action: 'approve' }, headers: { origin: `http://127.0.0.1:${s.port}` } });
    assert.equal(post.status, 201);
    const disk = JSON.parse(readFileSync(E.P.commands, 'utf8'));
    assert.equal(disk.length, 203);
    assert.equal(disk.some(c => c.id === 'stale' || c.id === 'd0'), false);
    assert.ok(disk.some(c => c.id === 'p0') && disk.some(c => c.id === 'r0'));
  });
});

test('the server entry refuses a folder that is not the top of a git repository', () => {
  const { project } = mkEnv(), sub = `${project}/packages/app`;
  mkdirSync(sub, { recursive: true });
  const r = spawnSync(process.execPath, [`${REPO}/engine/server.mjs`, '--project', sub], { encoding: 'utf8', windowsHide: true, timeout: 20e3 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not inside a git repository/);
  assert.equal(existsSync(`${sub}-forja-wt`), false);
});
