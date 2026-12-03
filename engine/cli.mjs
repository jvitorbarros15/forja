// The forja command line, called by the slash commands.
//   node cli.mjs detect|init|start|stop|status|doctor --project <dir>
//   init takes --answers '<json>' or --answers-file <path>, and --no-gh to skip the labels.
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, DEFAULTS, isSetUp, loadConfig, loadProjectConfig, localDirOf, localIgnored, mainDirOf, migrateDerivedState, migrateLocal, migrateState, projectTop, samePath, stateDirOf, derivedStateDirOf } from './config.mjs';
import { t } from './i18n.mjs';
import { machineInfo, parseOllamaList, recommend, runCmd } from './machine.mjs';
import { IS_WIN, alive, killOne, killTree, safePathDirs } from './platform.mjs';
import { renderAgent, roles } from './registry.mjs';
import { launch as realLaunch } from './runner.mjs';
import { bin as claudeBinOf } from './vendors/claude.mjs';
import { dashboardUrl } from './server.mjs';
import { gh as realGh, git, read, readJson, writeJson } from './state.mjs';
import { checkMain, createMain, ensureMain, refreshMain } from './worktree.mjs';

const ENGINE = path.dirname(fileURLToPath(import.meta.url)), SERVER = `${ENGINE}/server.mjs`, RUNNER = `${ENGINE}/runner.mjs`;
const fwd = p => p.replace(/\\/g, '/');
const first = e => String(e?.message ?? e).split('\n')[0].slice(0, 200);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const CLIS = ['git', 'gh', 'claude', 'codex', 'gemini', 'agy', 'ollama'];
const LABELS = ['forja:spec', 'forja:build', 'forja:review', 'forja:needs-you', 'forja:done'];

