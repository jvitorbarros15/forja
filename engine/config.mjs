import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { languages, t } from './i18n.mjs';
import { git } from './state.mjs';

export const PROTECTED = ['.forja/**', '.github/workflows/**', '.claude/**'];

export const DEFAULTS = {
  configSource: 'repo',
  repo: null,
  approvers: [],
  language: 'en',
  defaultBranch: 'main',
  intakeLabel: 'forja',
  worktreeRoot: null,
  checks: { install: null, typecheck: null, test: null, build: null, deployTest: null, deploy: null },
  ui: null,
  tiers: [
    { id: 'A', describe: 'only tests, docs, markdown or purely visual CSS; cannot change app behavior',
      paths: ['test/**', 'tests/**', 'docs/**', '**/*.md', '**/*.css'], reviews: ['code'], approval: 'owner', autoDeploy: false },
    { id: 'B', describe: 'app logic, UI behavior, copy or markup',
      reviews: ['code', 'ui?', 'ponytail'], approval: 'owner', autoDeploy: false },
    { id: 'C', describe: 'auth, secrets, payments, migrations or user data, deploy or CI config, or loosening any check',
      reviews: ['code', 'ponytail', 'security'], approval: 'owner', autoDeploy: false, strongSpec: true, strongApprover: true },
  ],
  models: {
    spec: ['claude:sonnet'],
    specStrong: ['claude:opus'],
    build: { exact: ['local:exact'], small: ['claude:haiku'], medium: ['claude:sonnet'], hard: ['claude:opus'] },
    buildEscalation: ['exact', 'small', 'medium', 'hard'],
    review: { code: ['claude:sonnet'], ui: ['claude:sonnet'], ponytail: ['claude:sonnet'], security: ['claude:opus'] },
    goldfish: ['claude:sonnet'],
    approver: ['claude:sonnet'],
    approverStrong: ['claude:opus'],
    advisor: ['claude:sonnet'],
  },
  deferredReviews: ['ponytail', 'security'],
  goldfish: true,
  vendors: {
    codex: { enabled: false, bin: 'codex' },
    gemini: { enabled: false, bin: 'gemini' },
    agy: { enabled: false, bin: 'agy' },
    ollama: { enabled: false, url: 'http://127.0.0.1:11434', triageModel: null },
  },
  reviewers: {},
  privacy: { denyRead: ['**/.env*'], promptRules: [] },
  commit: { pattern: '^(Add|Fix|Update|Remove|Move|Refactor|Improve) .*[^.]$', guidance: 'Imperative verb, sentence case, no period.' },
  pr: { bodyTemplate: 'Closes #{issue}\n\n{summary}', mergeMethod: 'squash', requireCi: false },
  queue: { max: 3 },
  notify: { desktop: true },
  limits: { rounds: 3, agentTimeoutMin: 60 },
  server: { port: 4317, host: '127.0.0.1' },
};

