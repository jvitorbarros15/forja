import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROTECTED, reviewerAgentPath } from './config.mjs';

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const fwd = (p) => p.replace(/\\/g, '/');
const gitRule = (...subs) => subs.map((s) => `Bash(git ${s}:*)`);
const READ = ['Read', 'Grep', 'Glob'];
const DENY = ['WebFetch', 'WebSearch', 'Bash(git * --output*)', 'Bash(git * -O*)', 'Bash(git * --open-files-in-pager*)'];
const MARKED = /^\W*VERDICT:/m;
const reviewOut = (kind) => (j) => `round-${j.round}/review-${kind}.md`;

const BUILTIN = {
  spec: { slot: 'spec', out: () => 'spec.md', start: /^\W*(ESCALATE|TIER):/m, base: [...READ, ...gitRule('log', 'show', 'ls-files')], checks: ['typecheck', 'test', 'build'], grant: false },
  builder: { slot: 'builder', out: () => 'builder.md', start: /^\W*(DONE|STUCK)\b/im, base: [...READ, 'Edit(./**)', 'Write(./**)', ...gitRule('diff', 'status')], checks: ['test', 'typecheck'] },
  approver: { slot: 'approver', out: () => 'decision.md', start: /^\W*(APPROVE|ESCALATE)\W*\r?\n\W*Tier:/m, base: READ, checks: ['test'] },
  advisor: { slot: 'advisor', out: () => 'advice.md', start: /^\W*REC:/m, base: READ, checks: ['test'] },
  'review-code': { slot: 'code', out: reviewOut('code'), start: MARKED, base: READ, checks: ['test'] },
  'review-ui': { slot: 'ui', out: reviewOut('ui'), start: MARKED, base: READ, checks: [] },
  'review-ponytail': { slot: 'ponytail', out: reviewOut('ponytail'), start: MARKED, base: READ, checks: ['test'] },
  'review-security': { slot: 'security', out: reviewOut('security'), start: MARKED, base: READ, checks: ['test'] },
};

const parse = (text) => {
  const t = text.replace(/^﻿/, '');
  const [, head = '', body = t] = t.match(FM) ?? [];
  return { head, body };
};
const skillsOf = (head) => (head.match(/^skills:(.*)$/m)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const skillFilesOf = (head) => (head.match(/^skillFiles:(.*)$/m)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const section = (text, title) => {
  const lines = text.split(/\r?\n/);
  const level = (l) => l.match(/^(#+)\s/)?.[1].length ?? 0;
  const at = lines.findIndex((l) => level(l) && l.replace(/^#+\s+/, '').trim() === title);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && level(l) && level(l) <= level(lines[at]));
  return lines.slice(at, end < 0 ? undefined : end).join('\n').trim();
};
const setChecks = (cfg, names) => names.filter((n) => cfg.checks[n]).map((n) => [n, cfg.checks[n]]);

export function roles(cfg) {
  const { overrides, configRoot, plugin } = cfg.paths;
  const deny = [...DENY, ...cfg.privacy.denyRead.map((g) => `Read(${g})`)];
  const readOnlyDeny = [...deny, 'Edit(./**)', 'Write(./**)'];
  const builderDeny = [...deny, ...[...PROTECTED, '.git', '.git/**'].flatMap((p) => [`Edit(./${p})`, `Write(./${p})`])];
  const out = {};
  const add = (name, def, template, extra = []) => {
    const checks = def.checks ?? [];
    out[name] = {
      name, slot: def.slot, out: def.out, start: def.start, reviewer: name.startsWith('review-'), template,
      skills: fs.existsSync(template) ? skillsOf(parse(fs.readFileSync(template, 'utf8')).head) : [],
      skillFiles: fs.existsSync(template) ? skillFilesOf(parse(fs.readFileSync(template, 'utf8')).head) : [],
      checks,
      allow: () => [...(def.base ?? READ), ...extra, ...(def.grant === false ? [] : setChecks(cfg, checks).map(([, c]) => `Bash(${c})`))],
      deny: name === 'builder' ? builderDeny : readOnlyDeny,
    };
  };
  for (const [name, def] of Object.entries(BUILTIN)) {
    const override = `${overrides}/agents/${name}.md`;
    add(name, def, fs.existsSync(override) ? override : `${plugin}/agents/${name}.md`);
  }
  for (const [kind, r] of Object.entries(cfg.reviewers ?? {})) {
    const name = `review-${kind}`, template = reviewerAgentPath(configRoot, r?.agent, true);
    if (!template) throw new Error(`reviewers.${kind}.agent must be a relative path inside the repository`);
    add(name, { slot: kind, out: reviewOut(kind), start: MARKED }, template, r.allow ?? []);
    out[name].skills = [...new Set([...out[name].skills, ...(r.skills ?? [])])];
  }
  return out;
}

export function renderAgent(cfg, role, homeDir = os.homedir()) {
  const { body: raw } = parse(fs.readFileSync(role.template, 'utf8'));
  const checks = setChecks(cfg, role.checks);
  const fill = {
    privacyRules: [...cfg.privacy.promptRules.map((r) => `- ${r}`), ...(cfg.privacy.denyRead.length ? [`- Never read files matching: ${cfg.privacy.denyRead.join(', ')}`] : [])].join('\n'),
    tiers: cfg.tiers.map((t) => `- ${t.id}: ${t.describe} [${t.paths?.length ? `paths: ${t.paths.join(', ')}; ` : ''}approval: ${t.approval}]`).join('\n'),
    checks: checks.length ? [...checks.map(([n, c]) => `- ${n}: ${c}`), '- Run a check exactly as written above, from your current folder: no cd, pipes, redirects, extra flags or && chains, or it is denied.'].join('\n') : '- none: you run no commands',
    commitGuidance: `${cfg.commit.guidance} Subjects must match ${cfg.commit.pattern}`,
    language: cfg.language,
  };
  const body = raw.replace(/\{\{(\w+)\}\}/g, (m, k) => fill[k] ?? m).trim();
  if (!body) throw new Error(`no agent body for ${role.name}`);
  const skillDirs = [];
  const text = role.skills.map((k) => {
    const dir = [`${cfg.paths.plugin}/skills/${k}`, `${fwd(homeDir)}/.claude/skills/${k}`].find((d) => fs.existsSync(`${d}/SKILL.md`));
    if (!dir) throw new Error(`skill ${k} missing for ${role.name}`);
    skillDirs.push(dir);
    const s = fs.readFileSync(`${dir}/SKILL.md`, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    return `\n\n## Skill: ${k} (its reference files are in ${dir})\n\n${s}`;
  }).join('');
  const root = path.resolve(`${cfg.paths.plugin}/skills`);
  const files = role.skillFiles.map((ref) => {
    const [rel, title] = ref.split('#');
    const file = path.resolve(root, rel);
    if (path.isAbsolute(rel) || !file.startsWith(root + path.sep) || !fs.existsSync(file)) throw new Error(`skill file ${rel} missing or outside the plugin skills for ${role.name}`);
    const raw = fs.readFileSync(file, 'utf8').trim();
    const s = title === undefined ? raw : section(raw, title.trim());
    if (!s) throw new Error(`skill file ${ref} has no such section for ${role.name}`);
    return `\n\n## Skill file: ${ref}\n\n${s}`;
  }).join('');
  return { body: body + text + files, skillDirs };
}
