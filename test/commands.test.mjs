import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const COMMANDS = ['setup', 'start', 'stop', 'status', 'doctor'];

test('every command has frontmatter and references cli.mjs with CLAUDE_PLUGIN_ROOT', () => {
  for (const name of COMMANDS) {
    const text = read(`commands/${name}.md`);
    assert.match(text, /^---\ndescription: .+\nallowed-tools: .+\n---/, `${name} frontmatter`);
    assert.doesNotMatch(text, /Bash\(node:\*\)/, `${name} grants any node command`);
    assert.match(text, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/engine\/cli\.mjs" /, `${name} cli call`);
  }
  for (const name of ['start', 'stop', 'status', 'doctor']) {
    assert.match(read(`commands/${name}.md`), new RegExp(`cli\\.mjs" ${name} --project "\\$PWD"`), `${name} subcommand`);
  }
});

test('setup runs detect, init and doctor through cli.mjs', () => {
  const text = read('commands/setup.md');
  assert.match(text, /cli\.mjs" detect --project "\$PWD"/);
  assert.match(text, /cli\.mjs" init --project "\$PWD" --answers-file <path>/);
  assert.match(text, /cli\.mjs" doctor --project "\$PWD"/);
});

test('setup asks one question at a time and explains tier approval', () => {
  const text = read('commands/setup.md');
  assert.match(text, /one question at a time/i);
  assert.match(text, /owner approval/i);
  assert.match(text, /auto-merge/i);
  assert.match(text, /paths/);
});

test('setup opens with Quick setup or Customize, and quick setup keeps owner approval', () => {
  const text = read('commands/setup.md');
  assert.ok(text.indexOf('Setup mode, always the first question') < text.indexOf('- Repo:'));
  assert.match(text, /\*\*Quick setup\*\* or \*\*Customize\*\*/);
  assert.match(text, /Quick setup uses Claude only, owner approval on every tier, the detected checks[^\n]*detected default branch/);
});

test('bundled skills have LICENSE files and are listed in THIRD_PARTY.md', () => {
  for (const dir of ['security-audit', 'ponytail-review']) {
    assert.ok(existsSync(join(root, 'skills', dir, 'LICENSE')), `${dir} LICENSE`);
    assert.match(read(`skills/${dir}/LICENSE`), /MIT License/);
    assert.match(read('THIRD_PARTY.md'), new RegExp(dir));
  }
  assert.ok(existsSync(join(root, 'skills/security-audit/SKILL.md')));
  assert.ok(existsSync(join(root, 'skills/ponytail-review/SKILL.md')));
  assert.ok(existsSync(join(root, 'skills/forja/SKILL.md')));
});

test('impeccable is bundled with its Apache license and listed in THIRD_PARTY.md', () => {
  assert.match(read('skills/impeccable/LICENSE'), /Apache License\s+Version 2\.0, January 2004/);
  assert.match(read('skills/impeccable/LICENSE'), /END OF TERMS AND CONDITIONS/);
  assert.match(read('skills/impeccable/SKILL.md'), /^---\r?\nname: impeccable\r?\n[\s\S]*?version: 4\.8\.0/);
  for (const f of ['critique', 'audit']) assert.ok(existsSync(join(root, `skills/impeccable/reference/${f}.md`)), f);
  assert.match(read('THIRD_PARTY.md'), /\| impeccable \|[^\n]*Apache-2\.0[^\n]*github\.com\/pbakaus\/impeccable/);
  assert.match(read('THIRD_PARTY.md'), /ui-ux-pro-max[^\n]*MIT[^\n]*Copyright \(c\) 2024 Next Level Builder[^\n]*github\.com\/nextlevelbuilder\/ui-ux-pro-max-skill/);
  assert.match(read('THIRD_PARTY.md'), /adapted from/);
  assert.ok(!existsSync(join(root, 'skills/ui-ux-pro-max')));
});

test('every review agent and prompt limits later rounds to the previous findings and their regressions', () => {
  for (const f of ['agents/review-code.md', 'agents/review-ponytail.md', 'agents/review-security.md', 'agents/review-ui.md', 'engine/prompts/code.md', 'engine/prompts/ui.md']) {
    assert.match(read(f), /Later rounds:[^\n]*re-review[^\n]*introduced; never style, naming or taste/, f);
  }
  for (const f of ['engine/prompts/code.md', 'engine/prompts/ui.md']) assert.match(read(f), /\{\{previous\}\}/, f);
});

test('the vendors setup asks about are the optional vendor CLIs detect looks for, and the config knows each', async () => {
  const { DEFAULTS } = await import('../engine/config.mjs');
  const line = read('commands/setup.md').split('\n').find(l => l.includes('Vendors:')), asked = [...line.matchAll(/`(\w+)`/g)].map(m => m[1]);
  assert.deepEqual(asked, ['codex', 'gemini', 'agy', 'ollama']);
  assert.deepEqual(Object.keys(DEFAULTS.vendors), asked);
});

test('setup offers a local triage model and asks before any ollama pull, with only the two ollama patterns allowed', () => {
  const text = read('commands/setup.md'), tools = text.match(/^allowed-tools: (.+)$/m)[1].split(', ');
  assert.deepEqual(tools.slice(-2), ['Bash(ollama pull:*)', 'Bash(ollama list:*)']);
  assert.match(text, /ollama\.recommend/);
  assert.match(text, /Never run `ollama pull` without that yes/);
  assert.match(text, /separate, explicit confirmation[^\n]*download size/);
  assert.match(text, /triage can only raise a tier/);
  assert.match(text, /Quick setup[^\n]*optional Ollama triage offer/);
  assert.match(text, /"triageModel": "<tag>"/);
  assert.ok(text.indexOf('explicit confirmation') < text.indexOf('run `ollama pull <tag>`'));
});

const CLI = 'node "${CLAUDE_PLUGIN_ROOT}/engine/cli.mjs"';
const GRANTS = { setup: ['detect', 'init', 'doctor'], start: ['start'], stop: ['stop'], status: ['status'], doctor: ['doctor'] };
const grants = (name) => read(`commands/${name}.md`).match(/^allowed-tools: (.+)$/m)[1].split(/, (?=Bash\()/);

test('every command grants only its own CLI subcommands, never the whole CLI', () => {
  for (const name of COMMANDS) {
    const subs = [];
    for (const g of grants(name)) {
      if (/^Bash\(ollama (pull|list):\*\)$/.test(g)) { assert.equal(name, 'setup', `${name} grants ollama`); continue; }
      const m = g.match(/^Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/engine\/cli\.mjs" (\w+):\*\)$/);
      assert.ok(m, `${name}: "${g}" is not a single CLI subcommand`);
      subs.push(m[1]);
    }
    assert.deepEqual(subs, GRANTS[name], `${name} grants`);
  }
  for (const [sub, only] of [['init', 'setup'], ['start', 'start']]) {
    assert.deepEqual(COMMANDS.filter((n) => grants(n).some((g) => g.includes(`cli.mjs" ${sub}:`))), [only], `who can run ${sub}`);
  }
});

test('every CLI call in a command body is covered by that command\'s grants', () => {
  for (const name of COMMANDS) {
    const calls = [...read(`commands/${name}.md`).matchAll(/node "\$\{CLAUDE_PLUGIN_ROOT\}\/engine\/cli\.mjs" (\w+)/g)].map((m) => m[1]);
    assert.ok(calls.length, `${name} calls the CLI`);
    for (const sub of calls) assert.ok(grants(name).includes(`Bash(${CLI} ${sub}:*)`), `${name} runs ${sub} without a grant`);
  }
});
