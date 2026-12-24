<p align="center">
  <img alt="Forja" src="docs/logo-forja.png" width="300">
</p>

<p align="center">
  A software factory for your GitHub repository, as a Claude Code plugin.<br>
  Label an issue. Get a reviewed pull request. You stay in control of the merge.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://github.com/jvitorbarros15/forja/actions/workflows/test.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/jvitorbarros15/forja/test.yml?branch=main&label=CI"></a>
  <img alt="Node 22 or newer" src="https://img.shields.io/badge/node-%3E%3D22-339933">
  <img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey">
  <img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude%20Code-plugin-D97757">
</p>

## Why Forja

You label an issue, and Forja writes a spec, builds the change in its own git worktree, has a different model review it, opens a pull request, waits for your approval, and merges it. You watch and approve from the dashboard or from PR comments.

- **Risk decides the process.** Each issue is sorted into a tier. The tier decides which reviews run and who must approve.
- **A different model reviews the code.** Reviews prefer a different vendor from the builder, so one model does not grade its own work.
- **You approve by default.** Auto merge is opt-in, limited to paths you list, and never applies to protected files.
- **Your working copy is never touched.** Forja works only in its own worktrees.
- **Small and portable.** A Node 22 engine with no npm dependencies, on Windows, macOS and Linux. It works with Claude alone, and other vendors are optional.

## Quick start

Install the plugin from any terminal:

```
claude plugin marketplace add jvitorbarros15/forja
claude plugin install forja@forja
```

In the interactive Claude Code CLI you can run `/plugin marketplace add jvitorbarros15/forja` and `/plugin install forja@forja` instead. The VS Code extension does not offer `/plugin`, so use the terminal commands there. Once installed, the `/forja:*` commands work in both the CLI and the VS Code extension.

Then, in Claude Code inside any git repository with a GitHub remote:

```
/forja:setup
```

`/forja:setup` detects what is installed, asks before turning on optional vendors, and writes the config. It also asks where the config lives. **Local** (the default) keeps it only on your machine, in the repo's git folder (`.git/forja/config.json`), where no checkout, merge or pull can reach it; nothing is committed. **GitHub** writes `.forja/config.json` and puts it in the repo so it is versioned and shared: Forja commits it and pushes it to your default branch for you. Then start the engine. With a repo config the runner reads it only from the merged branch, so `/forja:start` refuses to run, and `/forja:doctor` fails, until `.forja/config.json` is on the default branch.

```
/forja:start
```

`/forja:doctor` checks the setup. `/forja:status` and `/forja:stop` show and stop the running engine.

### Requirements

Required:

- Node.js 22 or newer
- git
- GitHub CLI (`gh`), authenticated with `gh auth login`
- Claude Code with the `claude` CLI on your PATH

Optional:

- `codex` or `gemini` CLIs, for reviews and builds by other vendors. `agy` (Antigravity CLI, Gemini models) is an option used by the Clareia example only
- Ollama, for local triage. `/forja:setup` reads your RAM and GPU, lists the models you already have and recommends a small one (about 3B on 8 GB of RAM, about 7B with 16 GB or an 8 GB GPU), and runs `ollama pull` only after you confirm the download size
- Playwright with Chromium, for UI screenshots and the `ui` review

Vendors are off until you enable them in `.forja/config.json`. Forja works with Claude alone.

Model chains are lists like `["claude:sonnet", "codex:sol"]`. The builder and the reviewers accept any enabled vendor; goldfish requires an enabled non-Claude vendor (it is skipped in a Claude-only setup). The spec, approver and advisor roles must be `claude:*` entries: they run as restricted Claude agents with tool allowlists (they read files and may run only a short list of commands; the web tools are denied, but the test commands they may run are not network-isolated), and no other vendor's CLI can enforce that.

## How it works

```mermaid
flowchart LR
    I([Issue labeled forja]) --> S[Spec]
    S -->|tier above the first| G{{Goldfish blind check}}
    S -->|first tier| B
    G --> B[Build<br/>own worktree<br/>model ladder]
    B --> R[Reviews<br/>by a different model]
    R -->|changes requested| B
    R --> A[Approver agent]
    A --> P[Pull request]
    P -->|CI red or /redo| B
    P --> O{Approval}
    O -->|owner| OA[/"/approve or dashboard"/]
    O -->|auto, CI green| M[Merged]
    OA --> M
    M --> D([Deploy, optional])
    S -.->|stuck| N([needs-you])
    B -.->|stuck| N
    P -.->|stuck| N
```

