---
name: forja
description: How to use and customize Forja, the issue-to-PR software factory. Use when the user asks how to change Forja's tiers, model chains, reviewers, agent or prompt overrides, privacy rules, or config.
---

# Forja

Forja turns a labeled GitHub issue into a spec, a build in its own worktree, reviews by a different model than the builder, an owner approval, a PR and a merge. The owner works from a local dashboard and PR comments (`/approve`, `/redo`). On the dashboard, Stop and remove stops an open job, closes its PR, strips the `forja` and `forja:*` labels and keeps the issue open; labeling it again starts a fresh job.

The engine never touches the user's working copy. It works in `<worktreeRoot>/forja-main` and `<worktreeRoot>/forja-<issue>`. The config has two sources, set by `configSource`. `"local"` (the default `/forja:setup` writes) lives in the repo's git folder: `.git/forja/config.json`, with agent and prompt overrides in `.git/forja/agents/` and `.git/forja/prompts/`; a checkout, merge or pull never writes there, and nothing is committed. `"repo"` loads config and overrides from `forja-main`, so only merged changes apply; a missing `.forja/config.json` there is an error ("commit it and merge it to the default branch"). The checkout's `.forja/config.json` is never the config: only `/forja:doctor` reads it, before the first `/forja:start` has created `forja-main`, and runs nothing from it. A config file without `configSource` that exists only in `forja-main` is a repo config. Forja's state (board, jobs, logs) is in `<parent>/<project>-forja-wt/forja-state`. Edit the local config, or for a repo config `.forja/config.json` merged to main; then run `/forja:doctor`, which prints the active source and file.

## Config file

A local config is `<repo>/.git/forja/config.json`; a repo config is `<repo>/.forja/config.json`, read once merged to the default branch. Required keys are `repo` and a non-empty `approvers` list. `configSource` is `"local"` or `"repo"` (default `"repo"` when the key is absent; setup writes `"local"` unless the user chooses GitHub). Every other key is optional. Missing keys come from the defaults in `engine/config.mjs`. Only the keys you change need to appear. Objects merge key by key, but arrays (`tiers`, `paths`, chains, `approvers`) replace the default completely, so copy the whole array when you change one.

## Tiers

Each tier sets the path rule, the reviews and the approval.

```json
{
  "tiers": [
    { "id": "A", "describe": "docs and tests only",
      "paths": ["test/**", "docs/**", "**/*.md"],
      "reviews": ["code"], "approval": "auto", "autoDeploy": false },
    { "id": "B", "describe": "app logic and UI",
      "reviews": ["code", "ui?", "ponytail"], "approval": "owner", "autoDeploy": false },
    { "id": "C", "describe": "auth, payments, migrations, deploy or CI",
      "reviews": ["code", "ponytail", "security"], "approval": "owner", "autoDeploy": false,
      "strongSpec": true, "strongApprover": true }
  ]
}
```

- Every default tier starts at `approval: "owner"`, so a person approves each change.
- `approval: "auto"` and `autoDeploy: true` are valid only on a tier with a non-empty `paths`. Validation rejects them otherwise.
- `paths` is a hard limit. A build whose diff touches a file outside its tier's `paths` fails.
- Tiers are ordered. The highest tier is the last one in the array.
- `describe` text is shown to the spec agent and on the dashboard.
- A review name ending in `?` (`ui?`) runs only when the builder reports UI changes. The Claude `ui` review applies the bundled impeccable skill and a critical UX checklist to the screenshots, and adds a scored table in the project language that the dashboard shows; the table never changes the verdict.
- `strongSpec` and `strongApprover` switch the spec and approver to the `specStrong` and `approverStrong` chains.

## Model chains

Chains are ordered lists of `vendor:model`. The first usable entry wins. Other vendors need `vendors.<name>.enabled: true`.

```json
{
  "models": {
    "spec": ["claude:sonnet"],
    "specStrong": ["claude:opus"],
    "build": { "exact": ["local:exact"], "small": ["claude:haiku"], "medium": ["claude:sonnet"], "hard": ["claude:opus"] },
    "buildEscalation": ["exact", "small", "medium", "hard"],
    "review": { "code": ["claude:sonnet"], "ui": ["claude:sonnet"], "ponytail": ["claude:sonnet"], "security": ["claude:opus"] },
    "goldfish": ["codex:sol"],
    "approver": ["claude:sonnet"],
    "approverStrong": ["claude:opus"],
    "advisor": ["claude:sonnet"]
  }
}
```

- `build` is a ladder. A failed build escalates one rung through `buildEscalation`.
- Reviews prefer a different vendor from the builder. With Claude only, a review uses a different model from the builder, or the builder's model in a fresh context when the chain runs out.
- `goldfish` runs only with a non-Claude entry (an enabled external vendor such as `codex` or `gemini`). Without one, including in the default Claude-only config, the blind check is skipped.
- `spec`, `specStrong`, `approver`, `approverStrong` and `advisor` must use `claude:` entries because they run as Claude agents.

## Vendors

```json
{
  "vendors": {
    "codex": { "enabled": true, "bin": "codex" },
    "ollama": { "enabled": true, "url": "http://127.0.0.1:11434", "triageModel": "qwen2.5:3b" }
  }
}
```

All vendors are off by default. Ollama triage can only raise a tier, never lower it. A small instruct model is enough (`qwen2.5:3b`, or `qwen2.5:7b` on 16 GB or more); `/forja:setup` recommends one from `detect`'s `machine` block and asks before any `ollama pull`, and `/forja:doctor` warns when `triageModel` is not in `ollama list`.

## Reviewers (custom review kinds)

Add a review kind with its own agent, skills and allowed commands. Then name it in a tier's `reviews`.

