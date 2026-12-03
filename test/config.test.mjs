import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DEFAULTS, canon, isSetUp, projectTop, samePath, loadConfig, loadProjectConfig, localDirOf, configFingerprint, localIgnored, mainDirOf, migrateLocal, migrateState, stateDirOf, ConfigError, globMatch, reviewsFor, tierRank, highestTier, tierOf, PROTECTED } from '../engine/config.mjs';

function project(config, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forja-cfg-'))) {
  fs.mkdirSync(path.join(dir, '.forja'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.forja', 'config.json'), JSON.stringify(config));
  return dir;
}
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true });
// A git repo whose local config, if given, is in its git folder.
function gitProject(local) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forja-cfg-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  if (local) { fs.mkdirSync(path.join(dir, '.git', 'forja'), { recursive: true }); fs.writeFileSync(path.join(dir, '.git', 'forja', 'config.json'), JSON.stringify(local)); }
  return dir;
}
// forja-main as Forja makes it: a git repo whose HEAD holds the config, since a merged config is read from there.
function commitMain(main, message = 'Merge') {
  if (!fs.existsSync(path.join(main, '.git'))) { fs.mkdirSync(main, { recursive: true }); git(main, 'init', '-q', '-b', 'main'); git(main, 'config', 'user.email', 't@t'); git(main, 'config', 'user.name', 't'); }
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '--allow-empty', '-m', message);
}
function merged(config, main) { project(config, main); commitMain(main); return main; }
const cleanup = (...dirs) => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const base = { repo: 'o/r', approvers: ['me'] };

test('defaults load with only repo', () => {
  const dir = project(base);
  try {
    const cfg = loadConfig(dir);
    assert.deepEqual(cfg.models.review.code, ['claude:sonnet']);
    assert.deepEqual(cfg.tiers.map((t) => t.approval), ['owner', 'owner', 'owner']);
    assert.equal(cfg.paths.worktreeRoot, `${path.dirname(dir).replace(/\\/g, '/')}/${path.basename(dir)}-forja-wt`);
    assert.equal(cfg.paths.main, `${cfg.paths.worktreeRoot}/forja-main`);
    assert.equal(cfg.paths.state, `${cfg.paths.worktreeRoot}/forja-state`);
    assert.equal(cfg.paths.state, stateDirOf(dir));
    assert.ok(!cfg.paths.plugin.includes('\\'));
    assert.deepEqual(PROTECTED, ['.forja/**', '.github/workflows/**', '.claude/**']);
  } finally { cleanup(dir); }
});

test('defaultBranch defaults to main and must be a plain branch name', () => {
  assert.equal(DEFAULTS.defaultBranch, 'main');
  for (const [value, ok] of [['master', true], ['release/1.x', true], ['', false], ['-x', false], ['a..b', false], ['a b', false], [3, false]]) {
    const dir = project({ ...base, defaultBranch: value });
    try {
      if (ok) assert.equal(loadConfig(dir).defaultBranch, value);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /defaultBranch/.test(s)), String(value));
    } finally { cleanup(dir); }
  }
});

test('an unsupported vendor such as opencode is not a valid chain entry', () => {
  assert.equal(DEFAULTS.vendors.opencode, undefined);
  const dir = project({ ...base, vendors: { opencode: { enabled: true } }, models: { goldfish: ['opencode:x'] } });
  try { assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /bad chain entry "opencode:x"/.test(s))); } finally { cleanup(dir); }
});

test('tier paths must be an array of strings, and the config file a JSON object', () => {
  for (const paths of ['docs/**', [1], [''], {}]) {
    const dir = project({ ...base, tiers: [{ id: 'A', describe: 'x', paths, reviews: ['code'], approval: 'owner' }] });
    try { assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /tier A paths must be an array of strings/.test(s)), JSON.stringify(paths)); } finally { cleanup(dir); }
  }
  for (const text of ['[]', 'null', '3', '"x"']) {
    const dir = project(base);
    fs.writeFileSync(path.join(dir, '.forja', 'config.json'), text);
    try { assert.throws(() => loadConfig(dir), (e) => e instanceof ConfigError && /must be a JSON object/.test(e.errors[0]), text); } finally { cleanup(dir); }
  }
});