Each issue is sorted into a risk tier first. The tier decides which reviews run and who must approve. A tier with `approval: "auto"` merges itself once CI is green, except when the diff touches a protected path (see the safety model), which always waits for you; other tiers wait for your approval. A tier can also limit which paths a change may touch.

"redo" loops back to build, up to `limits.rounds` rounds. Stuck jobs go to `needs-you` and wait for you.

### Tiers and reviews

These are the defaults. Every tier, review and approval rule can be changed in `.forja/config.json`.

| Tier | Meant for | Reviews | Approval | Spec and approver models | Path limit |
| --- | --- | --- | --- | --- | --- |
| A | Only tests, docs, markdown or purely visual CSS; cannot change app behavior | `code` | owner | standard | `test/**`, `tests/**`, `docs/**`, `**/*.md`, `**/*.css` |
| B | App logic, UI behavior, copy or markup | `code`, `ui` (only when the builder reports UI changes), `ponytail` | owner | standard | none |
| C | Auth, secrets, payments, migrations or user data, deploy or CI config, or loosening any check | `code`, `ponytail`, `security` | owner | strong | none |

Reviews run in two passes. `code` and `ui` run first. `ponytail` and `security` are deferred reviews and start only after the first pass passes. When an external vendor is configured in `models.goldfish`, goldfish checks the spec of every tier above the first one (B and C by default); in a Claude-only setup it is skipped. Triage can raise a tier, never lower it. Tier C uses the strong spec and approver models (`models.specStrong`, `models.approverStrong`).

### Named reviewers

- **ponytail** is the code-quality review: is the logic right, is it safe, does it hold under real load, is risky code tested, and is every line needed.
- **ui** looks at the round's screenshots (390px and 1440px) and applies the bundled [impeccable](https://github.com/pbakaus/impeccable) design skill (design review, cognitive load, accessibility, theming and responsive checks) plus a short critical UX checklist adapted from ui-ux-pro-max (contrast, tap targets, 390px overflow, primary action, consistency). Only visible defects the change causes, or spec misses, can request changes. After its verdict it adds a scored table (0-10 per criterion, with the change since the previous round) in the project language, which the dashboard shows under the job's reviews; the table is informational and never fails a review. This applies to Claude reviewers; other vendors use a plainer prompt with the same table.
- **goldfish** is a blind check of the spec before any code is built. An external (non-Claude) model configured in `models.goldfish` sees only the spec and the repo, not the issue thread, and tries to break the spec: missed cases, wrong files, criteria that cannot be checked. Without a non-Claude entry in `models.goldfish` (including the default Claude-only setup), goldfish is skipped.

## Dashboard

<table align="center">
  <tr>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-1440-dark.png">
        <img alt="Forja dashboard on desktop" src="docs/screenshots/dashboard-1440-light.png" width="720">
      </picture>
    </td>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-390-dark.png">
        <img alt="Forja dashboard on a phone" src="docs/screenshots/dashboard-390-light.png" width="240">
      </picture>
    </td>
  </tr>
</table>

The local dashboard shows each job, the stage it is in, its reviews and the buttons to approve, redo, pause or deploy. **Stop and remove** (with an inline confirm) stops a job that is still open, for example one stuck in Needs you: it kills what the job is running, closes its PR and branch, removes the `forja` label and every `forja:*` label, and drops the worktree. The issue stays open and the job shows as Removed under Done (Show all). Adding the `forja` label again starts a new job from scratch. If you close the issue yourself (for example by merging your own PR with "Closes #N"), Forja notices on its next cycle, stops the job the same way and shows it as Closed. Each job in Needs you is one row with what happened and one main button; open it for the details, and for **Stop and remove**. It works on a desktop and on a phone.

## Safety model

