# Review comments reach the agent as one message

**Ticket:** `2 of 3`

## Outcome

A person can send comments on diff lines with `reviewComments` on `sessions.run`, `followUp` or `steer`. The agent gets one message quoting each line with its path and line number, and the run record keeps the comments.

## Acceptance checks

- [ ] **changes-05** (Review comments reach the agent as one message): `sessions.followUp {text: '', reviewComments: [two]}` produces a request whose person message contains both `path:line` entries, their quoted lines and texts, and the default sentence; `runs.get` returns the two comments; a comment whose path is outside the repository is refused.

## Blocked by

None

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/changes/spec.md`
- **Scenarios:** changes-05
- **Frames:** `changes-review`, `data-changes`