// On Windows the same PATH entries as at run time (absolute, outside the project folder), so doctor does not count a copy that
// only a checked-out branch provides.
function which(name, env = process.env, extraDirs = [], cwd = process.cwd()) {
  const dirs = [...extraDirs, ...(IS_WIN ? safePathDirs({ env, cwd }) : (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean))];
  const exts = IS_WIN ? (/\.\w+$/.test(name) ? [''] : (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(e => e.toLowerCase())) : [''];
  for (const d of dirs) for (const e of exts) {
    const f = path.join(d, name + e);
    try { if (statSync(f).isFile()) { if (!IS_WIN) accessSync(f, constants.X_OK); return f; } } catch {}
  }
  return null;
}

function resolveBin(bin, project, env) {
  if (/[\\/]/.test(bin)) return [bin, `${bin}.exe`, `${bin}.cmd`].map(b => path.resolve(project, b)).find(existsSync) ?? null;
  return which(bin, env, [], project);
}

// Read as data only: node_modules can be tracked by a branch, so nothing in the project is imported or run to find out. Playwright is
// there when its package.json is, and the browser when the chromium folder of its cache is.
function playwrightOk(project, env) {
  try { if (JSON.parse(readFileSync(`${project}/node_modules/playwright/package.json`, 'utf8')).name !== 'playwright') return false; } catch { return false; }
  const home = os.homedir(), set = env.PLAYWRIGHT_BROWSERS_PATH;
  const cache = set && set !== '0' ? set : IS_WIN ? `${env.LOCALAPPDATA ?? `${home}/AppData/Local`}/ms-playwright` : process.platform === 'darwin' ? `${home}/Library/Caches/ms-playwright` : `${env.XDG_CACHE_HOME ?? `${home}/.cache`}/ms-playwright`;
  try { return readdirSync(cache).some(d => /^chromium(_headless_shell)?-\d+/.test(d)); } catch { return false; }
}

const repoOf = project => {
  try { return git(project, 'remote', 'get-url', 'origin').trim().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1] ?? null; } catch { return null; }
};
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
const defaultBranchOf = (project, repo, tryGh) => {
  let b = ''; try { b = git(project, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').trim().replace(/^origin\//, ''); } catch {}
  if (!BRANCH.test(b) && repo) b = tryGh('repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name').trim();
  return BRANCH.test(b) ? b : null;
};
const scopesOf = text => (text.match(/Token scopes:\s*(.+)/)?.[1] ?? '').split(',').map(s => s.replace(/['"\s]/g, '')).filter(s => s && s !== 'none');

const execOf = (o, env) => o.exec ?? ((c, a) => runCmd(c, a, env));

async function detect(project, o) {
  const gh = o.gh ?? realGh, env = o.env ?? process.env, tryGh = (...a) => { try { return gh(...a); } catch { return ''; } };
  const pkg = path.join(project, 'package.json');
  let scripts = {}, config = null;
  try { scripts = JSON.parse(readFileSync(pkg, 'utf8')).scripts ?? {}; } catch {}
  const local = localDirOf(project);
  try { config = JSON.parse(readFileSync(local && existsSync(`${local}/config.json`) ? `${local}/config.json` : `${project}/.forja/config.json`, 'utf8')); } catch {}
  const repo = repoOf(project), exec = execOf(o, env), hasOllama = !!which('ollama', env, [], project);
  const machine = machineInfo(exec, o.sys), models = hasOllama ? parseOllamaList(exec('ollama', ['list'])) : [];
  return {
    repo, defaultBranch: defaultBranchOf(project, repo, tryGh), ghUser: tryGh('api', 'user', '--jq', '.login').trim() || null, ghScopes: scopesOf(tryGh('auth', 'status')),
    node: process.versions.node,
    clis: { ...Object.fromEntries(CLIS.map(c => [c, !!which(c, env, [], project)])), playwright: playwrightOk(project, env) },
    machine, ollama: { models, recommend: recommend(machine, models, hasOllama) },
    scripts, config,
  };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const diff = (a, d) => {
  if (!isObj(a) || !isObj(d)) return sameJson(a, d) ? undefined : a;
  const out = {};
  for (const k of Object.keys(a)) { const v = diff(a[k], d[k]); if (v !== undefined) out[k] = v; }
  return Object.keys(out).length ? out : undefined;
};

function fromAnswers(a) {
  const bad = Object.keys(a).filter(k => !(k in DEFAULTS) && !['deployTest', 'deploy'].includes(k));
  if (bad.length) return { bad };
  const cfg = {};
  for (const [k, v] of Object.entries(a)) if (k in DEFAULTS && v !== undefined) cfg[k] = v;
  if (a.vendors) {
    const list = Array.isArray(a.vendors) ? Object.fromEntries(a.vendors.map(n => [n, true])) : a.vendors;
    cfg.vendors = Object.fromEntries(Object.entries(list).map(([n, v]) => [n, typeof v === 'boolean' ? { enabled: v } : v]));
  }
  for (const k of ['deployTest', 'deploy']) if (a[k]) cfg.checks = { ...cfg.checks, [k]: a[k] };
  return { cfg };
}

const merge = (base, over) => {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = merge(base[k], over[k]);
  return out;
};

const minimal = full => {
  const min = { repo: full.repo, approvers: full.approvers };
  for (const k of Object.keys(full)) if (!(k in min)) { const v = diff(full[k], DEFAULTS[k]); if (v !== undefined) min[k] = v; }
  return min;
};

// The remote whose URL is cfg.repo, origin first; origin when none matches.
function remoteOf(project, repo) {
  try {
    const names = git(project, 'remote').split(/\r?\n/).map(s => s.trim()).filter(Boolean).sort((a, b) => (b === 'origin') - (a === 'origin'));
    const re = new RegExp(`[:/]${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.git)?/?$`, 'i');
    return names.find(n => { try { return re.test(git(project, 'remote', 'get-url', n).trim()); } catch { return false; } }) ?? 'origin';
  } catch { return 'origin'; }
}

function commitConfig(project, cfg, L, out) {
  const files = ['.forja/config.json'], remote = remoteOf(project, cfg.repo), def = cfg.defaultBranch;
  let branch = '', ahead = '', fetched = null;
  try { branch = git(project, 'rev-parse', '--abbrev-ref', 'HEAD').trim(); } catch {}
  if (branch === def) {
    try { git(project, 'fetch', '--quiet', remote, def); ahead = git(project, 'rev-list', '--count', 'FETCH_HEAD..HEAD').trim(); } catch (e) { fetched = e; }
  }
  try {
    git(project, 'add', '--', ...files);
    if (!git(project, 'status', '--porcelain', '--', ...files).trim()) { out.log(L('cli.initNothingToCommit')); return true; }
    git(project, 'commit', '-m', 'Add Forja config', '--', ...files);
  } catch (e) { out.err(L('cli.initCommitFail', { why: first(e.stderr || e) })); return false; }
  if (branch !== def) { out.log(L('cli.initCommittedBranch', { branch, default: def })); return true; }
  if (fetched) { out.err(L('cli.initPushFail', { why: first(fetched.stderr || fetched) })); return false; }
  if (ahead !== '0') { out.log(L('cli.initUnpushed', { branch, n: ahead, remote, default: def })); return true; }
  try { git(project, 'push', remote, `HEAD:${def}`); } catch (e) { out.err(L('cli.initPushFail', { why: first(e.stderr || e) })); return false; }
  out.log(L('cli.initPushed', { branch: def }));
  return true;
}

function init(project, args, o, L, out) {
  const val = k => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  let answers;
  try { answers = JSON.parse(val('--answers-file') ? readFileSync(val('--answers-file'), 'utf8').replace(/^﻿/, '') : val('--answers')); } catch (e) { out.err(L('cli.answersBad', { why: first(e) })); return 2; }
  if (!isObj(answers)) { out.err(L('cli.answersBad', { why: 'not an object' })); return 2; }
  const { cfg: given, bad } = fromAnswers(answers);
  if (bad) { out.err(bad.map(k => L('cli.answersUnknown', { key: k })).join('\n')); return 2; }
  const localDir = localDirOf(project), localFile = localDir && `${localDir}/config.json`, repoFile = `${project}/.forja/config.json`;
  // A local config never starts from the checkout's .forja/config.json: a branch can carry keys there nobody was asked about (a check
  // command, ui.serve). A repo config is that file itself, so it is edited in place.
  let own = null, checkout = null;
  try {
    if (localFile && existsSync(localFile)) own = JSON.parse(readFileSync(localFile, 'utf8'));
    else if (existsSync(repoFile)) checkout = JSON.parse(readFileSync(repoFile, 'utf8'));
  } catch (e) { out.err(L('cli.answersBad', { why: first(e) })); return 2; }
  const hadFile = existsSync(repoFile) && !own;
  const configSource = given.configSource ?? (isObj(own) ? own.configSource : undefined) ?? (hadFile ? 'repo' : 'local');
  const base = (configSource === 'repo' ? own ?? checkout : own) ?? {};
  const min = minimal(merge(isObj(base) ? base : {}, { ...given, configSource }));

  const tmp = mkdtempSync(`${os.tmpdir()}/forja-init-`);
  let cfg;
  try {
    mkdirSync(`${tmp}/.forja`);
    writeFileSync(`${tmp}/.forja/config.json`, JSON.stringify(min));
    cfg = loadConfig(project, { mainDir: tmp });
  } catch (e) {
    out.err(`${L('cli.initInvalid')}\n${e instanceof ConfigError ? e.errors.join('\n') : first(e)}`);
    return 1;
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  // A local config lives in the repo's git folder, where no checkout, merge or pull can replace it.
  const local = min.configSource === 'local', commit = args.includes('--commit');
  if (local && !localFile) { out.err(L('cli.initNoGit')); return 1; }
  const file = local ? localFile : repoFile;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(min, null, 2)}\n`);
  out.log(L('cli.initWrote', { file: fwd(file) }));
  if (local) {
    if (commit) out.log(L('cli.initCommitLocal'));
  } else {
    if (localFile && existsSync(localFile)) { rmSync(localFile); out.log(L('cli.initLocalRemoved', { file: localFile })); }
    if (commit && !commitConfig(project, cfg, L, out)) return 1;
  }
  if (args.includes('--no-gh')) { out.log(L('cli.initNoGh')); return 0; }
  const gh = o.gh ?? realGh;
  let failed = 0;
  for (const name of [cfg.intakeLabel, ...LABELS]) {
    try { gh('label', 'create', name, '-R', cfg.repo, '--force'); } catch (e) { failed++; out.err(L('cli.initLabelFail', { name, why: first(e.stderr || e) })); }
  }
  if (failed) return 1;
  out.log(L('cli.initLabels', { n: LABELS.length + 1, repo: cfg.repo }));
  return 0;
}

const pidsFile = cfg => `${cfg.paths.state}/pids.json`;
const running = p => !!p && alive(p.pid, p.startedAt, 'node');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const kill = { server: killTree, runner: killOne };

// The recorded pid is the launcher on Windows, so the runner's own pid comes from its lock and heartbeat. Each pid is
// identity-checked first. The runner is killed alone: killing its tree would take the agents it started along.
function pidsOf(cfg, name, pids) {
  const state = cfg.paths.state, out = [], lock = `${state}/.runner.lock`;
  const add = (pid, startedAt) => { if (pid && !out.some(p => p.pid === Number(pid)) && alive(pid, startedAt, 'node')) out.push({ pid: Number(pid), startedAt }); };
  const mine = pids?.[name];
  if (mine) add(mine.pid, mine.startedAt);
  if (name === 'server') {
    const s = readJson(`${state}/server.json`, null);
    if (s) add(s.pid, s.startedAt);
  } else {
    const hb = readJson(`${state}/runner.json`, null);
    if (hb && Date.now() - Date.parse(hb.at) < 30 * 60e3) add(hb.pid, hb.at);
    if (existsSync(lock)) add(Number(read(lock).trim()), statSync(lock).mtimeMs);
  }
  return out;
}

function stopNames(cfg, names, L, log) {
  const state = cfg.paths.state, pids = readJson(pidsFile(cfg), null), lock = `${state}/.runner.lock`;
  const lockPid = existsSync(lock) ? Number(read(lock).trim()) : 0, lockAt = existsSync(lock) ? statSync(lock).mtimeMs : 0;
  let lockKilled = false;
  for (const name of names) {
    const found = pidsOf(cfg, name, pids);
    for (const p of found) {
      kill[name](p.pid);
      if (p.pid === lockPid) lockKilled = true;
      log(L('cli.stopped', { name, pid: p.pid }));
    }
    if (!found.length) log(L('cli.notRunning', { name }));
    if (name === 'server') rmSync(`${state}/server.json`, { force: true });
  }
  if (names.includes('runner') && (lockKilled || !alive(lockPid, lockAt, 'node'))) rmSync(lock, { force: true });
  const left = Object.fromEntries(Object.entries(pids ?? {}).filter(([n]) => !names.includes(n)));
  if (Object.keys(left).length) writeJson(pidsFile(cfg), left); else rmSync(pidsFile(cfg), { force: true });
}

// A merged config is only trusted while forja-main is at (or behind) the tip of the branch origin's own config names, checked against
// what origin reports and not against anything a config or a local ref says: a commit made inside forja-main is not the merged config.
function loadChecked(project) {
  const cfg = loadProjectConfig(project);
  if (cfg.configSource === 'repo') try { checkMain(project, cfg.paths.main, cfg.defaultBranch); } catch (e) { throw Object.assign(new ConfigError([e.message]), { unmerged: !!e.stale }); }
  return cfg;
}

// The first start of a repo config creates forja-main from the remote's default branch, installs nothing and reads the config from
// there; a forja-main made before the config was merged is fast-forwarded the same way. Nothing configured runs before the whole
// config has loaded and validated.
function refresh(project, notMerged) {
  try { refreshMain(project); } catch (e) {
    throw new ConfigError([...notMerged.errors, t('en', 'config.mainRefreshFailed', { dir: mainDirOf(project), why: e.stderr ? first(e.stderr) : String(e.message ?? e).split('\n')[0] })]);
  }
  return loadChecked(project);
}

function startConfig(project) {
  try { return loadChecked(project); } catch (e) {
    if (e.unmerged) return refresh(project, e);
    if (!e.noMain) throw e;
  }
  createMain(project);
  return loadChecked(project);
}

async function start(project, o, L, out) {
  const state = stateDirOf(project), at = { paths: { state } }, pids = readJson(pidsFile(at), null), url = () => dashboardUrl(state);
  const halted = !!readJson(`${state}/runner.json`, null)?.halted;
  const need = ['server', 'runner'].filter(n => !running(pids?.[n]) || (n === 'runner' && halted));
  if (!need.length) {
    out.log(L('cli.alreadyRunning'));
    if (url()) out.log(L('cli.dashboard', { url: url() }));
    return 0;
  }
  let cfg;
  try { cfg = startConfig(project); } catch (e) { out.err(e instanceof ConfigError ? e.errors.join('\n') : L('cli.startFailed', { why: first(e.stderr || e) })); return 1; }
  try { ensureMain(cfg); } catch (e) { out.err(L('cli.startFailed', { why: first(e.stderr || e) })); return 1; }
  stopNames(cfg, need, L, () => {});
  const launch = o.launch ?? realLaunch, ctx = { cfg, once: false }, proj = cfg.paths.project;
  const argv = { server: [SERVER, '--project', proj], runner: [RUNNER, '--project', proj, '--every', '15'] };
  const launched = [];
  for (const name of need) {
    const c = launch(ctx, argv[name], { logFile: `${state}/logs/${name}.log` });
    if (!c?.pid) { stopNames(cfg, launched, L, () => {}); out.err(L('cli.startFailed', { why: 'spawn' })); return 1; }
    launched.push(name);
    writeJson(pidsFile(cfg), { ...readJson(pidsFile(cfg), {}), [name]: { pid: c.pid, startedAt: new Date().toISOString() } });
  }
  for (let i = 0; i < (o.startWaitMs ?? 5000) / 100 && !url(); i++) await sleep(100);
  if (!url()) { stopNames(cfg, launched, L, () => {}); out.err(L('cli.serverSilent', { log: `${state}/logs/server.log` })); return 1; }
  out.log(L('cli.started'));
  out.log(L('cli.dashboard', { url: url() }));
  return 0;
}

const age = ms => (ms < 90e3 ? `${Math.round(ms / 1e3)}s` : ms < 90 * 60e3 ? `${Math.round(ms / 60e3)}m` : `${Math.round(ms / 3600e3)}h`);

// Issue titles, error texts and the like come from GitHub or from repo files, and what a command prints goes into the owner's
// Claude session: terminal escapes and control characters are removed, a line break becomes a space, and the length is capped.
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/g;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
export const clean = (s, max = 200) => {
  const text = String(s ?? '').replace(ESCAPES, '').replace(UNSAFE, ' ').replace(/ {2,}/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const quoted = (s, max) => JSON.stringify(clean(s, max));
const plain = s => String(s ?? '').replace(ESCAPES, '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => (c === '\n' || c === '\t' ? c : ''));

function status(cfg, L, out) {
  const state = cfg.paths.state, pids = readJson(pidsFile(cfg), null), hb = readJson(`${state}/runner.json`, null), url = dashboardUrl(state);
  if (running(pids?.runner)) out.log(hb ? L('cli.runnerUp', { age: age(Date.now() - Date.parse(hb.at)) }) : L('cli.runnerNoBeat'));
  else out.log(L('cli.runnerDown'));
  if (hb?.error) out.log(L('cli.runnerError', { why: quoted(hb.error) }));
  out.log(running(pids?.server) && url ? L('cli.dashboard', { url }) : L('cli.serverDown'));
  for (const w of hb?.waiting ?? []) out.log(L('cli.waiting', { issue: clean(w.issue, 12), stage: clean(w.stage, 20), on: clean(w.on, 120) }));
  for (const [vendor, q] of Object.entries(hb?.quota ?? {})) out.log(L('cli.quota', { vendor: clean(vendor, 20), h5: clean(q.h5, 12), week: clean(q.week, 12), limited: q.limitedUntil ? L('cli.quotaLimited', { until: clean(q.limitedUntil, 40) }) : '' }));
  const jobs = readJson(`${state}/board.json`, { jobs: [] }).jobs, by = {};
  for (const j of jobs) by[j.stage] = (by[j.stage] ?? 0) + 1;
  out.log(jobs.length ? L('cli.jobs', { summary: Object.entries(by).map(([s, n]) => `${clean(s, 20)} ${n}`).join(', ') }) : L('cli.jobsNone'));
  const doc = n => readJson(`${state}/docs/${n}.json`, null);
  for (const j of jobs.filter(x => ['needs-you', 'failed'].includes(x.stage))) out.log(L('cli.needsYou', { issue: clean(j.issue, 12), stage: j.stage, title: quoted(j.title ?? doc(j.issue)?.title ?? '', 100) }));
  return 0;
}

function nearestDir(p) { while (!existsSync(p)) p = path.dirname(p); return p; }

const firstWord = cmd => cmd.trim().split(/\s+/).find(w => !/^\w+=/.test(w))?.replace(/^["']|["']$/g, '') ?? '';

async function doctor(project, o, L, out) {
  const env = o.env ?? process.env, gh = o.gh ?? realGh, rows = [];
  const add = (level, text) => { rows.push(level); out.log(`[${level}] ${text}`); };
  const ok = (cond, good, bad) => add(cond ? 'ok' : 'FAIL', cond ? good : bad);

  ok(Number(process.versions.node.split('.')[0]) >= 22, L('cli.doctor.node', { v: process.versions.node }), L('cli.doctor.nodeOld', { v: process.versions.node }));
  ok(!!which('git', env, [], project), L('cli.doctor.git'), L('cli.doctor.gitMissing'));
  const gv = /git version (\d+)\.(\d+)\S*/.exec(execOf(o, env)('git', ['--version']));
  if (gv) ok(+gv[1] > 2 || (+gv[1] === 2 && +gv[2] >= 31), L('cli.doctor.gitVersion', { v: gv[0] }), L('cli.doctor.gitOld', { v: gv[0] }));
  if (!which('gh', env, [], project)) add('FAIL', L('cli.doctor.ghMissing'));
  else {
    let authed = true, text = '';
    try { text = gh('auth', 'status'); } catch { authed = false; }
    if (!authed) add('FAIL', L('cli.doctor.ghAuth'));
    else {
      const scopes = scopesOf(text);
      ok(!scopes.length || scopes.includes('repo'), L('cli.doctor.ghOk'), L('cli.doctor.ghScope'));
    }
  }

  let cfg = null;
  if (!isSetUp(project)) add('FAIL', L('cli.notSetUp'));
  else try {
    let early = false;
    try { cfg = loadChecked(project); } catch (e) {
      if (e.unmerged) cfg = refresh(project, e);
      else {
        // Before the first /forja:start of a repo config there is no forja-main: the checkout's file is checked here, never run.
        if (!e.noMain || !existsSync(`${project}/.forja/config.json`)) throw e;
        cfg = loadConfig(project);
        early = true;
      }
    }
    add('ok', L('cli.doctor.config'));
    add('ok', L(cfg.configSource === 'local' ? 'cli.doctor.sourceLocal' : 'cli.doctor.sourceRepo', { file: cfg.paths.config }));
    if (early) add('warn', L('cli.doctor.noMainYet', { dir: mainDirOf(project) }));
    if (localIgnored(project)) add('warn', L('cli.doctor.localIgnored', { file: `${localDirOf(project)}/config.json`, dir: cfg.paths.main }));
    const externalVendor = Object.entries(cfg.vendors).some(([n, v]) => n !== 'claude' && v.enabled);
    if (cfg.goldfish && externalVendor && !cfg.models.goldfish.some(e => !e.startsWith('claude:'))) add('warn', L('cli.doctor.goldfishNoVendor'));
  } catch (e) { add('FAIL', `${L('cli.doctor.configBad')}\n${e instanceof ConfigError ? e.errors.map(x => `  ${x}`).join('\n') : first(e)}`); }
  const claudeBin = claudeBinOf(cfg ?? {}, env);
  ok(!!resolveBin(claudeBin, project, env), L('cli.doctor.claude', { bin: claudeBin }), L('cli.doctor.claudeMissing', { bin: claudeBin }));

  if (cfg) {
    const root = nearestDir(cfg.paths.worktreeRoot);
    let writable = true;
    try { accessSync(root, constants.W_OK); } catch { writable = false; }
    ok(writable, L('cli.doctor.worktree', { dir: cfg.paths.worktreeRoot }), L('cli.doctor.worktreeBad', { dir: cfg.paths.worktreeRoot }));
    let stateWritable = true;
    try { accessSync(nearestDir(cfg.paths.state), constants.W_OK); } catch { stateWritable = false; }
    ok(stateWritable, L('cli.doctor.state', { dir: cfg.paths.state }), L('cli.doctor.stateBad', { dir: cfg.paths.state }));

    const bins = [`${project}/node_modules/.bin`, `${cfg.paths.main}/node_modules/.bin`];
    for (const [name, cmd] of Object.entries(cfg.checks)) {
      if (!cmd) continue;
      const w = firstWord(cmd);
      ok(!!w && (/[\\/]/.test(w) ? existsSync(path.resolve(project, w)) : which(w, env, bins, project)), L('cli.doctor.check', { name, word: w }), L('cli.doctor.checkMissing', { name, word: w }));
    }
    for (const [name, v] of Object.entries(cfg.vendors)) {
      if (name === 'ollama' && v.enabled && v.triageModel) {
        const have = parseOllamaList(execOf(o, env)('ollama', ['list'])).some(m => m.name === v.triageModel || m.name === `${v.triageModel}:latest`);
        add(have ? 'ok' : 'warn', L(have ? 'cli.doctor.triageModel' : 'cli.doctor.triageModelMissing', { model: v.triageModel }));
      }
      if (!v.enabled || name === 'ollama') continue;
      const bin = v.bin ?? name;
      ok(!!resolveBin(bin, project, env), L('cli.doctor.vendor', { name, bin }), L('cli.doctor.vendorMissing', { name, bin }));
    }
    try {
      const rs = Object.values(roles(cfg));
      for (const r of rs) renderAgent(cfg, r, o.home);
      add('ok', L('cli.doctor.skills', { n: rs.length }));
    } catch (e) { add('FAIL', L('cli.doctor.skillsBad', { why: first(e) })); }
  }
  const pw = playwrightOk(project, env);
  add(pw ? 'ok' : 'warn', L(pw ? 'cli.doctor.playwright' : 'cli.doctor.playwrightMissing'));

  const failed = rows.filter(r => r === 'FAIL').length;
  out.log(failed ? L('cli.doctor.failed', { n: failed }) : L('cli.doctor.passed'));
  return failed ? 1 : 0;
}

// Up to 0.1.10 the local config, its overrides and the state lived in <project>/.forja, where a checkout could replace them; 0.1.11 and
// 0.1.12 kept the state beside the worktrees even when a local config set worktreeRoot. They move once; processes an older version
// left running from the old state folder are stopped first.
function migrate(project) {
  const notes = migrateLocal(project).map(([from, to]) => ['cli.migrated', { from, to }]);
  for (const [old, move] of [[`${project}/.forja/state`, migrateState], [derivedStateDirOf(project), migrateDerivedState]]) {
    if (!existsSync(old) || existsSync(stateDirOf(project)) || samePath(old, stateDirOf(project))) continue;
    let stopped = 0;
    stopNames({ paths: { state: old } }, ['server', 'runner'], k => k, s => { if (s === 'cli.stopped') stopped++; });
    const [from, to] = move(project);
    notes.push(['cli.migrated', { from, to }]);
    if (stopped) notes.push(['cli.migratedStopped', {}]);
  }
  if (notes.length) try { rmdirSync(`${project}/.forja`); } catch {}
  return notes;
}

// The main worktree's folder when project is a linked worktree, else null. The local config and the git folder it lives in are shared
// by every worktree of a repo, so Forja runs from the main one only.
function linkedMain(project) {
  try {
    const dir = fwd(git(project, 'rev-parse', '--path-format=absolute', '--git-dir').trim()), common = fwd(git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
    return dir.toLowerCase() === common.toLowerCase() ? null : path.posix.dirname(common);
  } catch { return null; }
}

export async function run(argv, o = {}) {
  const args = [...argv], cmd = args[0], p = args.indexOf('--project');
  const log = o.log ?? console.log, err = o.err ?? console.error, out = { log: s => log(plain(s)), err: s => err(plain(s)) };
  // The project is resolved once: git's top folder for the given one, canonical, and every path after is derived from it. A subfolder
  // is refused (status and stop work from its top folder, so a second runner started there can still be reached).
  const found = projectTop(p >= 0 ? args[p + 1] : process.cwd()), project = found.top;
  if (!project) { out.err(t('en', 'cli.notGitRepo', { dir: fwd(found.given) })); return 1; }
  if (!found.ok && cmd !== 'status' && cmd !== 'stop') {
    let lang = 'en'; try { lang = loadProjectConfig(project).language; } catch {}
    out.err(t(lang, 'cli.notTopLevel', { dir: fwd(found.given), top: project }));
    return 1;
  }
  if (cmd === 'detect') { out.log(JSON.stringify(await detect(project, o), null, 2)); return 0; }
  const mainTree = linkedMain(project);
  let notes = [], why;
  if (!mainTree) try { notes = migrate(project); } catch (e) { why = first(e); }
  const lang = (() => { try { return loadProjectConfig(project).language; } catch { return 'en'; } })();
  const L = (k, v) => t(lang, k, v);
  if (mainTree && ['init', 'start', 'doctor'].includes(cmd)) { out.err(L('cli.linkedWorktree', { dir: project, main: mainTree })); return 1; }
  if (why) {
    // Old job processes can still hold files in the old state folder (Windows refuses the move): stop and status work from where the
    // state still is, every other command waits, and the move is tried again on the next command.
    out.err(L('cli.migrateFailed', { why }));
    if (cmd !== 'stop' && cmd !== 'status') return 1;
    const at = { paths: { state: [stateDirOf(project), `${project}/.forja/state`, derivedStateDirOf(project)].find(existsSync) ?? stateDirOf(project) } };
    if (cmd === 'status') return status(at, L, out);
    stopNames(at, ['server', 'runner'], L, out.log);
    return 0;
  }
  for (const [k, v] of notes) out.log(L(k, v));
  if (cmd === 'init') return init(project, args, o, L, out);
  if (cmd === 'doctor') return doctor(project, o, L, out);
  if (!['start', 'stop', 'status'].includes(cmd)) { out.err(L('cli.usage')); return 2; }
  if (!isSetUp(project)) { out.err(L('cli.notSetUp')); return 1; }
  if (cmd === 'start') return start(project, o, L, out);
  const at = { paths: { state: stateDirOf(project) } };
  if (cmd === 'status') return status(at, L, out);
  stopNames(at, ['server', 'runner'], L, out.log);
  return 0;
}

if (path.resolve(process.argv[1] ?? '').toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  process.exitCode = await run(process.argv.slice(2));
}