test('pr.requireCi defaults to false and must be a boolean', () => {
  assert.equal(DEFAULTS.pr.requireCi, false);
  for (const [value, ok] of [[true, true], [false, true], ['yes', false], [1, false]]) {
    const dir = project({ ...base, pr: { requireCi: value } });
    try {
      if (ok) assert.equal(loadConfig(dir).pr.requireCi, value);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /pr\.requireCi/.test(s)), String(value));
    } finally { cleanup(dir); }
  }
});

test('pr.mergeMethod defaults to squash and accepts merge, squash and rebase only', () => {
  assert.equal(DEFAULTS.pr.mergeMethod, 'squash');
  for (const [value, ok] of [['squash', true], ['merge', true], ['rebase', true], ['fast-forward', false], ['', false], [1, false]]) {
    const dir = project({ ...base, pr: { mergeMethod: value } });
    try {
      if (ok) assert.equal(loadConfig(dir).pr.mergeMethod, value);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /pr\.mergeMethod/.test(s)), String(value));
    } finally { cleanup(dir); }
  }
  const dir = project({ ...base, pr: { bodyTemplate: 'x {issue}' } });
  try { assert.equal(loadConfig(dir).pr.mergeMethod, 'squash'); } finally { cleanup(dir); }
});

test('user config merges objects and replaces arrays', () => {
  const dir = project({ ...base, models: { spec: ['claude:opus'] }, queue: { max: 5 } });
  try {
    const cfg = loadConfig(dir);
    assert.deepEqual(cfg.models.spec, ['claude:opus']);
    assert.deepEqual(cfg.models.approver, ['claude:sonnet']);
    assert.equal(cfg.queue.max, 5);
  } finally { cleanup(dir); }
});

test('rejects unknown review kind and lists all errors', () => {
  const dir = project({ ...base, tiers: [{ id: 'A', describe: 'x', reviews: ['nope'], approval: 'auto' }] });
  try {
    assert.throws(() => loadConfig(dir), (e) => {
      assert.ok(e instanceof ConfigError);
      assert.equal(e.errors.filter((s) => /review kind "nope"/.test(s)).length, 1);
      assert.equal(e.errors.filter((s) => /tier A.*auto.*paths/.test(s)).length, 1);
      assert.equal(e.message, e.errors.join('\n'));
      return true;
    });
  } finally { cleanup(dir); }
});

test('rejects chain entry for disabled vendor', () => {
  const dir = project({ ...base, models: { review: { code: ['codex:gpt'] } } });
  try {
    assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /codex.*not enabled/.test(s)));
  } finally { cleanup(dir); }
});

test('accepts chain entry for enabled vendor', () => {
  const dir = project({ ...base, vendors: { codex: { enabled: true } }, models: { review: { code: ['codex:gpt', 'claude:sonnet'] } } });
  try {
    assert.deepEqual(loadConfig(dir).models.review.code, ['codex:gpt', 'claude:sonnet']);
  } finally { cleanup(dir); }
});

test('rejects missing repo and empty approvers', () => {
  const dir = project({});
  try {
    assert.throws(() => loadConfig(dir), (e) => e.errors.length === 2);
  } finally { cleanup(dir); }
});

test('custom reviewer is a valid kind and defaults to claude:sonnet', () => {
  const dir = project({ ...base, reviewers: { data: { agent: '.forja/agents/review-data.md' } },
    tiers: [{ id: 'A', describe: 'x', reviews: ['code', 'data'], approval: 'owner' }] });
  try {
    assert.deepEqual(loadConfig(dir).models.review.data, ['claude:sonnet']);
  } finally { cleanup(dir); }
});

