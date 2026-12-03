import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { mainDirOf } from './config.mjs';
import { t } from './i18n.mjs';
import { alive, linkDir } from './platform.mjs';
import { field, git, locked, paths, read, readJson } from './state.mjs';
import { tail } from './vendors/proc.mjs';

const MIN = 60e3, DEPLOYS = ['deploy', 'deploy-test'];
export const deploying = state => !!state && DEPLOYS.some(k => (r => r?.status === 'running' && alive(r.pid, r.startedAt, 'node'))(readJson(`${state}/run-${k}.json`, null)));

// A command that timed out or never started has no exit code; it must count as failed, never as passed.
export const sh = (cwd, cmd, env = {}, timeout = 40 * MIN) => {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 256e6, timeout, windowsHide: true });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${cmd.slice(0, 60)}: ${r.error.message}` : ''}` };
};

// Data kept outside git is absent in a job worktree, so configured commands can point at the project or main folder.
export const expand = (cfg, cmd) => cmd.replaceAll('{project}', cfg.paths.project).replaceAll('{main}', cfg.paths.main);

export const linked = wt => { try { return lstatSync(`${wt}/node_modules`).isSymbolicLink(); } catch { return false; } };
// The node_modules link Forja makes is not the builder's work, so it never counts as a change.
export const dirty = wt => git(wt, 'status', '--porcelain').split('\n').filter(l => l.trim() && !(linked(wt) && /^\?\? node_modules\/?$/.test(l))).join('\n');

const install = (cfg, dir) => {
  const r = sh(dir, expand(cfg, cfg.checks.install));
  if (r.status) throw new Error(tail(r.stderr || r.stdout, 10));
};

const DEPS = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb)$/;
const depsChanged = (dir, a, b) => git(dir, 'diff', '--name-only', '-z', a, b).split('\0').some(f => DEPS.test(f));

// A package.json with dependencies and no node_modules is a missing install; one without dependencies, or a Yarn
// Plug'n'Play project, never gets a node_modules, so that must not reinstall on every call.
const missingModules = main => {
  if (!existsSync(`${main}/package.json`) || existsSync(`${main}/node_modules`) || existsSync(`${main}/.pnp.cjs`)) return false;
  try { const p = JSON.parse(read(`${main}/package.json`)); return Object.keys({ ...p.dependencies, ...p.devDependencies }).length > 0; } catch { return false; }
};

// The marker holds the commit whose dependencies are installed in forja-main. It lives outside the worktree, and a failed
// install removes it, so the next call tries again.
function syncDeps(cfg) {
  const { main, worktreeRoot } = cfg.paths, marker = `${worktreeRoot}/forja-main.installed`;
  if (!cfg.checks.install) return;
  // The runner and every job's process come here, so one at a time.
  locked(marker, () => {
    const head = git(main, 'rev-parse', 'HEAD').trim(), done = existsSync(marker) ? read(marker).trim() : '';
    let stale = !done || missingModules(main);
    if (!stale && done !== head) {
      try { stale = depsChanged(main, done, head); } catch { stale = true; }
    }
    if (!stale) return writeFileSync(marker, head);
    rmSync(marker, { force: true });
    install(cfg, main);
    writeFileSync(marker, head);
  }, { long: true });
}

// forja-main belongs to Forja: what an agent, a vendor CLI or an install left in it is discarded, so the config and the agent
// overrides read from it are the merged ones. Ignored files stay, except under .forja; node_modules stays.
export function cleanMain(main, state = null) {
  if (!existsSync(`${main}/.git`) || deploying(state)) return;
  // What is read from .forja here is the merged config and its overrides. An exclude line in the shared git folder (older versions
  // added /.forja/) hides files there from status, so everything untracked under .forja goes, ignored or not.
  if (existsSync(`${main}/.forja`)) git(main, 'clean', '-qfdx', '--', '.forja');
  if (!git(main, 'status', '--porcelain').split('\n').some(l => l.trim() && !/^\?\? node_modules\/?$/.test(l))) return;
  git(main, 'reset', '-q', '--hard', 'HEAD');
  git(main, 'clean', '-qfd', '-e', 'node_modules', '-e', '.pnp.*');
}

