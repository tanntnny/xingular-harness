# ADR-0103: Persistent outside-workspace and tool-group approvals

## Decision

An attended person can separately choose to always allow eligible outside-workspace filesystem writes across projects and interactive approval profiles sharing a Harness state directory. Allow once remains available. The saved permission can be revoked, and does not override plan mode, unattended work, host hard denials, or host human-only rules that exclude global approval. Ordinary saved tool permissions never authorize the workspace escape.

Tool approvals may be saved for stable groups. A group grant covers future members of the group; older individual grants remain effective until revoked. The group grant does not enable a tool or override human-only consequential-action checks. Group matching is Harness-owned, not determined by a frontend.

## Consequences

This replaces the earlier one-operation-only boundary decision in ADR-0036 for explicitly saved outside-workspace permission. The choice broadens access across projects and must be clearly labeled, independently revocable, and visible in both frontends. Existing approval records continue to load without granting either permission by default.
