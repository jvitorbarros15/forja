# Third-party software

Forja bundles these skills. Each keeps its own LICENSE file in its folder.

| Skill | Path | License | Copyright | Upstream | Bundled copy |
|---|---|---|---|---|---|
| security-audit | `skills/security-audit/` | MIT (`skills/security-audit/LICENSE`) | Copyright (c) 2025-2026 Cloudflare, Inc. | https://github.com/cloudflare/security-audit-skill | copied unchanged on 2026-11-12; the files carry no version or commit |
| ponytail-review | `skills/ponytail-review/` | MIT (`skills/ponytail-review/LICENSE`) | Copyright (c) 2026 DietrichGebert | https://github.com/dietrichgebert/ponytail | `SKILL.md` of the ponytail-review skill, copied on 2026-11-16; the file carries no version or commit |
| impeccable | `skills/impeccable/` | Apache-2.0 (`skills/impeccable/LICENSE`, the standard Apache License 2.0 text) | not stated in the copied files; the upstream repository is owned by the GitHub user pbakaus | https://github.com/pbakaus/impeccable | `SKILL.md` (version 4.8.0), `reference/critique.md` and `reference/audit.md` copied unchanged on 2026-12-02. Forja inlines the `SKILL.md` and these sections into the UI review prompt: critique "Assessment A: Design Review" and "Cognitive Load Checklist", audit "1. Accessibility (A11y)", "3. Theming" and "4. Responsive Design" |
