import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { IS_WIN, alive, aliveAsync, exe, findExe, runAsync, killOne, killTree, spawnDetached, linkDir, notify, safePathDirs } from '../engine/platform.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'forja-plat-'));

test('alive is true for current process', () => {
  assert.equal(alive(process.pid, new Date().toISOString()), true);
});

test('alive is false for pid started before boot', () => {
  assert.equal(alive(process.pid, '2000-01-01T00:00:00Z'), false);
});

test('alive is false for dead pid', async () => {
  const startedAt = new Date().toISOString();
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise(r => child.on('close', r));
  assert.equal(alive(child.pid, startedAt), false);
});

test('alive checks the image name when given', () => {
  const startedAt = new Date().toISOString();
  assert.equal(alive(process.pid, startedAt, IS_WIN ? 'node.exe' : 'node'), true);
  assert.equal(alive(process.pid, startedAt, 'definitely-not-this.exe'), false);
});

test('alive matches image without .exe', () => {
  const startedAt = new Date().toISOString(), name = basename(process.execPath).replace(/\.exe$/i, '');
  assert.equal(alive(process.pid, startedAt, name), true);
  assert.equal(alive(process.pid, startedAt, name.toUpperCase()), true);
  assert.equal(alive(process.pid, startedAt, `${name}.exe`), true);
  assert.equal(alive(process.pid, startedAt, 'definitely-not-this'), false);
});

test('killTree stops a detached child', async () => {
  const startedAt = new Date().toISOString();
  const child = spawnDetached(process.execPath, ['-e', 'setInterval(()=>{},1e3)']);
  assert.equal(alive(child.pid, startedAt), true);
  killTree(child.pid);
  const end = Date.now() + 5000;
  while (alive(child.pid, startedAt) && Date.now() < end) await new Promise(r => setTimeout(r, 100));
  assert.equal(alive(child.pid, startedAt), false);
});

test('killTree never throws on a dead pid', () => {
  killTree(2 ** 22 - 1);
});

test('killTree ignores invalid pids', () => {
  for (const pid of [0, null, undefined, NaN, 1, -1, 'x']) killTree(pid);
  assert.equal(alive(process.pid, new Date().toISOString()), true);
});

test('spawnDetached appends output to logFile', async () => {
  const dir = tmp(), logFile = join(dir, 'out.log');
  spawnDetached(process.execPath, ['-e', 'console.log("hello");console.error("oops")'], { logFile });
  let log = '';
  for (let i = 0; i < 100 && !(/hello/.test(log) && /oops/.test(log)); i++) { await new Promise(r => setTimeout(r, 50)); log = readFileSync(logFile, 'utf8'); }
  assert.match(log, /hello/);
  assert.match(log, /oops/);
  rmSync(dir, { recursive: true, force: true });
});

test('linkDir creates a usable link', () => {
  const dir = tmp(), target = join(dir, 'target'), link = join(dir, 'link');
  mkdirSync(target);
  writeFileSync(join(target, 'f.txt'), 'content');
  linkDir(target, link);
  assert.equal(readFileSync(join(link, 'f.txt'), 'utf8'), 'content');
  rmSync(dir, { recursive: true, force: true });
});

test('notify writes log line when desktop is false', () => {
  const dir = tmp(), logFile = join(dir, 'notify.log');
  notify('build done', { desktop: false, logFile });
  assert.ok(existsSync(logFile));
  assert.match(readFileSync(logFile, 'utf8'), /^\S+ build done\n$/);
  rmSync(dir, { recursive: true, force: true });
});