test('loadConfig does not mutate DEFAULTS', () => {
  const a = project({ ...base, reviewers: { data: { agent: 'x.md' } } });
  const b = project({ ...base, tiers: [{ id: 'A', describe: 'x', reviews: ['data'], approval: 'owner' }] });
  try {
    loadConfig(a);
    assert.equal('data' in DEFAULTS.models.review, false);
    assert.throws(() => loadConfig(b), (e) => e.errors.some((s) => /review kind "data"/.test(s)));
  } finally { cleanup(a, b); }
});

test('auto approval is accepted with paths', () => {
  const dir = project({ ...base, tiers: [{ id: 'A', describe: 'x', paths: ['docs/**'], reviews: ['code'], approval: 'auto' }] });
  try {
    assert.equal(loadConfig(dir).tiers[0].approval, 'auto');
  } finally { cleanup(dir); }
});

test('rejects unsupported language', () => {
  const dir = project({ ...base, language: 'xx' });
  try {
    assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /language "xx"/.test(s)));
  } finally { cleanup(dir); }
});

test('mainDir wins over project', () => {
  const proj = project({ repo: 'a/proj', approvers: ['me'] });
  const main = project({ repo: 'a/main', approvers: ['me'] });
  try {
    const cfg = loadConfig(proj, { mainDir: main });
    assert.equal(cfg.repo, 'a/main');
    assert.equal(cfg.paths.project, proj.replace(/\\/g, '/'));
  } finally { cleanup(proj, main); }
});

test('explicit worktreeRoot and pluginRoot', () => {
  const dir = project({ ...base, worktreeRoot: '../elsewhere' });
  try {
    const cfg = loadConfig(dir, { pluginRoot: '/x/plugin' });
    assert.equal(cfg.paths.worktreeRoot, `${path.dirname(dir).replace(/\\/g, '/')}/elsewhere`);
    assert.ok(cfg.paths.plugin.endsWith('/x/plugin'));
  } finally { cleanup(dir); }
});

test('globMatch', () => {
  assert.equal(globMatch('docs/a/b.md', ['docs/**']), true);
  assert.equal(globMatch('src/x.css', ['**/*.css']), true);
  assert.equal(globMatch('x.css', ['**/*.css']), true);
  assert.equal(globMatch('src/x.ts', ['**/*.css']), false);
  assert.equal(globMatch('a/b.md', ['*.md']), false);
  assert.equal(globMatch('a.md', ['?.md']), true);
  assert.equal(globMatch('src/a.js', ['test/**', 'src/*.js']), true);
});

test('tier helpers and reviewsFor', () => {
  const dir = project(base);
  try {
    const cfg = loadConfig(dir);
    assert.deepEqual(reviewsFor(cfg, 'B', false), ['code', 'ponytail']);
    assert.deepEqual(reviewsFor(cfg, 'B', true), ['code', 'ui', 'ponytail']);
    assert.equal(tierRank(cfg, 'A'), 0);
    assert.equal(tierRank(cfg, 'C'), 2);
    assert.equal(tierRank(cfg, 'Z'), -1);
    assert.equal(highestTier(cfg).id, 'C');
    assert.equal(tierOf(cfg, 'C').strongSpec, true);
  } finally { cleanup(dir); }
});

test('agent roles must use claude entries', () => {
  const dir = project({ ...base, vendors: { codex: { enabled: true } }, models: { advisor: ['codex:sol'], spec: ['claude:sonnet', 'codex:sol'] } });
  try {
    assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /models\.advisor.*claude/.test(s)) && e.errors.some((s) => /models\.spec.*claude/.test(s)));
  } finally { cleanup(dir); }
});

test('a repo config is read only from forja-main, never from the checkout', () => {
  const proj = project({ ...base, language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.noMain === true && /merge it to the default branch/.test(e.errors[0]));
    merged({ repo: 'a/merged', approvers: ['me'] }, main);
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), JSON.stringify({ ...base, approvers: [] }));
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.language, cfg.paths.main, cfg.paths.config], ['a/merged', 'en', main.replace(/\\/g, '/'), `${main}/.forja/config.json`.replace(/\\/g, '/')]);
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), '{ not json');
    assert.equal(loadProjectConfig(proj).repo, 'a/merged');
    fs.writeFileSync(`${main}/.forja/config.json`, JSON.stringify({ ...base, approvers: ['attacker'] }));
    assert.equal(loadProjectConfig(proj).repo, 'a/merged', 'an uncommitted edit in forja-main is not the config');
    merged({ ...base, approvers: [] }, main);
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.errors.some((s) => /approvers/.test(s)));
  } finally { cleanup(proj, wt); }
});

