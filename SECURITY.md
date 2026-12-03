# Security policy

## Supported versions

Security fixes are provided for Forja 0.1.x.

## Reporting a vulnerability

Open the repository's [Security tab](https://github.com/jvitorbarros15/forja/security/advisories) and select **Report a vulnerability** to submit a private report. Include the affected version, steps to reproduce, and the impact.

## Scope

Forja runs agent CLIs and check commands in job worktrees with your user rights, environment, and GitHub CLI credentials. Check commands can execute code the builder wrote, and Forja cannot sandbox them.

The trust boundary is the `approvers` list and owner approval. Only logins on that list can label issues or run `/approve` and `/redo`. Every tier requires owner approval by default. Auto approval is opt-in and path-bound, and changes to protected paths always require owner approval. The issue title is the one text outside that boundary. Forja reads the issue's events when it picks the issue up: the job starts only when the title was not renamed after the approver's last label, and the spec agent then reads that title, snapshotted, as data. A rename after the label holds the issue in Needs you until an approver labels it again. Events that lag behind the title GitHub lists are caught only when the issue already has an earlier rename, so a first rename that the events do not show yet is not noticed. Events Forja cannot read (a GitHub error) leave the issue for the next cycle: nothing is started or held meanwhile. See the [README safety model](README.md#safety-model).
