# Changes in the terminal

**Ticket:** `3 of 3`

## Outcome

In `xagent`, `/changes` shows the session folder's changes with scope keys, a unified diff per file, and line comments sent together.

## Acceptance checks

- [ ] **changes-07** (Changes in the terminal): A terminal test opens `/changes` on a fixture with two changed files, opens one and comments on a line (`c`); `s` sends one message with the comment block; `t` / `/changes turn` shows only the last turn's files, and `b` the branch.

## Blocked by

- [changes 01](01-scopes-and-diffs.md)
- [changes 02](02-review-comments.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/changes/spec.md`
- **Scenarios:** changes-07
- **Frames:** `changes-review`