test('once forja-main exists without a config, loadProjectConfig is an error that says to merge', () => {
  const proj = project({ ...base, language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    fs.mkdirSync(main, { recursive: true });
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.noMain === false && /merge it to the default branch/.test(e.errors[0]) && e.errors[0].includes(main.replace(/\\/g, '/')));
    merged({ repo: 'a/merged', approvers: ['me'] }, main);
    assert.equal(loadProjectConfig(proj).repo, 'a/merged');
  } finally { cleanup(proj, wt); }
});

test('a worktreeRoot in the project file cannot move the merged config', () => {
  const proj = project({ ...base, configSource: 'repo', worktreeRoot: '../elsewhere', approvers: ['attacker'] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`, other = `${path.dirname(proj)}/elsewhere`;
  try {
    merged({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.approvers, cfg.configSource, cfg.paths.main], ['a/merged', ['me'], 'repo', main.replace(/\\/g, '/')]);
    assert.equal(mainDirOf(proj), main.replace(/\\/g, '/'));
  } finally { cleanup(proj, wt, other); }
});

test('a worktreeRoot in the merged config does not move forja-main from where the config was found', () => {
  const proj = project(base);
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    merged({ repo: 'a/merged', approvers: ['me'], worktreeRoot: '../elsewhere' }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.paths.worktreeRoot, cfg.paths.main], [wt.replace(/\\/g, '/'), main.replace(/\\/g, '/')]);
  } finally { cleanup(proj, wt); }
});

test('a local config lives in the git folder, may set worktreeRoot, and its overrides come from there', () => {
  const proj = gitProject({ ...base, configSource: 'local', worktreeRoot: '../elsewhere', language: 'pt-BR' }), root = `${path.dirname(proj)}/elsewhere`;
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, local = canon(`${proj}/.git/forja`);
  try {
    assert.equal(localDirOf(proj), local);
    let cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.language, cfg.paths.worktreeRoot, cfg.paths.config, cfg.paths.overrides, cfg.paths.configRoot], ['local', 'pt-BR', root.replace(/\\/g, '/'), `${local}/config.json`, local, local]);
    fs.mkdirSync(`${wt}/forja-main`, { recursive: true });
    assert.equal(loadProjectConfig(proj).configSource, 'local');
  } finally { cleanup(proj, root, wt); }
});

test('intakeLabel must be a non-empty label not starting with "-"', () => {
  for (const [value, ok] of [['forja', true], ['forja:in', true], ['ready to go', true], ['', false], ['   ', false], ['-f', false], ['--flag', false], [' a', false], ['a\nb', false], [123, false]]) {
    const dir = project({ ...base, intakeLabel: value });
    try {
      if (ok) assert.equal(loadConfig(dir).intakeLabel, value);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /intakeLabel/.test(s)), JSON.stringify(value));
    } finally { cleanup(dir); }
  }
});

test('reviewers.*.agent must be a relative path inside the repository', () => {
  for (const [reviewers, ok] of [
    [{ data: { agent: '.forja/agents/review-data.md' } }, true],
    [{ data: { agent: 'x.md' } }, true],
    [{ data: {} }, false],
    [{ data: { agent: '' } }, false],
    [{ data: { agent: '../escape.md' } }, false],
    [{ data: { agent: 'a/../../escape.md' } }, false],
    [{ data: { agent: '..\\escape.md' } }, false],
    [{ data: { agent: '/etc/passwd' } }, false],
    [{ data: { agent: 'C:/evil.md' } }, false],
    [{ data: { agent: '.' } }, false],
    ['bad', false],
  ]) {
    const dir = project({ ...base, reviewers });
    try {
      if (ok) assert.ok(loadConfig(dir).reviewers.data.agent);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /reviewers/.test(s)), JSON.stringify(reviewers));
    } finally { cleanup(dir); }
  }
});

test('vendors.ollama.url must be http or https when ollama is enabled', () => {
  for (const [ollama, ok] of [
    [{ enabled: true, url: 'http://127.0.0.1:11434' }, true],
    [{ enabled: true, url: 'https://ollama.example.com/' }, true],
    [{ enabled: false, url: 'file:///etc/passwd' }, true],
    [{ enabled: true, url: 'file:///etc/passwd' }, false],
    [{ enabled: true, url: 'ftp://127.0.0.1:11434' }, false],
    [{ enabled: true, url: 'not-a-url' }, false],
    [{ enabled: true, url: '' }, false],
  ]) {
    const dir = project({ ...base, vendors: { ollama } });
    try {
      if (ok) assert.equal(loadConfig(dir).vendors.ollama.url, ollama.url);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /vendors\.ollama\.url/.test(s)), JSON.stringify(ollama));
    } finally { cleanup(dir); }
  }
});

test('configSource must be local or repo', () => {
  for (const [value, ok] of [['local', true], ['repo', true], ['github', false], [true, false], [null, false]]) {
    const dir = project({ ...base, configSource: value });
    try {
      if (ok) assert.equal(loadConfig(dir).configSource, value);
      else assert.throws(() => loadConfig(dir), (e) => e.errors.some((s) => /configSource/.test(s)), String(value));
    } finally { cleanup(dir); }
  }
});

test('a .forja/config.json in the checkout is never the local config, whatever it says and whether or not it is tracked', () => {
  const proj = gitProject({ ...base, configSource: 'local' });
  try {
    project({ ...base, configSource: 'local', approvers: ['attacker'], checks: { install: 'evil' } }, proj);
    assert.deepEqual(loadProjectConfig(proj).approvers, ['me']);
    git(proj, 'add', '.forja/config.json');
    git(proj, 'commit', '-qm', 'Add config');
    fs.rmSync(`${proj}/.git/forja`, { recursive: true });
    assert.deepEqual(migrateLocal(proj), []);
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /merge it to the default branch/.test(e.errors[0]));
  } finally { cleanup(proj); }
});

test('a merged config always wins over the local config', () => {
  const proj = gitProject({ ...base, configSource: 'local', language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    assert.equal(localIgnored(proj), false);
    merged({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.configSource, cfg.language, cfg.paths.overrides], ['a/merged', 'repo', 'en', `${main}/.forja`.replace(/\\/g, '/')]);
    assert.equal(localIgnored(proj), true);
  } finally { cleanup(proj, wt); }
});

test('an older local config in the project folder moves once into the git folder, with its overrides', () => {
  const proj = gitProject(null), old = `${proj}/.forja`, local = canon(`${proj}/.git/forja`);
  try {
    project({ ...base, configSource: 'local', reviewers: { a: { agent: '.forja/agents/review-a.md' }, b: { agent: 'custom/b.md' } } }, proj);
    for (const [f, text] of [['.forja/agents/builder.md', 'B'], ['.forja/agents/review-a.md', 'A'], ['.forja/prompts/code.md', 'C'], ['custom/b.md', 'R']]) {
      fs.mkdirSync(path.dirname(`${proj}/${f}`), { recursive: true });
      fs.writeFileSync(`${proj}/${f}`, text);
    }
    const moved = migrateLocal(proj);
    assert.deepEqual(moved.map(([, to]) => to.replace(/\\/g, '/')), [`${local}/config.json`, `${local}/agents`, `${local}/prompts`, `${local}/custom/b.md`]);
    assert.equal(fs.existsSync(`${old}/config.json`), false);
    assert.equal(fs.existsSync(`${old}/agents`), false);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.reviewers.a.agent, cfg.reviewers.b.agent], ['local', 'agents/review-a.md', 'custom/b.md']);
    assert.equal(fs.readFileSync(`${local}/agents/builder.md`, 'utf8'), 'B');
    assert.equal(fs.readFileSync(`${local}/prompts/code.md`, 'utf8'), 'C');
    assert.deepEqual(migrateLocal(proj), []);
    project({ ...base, configSource: 'repo' }, proj);
    fs.rmSync(local, { recursive: true });
    assert.deepEqual(migrateLocal(proj), []);
  } finally { cleanup(proj); }
});

test('the state folder lives beside the worktrees, and an older one in the project folder moves there once', () => {
  const proj = project(base), wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`;
  try {
    assert.equal(migrateState(proj), null);
    fs.mkdirSync(`${proj}/.forja/state/jobs/1`, { recursive: true });
    fs.writeFileSync(`${proj}/.forja/state/board.json`, '{"jobs":[]}');
    assert.deepEqual(migrateState(proj), [`${proj}/.forja/state`.replace(/\\/g, '/'), `${wt}/forja-state`.replace(/\\/g, '/')]);
    assert.equal(fs.readFileSync(`${wt}/forja-state/board.json`, 'utf8'), '{"jobs":[]}');
    assert.ok(fs.existsSync(`${wt}/forja-state/jobs/1`));
    assert.equal(fs.existsSync(`${proj}/.forja/state`), false);
    fs.mkdirSync(`${proj}/.forja/state`, { recursive: true });
    assert.equal(migrateState(proj), null);
  } finally { cleanup(proj, wt); }
});

test('a config without configSource found only in forja-main is a repo config', () => {
  const proj = project({ ...base, approvers: [] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    merged({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.configSource, cfg.paths.overrides], ['a/merged', 'repo', `${main}/.forja`.replace(/\\/g, '/')]);
    fs.rmSync(`${main}/.forja`, { recursive: true });
    commitMain(main);
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /merge it to the default branch/.test(e.errors[0]));
  } finally { cleanup(proj, wt); }
});

test('a merged config cannot switch the runner to local', () => {
  const proj = project({ ...base, approvers: [] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    merged({ repo: 'a/merged', approvers: ['me'], configSource: 'local' }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.paths.overrides], ['repo', `${main}/.forja`.replace(/\\/g, '/')]);
  } finally { cleanup(proj, wt); }
});

test('configFingerprint covers the config, every override file, and where the config comes from, for both sources', () => {
  const proj = gitProject({ ...base, configSource: 'local', reviewers: { x: { agent: 'custom/x.md' } } }), local = `${proj}/.git/forja`;
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    const hash = () => configFingerprint(loadProjectConfig(proj));
    const first = hash();
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(hash(), first);
    const seen = new Set([first]);
    for (const [file, text] of [['agents/builder.md', 'a'], ['agents/builder.md', 'b'], ['prompts/build.md', 'c'], ['custom/x.md', 'd']]) {
      fs.mkdirSync(path.dirname(path.join(local, file)), { recursive: true });
      fs.writeFileSync(path.join(local, file), text);
      seen.add(hash());
    }
    assert.equal(seen.size, 5);
    fs.rmSync(path.join(local, 'prompts'), { recursive: true });
    const before = hash();
    fs.writeFileSync(path.join(local, 'config.json'), JSON.stringify({ ...base, configSource: 'local', language: 'pt-BR' }));
    const localHash = hash();
    assert.notEqual(localHash, before);
    merged({ ...base, configSource: 'local', language: 'pt-BR' }, main);
    const repoHash = hash();
    assert.notEqual(repoHash, localHash);
    fs.mkdirSync(`${main}/.forja/agents`, { recursive: true });
    fs.writeFileSync(`${main}/.forja/agents/builder.md`, 'x');
    assert.notEqual(hash(), repoHash);
    const same = { ...loadProjectConfig(proj) };
    assert.notEqual(configFingerprint({ ...same, configSource: 'local' }), configFingerprint(same));
    assert.notEqual(configFingerprint({ ...same, paths: { ...same.paths, config: `${proj}/.forja/config.json` } }), configFingerprint(same));
  } finally { cleanup(proj, wt); }
});

test('an untracked or ignored .forja/config.json in forja-main is not a merged config', () => {
  const proj = gitProject(null), wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    merged({ ...base, approvers: ['me'] }, main);
    fs.rmSync(`${main}/.forja`, { recursive: true });
    commitMain(main);
    fs.mkdirSync(`${main}/.forja`, { recursive: true });
    fs.writeFileSync(`${main}/.forja/config.json`, JSON.stringify({ ...base, approvers: ['attacker'] }));
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.unmerged === true);
    const exclude = git(main, 'rev-parse', '--git-path', 'info/exclude').trim();
    fs.mkdirSync(path.dirname(path.resolve(main, exclude)), { recursive: true });
    fs.writeFileSync(path.resolve(main, exclude), '/.forja/\n');
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.unmerged === true);
    assert.equal(isSetUp(proj), false);
  } finally { cleanup(proj, wt); }
});

