import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, loadConfig, loadProjectConfig, localFingerprint, localIgnored, mainDirOf, ConfigError, globMatch, reviewsFor, tierRank, highestTier, tierOf, PROTECTED } from '../engine/config.mjs';

function project(config, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forja-cfg-'))) {
  fs.mkdirSync(path.join(dir, '.forja'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.forja', 'config.json'), JSON.stringify(config));
  return dir;
}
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
    assert.equal(cfg.paths.state, `${cfg.paths.project}/.forja/state`);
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

test('loadProjectConfig reads the checkout only until forja-main exists, then the merged config alone', () => {
  const proj = project({ ...base, language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    assert.equal(loadProjectConfig(proj).language, 'pt-BR');
    project({ repo: 'a/merged', approvers: ['me'] }, main);
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), JSON.stringify({ ...base, approvers: [] }));
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.language, cfg.paths.main], ['a/merged', 'en', main.replace(/\\/g, '/')]);
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), '{ not json');
    assert.equal(loadProjectConfig(proj).repo, 'a/merged');
    fs.writeFileSync(`${main}/.forja/config.json`, JSON.stringify({ ...base, approvers: [] }));
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && e.errors.some((s) => /approvers/.test(s)));
  } finally { cleanup(proj, wt); }
});

test('once forja-main exists without a config, loadProjectConfig is an error that says to merge; fallback still reads the checkout', () => {
  const proj = project({ ...base, language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    assert.equal(loadProjectConfig(proj).language, 'pt-BR');
    fs.mkdirSync(main, { recursive: true });
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /merge it to the default branch/.test(e.errors[0]) && e.errors[0].includes(main.replace(/\\/g, '/')));
    assert.equal(loadProjectConfig(proj, { fallback: true }).language, 'pt-BR');
    project({ repo: 'a/merged', approvers: ['me'] }, main);
    assert.equal(loadProjectConfig(proj).repo, 'a/merged');
  } finally { cleanup(proj, wt); }
});

test('a worktreeRoot in the project file cannot move the merged config', () => {
  const proj = project({ ...base, configSource: 'repo', worktreeRoot: '../elsewhere', approvers: ['attacker'] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`, other = `${path.dirname(proj)}/elsewhere`;
  try {
    project({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.approvers, cfg.configSource, cfg.paths.main], ['a/merged', ['me'], 'repo', main.replace(/\\/g, '/')]);
    assert.equal(mainDirOf(proj), main.replace(/\\/g, '/'));
  } finally { cleanup(proj, wt, other); }
});

test('a worktreeRoot in the merged config does not move forja-main from where the config was found', () => {
  const proj = project(base);
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    project({ repo: 'a/merged', approvers: ['me'], worktreeRoot: '../elsewhere' }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.paths.worktreeRoot, cfg.paths.main], [wt.replace(/\\/g, '/'), main.replace(/\\/g, '/')]);
  } finally { cleanup(proj, wt); }
});

test('a local config may still set worktreeRoot when no merged config exists', () => {
  const proj = project({ ...base, configSource: 'local', worktreeRoot: '../elsewhere' }), root = `${path.dirname(proj)}/elsewhere`;
  try {
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.paths.worktreeRoot], ['local', root.replace(/\\/g, '/')]);
  } finally { cleanup(proj, root); }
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

test('a local config loads from the checkout when forja-main has no config, and overrides come from the checkout', () => {
  const proj = project({ ...base, configSource: 'local', language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    let cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.language, cfg.paths.overrides], ['local', 'pt-BR', proj.replace(/\\/g, '/')]);
    fs.mkdirSync(main, { recursive: true });
    cfg = loadProjectConfig(proj);
    assert.equal(cfg.configSource, 'local');
  } finally { cleanup(proj, wt); }
});

test('a merged config always wins over a local file in the project folder', () => {
  const proj = project({ ...base, configSource: 'local', language: 'pt-BR' });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    assert.equal(localIgnored(proj), false);
    project({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.configSource, cfg.language, cfg.paths.overrides], ['a/merged', 'repo', 'en', main.replace(/\\/g, '/')]);
    assert.equal(loadProjectConfig(proj, { fallback: true }).repo, 'a/merged');
    assert.equal(localIgnored(proj), true);
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), '{ not json');
    assert.equal(loadProjectConfig(proj).repo, 'a/merged');
    assert.equal(localIgnored(proj), false);
  } finally { cleanup(proj, wt); }
});

test('a broken project file errors instead of falling back to forja-main when none is merged', () => {
  const proj = project(base);
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    fs.mkdirSync(main, { recursive: true });
    for (const text of ['{ not json', JSON.stringify({ ...base, configSource: 'Local' })]) {
      fs.writeFileSync(path.join(proj, '.forja', 'config.json'), text);
      for (const fallback of [false, true]) assert.throws(() => loadProjectConfig(proj, { fallback }), ConfigError, text);
    }
  } finally { cleanup(proj, wt); }
});

test('a config without configSource found only in forja-main is a repo config', () => {
  const proj = project({ ...base, approvers: [] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    project({ repo: 'a/merged', approvers: ['me'] }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.repo, cfg.configSource, cfg.paths.overrides], ['a/merged', 'repo', main.replace(/\\/g, '/')]);
    fs.rmSync(`${main}/.forja`, { recursive: true });
    assert.throws(() => loadProjectConfig(proj), (e) => e instanceof ConfigError && /merge it to the default branch/.test(e.errors[0]));
  } finally { cleanup(proj, wt); }
});

test('a merged config cannot switch the runner to local', () => {
  const proj = project({ ...base, approvers: [] });
  const wt = `${path.dirname(proj)}/${path.basename(proj)}-forja-wt`, main = `${wt}/forja-main`;
  try {
    project({ repo: 'a/merged', approvers: ['me'], configSource: 'local' }, main);
    const cfg = loadProjectConfig(proj);
    assert.deepEqual([cfg.configSource, cfg.paths.overrides], ['repo', main.replace(/\\/g, '/')]);
  } finally { cleanup(proj, wt); }
});

test('localFingerprint covers the local config and every override file, and is null for a repo config', () => {
  const proj = project({ ...base, configSource: 'local', reviewers: { x: { agent: 'custom/x.md' } } });
  try {
    const hash = () => localFingerprint(loadProjectConfig(proj));
    const first = hash();
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(hash(), first);
    const seen = new Set([first]);
    for (const [file, text] of [['.forja/agents/builder.md', 'a'], ['.forja/agents/builder.md', 'b'], ['.forja/prompts/build.md', 'c'], ['custom/x.md', 'd']]) {
      fs.mkdirSync(path.dirname(path.join(proj, file)), { recursive: true });
      fs.writeFileSync(path.join(proj, file), text);
      seen.add(hash());
    }
    assert.equal(seen.size, 5);
    fs.rmSync(path.join(proj, '.forja/prompts'), { recursive: true });
    const before = hash();
    fs.writeFileSync(path.join(proj, '.forja', 'config.json'), JSON.stringify({ ...base, configSource: 'local', language: 'pt-BR' }));
    assert.notEqual(localFingerprint(loadProjectConfig(proj)), before);
    assert.equal(localFingerprint(loadConfig(project(base))), null);
  } finally { cleanup(proj); }
});
