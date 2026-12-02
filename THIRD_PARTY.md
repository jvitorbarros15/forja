# Third-party software

Forja bundles these skills. Each keeps its own LICENSE file in its folder.

| Skill | Path | License | Copyright | Upstream | Bundled copy |
|---|---|---|---|---|---|
| security-audit | `skills/security-audit/` | MIT (`skills/security-audit/LICENSE`) | Copyright (c) 2025-2026 Cloudflare, Inc. | https://github.com/cloudflare/security-audit-skill | copied unchanged on 2026-11-12; the files carry no version or commit |
| ponytail-review | `skills/ponytail-review/` | MIT (`skills/ponytail-review/LICENSE`) | Copyright (c) 2026 DietrichGebert | https://github.com/dietrichgebert/ponytail | `SKILL.md` of the ponytail-review skill, copied on 2026-11-16; the file carries no version or commit |
| impeccable | `skills/impeccable/` | Apache-2.0 (`skills/impeccable/LICENSE`, the standard Apache License 2.0 text) | not stated in the copied files; the upstream repository is owned by the GitHub user pbakaus | https://github.com/pbakaus/impeccable | `SKILL.md` (version 4.8.0), `reference/critique.md` and `reference/audit.md` copied unchanged on 2026-12-02. Forja inlines the `SKILL.md` and these sections into the UI review prompt: critique "Assessment A: Design Review" and "Cognitive Load Checklist", audit "1. Accessibility (A11y)", "3. Theming" and "4. Responsive Design" |

## Adapted text

| Source | License | Copyright | Upstream | Use |
|---|---|---|---|---|
| ui-ux-pro-max | MIT | Copyright (c) 2024 Next Level Builder | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | The "Critical UX checks" list in `agents/review-ui.md` is a checklist adapted from this skill. Its files are not bundled. |

MIT License. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