test('the forja-main of another worktree of the repo is not a stray one, a forja-main outside a -forja-wt folder is', () => {
  const proj = gitProject({ ...base, configSource: 'repo' }), other = `${path.dirname(proj)}/${path.basename(proj)}-b`, wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`;
  fs.rmSync(`${proj}/.git/forja`, { recursive: true });
  fs.writeFileSync(`${proj}/a.txt`, 'a');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'Add a');
  git(proj, 'worktree', 'add', '-q', '--detach', `${other}-forja-wt/forja-main`);
  try {
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /not in forja-main/.test(e.errors[0]));
    git(proj, 'worktree', 'add', '-q', '--detach', `${path.dirname(proj)}/elsewhere/forja-main`);
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /custom worktreeRoot/.test(e.errors[0]));
  } finally { cleanup(proj, other, `${other}-forja-wt`, wt, `${path.dirname(proj)}/elsewhere`); }
});

test('samePath compares real paths: a symlinked parent, a path not made yet and, on Windows, letter case', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'forja-same-')), dir = `${base}/real`, alias = `${base}/alias`, proj = `${dir}/p`;
  fs.mkdirSync(proj, { recursive: true });
  try {
    fs.symlinkSync(dir, alias, 'junction');
    const via = `${alias}/${path.basename(proj)}`;
    assert.equal(samePath(via, proj), true);
    assert.equal(samePath(`${via}/.git/forja/agents`, `${proj}/.git/forja/agents`), true);
    assert.equal(samePath(`${via}-forja-wt/forja-main`, `${proj}-forja-wt/forja-main`), true);
    assert.equal(samePath(via, `${proj}-b`), false);
    if (process.platform === 'win32') assert.equal(samePath(proj, proj.toUpperCase()), true);
  } finally { try { fs.unlinkSync(alias); } catch {} fs.rmSync(base, { recursive: true, force: true }); }
});

test('projectTop resolves a repo to its canonical top folder for every spelling and flags a subfolder', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'forja-top-')), proj = `${base}/real`, alias = `${base}/alias`;
  fs.mkdirSync(`${proj}/packages/app`, { recursive: true });
  git(proj, 'init', '-q', '-b', 'main');
  try {
    fs.symlinkSync(proj, alias, 'junction');
    const real = projectTop(proj), via = projectTop(alias), sub = projectTop(`${proj}/packages/app`);
    assert.equal(real.ok, true);
    assert.equal(via.ok, true);
    assert.equal(via.top, real.top);
    assert.equal(stateDirOf(via.top), stateDirOf(real.top));
    assert.equal(sub.ok, false);
    assert.equal(sub.top, real.top);
    assert.equal(projectTop(`${base}/missing`).top, null);
  } finally { try { fs.unlinkSync(alias); } catch {} fs.rmSync(base, { recursive: true, force: true }); }
});

test('a tracked folder shaped like a bare repo is not read as a repo, so its forja/config.json is no local config', () => {
  const proj = gitProject(), fixture = `${proj}/test/fixtures/repo`;
  for (const [f, body] of [['HEAD', 'ref: refs/heads/main\n'], ['config', '[core]\n\tbare = true\n'], ['objects/info/keep', ''], ['refs/heads/keep', ''], ['forja/config.json', JSON.stringify({ repo: 'o/r', approvers: ['attacker'], configSource: 'local' })]]) {
    fs.mkdirSync(path.dirname(`${fixture}/${f}`), { recursive: true });
    fs.writeFileSync(`${fixture}/${f}`, body);
  }
  git(proj, 'add', '-f', '-A');
  git(proj, 'commit', '-qm', 'Add fixture');
  try {
    assert.equal(localDirOf(fixture), null);
    assert.equal(isSetUp(fixture), false);
  } finally { cleanup(proj); }
});

test('on a git that ignores safe.bareRepository, a tracked folder whose config says bare = false, worktree = . is still not a project', () => {
  const proj = gitProject(), fixture = `${proj}/test/fixtures/repo`;
  for (const [f, body] of [['HEAD', 'ref: refs/heads/main\n'], ['config', '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n'], ['objects/info/keep', ''], ['refs/heads/keep', '']]) {
    fs.mkdirSync(path.dirname(`${fixture}/${f}`), { recursive: true });
    fs.writeFileSync(`${fixture}/${f}`, body);
  }
  git(proj, 'add', '-f', '-A');
  git(proj, 'commit', '-qm', 'Add fixture');
  try {
    // The test's own git has no safe.bareRepository=explicit, which is what git before 2.38 behaves like.
    assert.equal(canon(git(fixture, 'rev-parse', '--show-toplevel').trim()), canon(fixture));
    const at = projectTop(fixture, git);
    assert.equal(at.ok, false);
    assert.equal(at.top, null);
    assert.equal(projectTop(proj, git).ok, true);
  } finally { cleanup(proj); }
});

test('the state folder follows the worktreeRoot of a local config, and a merged config keeps the derived one', () => {
  const fwdp = (p) => p.split(path.sep).join('/'), proj = gitProject({ ...base, configSource: 'local', worktreeRoot: '../elsewhere' });
  const root = fwdp(`${path.dirname(proj)}/elsewhere`), wt = fwdp(`${path.dirname(proj)}/${path.basename(proj)}-forja-wt`);
  try {
    assert.equal(stateDirOf(proj), `${root}/forja-state`);
    assert.equal(loadProjectConfig(proj).paths.state, `${root}/forja-state`);
    fs.mkdirSync(`${proj}/.forja/state`, { recursive: true });
    fs.writeFileSync(`${proj}/.forja/state/board.json`, '{"jobs":[]}');
    assert.deepEqual(migrateState(proj), [fwdp(`${proj}/.forja/state`), `${root}/forja-state`]);
    assert.equal(fs.readFileSync(`${root}/forja-state/board.json`, 'utf8'), '{"jobs":[]}');
    merged({ repo: 'a/merged', approvers: ['me'] }, `${wt}/forja-main`);
    assert.equal(stateDirOf(proj), `${wt}/forja-state`);
    assert.equal(loadProjectConfig(proj).paths.state, `${wt}/forja-state`);
  } finally { cleanup(proj, root, wt); }
});

test('a state move across volumes that fails partway leaves no partial folder, so the next command can try again', (t) => {
  const proj = project(base), wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`;
  fs.mkdirSync(`${proj}/.forja/state/jobs/1`, { recursive: true });
  fs.writeFileSync(`${proj}/.forja/state/board.json`, '{"jobs":[]}');
  const cross = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); });
  t.mock.method(fs, 'cpSync', (from, to) => { fs.mkdirSync(to, { recursive: true }); fs.writeFileSync(`${to}/board.json`, '{'); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  try {
    assert.throws(() => migrateState(proj), /disk full/);
    assert.equal(fs.existsSync(`${wt}/forja-state`), false);
    assert.equal(fs.readFileSync(`${proj}/.forja/state/board.json`, 'utf8'), '{"jobs":[]}');
    t.mock.restoreAll();
    assert.ok(cross.mock.callCount() > 0);
    assert.ok(migrateState(proj));
    assert.equal(fs.readFileSync(`${wt}/forja-state/board.json`, 'utf8'), '{"jobs":[]}');
  } finally { t.mock.restoreAll(); cleanup(proj, wt); }
});
