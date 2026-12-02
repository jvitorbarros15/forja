# Changelog

## 0.1.10 - 2026-12-02

### Security

- A `.forja/config.json` in a checked-out branch can no longer move where Forja looks for the merged config. `forja-main` is now found from the project path alone, so a branch that set `worktreeRoot` could not make a repo-mode install load its own config (and its check commands and approvers). `worktreeRoot` now applies only to a local config; a merged config's value is ignored.
- Protected-path and tier-path flags are computed from the final staged diff, after the check commands ran. A file a test or build writes into `.forja/`, `.github/workflows/` or `.claude/` now sets `Protected: yes`, and a file outside a tier's paths fails the build instead of being committed.
- On Windows, `gh`, `git`, `tasklist`, `taskkill` and `powershell` are resolved once to an absolute path from PATH entries outside the working directory (System32 for the system tools), and vendor CLIs are looked up the same way, so a `gh.exe` or `git.exe` inside a checked-out branch is never started.
- The spec agent reads a snapshot of the issue title and body taken when the label is seen. A later edit is never read; Forja records that the title changed, without its text. An issue closed and reopened, or dropped and labeled again, starts at most 3 fresh jobs in 24 hours, then waits in Needs you.
- `/forja:status` strips control characters and escape sequences from issue titles and error texts, caps their length and prints titles as quoted strings, and every command that prints repo or GitHub text now tells Claude to treat it as data, never instructions.

### Changed

- The README safety model now matches the code: the final-diff check, the exact reach of `privacy.denyRead` (a `Read` rule; `git show` and `git log` can still read tracked files and see other local branches), the dashboard having no token on loopback (use `server.host` with a non-loopback address on shared machines), the web tools being denied while test commands are not network-isolated, and the protected-path list being three trees only.

## 0.1.9 - 2026-12-02

### Added

- Setup recommends a local Ollama triage model. `detect` now reports the machine (RAM, platform and architecture, Apple Silicon, NVIDIA VRAM when `nvidia-smi` answers) and the models installed in Ollama, then proposes options for that machine: an installed chat model (the smallest is recommended; embedding models are skipped), a light pull (`qwen2.5:3b`, about 1.9 GB, from 8 GB of RAM), a better pull (`qwen2.5:7b`, about 4.7 GB, from 16 GB of RAM or 8 GB of VRAM) or skip. `/forja:setup` offers it in Customize and as an optional extra in Quick setup, asks for a separate confirmation with the download size before it runs `ollama pull`, and then enables triage with the chosen model. Triage can still only raise a tier.
- `/forja:doctor` checks that the configured `triageModel` is in `ollama list` and warns with the exact `ollama pull` command when it is not.

## 0.1.8 - 2026-12-02

### Added

