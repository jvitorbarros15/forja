# Changelog

## Unreleased

### Added

- A red banner when Forja is not running or its last cycle failed: requests made on the dashboard wait until it runs again.
- "View diff" under the button of each Needs you row, so the change can be read before approving it.
- The open tab and the open job are in the address (`#queue`, `#issues`, `#capacity`, `#job-12`), so a reload keeps them and Back works.

### Changed

- Each job in Needs you is now a compact row: what happened and one main button (Approve or Redo with a note when the AI recommendation or the job's state points to one, else Decide). The details, and Stop and remove, are in the job's drawer, where Approve is no longer filled green unless the AI recommends it.
- Header status sits in the header row on a desktop, the quota notice is neutral, cards in a row have the same height with Stop and remove as a quiet button in their footer, filters take two rows on a phone, and Capacity shows the runner and the last deploys side by side on wide screens.
- A hidden browser tab stops polling until it is visible again.

### Fixed

- `/` no longer focuses a hidden search box on Queue (it goes to the add field) or Capacity (it goes to the board).
- Sending a redo with no note points at the note box next to the button pressed.
- Closing a job opened from another tab leaves the focus on that tab.

## 0.1.13 - 2026-12-03

### Security

- The project is resolved once, at every entry point (the CLI, the runner and the dashboard server): git's top folder of the folder given, canonical. A subfolder of the repo, or a folder that is not in a git repo, is refused with a message naming the top folder (`status` and `stop` still work from a subfolder, on the top folder's state). Before, a subfolder got a state folder and a `forja-main` of its own inside the checkout, and a second runner could start beside the first. Every spelling of the same folder (a symlink, a short Windows name, other letter case) now uses the same state and `forja-main` folders.
- Every git call runs with `safe.bareRepository=explicit` (the agents' too), so a branch that tracks a folder shaped like a bare repo (`HEAD`, `config`, `objects`, `refs`) can no longer make that folder a repository with a local config of its own, nor have git run a command from its `config`. On git before 2.38, which ignores that setting, a folder is also only a project when it has a `.git` of its own, so a tracked folder whose `config` says `bare = false` and `worktree = .` is refused too.
- `/forja:doctor` and `/forja:setup` no longer import or run anything from the project to look for Playwright: they read `node_modules/playwright/package.json` and look for the browser in Playwright's cache folder, as data. A `node_modules/playwright` tracked by a branch is never executed.
- `forja-main` is checked against what origin itself reports, never against a branch name from the config being checked or a local `refs/remotes/origin/*` ref: `/forja:start` and `/forja:doctor` read origin's default branch and its tip (`git ls-remote`), take `defaultBranch` from the config at that tip (the default branch itself when it names none), and require that the loaded config names the same branch and that `forja-main` is at that branch's tip or behind it. They refuse when it holds a commit of its own, such as one a check command made to change the approvers, and say to run `git -C <forja-main> reset --hard origin/<branch>` once checked. A repo whose merged config sets a `defaultBranch` other than GitHub's default keeps working as long as that branch contains the default branch's tip. They also fail when origin cannot be read, since nothing can be checked then.
- `/forja:setup` builds a local config from your answers and the existing local config only, never from keys in the checkout's `.forja/config.json` (a branch could carry a hidden `checks.install` or `ui.serve` there).
- The build report and the reviewed-head pin use the full commit sha instead of a 7-digit prefix. A build report from an earlier version, with a short sha, is still read.

### Fixed

- The state folder follows the `worktreeRoot` of a local config, so a project whose parent folder is not writable no longer gets stuck after the 0.1.11 move of the state; `/forja:doctor` checks that the state folder is writable. A merged config keeps the derived folder. State that 0.1.11 and 0.1.12 left at `<project>-forja-wt/forja-state` for such a config moves to the `worktreeRoot` on the next command, after the processes recorded there are stopped.
- The `forja-main` fast-forward no longer fails when another process fetched or merged a newer origin commit in between (it resolves the origin commit once and accepts a HEAD that is on origin), and says so when `origin/<branch>` is missing after the fetch instead of blaming a commit of its own.
- A state move onto another volume that fails partway removes the partial folder, so the next command tries again from the intact original.
- Windows: the `PATH` filter that keeps a binary in the project folder from being used now compares real paths, so a project reached by a short 8.3 name or a link is recognised.
- A title hold over a dropped or closed job now removes that job's files like a restart does, so a redo does not reuse its old `issue.md`, `spec.md` or `build.md`. A held issue is read again only when GitHub says it changed, not on every cycle.
- `/forja:doctor` checks that git is 2.31 or newer (Forja asks git for absolute paths) and fails with the version when it is not.
- The README and SECURITY.md now say that events lagging behind the title are caught only when the issue already has an earlier rename, and that events Forja cannot read leave the issue for the next cycle instead of holding it.

## 0.1.12 - 2026-12-03

### Fixed

- Paths git reports (the git folder, the worktree list) are canonical, while the project path is whatever the caller passed, so on a symlinked folder (macOS temp folders) or a Windows short 8.3 name they could disagree. Forja now compares both after resolving them, and the main worktree and git folder paths it prints are the real ones.

## 0.1.11 - 2026-12-03

### Security

- The local config no longer lives in the working tree. It is now `.git/forja/config.json` (the repo's git common folder, so the main repo's from a linked worktree), with agent and prompt overrides in `.git/forja/agents/` and `.git/forja/prompts/`. A checkout, merge or pull never writes there, so a branch that tracks `.forja/config.json` can no longer replace the local config, and a `.forja/config.json` in the checkout is never read as the config.
- `/forja:start` loads and validates the whole config before it creates or updates `forja-main`, installs anything or runs any command. There is no fallback to the checkout's file. The first start of a repo config creates `forja-main` from the remote's default branch without installing, and reads the config from there.
- Forja's state (board, jobs, logs, pids, dashboard token) moved out of the project folder to `<parent>/<project>-forja-wt/forja-state`, so a branch that tracks files under `.forja/state` can no longer replace it.
- A repo config fails closed: when no merged config is in `forja-main` at the folder derived from the project path, Forja refuses to run and `/forja:doctor` fails. It never falls back to the checkout's `.forja/config.json`. A `forja-main` left in an old custom `worktreeRoot` is reported by path, with the `git worktree move` that fixes it.
- Forja's own commit in a job worktree runs with git hooks off (an empty hooks folder made for that commit), so a hook a check command installed, in the shared hooks folder or through `core.hooksPath`, can no longer add files to it. The protected and tier flags are then worked out again from the commit; a commit that differs from what was checked is undone and the build fails.
- An issue whose title was renamed after the approver's last intake label is no longer started: it waits in Needs you ("title changed after labeling; re-label to confirm") with the title as it was when labeled, and a new label starts it. The same happens when the events visibly lag behind the title GitHub lists (detected when the issue already has an earlier rename). When the events cannot be read (a GitHub error), the issue is left alone and tried again on the next cycle; nothing is held.
- The config tamper guard now covers both sources. Its fingerprint includes the source (local or repo), the file in use and the config and override contents, for a repo config too, so a switch between a local and a merged config, or any change to either, halts the runner until `/forja:start`.
- Each slash command may run without a prompt only its own subcommand of Forja's CLI (`/forja:status` only `cli.mjs status`, and so on, instead of `Bash(node:*)`): only `/forja:start` can run `start` and only `/forja:setup` can run `init` (with `detect` and `doctor`), so text injected through `/forja:status` output cannot write a config and start it. Setup keeps its two `ollama` patterns.
- A repo config is read from `forja-main`'s committed HEAD (`git show HEAD:.forja/config.json`), never from the working file, so an untracked or ignored `.forja/config.json` there is not the config; untracked and ignored files under `.forja/` in `forja-main` are removed with every clean.
- Forja's own commit is resolved to one sha right after it is made, and that sha is used for the recheck of the diff and for the `Commit:` line of the build report, so a process that moves HEAD afterwards cannot make them differ.
- On Windows, `/forja:doctor` looks binaries up in the same PATH entries as at run time, so a copy inside the project folder no longer counts as installed.

### Fixed

- A `forja-main` made before the repo config was merged (or left from local mode) is fast-forwarded to the remote's default branch by `/forja:start` and `/forja:doctor`, installing and running nothing, and the config is read again. If it cannot fast-forward, the error says so and how to remove `forja-main`.
- A transient GitHub error reading an issue's events no longer sends the job to Needs you. A redo clears the title hold of a job that was held.
- If the old state cannot be moved (on Windows, jobs an older version left running keep files open), `stop` and `status` still work from the old folder, every other command says the old jobs are still running and to retry, and the move is tried again on the next command.
- Forja runs from the repository's main worktree only: from a linked worktree `/forja:setup`, `/forja:start` and `/forja:doctor` refuse and name the main worktree, since the local config in the git folder is shared by every worktree of the repo. `forja-main` of another worktree of the repo no longer counts as a stray one.
- Every process Forja starts is hidden on Windows, including its git and gh calls, so no console windows flash.

### Changed

- `/forja:setup` no longer edits `.git/info/exclude` or `.gitignore`: nothing of Forja's is in the working tree any more except a repo config, and `--commit` commits `.forja/config.json` alone. Choosing GitHub removes a local config it replaces.
- `/forja:doctor` prints the config file it reads, fails (instead of warning) when a repo config is not merged, and before the first `/forja:start` of a repo config checks the checkout's file with a warning that `forja-main` does not exist yet.
- With a local config, a custom reviewer's `agent` path is relative to `.git/forja/` (for example `agents/review-data.md`).
- A merged change to a repo config or its overrides now halts the runner until `/forja:start`, like a local change; before, it applied at the next cycle.
- The restart cap text says what it counts: 3 starts in 24 hours, the first start and 2 restarts.
- An auto tier's build fails whenever `test`, `typecheck` or `build` change a tracked file outside the tier's paths (snapshots, generated files that are not ignored), since the flags come from the final diff (0.1.10).

### Upgrade notes

- Run any Forja command once (`/forja:status` is enough). An untracked `.forja/config.json` that says `"configSource": "local"` moves to `.git/forja/config.json` with `.forja/agents` and `.forja/prompts`, reviewer agent paths under `.forja/` are rewritten, and `.forja/state` moves to `<parent>/<project>-forja-wt/forja-state`; each move is printed. The server and runner an older version left running are stopped first (job processes it started are not; if they hold files the move waits, see above); run `/forja:start` again. A tracked `.forja/config.json` is never moved or read as a local config. The `/.forja/` line older versions added to `.git/info/exclude` and the `.forja/state/` line in `.gitignore` are no longer needed and can be removed.
- A repo install that set a custom `worktreeRoot` (0.1.9 or earlier put `forja-main` there) no longer starts: `/forja:start` refuses and `/forja:doctor` fails, naming where `forja-main` is. Stop Forja, create `<parent>/<project>-forja-wt`, run the printed `git worktree move` (the same for any `forja-<issue>` worktree, or drop those jobs), and remove `worktreeRoot` from `.forja/config.json`. Or switch to a local config with `/forja:setup`. Installs with the default folder need nothing.
- An issue labeled before the upgrade whose title was renamed after the label waits in Needs you on pickup; label it again to start it.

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