const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
const mainAhead = (main, branch) => new Error(t('en', 'config.mainAhead', { dir: main, branch }));

const firstLine = e => String(e?.stderr || e?.message || e).split('\n')[0].slice(0, 160);
const unreadable = why => new Error(t('en', 'config.originUnreadable', { why }));
const hasCommit = (project, sha) => { try { git(project, 'cat-file', '-e', `${sha}^{commit}`); return true; } catch { return false; } };
function fetched(project, branch, sha) {
  if (hasCommit(project, sha)) return;
  try { git(project, 'fetch', '-q', 'origin', branch); } catch (e) { throw unreadable(firstLine(e)); }
  if (!hasCommit(project, sha)) throw unreadable(`${sha} is not in the repository`);
}

// What a merged config is checked against, taken from the remote alone: no local refs/remotes/origin/* (a process can set those) and
// no branch name from the config under check. R is origin's default branch and its tip sha (ls-remote); A is the defaultBranch the
// config at that tip names (R when it names none), with its own tip sha from origin. Fails closed when origin cannot be read.
export function remoteAnchor(project) {
  let out;
  try { out = git(project, 'ls-remote', '--symref', 'origin', 'HEAD'); } catch (e) { throw unreadable(firstLine(e)); }
  const R = out.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1], tip = out.match(/^([0-9a-f]{40,64})\tHEAD$/m)?.[1];
  const valid = b => typeof b === 'string' && BRANCH.test(b) && !b.includes('..');
  if (!valid(R) || !tip) throw unreadable('no default branch');
  fetched(project, R, tip);
  let A = R;
  try { const b = JSON.parse(git(project, 'show', `${tip}:.forja/config.json`)).defaultBranch; if (typeof b === 'string' && b) A = b; } catch {}
  if (!valid(A)) throw unreadable(`bad defaultBranch ${A}`);
  if (A === R) return { branch: A, sha: tip };
  let sha;
  try { sha = git(project, 'ls-remote', 'origin', `refs/heads/${A}`).match(/^([0-9a-f]{40,64})\s/m)?.[1]; } catch (e) { throw unreadable(firstLine(e)); }
  if (!sha) throw unreadable(`origin has no branch ${A}`);
  fetched(project, A, sha);
  return { branch: A, sha };
}

// forja-main only fast-forwards to origin, so a commit of its own (a check command could make one) would otherwise be read as the
// merged config: the config's defaultBranch must be the one origin's own config names, and HEAD must be that branch's tip or behind it.
// A mismatch alone is `stale`: forja-main may just be behind a config change, and a fast-forward settles that.
export function checkMain(project, main, branch) {
  const anchor = remoteAnchor(project);
  if (branch !== anchor.branch) throw Object.assign(new Error(t('en', 'config.branchMismatch', { branch, remote: anchor.branch })), { stale: true });
  let ok = false;
  try {
    const head = git(main, 'rev-parse', 'HEAD').trim();
    ok = head === anchor.sha;
    if (!ok) try { git(main, 'merge-base', '--is-ancestor', head, anchor.sha); ok = true; } catch {}
  } catch {}
  if (!ok) throw mainAhead(main, anchor.branch);
}

// The origin sha is resolved once and used for the merge and the check. If another process fetched and merged a newer origin commit
// meanwhile, HEAD is ahead of this sha but still on origin: that is fine.
function fastForward(main, branch) {
  const rev = ref => git(main, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).trim();
  let sha;
  try { sha = rev(`refs/remotes/origin/${branch}`); } catch { throw new Error(t('en', 'config.noOriginRef', { branch })); }
  git(main, 'merge', '-q', '--ff-only', sha);
  const head = rev('HEAD');
  if (head === sha) return;
  try { git(main, 'merge-base', '--is-ancestor', head, rev(`refs/remotes/origin/${branch}`)); } catch { throw mainAhead(main, branch); }
}