test('killOne stops the process and leaves its child alive', async () => {
  const dir = tmp(), file = join(dir, 'child.pid');
  const script = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { detached: true, stdio: 'ignore', windowsHide: true }); require('node:fs').writeFileSync(${JSON.stringify(file)}, String(c.pid)); c.unref(); setInterval(() => {}, 1e3);`;
  const parent = spawnDetached(process.execPath, ['-e', script]);
  let childPid;
  try {
    for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise(r => setTimeout(r, 50));
    childPid = Number(readFileSync(file, 'utf8'));
    killOne(parent.pid);
    const at = new Date(Date.now() - 5000).toISOString();
    for (let i = 0; i < 100 && alive(parent.pid, at, 'node'); i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(alive(parent.pid, at, 'node'), false);
    assert.equal(alive(childPid, at, 'node'), true);
  } finally { killTree(childPid); killTree(parent.pid); rmSync(dir, { recursive: true, force: true }); }
});

test('killOne ignores invalid pids', () => {
  for (const pid of [0, null, undefined, NaN, 1, -1, 'x']) killOne(pid);
});

test('aliveAsync checks current, pre-boot, dead, and image-named processes', async () => {
  const now = new Date().toISOString();
  assert.equal(await aliveAsync(process.pid, now), true);
  assert.equal(await aliveAsync(process.pid, '2000-01-01T00:00:00Z'), false);
  assert.equal(await aliveAsync(process.pid, now, 'node'), true);
  assert.equal(await aliveAsync(process.pid, now, 'definitely-not-this'), false);
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise(r => child.on('close', r));
  assert.equal(await aliveAsync(child.pid, now), false);
});

test('runAsync times out and kills a hung child', async () => {
  const t0 = Date.now();
  await assert.rejects(() => runAsync(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], 200), e => e?.killed === true);
  assert.ok(Date.now() - t0 < 4000);
});

test('aliveAsync rejects on probe timeout or error instead of returning false', async () => {
  const now = new Date().toISOString();
  await assert.rejects(
    () => aliveAsync(process.pid, now, 'node', { run: () => Promise.reject(Object.assign(new Error('timeout'), { killed: true })) }),
    /timeout/
  );
});

const WIN = { SystemRoot: 'C:\\Windows', PATH: 'C:\\proj;.;bin;C:\\proj\\node_modules\\.bin;C:\\tools;C:\\Windows\\System32' };
const has = (...files) => f => files.includes(f.toLowerCase());

test('findExe skips the working directory, its subfolders and relative PATH entries', () => {
  const o = { env: WIN, cwd: 'C:\\proj', exists: has('c:\\proj\\gh.exe', 'c:\\proj\\node_modules\\.bin\\gh.exe', 'bin\\gh.exe', 'c:\\tools\\gh.exe') };
  assert.equal(findExe('gh', o), 'C:\\tools\\gh.exe');
  assert.throws(() => findExe('gh', { ...o, exists: has('c:\\proj\\gh.exe', 'bin\\gh.exe') }), e => e.code === 'ENOENT');
});

test('safePathDirs treats a PATH entry reaching into the working directory through a link as inside it', { skip: !IS_WIN }, () => {
  const base = tmp(), proj = join(base, 'proj'), tools = join(base, 'tools'), link = join(base, 'link');
  mkdirSync(join(proj, 'bin'), { recursive: true });
  mkdirSync(tools);
  symlinkSync(join(proj, 'bin'), link, 'junction');
  try {
    assert.deepEqual(safePathDirs({ env: { PATH: [link, tools].join(';') }, cwd: proj }), [tools]);
  } finally { try { unlinkSync(link); } catch {} rmSync(base, { recursive: true, force: true }); }
});

test('findExe takes tasklist, taskkill and powershell from the system folders first', () => {
  const o = { env: { ...WIN, PATH: 'C:\\proj;C:\\evil' }, cwd: 'C:\\proj', exists: has('c:\\proj\\tasklist.exe', 'c:\\evil\\tasklist.exe', 'c:\\windows\\system32\\tasklist.exe', 'c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe') };
  assert.equal(findExe('tasklist', o), 'C:\\Windows\\System32\\tasklist.exe');
  assert.equal(findExe('powershell', o), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('findExe leaves a name with a path alone, and keeps a given extension', () => {
  assert.equal(findExe('C:\\x\\gh.exe', { env: WIN, cwd: 'C:\\proj', exists: () => false }), 'C:\\x\\gh.exe');
  assert.equal(findExe('tool.cmd', { env: WIN, cwd: 'C:\\proj', exists: has('c:\\tools\\tool.cmd') }), 'C:\\tools\\tool.cmd');
});

test('on Windows exe never resolves a binary sitting in the working directory', { skip: !IS_WIN }, () => {
  const dir = tmp();
  try {
    for (const n of ['git.exe', 'gh.exe']) writeFileSync(join(dir, n), '');
    const url = new URL('../engine/platform.mjs', import.meta.url).href;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `import { exe } from ${JSON.stringify(url)}; for (const n of ['git', 'gh']) { try { console.log(exe(n)); } catch { console.log('none'); } }`], { cwd: dir, encoding: 'utf8', windowsHide: true });
    for (const line of out.trim().split(/\r?\n/)) assert.ok(line === 'none' || !line.toLowerCase().startsWith(dir.toLowerCase()), line);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('exe leaves a bare name alone off Windows', { skip: IS_WIN }, () => {
  assert.equal(exe('git'), 'git');
});


test('every process the engine starts is hidden on Windows, or a console window opens for it', () => {
  const dir = new URL('../engine/', import.meta.url), files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) { if (e.name !== 'dashboard' && e.name !== 'vendors-bin') walk(new URL(`${e.name}/`, d)); } else if (e.name.endsWith('.mjs')) files.push(new URL(e.name, d)); } };
  walk(dir);
  const calls = [];
  for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (/\b(spawn|spawnSync|execFile|execFileSync)\(/.test(l) && !/^\s*(\/\/|import )/.test(l)) calls.push([`${f.pathname.split('/').pop()}:${i + 1}`, l]); });
  assert.ok(calls.length >= 10, 'the scan finds the spawn calls');
  const bare = calls.filter(([, l]) => !l.includes('windowsHide: true') && !/'osascript'|'notify-send'/.test(l));
  assert.deepEqual(bare.map(([at]) => at), []);
  assert.ok(calls.some(([, l]) => l.includes('detached') && l.includes('windowsHide: true')), 'a detached spawn is hidden');
});
