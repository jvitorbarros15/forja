# Changelog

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