export class ConfigError extends Error {
  constructor(errors) {
    super(errors.join('\n'));
    this.name = 'ConfigError';
    this.errors = errors;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function merge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = merge(base[k], over[k]);
  return out;
}

const fwd = (p) => p.replace(/\\/g, '/');
// git reports canonical paths (symlinks resolved, long Windows names) while a project path is whatever the caller passed, so two paths
// are compared only after canon: the nearest existing ancestor resolved, the rest kept as written.
export function canon(p) {
  const abs = path.resolve(p), rest = [];
  for (let cur = abs; ; cur = path.dirname(cur)) {
    try { return fwd(path.join(fs.realpathSync.native(cur), ...rest)); } catch { if (path.dirname(cur) === cur) return fwd(abs); rest.unshift(path.basename(cur)); }
  }
}
export function samePath(a, b) {
  const x = canon(a), y = canon(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
// The project is the top folder of its git repository, as git spells it and canonical: a subfolder, a folder that is not in a repo and
// every other spelling of the same folder (symlink, short Windows name, case) would otherwise get its own state and forja-main.
export function projectTop(dir, run = git) {
  const given = canon(dir);
  let top = null;
  try { top = canon(run(given, 'rev-parse', '--show-toplevel').trim()); } catch {}
  // Before git 2.38 safe.bareRepository is ignored, and a tracked folder whose own config says bare = false, worktree = . would pass
  // for a work tree: a real one has a .git (a folder, or a file in a linked worktree).
  if (top !== null && !fs.existsSync(`${top}/.git`)) top = null;
  return { given, top, ok: top !== null && samePath(top, given) };
}
const ENTRY = /^(claude|codex|gemini|agy|ollama|local):[\w.:-]+$/;

export function reviewerAgentPath(main, p, checkReal = false) {
  if (typeof p !== 'string' || !p.trim() || /[\p{Cc}]/u.test(p) || path.isAbsolute(p) || /^([a-z]:|[\\/])/i.test(p)) return null;
  const root = path.resolve(main), abs = path.resolve(root, p.replaceAll('\\', '/'));
  const inside = (base, target) => {
    const rel = path.relative(base, target).replaceAll('\\', '/');
    return !!rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);
  };
  if (!inside(root, abs)) return null;
  if (checkReal && fs.existsSync(root) && fs.existsSync(abs)) {
    try { if (!inside(fs.realpathSync.native(root), fs.realpathSync.native(abs))) return null; } catch { return null; }
  }
  return fwd(abs);
}

export function validateConfig(cfg) {
  const errors = [];
  if (!['local', 'repo'].includes(cfg.configSource)) errors.push('configSource must be "local" or "repo"');
  if (typeof cfg.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) errors.push('repo must be "owner/name"');
  if (!Array.isArray(cfg.approvers) || !cfg.approvers.length || !cfg.approvers.every((a) => typeof a === 'string' && a)) {
    errors.push('approvers must be a non-empty array of logins');
  }
  if (typeof cfg.defaultBranch !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(cfg.defaultBranch) || cfg.defaultBranch.includes('..')) errors.push('defaultBranch must be a branch name');
  if (typeof cfg.intakeLabel !== 'string' || !/^[^\s\p{Cc}-][^\p{Cc}]*$/u.test(cfg.intakeLabel) || cfg.intakeLabel.trim() !== cfg.intakeLabel) {
    errors.push('intakeLabel must be a non-empty label not starting with "-"');
  }
  if (!languages().includes(cfg.language)) errors.push(`language "${cfg.language}" is not supported (${languages().join(', ')})`);

  if (cfg.reviewers !== undefined && !isObj(cfg.reviewers)) errors.push('reviewers must be an object');
  else for (const [k, r] of Object.entries(cfg.reviewers ?? {})) {
    if (!isObj(r) || !reviewerAgentPath('forja-main', r.agent)) errors.push(`reviewers.${k}.agent must be a relative path inside the repository`);
  }
  if (cfg.vendors?.ollama?.enabled) {
    let ok = false;
    try { ok = typeof cfg.vendors.ollama.url === 'string' && ['http:', 'https:'].includes(new URL(cfg.vendors.ollama.url).protocol); } catch {}
    if (!ok) errors.push('vendors.ollama.url must be an http:// or https:// URL');
  }

  const kinds = new Set([...Object.keys(cfg.models?.review ?? {}), ...(isObj(cfg.reviewers) ? Object.keys(cfg.reviewers) : [])]);
  const tiers = Array.isArray(cfg.tiers) ? cfg.tiers : [];
  if (!tiers.length) errors.push('tiers must be a non-empty array');
  const seen = new Set();
  for (const t of tiers) {
    if (!t?.id || typeof t.id !== 'string') { errors.push('every tier needs an id'); continue; }
    if (seen.has(t.id)) errors.push(`tier ${t.id} is duplicated`);
    seen.add(t.id);
    if (typeof t.describe !== 'string' || !t.describe) errors.push(`tier ${t.id} needs a describe text`);
    if (!['owner', 'auto'].includes(t.approval)) errors.push(`tier ${t.id} approval must be "owner" or "auto"`);
    if (t.paths !== undefined && !(Array.isArray(t.paths) && t.paths.every((p) => typeof p === 'string' && p))) errors.push(`tier ${t.id} paths must be an array of strings`);
    const hasPaths = Array.isArray(t.paths) && t.paths.length > 0;
    if ((t.approval === 'auto' || t.autoDeploy === true) && !hasPaths) {
      errors.push(`tier ${t.id} uses auto approval or autoDeploy but has no paths`);
    }
    if (!Array.isArray(t.reviews)) { errors.push(`tier ${t.id} reviews must be an array`); continue; }
    for (const r of t.reviews) {
      const kind = String(r).replace(/\?$/, '');
      if (!kinds.has(kind)) errors.push(`review kind "${kind}" in tier ${t.id} is not in models.review or reviewers`);
    }
  }

  const checkChain = (name, chain) => {
    if (!Array.isArray(chain) || !chain.length) { errors.push(`${name} must be a non-empty chain`); return; }
    for (const e of chain) {
      if (typeof e !== 'string' || !ENTRY.test(e)) { errors.push(`${name}: bad chain entry "${e}"`); continue; }
      const vendor = e.split(':')[0];
      if (vendor !== 'claude' && vendor !== 'local' && !cfg.vendors?.[vendor]?.enabled) {
        errors.push(`${name}: vendor ${vendor} is not enabled ("${e}")`);
      }
    }
  };
  const m = cfg.models ?? {};
  for (const k of ['spec', 'specStrong', 'goldfish', 'approver', 'approverStrong', 'advisor']) checkChain(`models.${k}`, m[k]);
  for (const k of ['spec', 'specStrong', 'approver', 'approverStrong', 'advisor']) {
    for (const e of Array.isArray(m[k]) ? m[k] : []) if (typeof e === 'string' && !e.startsWith('claude:')) errors.push(`models.${k}: "${e}" must be a claude: entry (it runs as a Claude agent)`);
  }
  for (const [k, v] of Object.entries(m.build ?? {})) checkChain(`models.build.${k}`, v);
  for (const [k, v] of Object.entries(m.review ?? {})) checkChain(`models.review.${k}`, v);
  if (!Array.isArray(m.buildEscalation) || !m.buildEscalation.length) errors.push('models.buildEscalation must be a non-empty array');
  else for (const r of m.buildEscalation) if (!(r in (m.build ?? {}))) errors.push(`models.buildEscalation: "${r}" is not in models.build`);

  for (const r of cfg.deferredReviews ?? []) if (!kinds.has(r)) errors.push(`deferredReviews: "${r}" is not a review kind`);

  if (cfg.ui !== null && cfg.ui !== undefined) {
    if (!isObj(cfg.ui) || !Array.isArray(cfg.ui.paths) || !cfg.ui.paths.length || typeof cfg.ui.serve !== 'string' || !cfg.ui.serve) {
      errors.push('ui needs a non-empty paths array and a serve command');
    }
  }
  try { new RegExp(cfg.commit?.pattern); } catch { errors.push('commit.pattern is not a valid regex'); }
  if (!['merge', 'squash', 'rebase'].includes(cfg.pr?.mergeMethod)) errors.push('pr.mergeMethod must be "merge", "squash" or "rebase"');
  if (typeof cfg.pr?.requireCi !== 'boolean') errors.push('pr.requireCi must be true or false');
  if (!Number.isInteger(cfg.queue?.max) || cfg.queue.max < 1) errors.push('queue.max must be a positive integer');
  if (!Number.isInteger(cfg.limits?.rounds) || cfg.limits.rounds < 1) errors.push('limits.rounds must be a positive integer');
  if (!Number.isInteger(cfg.server?.port) || cfg.server.port < 1 || cfg.server.port > 65535) errors.push('server.port must be a valid port');
  return errors;
}

const worktreeRootOf = (project, configured) => (configured
  ? fwd(path.resolve(project, configured))
  : `${fwd(path.dirname(project))}/${path.basename(project)}-forja-wt`);

export function loadConfig(projectDir, { mainDir, localDir, pluginRoot, worktreeRoot: pinnedRoot, text } = {}) {
  const project = fwd(path.resolve(projectDir));
  const file = localDir ? `${localDir}/config.json` : path.join(mainDir ?? projectDir, '.forja', 'config.json');
  let user = {};
  if (text !== undefined || fs.existsSync(file)) {
    try { user = JSON.parse(text ?? fs.readFileSync(file, 'utf8')); } catch { throw new ConfigError([`${fwd(file)} is not valid JSON`]); }
    if (!isObj(user)) throw new ConfigError([`${fwd(file)} must be a JSON object`]);
  }
  const cfg = merge(structuredClone(DEFAULTS), user);
  if (isObj(cfg.reviewers)) for (const k of Object.keys(cfg.reviewers)) cfg.models.review[k] ??= ['claude:sonnet'];
  const errors = validateConfig(cfg);
  if (errors.length) throw new ConfigError(errors);
  if (mainDir) cfg.configSource = 'repo';
  if (localDir) cfg.configSource = 'local';
  const worktreeRoot = pinnedRoot ?? worktreeRootOf(project, cfg.worktreeRoot), main = `${worktreeRoot}/forja-main`;
  // configRoot is what reviewers.*.agent is relative to; overrides holds agents/ and prompts/.
  cfg.paths = {
    project,
    main,
    config: fwd(file),
    configRoot: localDir ?? main,
    overrides: localDir ?? `${main}/.forja`,
    worktreeRoot,
    state: `${localDir ? worktreeRoot : worktreeRootOf(project)}/forja-state`,
    plugin: fwd(path.resolve(pluginRoot ?? fileURLToPath(new URL('..', import.meta.url)))),
  };
  return cfg;
}

// The merged config wins: if forja-main has .forja/config.json, that is the config (a repo config). Otherwise the local config
// counts: it lives in the repo's git folder (<git common dir>/forja/config.json, with agents/ and prompts/ beside it), which a
// checkout, merge or pull never writes, so no branch can replace it. A .forja/config.json in the checkout is never read as the
// config: a repo config is read only once merged, from forja-main.
// Where forja-main lives is derived from the project path alone, never from a config file.
export const mainDirOf = (projectDir) => `${worktreeRootOf(fwd(path.resolve(projectDir)))}/forja-main`;
// State lives under the worktree root of the config in use: the derived one, or the one a local config sets (a repo whose parent
// folder is not writable needs it elsewhere). A merged config wins over a local one here as it does when loading.
export function stateDirOf(projectDir) {
  const project = fwd(path.resolve(projectDir));
  let root; try { root = mergedText(project) === null ? JSON.parse(fs.readFileSync(localFile(project), 'utf8')).worktreeRoot : undefined; } catch {}
  return `${worktreeRootOf(project, typeof root === 'string' && root ? root : undefined)}/forja-state`;
}
export function localDirOf(projectDir) {
  try { return `${fwd(git(projectDir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim())}/forja`; } catch { return null; }
}

// The merged config is the one committed at forja-main's HEAD, never the working file: a file there that is untracked or ignored (a check
// command can write one) is not the config, and git is asked only inside forja-main itself, never in a repo above it.
function mergedText(projectDir) {
  const main = mainDirOf(projectDir);
  if (!fs.existsSync(`${main}/.git`)) return null;
  try { return git(main, 'show', 'HEAD:.forja/config.json'); } catch { return null; }
}
const localFile = (projectDir) => (d => (d ? `${d}/config.json` : null))(localDirOf(projectDir));

// True when a local config exists but a merged one in forja-main takes precedence.
export function localIgnored(projectDir) {
  const local = localFile(projectDir);
  return !!local && mergedText(projectDir) !== null && fs.existsSync(local);
}

// A forja-main worktree of this repo somewhere other than the derived folder: one made by 0.1.9 or earlier for a custom worktreeRoot.
// The derived folder of another worktree of the repo (<x>-forja-wt/forja-main) is that worktree's own, not a stray.
function strayMain(projectDir) {
  const dir = mainDirOf(projectDir);
  try {
    return git(projectDir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '))
      .map((l) => fwd(l.slice(9).trim())).find((p) => path.posix.basename(p) === 'forja-main' && !samePath(p, dir) && !path.posix.basename(path.posix.dirname(p)).endsWith('-forja-wt')) ?? null;
  } catch { return null; }
}

// A failed load of a repo config: it fails closed, never falling back to the checkout's file. `noMain` marks the case /forja:start
// fixes by creating forja-main, `unmerged` the case it fixes by fast-forwarding an existing one; a forja-main left in an old custom
// worktreeRoot is neither.
function repoError(projectDir) {
  const dir = mainDirOf(projectDir), found = strayMain(projectDir);
  const e = new ConfigError([found ? t('en', 'config.customRoot', { found, dir, root: path.posix.dirname(dir) }) : t('en', 'config.notMerged', { dir })]);
  e.noMain = !found && !fs.existsSync(dir);
  e.unmerged = !found && !e.noMain;
  return e;
}

export function loadProjectConfig(projectDir, opts = {}) {
  const mainDir = mainDirOf(projectDir);
  const text = mergedText(projectDir);
  if (text !== null) return loadConfig(projectDir, { ...opts, mainDir, text, worktreeRoot: path.posix.dirname(mainDir) });
  const local = localDirOf(projectDir);
  if (local && fs.existsSync(`${local}/config.json`)) return loadConfig(projectDir, { ...opts, localDir: local });
  throw repoError(projectDir);
}

// Setup is done when a local config, a merged config or a checkout config waiting to be merged exists.
export const isSetUp = (projectDir) => mergedText(projectDir) !== null || [localFile(projectDir), `${fwd(path.resolve(projectDir))}/.forja/config.json`].some((f) => f && fs.existsSync(f));

const tracked = (projectDir, rel) => { try { return !!git(projectDir, 'ls-files', '--', rel).trim(); } catch { return true; } };
const moveSync = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // Another volume: copy, then delete. A copy that fails partway leaves nothing behind, so the next command tries again from the intact original.
    try { fs.cpSync(from, to, { recursive: true }); } catch (err) { fs.rmSync(to, { recursive: true, force: true }); throw err; }
    fs.rmSync(from, { recursive: true, force: true });
  }
};

// Before 0.1.11 a local config was <project>/.forja/config.json, with overrides in .forja/agents and .forja/prompts: a checkout of a
// branch that tracks those paths replaced them. Moved once into the git folder; a tracked file is never taken as a local config.
// Returns what was moved, as [from, to] pairs.
export function migrateLocal(projectDir) {
  const project = fwd(path.resolve(projectDir)), dir = localDirOf(project), old = `${project}/.forja`;
  if (!dir || fs.existsSync(`${dir}/config.json`) || !fs.existsSync(`${old}/config.json`) || tracked(project, '.forja/config.json')) return [];
  let cfg; try { cfg = JSON.parse(fs.readFileSync(`${old}/config.json`, 'utf8')); } catch { return []; }
  if (!isObj(cfg) || cfg.configSource !== 'local') return [];
  const moved = [];
  for (const d of ['agents', 'prompts']) {
    if (!fs.existsSync(`${old}/${d}`) || tracked(project, `.forja/${d}`)) continue;
    moveSync(`${old}/${d}`, `${dir}/${d}`);
    moved.push([`${old}/${d}`, `${dir}/${d}`]);
  }
  for (const r of Object.values(isObj(cfg.reviewers) ? cfg.reviewers : {})) {
    if (!isObj(r) || typeof r.agent !== 'string') continue;
    const rel = r.agent.replaceAll('\\', '/');
    if (/^\.forja\/(agents|prompts)\//.test(rel)) { r.agent = rel.slice('.forja/'.length); continue; }
    const from = reviewerAgentPath(project, rel), to = reviewerAgentPath(dir, rel);
    if (from && to && fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); moved.push([from, to]); }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${dir}/config.json`, `${JSON.stringify(cfg, null, 2)}\n`);
  fs.rmSync(`${old}/config.json`);
  moved.unshift([`${old}/config.json`, `${dir}/config.json`]);
  return moved;
}

// 0.1.11 and 0.1.12 kept the state at <parent>/<project>-forja-wt/forja-state whatever worktreeRoot said.
export const derivedStateDirOf = (projectDir) => `${worktreeRootOf(fwd(path.resolve(projectDir)))}/forja-state`;

function moveState(old, dir) {
  for (let i = 0; ; i++) {
    // Windows refuses the rename for a moment after the processes that held files there were stopped.
    try { moveSync(old, dir); break; } catch (e) { if (i > 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
  }
  return [old, dir];
}

// Before 0.1.11 the state folder was <project>/.forja/state; a checkout of a branch that tracks files there replaced them.
export function migrateState(projectDir) {
  const old = `${fwd(path.resolve(projectDir))}/.forja/state`, dir = stateDirOf(projectDir);
  return !fs.existsSync(old) || fs.existsSync(dir) ? null : moveState(old, dir);
}

// A local config with a worktreeRoot has its state there now; what 0.1.11 and 0.1.12 left in the derived folder moves once.
export function migrateDerivedState(projectDir) {
  const old = derivedStateDirOf(projectDir), dir = stateDirOf(projectDir);
  return samePath(old, dir) || !fs.existsSync(old) || fs.existsSync(dir) ? null : moveState(old, dir);
}

// SHA-256 over where the config comes from (its source and file) and every file the engine reads for it: the config and the
// overrides (agents/, prompts/, reviewer agent files), for a local and a repo config alike. Check commands run as the user and can
// write these files, and a switch of source is a change too, so the runner compares it between cycles.
export function configFingerprint(cfg) {
  const files = new Set([cfg.paths.config]);
  for (const d of ['agents', 'prompts']) {
    const dir = `${cfg.paths.overrides}/${d}`;
    try { for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (!e.isDirectory()) files.add(fwd(path.join(e.parentPath ?? e.path, e.name))); } catch {}
  }
  for (const r of Object.values(cfg.reviewers ?? {})) { const p = reviewerAgentPath(cfg.paths.configRoot, r?.agent); if (p) files.add(p); }
  const h = createHash('sha256').update(`${cfg.configSource}\0${cfg.paths.config}\0`);
  for (const f of [...files].sort()) {
    let body; try { body = f === cfg.paths.config && cfg.configSource === 'repo' ? (mergedText(cfg.paths.project) ?? 'missing') : fs.readFileSync(f); } catch { body = 'missing'; }
    h.update(`${f}\0`).update(createHash('sha256').update(body).digest()).update('\0');
  }
  return h.digest('hex');
}

const globRe =(g) => {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
};

export const globMatch = (file, patterns) => patterns.some((p) => globRe(p).test(file));

export const tierOf = (cfg, id) => cfg.tiers.find((t) => t.id === id);
export const tierRank = (cfg, id) => cfg.tiers.findIndex((t) => t.id === id);
export const highestTier = (cfg) => cfg.tiers[cfg.tiers.length - 1];

export const reviewsFor = (cfg, tierId, uiChanged) =>
  tierOf(cfg, tierId).reviews.filter((r) => uiChanged || !r.endsWith('?')).map((r) => r.replace(/\?$/, ''));