- UI review uses the impeccable design skill and a critical UX checklist. The bundled impeccable skill (Apache-2.0, credited in THIRD_PARTY.md) supplies the design review, cognitive load, accessibility, theming and responsive criteria, and a short checklist adapted from ui-ux-pro-max covers contrast, tap targets, overflow at 390px, one primary action and consistency. Agent templates can list `skillFiles` (a file or one `#Heading` section of it under the plugin's own `skills/` folder) to inline only the needed parts of a skill.
- Scored design table in the UI review. After its verdict the reviewer writes a table in the project language with a 0-10 score per criterion (hierarchy, typography, colour and contrast, layout, motion, navigation, mobile, accessibility, brand) and the change since the previous round. The job drawer shows it as a table. It is informational: it never turns PASS into CHANGES.

## 0.1.7 - 2026-12-02

### Fixed

- A job whose issue is closed outside Forja (for example, the owner finishes it by hand with their own PR and merges it) no longer stays stuck in Needs you. Forja stops its processes, removes its worktree, closes its own PR with the branch and moves it to a final `closed` stage, shown as Closed under Done with no controls. A job whose own PR was merged still follows the normal merged path, and re-opening the issue with the label starts a fresh job.

## 0.1.6 - 2026-12-02

### Added

- Stop and remove: a dashboard button (card and drawer, with an inline confirm) for any job that is not merged or live, such as one stuck in Needs you. It kills the job's running agents and commands, closes its PR with the branch, removes the `forja` label and every `forja:*` label, removes the worktree and moves the job to a final `dropped` stage shown as Removed under Done. The issue stays open, and adding the intake label again starts a fresh job.

## 0.1.5 - 2026-12-02

### Fixed

- PR titles, bodies and commit messages never carry Generated with Claude Code or Co-Authored-By lines.

## 0.1.4 - 2026-12-02

### Fixed

- Agents are told to run check commands exactly as configured, so the advisor and reviewers can run the tests instead of being denied.

## 0.1.3 - 2026-12-02

### Security

- A merged `forja-main` config now always wins. A `.forja/config.json` in the project folder with `configSource: "local"` is ignored once forja-main has a merged config, so checking out an unmerged branch or pulling a tracked `.forja/config.json` cannot swap the config of a repo-mode install. `doctor` warns when it ignores a local file.
- With a local config, the runner records a SHA-256 of the config and the agent and prompt overrides when it starts and checks it every cycle. If check commands (which run as you) change them, the runner stops advancing work, shows "Local config or overrides changed while running; review them and run /forja:start again" in the dashboard and `/forja:status`, and `/forja:start` restarts it. The README safety model now says agent file tools cannot reach the project folder but check commands can, so changes are detected, not prevented.
- `init --commit` no longer pushes other unpushed commits: it commits the config locally and says so when the branch has commits not on the remote default branch. `.gitignore` is staged only when the added `.forja/state/` line is its whole change. It pushes to the remote whose URL matches `repo`, else `origin`.

### Fixed

- A broken or invalid local `.forja/config.json` is reported as an error instead of silently falling back to the forja-main config.
- A warning is logged when the open-issue list reaches the 500 limit, since older labeled issues may be missed.
- The dashboard PR card says it waits for your Approve on owner-approval tiers instead of claiming the PR merges on its own.
- README and `/forja:setup` docs no longer say the working copy is never touched, that protected paths stop any PR from changing a repo config, or leave out what `--commit` pushes.

## 0.1.2 - 2026-12-02

### Added

- Local config mode, now the default: `.forja/config.json` stays on your machine, is never committed, and is excluded through `.git/info/exclude`. Agent and prompt overrides under `.forja/` are read from the project folder too.
- `configSource` config key (`local` or `repo`). A config file without it that exists only in `forja-main` keeps working as a repo config.
- `/forja:setup` can commit and push the config for you when you choose to keep it on GitHub, and `/forja:doctor` shows which config source is active.

### Changed

- The not-set-up message no longer tells you to merge the config.

### Fixed

- Intake no longer depends on GitHub search indexing; new labeled issues are picked up immediately.

## 0.1.1 - 2026-12-02

### Fixed

- Clearer message when Forja is not set up in a repo yet, instead of configuration validation errors. `doctor` fails with the same hint.
- `doctor` no longer warns about goldfish on Claude-only setups.

### Changed

- The dashboard uses the new logo mark.

### Docs

- Install steps for a terminal, with a note for the VS Code extension where `/plugin` is not available.

## 0.1.0 - 2026-11-27

### Added

- Claude Code commands to set up, start, diagnose, inspect, and stop Forja.
- Intake from labeled GitHub issues, with a queue for issues awaiting labels.
- A pipeline that turns an issue into a spec, builds in a dedicated Git worktree, reviews the change, and opens a pull request.
- Configurable risk tiers that set review requirements, approval rules, and allowed paths.
- A build model ladder and review model selection that prefers a different vendor from the builder.
- Claude-only operation with optional Codex, Gemini, and Antigravity CLI support and optional Ollama triage.
- A blind spec review for higher tiers when an external model is configured for goldfish.
- Code, UI, ponytail, and security reviews, with configurable reviewers and optional Playwright screenshots.
- Owner approval by default, with opt-in path-limited auto approval and required owner approval for protected paths.
- A local dashboard for tracking jobs and reviews, approving changes, requesting rework, and deploying. Owners can also approve or request rework with PR comments.
- Rework rounds for failing CI or owner feedback, with jobs handed back to the owner when they get stuck.
- Configurable merge methods, post-merge checks, and optional deployment.
- Configuration and agent overrides loaded from the merged default branch.
- A dependency-free Node.js 22+ engine and CI on Windows, macOS, and Linux.