- **Owner approval by default.** Every tier starts with `approval: "owner"`. A person in `approvers` must approve each change, and only logins in that list can label issues or run `/approve` and `/redo`.
- **Auto approval is opt-in and path-bound.** `approval: "auto"` or `autoDeploy: true` is accepted only on a tier that lists `paths`. A build whose final diff touches a file outside those paths fails. The diff is read after the check commands ran, from what is staged for the commit, so a file a test or build writes counts too.
- **Protected paths.** `.forja/**`, `.github/workflows/**` and `.claude/**` cannot be edited with the builder's file tools. Test and build commands run as you and could still write there, so Forja reads the final staged diff after they ran, and any diff that touches those paths needs owner approval, whatever its tier. Forja's own commit in the job worktree runs with git hooks off (an empty hooks folder of its own), so a hook a check command installed cannot add files to it, and the flags are worked out again from the commit itself: a commit that differs from what was checked is undone and the build fails. Those three trees are the whole list: other files that change what CI or `git commit` run (`.github/actions/**`, `CODEOWNERS`, `.husky/**`, `package.json` scripts) are not protected, so review them like code.
- **Check commands run code the builder wrote.** `checks.install`, `typecheck`, `test` and `build`, the allowed test commands of the agents and `ui.serve` and `ui.verify` all run in a job's worktree with your user rights, your environment and your `gh` token, and they execute what the builder just wrote (tests, scripts, install hooks). Forja cannot sandbox that. Run it in a VM, a container or a separate OS account, and give `gh` a token scoped to this one repository (a fine-grained token with only contents, pull requests and issues).
- **Your working copy is left alone, except by setup.** Forja works in its own worktrees, `<worktreeRoot>/forja-main` and `<worktreeRoot>/forja-<issue>`, and keeps its state (board, job files, logs) in `<parent>/<project>-forja-wt/forja-state`, outside your working tree, so no checkout can replace it. `/forja:setup` writes a local config to `.git/forja/config.json`, or a repo config to `.forja/config.json` in your project folder, and with `--commit` it commits and pushes that file.
- **Local config by default.** With a local config (what `/forja:setup` writes unless you choose GitHub), the config and the agent and prompt overrides live in the repo's git folder: `.git/forja/config.json`, `.git/forja/agents/` and `.git/forja/prompts/` (the main repo's git folder, shared by every worktree of the repo, so Forja runs from the main worktree only: `/forja:setup`, `/forja:start` and `/forja:doctor` refuse a linked worktree). Git never writes there on a checkout, merge or pull, so a branch that tracks `.forja/config.json` cannot replace the local config, and a `.forja/config.json` in your checkout is never read as one. A local config from 0.1.10 or earlier (an untracked `.forja/config.json` that says `"configSource": "local"`) moves there by itself, with its overrides, the first time you run a Forja command; a tracked one never does. The agents' file tools work in job worktrees and cannot reach the git folder. Check commands are different: they run as you (see above), so code the builder wrote could rewrite those files. Forja does not prevent that, it detects it: the runner fingerprints the config in use (SHA-256 over its source, local or repo, the file it is read from, and the config and override files themselves, for a local and a repo config alike) when it starts and again at the start of every cycle. If anything changed, including a switch between a local and a merged config, it stops picking up and advancing work, shows "Config or overrides changed while running; review them and run /forja:start again" in the dashboard and `/forja:status`, and resumes only when you run `/forja:start` again. With a repo config this also means a merged change to `.forja/` takes effect at the next `/forja:start`. A local config also loads only when `forja-main` has no merged config (next point). Do not run Forja unsandboxed on a repo you do not trust.
- **No AI attribution lines.** Forja strips "Generated with Claude Code" and `Co-Authored-By` lines from PR titles, bodies and commit messages before anything reaches GitHub.
- **Merged config wins.** If `forja-main` has `.forja/config.json` (a repo config), that merged file is always the config. A local config is then ignored, and `/forja:doctor` warns about it. The checkout's own `.forja/config.json` is never the config: checking out an unmerged branch, or pulling a change that tracks `.forja/config.json`, cannot swap it. Where `forja-main` lives is worked out from the project path alone (`<parent>/<project>-forja-wt/forja-main`), never from a config file, so a checked-out branch cannot point Forja at another folder. For that reason `worktreeRoot` applies only to a local config; a merged config's `worktreeRoot` is ignored. A repo config fails closed: when no merged config is at that one folder, Forja refuses to run and never falls back to the checkout's file. **Upgrading a repo install that set a custom `worktreeRoot`** (0.1.9 or earlier put `forja-main` there): `/forja:start` refuses and `/forja:doctor` fails, naming where `forja-main` is. Stop Forja, create `<parent>/<project>-forja-wt`, run the `git worktree move` the error prints (and the same for any `forja-<issue>` worktree, or drop those jobs), and remove `worktreeRoot` from `.forja/config.json`. Or switch to a local config with `/forja:setup`. A change takes effect after you merge it, never from an open branch. A config file without `configSource` that exists only in `forja-main` is a repo config, so existing setups keep working. `forja-main` is Forja's own: before every fast-forward and every runner cycle (except while a deploy runs) anything changed or left in it is discarded (`git reset --hard`, `git clean -fd`, `node_modules` kept), so keep no work there. Protected paths bind only Forja's builder: a human or other PR can still change `.forja/config.json` on the default branch, so review those like any other change.
- **Privacy rules.** `privacy.denyRead` becomes a `Read(...)` deny rule for the Claude agents' file tools, and nothing more. Agents that may run `git show`, `git log` or `git diff` can still read a tracked file that matches a pattern through git, and because `forja-main` and the job worktrees share your repository's object store, those commands can also see your other local branches and stashes. Do not rely on `denyRead` for secrets that are committed or sit in your local history. External vendors cannot be restricted by a rule at all, so the same patterns are stated in their prompts. `privacy.promptRules` are added to every agent prompt as hard rules.
- **Dashboard access.** On the default loopback address (`127.0.0.1`) the dashboard needs no token. Browsers are kept out by the Host and Origin checks, but any other process or OS user on the same machine can open it and approve, redo, drop or deploy as you, or create an issue with the intake label. That is fine on a single-user machine. On a shared machine, set `server.host` (or pass `--host` to `engine/server.mjs`) to a non-loopback address: the dashboard then requires a token, kept in `forja-state/.server-token` beside the worktrees and printed in the URL. That is plain HTTP, so put it behind TLS on a network you do not trust. Or run Forja in an OS account no one else can use.
- **Issue text.** Only an approver's body is read. The title is the one text an author who is not an approver controls. When Forja first sees the label it reads the issue's events: if the title was renamed after the approver's last label (or the events lag behind the title GitHub lists, which is noticed only when the issue already has an earlier rename), the job is not started and waits in Needs you with "title changed after labeling; re-label to confirm"; removing the label and adding it again starts it with the title shown then. Otherwise the spec agent reads a snapshot of that title and the approver's body, and a later edit is never read: Forja records an event that the title changed (without its text). To use a later edit, drop the job and label the issue again. An issue that is closed and reopened, or dropped and labeled again, starts a job at most 3 times in 24 hours (the first start and 2 restarts), then waits for you in Needs you.
- **Printed text.** `/forja:status` and the other commands strip control characters and escape sequences from issue titles and error texts, cut them to a fixed length and print titles as quoted strings. The command files also tell Claude to treat that text as data, never instructions. Without a prompt the commands may run only Forja's own CLI (`node "${CLAUDE_PLUGIN_ROOT}/engine/cli.mjs" ...`), not any `node` command, and setup also `ollama list` and `ollama pull`; anything else Claude tries asks you first.
- **Windows executables.** On Windows, `gh`, `git`, `tasklist`, `taskkill` and `powershell` are looked up once, from absolute PATH entries outside the project folder (System32 for the system tools), and run by full path, so a `gh.exe` or `git.exe` inside a checked-out branch is never started.
- **Review by a different model.** Reviews prefer a different vendor from the builder, so one model does not grade its own work.

