import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, openSync, realpathSync, symlinkSync } from 'node:fs';
import { uptime } from 'node:os';
import { basename, win32 } from 'node:path';

export const IS_WIN = process.platform === 'win32';

// Windows starts a bare program name from the working directory before PATH, and Forja's processes run with the project
// folder (a checked-out branch) as their working directory. So a bare name is resolved once to an absolute path, from PATH
// entries that are absolute and outside the working directory (tasklist, taskkill and powershell from System32 first).
// Both sides are compared as real paths (a short 8.3 name or a link into the folder is still inside it) when they exist.
const real = p => { try { return realpathSync.native(p); } catch { return p; } };
export function safePathDirs({ env = process.env, cwd = process.cwd() } = {}) {
  const here = win32.resolve(real(win32.resolve(cwd))).toLowerCase(), atRoot = win32.parse(here).root === here;
  return (env.PATH ?? env.Path ?? '').split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(d => {
    if (!d || !win32.isAbsolute(d)) return false;
    const dir = win32.resolve(real(win32.resolve(d))).toLowerCase(), rel = win32.relative(here, dir);
    const inside = rel !== '' && !win32.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\');
    return dir !== here && (atRoot || !inside);
  });
}

const SYSTEM_DIRS = { tasklist: ['System32'], taskkill: ['System32'], powershell: ['System32', 'WindowsPowerShell', 'v1.0'] };
export function findExe(name, o = {}) {
  if (/[\\/]/.test(name)) return name;
  const env = o.env ?? process.env, exists = o.exists ?? existsSync, sys = SYSTEM_DIRS[name.toLowerCase()];
  const dirs = [...(sys ? [win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', ...sys)] : []), ...safePathDirs(o)];
  for (const d of dirs) {
    const f = win32.join(d, /\.\w+$/.test(name) ? name : `${name}.exe`);
    if (exists(f)) return f;
  }
  throw Object.assign(new Error(`${name} not found on PATH`), { code: 'ENOENT' });
}

const exes = new Map();
export function exe(name) {
  if (!IS_WIN) return name;
  if (!exes.has(name)) exes.set(name, findExe(name));
  return exes.get(name);
}

const BOOT = Date.now() - uptime() * 1e3, PROBE_TIMEOUT = 5e3;
const run = (cmd, a) => execFileSync(exe(cmd), a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
export const runAsync = (cmd, a, timeout = PROBE_TIMEOUT) => new Promise((ok, no) => execFile(exe(cmd), a, { encoding: 'utf8', windowsHide: true, timeout, killSignal: 'SIGKILL' }, (e, out) => (e ? no(e) : ok(out))));
// "node" also means whatever this node binary is called: a versioned or symlinked install shows up under that name.
const namesOf = image => {
  const n = image?.replace(/\.exe$/i, '').toLowerCase();
  return !n ? [] : n === 'node' ? [...new Set([n, basename(process.execPath).replace(/\.exe$/i, '').toLowerCase()])] : [n];
};
const commIs = (comm, names) => !names.length || names.some(n => basename(comm.trim()).toLowerCase().slice(0, 15) === n.slice(0, 15));
const taskIs = (out, names) => !names.length ? out.startsWith('"') : names.some(n => out.startsWith(`"${n}.exe"`));

function probe(pid, startedAt, image) {
  pid = Number(pid);
  if (!(pid > 0) || new Date(startedAt).getTime() < BOOT) return null;
  const names = namesOf(image);
  if (IS_WIN) return { cmd: 'tasklist', args: ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], parse: out => taskIs(out.toLowerCase(), names) };
  try { process.kill(pid, 0); } catch { return null; }
  return { cmd: 'ps', args: ['-p', String(pid), '-o', 'comm='], parse: out => commIs(out, names) };
}

// A pid recorded before the last boot belongs to nobody. Fast Startup keeps uptime running across a shutdown,
// so when an image is given the pid must also still be that program; anything else reusing it counts as dead.
export function alive(pid, startedAt, image) {
  const p = probe(pid, startedAt, image);
  if (!p) return false;
  try { return p.parse(run(p.cmd, p.args)); } catch { return false; }
}

export async function aliveAsync(pid, startedAt, image, o = {}) {
  const p = probe(pid, startedAt, image);
  if (!p) return false;
  try { return p.parse(await (o.run ?? runAsync)(p.cmd, p.args, o.timeout)); }
  catch (e) { if (!IS_WIN && e?.code === 1 && !e.killed) return false; throw e; }
}

// True only when the process is known not to exist; a failure to find out counts as "may be alive", because the answer
// decides whether someone else's lock is taken over.
export function gone(pid, startedAt, image) {
  pid = Number(pid);
  if (!(pid > 0)) return false;
  if (new Date(startedAt).getTime() < BOOT) return true;
  const names = namesOf(image);
  try {
    if (IS_WIN) {
      const out = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).toLowerCase();
      return out.startsWith('"') ? !!names.length && !taskIs(out, names) : true;
    }
    try { process.kill(pid, 0); } catch (e) { return e.code === 'ESRCH'; }
    return !!names.length && !commIs(run('ps', ['-p', String(pid), '-o', 'comm=']), names);
  } catch { return false; }
}

export function killTree(pid) {
  pid = Number(pid);
  if (!(pid > 1)) return;
  try {
    if (IS_WIN) spawnSync(exe('taskkill'), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
  } catch {}
}

// Kills one process and leaves its children running; taskkill /T and a group kill would take them along.
export function killOne(pid) {
  pid = Number(pid);
  if (!(pid > 1)) return;
  try {
    if (IS_WIN) spawnSync(exe('taskkill'), ['/pid', String(pid), '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch {}
}

export function spawnDetached(cmd, args, { cwd, env, logFile } = {}) {
  const fd = logFile ? openSync(logFile, 'a') : 'ignore';
  try {
    const c = spawn(cmd, args, { cwd, env, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
    c.on('error', () => {});
    c.unref();
    return c;
  } finally { if (logFile) closeSync(fd); }
}

export const linkDir = (target, path) => symlinkSync(target, path, IS_WIN ? 'junction' : 'dir');

let toast;
export function notify(text, { desktop, logFile } = {}) {
  if (logFile) appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`);
  if (!desktop) return;
  let c;
  if (IS_WIN) {
    try { toast ??= spawnSync(exe('powershell'), ['-NoProfile', '-Command', 'if (Get-Module -ListAvailable BurntToast) { exit 0 } else { exit 1 }'], { stdio: 'ignore', windowsHide: true }).status === 0; } catch { toast = false; }
    if (!toast) return;
    c = spawn(exe('powershell'), ['-NoProfile', '-Command', 'Import-Module BurntToast; New-BurntToastNotification -Text "Forja", $env:FORJA_MSG'], { env: { ...process.env, FORJA_MSG: text }, stdio: 'ignore', windowsHide: true });
  } else if (process.platform === 'darwin') {
    c = spawn('osascript', ['-e', 'display notification (system attribute "FORJA_MSG") with title "Forja"'], { env: { ...process.env, FORJA_MSG: text }, stdio: 'ignore' });
  } else {
    c = spawn('notify-send', ['Forja', '--', text], { stdio: 'ignore' });
  }
  c.on('error', () => {});
  c.unref();
}