```json
{
  "reviewers": {
    "data": {
      "agent": ".forja/agents/review-data.md",
      "skills": [],
      "allow": ["Bash(npm run -s build:full:*)"]
    }
  },
  "tiers": [
    { "id": "B", "describe": "app logic", "reviews": ["code", "data"], "approval": "owner" }
  ]
}
```

- A review kind must exist in `models.review` (built-in) or in `reviewers` (custom). Validation fails otherwise.
- `skills` lists installed skills by name. The bundled ones are `ponytail-review` and `security-audit`. Skills resolve from the plugin's `skills/` first, then from `~/.claude/skills`.
- `allow` adds to the read-only tools a reviewer gets.
- `deferredReviews` lists kinds whose reviews wait until the others pass. Default: `["ponytail", "security"]`.

## Agent and prompt overrides

Override a plugin agent with a file. With a local config Forja reads it from `.git/forja/agents/` and `.git/forja/prompts/`, and a custom reviewer's `agent` path is relative to `.git/forja/` (for example `agents/review-data.md`). With a repo config it reads `.forja/agents/` and `.forja/prompts/` from `forja-main`, only after they are merged to main, and `agent` paths are relative to the repo.

- `agents/<role>.md` replaces the agent template for one role: `spec`, `builder`, `approver`, `advisor`, `review-code`, `review-ui`, `review-ponytail`, `review-security`, or a custom reviewer's agent file.
- `prompts/<code|ui|build|goldfish>.md` replaces the prompt that external vendors receive for that step.

Copy the plugin's template as a starting point, then change only what the project needs.

## Checks

```json
{
  "checks": {
    "install": "npm ci",
    "typecheck": "npm run -s typecheck",
    "test": "npm test",
    "build": null,
    "deployTest": null,
    "deploy": null
  }
}
```

Each command runs in the worktree. `null` skips the check. `deployTest` runs automatically after merge. `deploy` is optional; without it, `merged` is the final state. The worktree and `install` of a job run in a background step, so a slow install never stops the runner. The `install` of `forja-main` runs only when its dependency files changed, in `/forja:start` and before a goldfish check, a deploy or a job setup, never inline in the runner's loop.

## UI contract

```json
{
  "ui": {
    "paths": ["src/components/**", "**/*.css"],
    "serve": "npm run -s dev -- --port $PORT",
    "verify": "npm run -s e2e",
    "widths": [390, 1440]
  }
}
```

A diff that touches `ui.paths` counts as a UI change. Forja starts `ui.serve` itself and takes the screenshots itself with Playwright's chromium, which `/forja:doctor` checks for. `ui.verify` is optional: a command that must exit 0 to pass and non-zero to fail, run once the app answers. The port reaches `ui.serve` as the environment variable `PORT` and the app's address reaches `ui.verify` as `BASE_URL`: write `$PORT` and `$BASE_URL` in sh, `%PORT%` and `%BASE_URL%` in cmd.exe. Without `ui`, or without Playwright, the `ui` review is skipped and the dashboard says why.

## Privacy

```json
{
  "privacy": {
    "denyRead": ["**/.env*", "data/**"],
    "promptRules": ["Never print customer tax IDs."]
  }
}
```

- `denyRead` becomes a `Read(...)` deny rule for every agent, so the agent cannot open those files.
- `promptRules` are added to every agent prompt as hard rules.
- `.forja/**`, `.github/workflows/**` and `.claude/**` are always protected. The builder cannot edit them, and any diff that touches them needs owner approval, whatever its tier.

## Commit and PR style

```json
{
  "commit": { "pattern": "^(Add|Fix|Update) .*[^.]$", "guidance": "Imperative verb, sentence case, no period." },
  "pr": { "bodyTemplate": "Closes #{issue}\n\n{summary}", "mergeMethod": "squash" }
}
```

`commit.pattern` is a regex the builder's commit subject must match. `pr.bodyTemplate` takes `{issue}` and `{summary}`. `pr.mergeMethod` is `merge`, `squash` or `rebase` (default `squash`: one commit per PR on the default branch, with the PR title as its subject). `pr.requireCi` (default `false`): a repo whose PR has no checks at all merges after Forja waited 3 minutes for them to appear; set `true` to wait for a check instead.

## Other keys

- `approvers`: logins allowed to label issues and run `/approve` or `/redo`.
- `language`: `en` or `pt-BR`. Strings shown to people come from `engine/i18n/<lang>.json`.
- `defaultBranch`: the branch every change merges into. Default `main`; `/forja:setup` detects it.
- `intakeLabel`: the label that starts a job. Default `forja`.
- `queue.max`: how many open issues the queue feeder keeps labeled at once (issues listed in `queue.json`). It does not limit issues you label by hand. Default `3`.
- `limits.rounds`: review rounds before a job goes to `needs-you`. Default `3`.
- `goldfish`: boolean switch (default `true`) for a check where an external model that sees only the spec and the repo tries to break it. Its model chain is `models.goldfish`, which needs an enabled non-Claude vendor entry (such as `codex` or `gemini`); without one (including in the default Claude-only config), the blind check is skipped. It runs only on tiers above the lowest.
- `notify.desktop`: desktop notifications when a job needs the owner.

## Workflow after a change

1. Edit the config or an override file: in `.git/forja/` for a local config, in the repo's `.forja/` for a repo config.
2. A local config is never committed. Any change to the config or its overrides while Forja runs, local or merged, halts the runner until `/forja:start`. With a repo config, commit it and merge it to main yourself: the runner reads it only from `forja-main`, so until then it has no effect. Claude commits and pushes only when `/forja:setup` is told to put the config on GitHub, and never otherwise.
3. Run `/forja:doctor`.