## Configuration

Everything project-specific lives in `.forja/config.json`: repository, approvers, check commands, tiers, review matrix, model chains, vendors, privacy rules, commit style and language. The smallest working file needs two keys, and everything else comes from the defaults:

```json
{
  "repo": "your-login/your-repo",
  "approvers": ["your-login"]
}
```

Two starting points are in [`examples/`](examples/):

- [`examples/minimal.config.json`](examples/minimal.config.json): repository and approvers only.
- [`examples/clareia.config.json`](examples/clareia.config.json): a full real-world setup with three tiers, custom checks, a custom data reviewer and privacy rules.

The Clareia example is a real-world config, not a template. It expects `.forja/agents/review-data.md` in the repo, and it uses `{project}` in check commands for data kept outside git (the `data/private` folders are never in a worktree).

Useful defaults, all overridable:

| Key | Default |
| --- | --- |
| `defaultBranch` | `main` |
| `intakeLabel` | `forja` |
| `pr.mergeMethod` | `squash` |
| `pr.requireCi` | `false` |
| `queue.max` | `3` |
| `limits.rounds` | `3` |
| `server` | `127.0.0.1:4317` |

The skill that documents every key, with examples for tiers, chains, reviewers, overrides and checks, is [`skills/forja/SKILL.md`](skills/forja/SKILL.md).