// forja-main only ever fast-forwards to the default branch. Nothing is run in the project checkout but fetch and worktree add.
// `install: false` skips the dependency install, which can take minutes: the runner uses it before a spec so one job's install never holds up the others.
export function ensureMain(cfg, { install = true, force = false } = {}) {
  const { project, main, state } = cfg.paths;
  git(project, 'fetch', '-q', 'origin', cfg.defaultBranch);
  if (existsSync(main)) {
    if (!force && deploying(state)) return;
    cleanMain(main);
    fastForward(main, cfg.defaultBranch);
  } else git(project, 'worktree', 'add', '-q', '--detach', main, `origin/${cfg.defaultBranch}`);
  if (install) syncDeps(cfg);
}

// The remote's default branch, read from origin alone.
function originHead(project) {
  const ref = git(project, 'ls-remote', '--symref', 'origin', 'HEAD').match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1];
  if (!ref || !BRANCH.test(ref) || ref.includes('..')) throw new Error('could not read the default branch of origin');
  git(project, 'fetch', '-q', 'origin', ref);
  return ref;
}

// The first /forja:start of a repo config: forja-main does not exist yet, so there is no config to read. It is created from the
// remote's default branch alone, and nothing is installed or run: the config is loaded from it afterwards.
export function createMain(project) {
  git(project, 'worktree', 'add', '-q', '--detach', mainDirOf(project), `origin/${originHead(project)}`);
}

// A forja-main that exists but does not hold the repo config yet (made before the config was merged, or in local mode): it only
// fast-forwards to the remote's default branch, installs nothing and runs nothing, and the config is loaded from it afterwards.
export function refreshMain(project) {
  const main = mainDirOf(project), ref = originHead(project);
  cleanMain(main);
  fastForward(main, ref);
}

const link = (cfg, wt) => {
  const nm = `${cfg.paths.main}/node_modules`;
  if (existsSync(nm) && !existsSync(`${wt}/node_modules`)) linkDir(nm, `${wt}/node_modules`);
};

const mergeMain = (cfg, wt) => {
  try { git(wt, 'merge', '-q', '--no-edit', `origin/${cfg.defaultBranch}`); } catch (e) {
    try { git(wt, 'merge', '--abort'); } catch {}
    throw new Error(t(cfg.language, 'err.mergeConflict', { why: tail(`${e.stdout ?? ''}${e.stderr ?? ''}`, 5) }));
  }
};

export function setupJob(cfg, n, branch) {
  const P = paths(cfg), wt = P.wt(n);
  branch ??= field(read(`${P.jobs(n)}/spec.md`), 'BRANCH');
  ensureMain(cfg);
  // Each round starts on the current main, so the checks here see what CI sees (CI tests the merge with main).
  if (existsSync(wt)) {
    if (!dirty(wt)) {
      const before = git(wt, 'rev-parse', 'HEAD').trim();
      mergeMain(cfg, wt);
      const after = git(wt, 'rev-parse', 'HEAD').trim();
      if (cfg.checks.install && before !== after && depsChanged(wt, before, after)) {
        try { install(cfg, wt); } catch (e) { try { git(wt, 'reset', '-q', '--hard', before); } catch {} throw e; }
      }
    }
    if (!cfg.checks.install) link(cfg, wt);
    return;
  }
  if (!new RegExp(`^forja/${n}-[a-z0-9-]+$`).test(branch ?? '')) throw new Error(`bad BRANCH in spec.md: ${branch}`);
  // A failed earlier attempt can leave the branch behind; reuse it instead of failing every retry.
  let exists = true;
  try { git(cfg.paths.project, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`); } catch { exists = false; }
  if (exists) {
    git(cfg.paths.project, 'worktree', 'add', '-q', wt, branch);
    try { mergeMain(cfg, wt); } catch (e) { removeJob(cfg, n); throw e; }
  } else git(cfg.paths.project, 'worktree', 'add', '-q', wt, '-b', branch, `origin/${cfg.defaultBranch}`);
  try {
    if (cfg.checks.install) install(cfg, wt);
    else link(cfg, wt);
  } catch (e) { removeJob(cfg, n); throw e; }
}

export function removeJob(cfg, n) {
  const wt = paths(cfg).wt(n);
  if (!existsSync(wt)) return;
  // Unlinked first: removing the worktree must never reach through the link into forja-main's node_modules.
  if (linked(wt)) unlinkSync(`${wt}/node_modules`);
  git(cfg.paths.project, 'worktree', 'remove', '--force', wt);
}