## FAQ

**Does Forja need anything besides Claude?**
No. Other vendors (`codex`, `gemini`, `agy`, Ollama) are off until you enable them. Forja runs on Claude alone.

**Which Ollama model should I use for triage?**
Triage only reads an issue and answers with a short JSON object, so a small instruct model is enough. `/forja:setup` recommends `qwen2.5:3b` (about 1.9 GB, alternative `llama3.2:3b`) on machines with 8 GB of RAM or more, and `qwen2.5:7b` (about 4.7 GB) with 16 GB of RAM or an NVIDIA GPU with 8 GB of VRAM. A model you already have is offered first. Sizes are approximate. Setup never downloads anything without asking, and `/forja:doctor` warns with the exact `ollama pull` command if the chosen model is missing. Triage can only raise a tier, never lower it.

**Can it merge without me?**
Only on a tier you set to `approval: "auto"` that lists `paths`, once CI is green. A diff that touches `.forja/**`, `.github/workflows/**` or `.claude/**` always waits for you.

**What happens when CI fails or I ask for changes?**
The job goes back to build with the CI error or your note, up to `limits.rounds` rounds. After that it moves to `needs-you`. Comment `/redo` with a note on the PR, or use the dashboard.

**Will it touch my working copy?**
Not while it runs. It works in its own worktrees, `<worktreeRoot>/forja-main` and `<worktreeRoot>/forja-<issue>`. Keep no work in `forja-main`. Only `/forja:setup` writes in your project: a local config in `.git/forja/`, or `.forja/config.json` for a repo config, and a commit and push when you pick `--commit`.

**Who can start a job?**
Only logins listed in `approvers` can label issues or run `/approve` and `/redo`.

**Is it safe to run on my laptop?**
Check commands run code the builder wrote, with your user rights and your `gh` token. Use a VM, a container or a separate OS account, and a `gh` token scoped to one repository. See the safety model.

**"Forja is not set up in this repo yet" when I run `/forja:start`?**
No config exists for this repo: no local config in `.git/forja/config.json`, no merged config in `forja-main`, and no `.forja/config.json` in the checkout. Run `/forja:setup`.

**Why is my config change ignored?**
With a repo config (`"configSource": "repo"`) the runner reads `.forja/config.json` only from the merged default branch. Merge it first, or let `/forja:setup` commit and push it for you. `/forja:doctor` fails until it is merged. A local config (`.git/forja/config.json`) needs no merge, but counts only while `forja-main` has no merged config: a merged one always wins and `/forja:doctor` warns that the local config is ignored. `/forja:doctor` prints which source is active and the file it reads.

**Will Forja put my config on GitHub?**
Only if you ask. Setup keeps the config on your machine unless you choose GitHub. Then it commits `.forja/config.json` and pushes to the default branch, but only when you are on that branch with no unpushed commits; otherwise the commit stays local and Setup says so. Nothing else of Forja's is pushed.

## Development

    npm test

Tests use `node:test` and need no install step.

## License

Forja is released under the [MIT License](LICENSE).

Bundled skills keep their own licenses. See [THIRD_PARTY.md](THIRD_PARTY.md).
