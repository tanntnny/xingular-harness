# Record line counts for file calls

**Ticket:** 1 of 1

## Outcome

The run record and terminal log show how many lines an individual Edit or Write added and deleted, including overwrites and work outside Git.

## Acceptance checks

- [ ] Both runners record `+3 −0` for a three-line new Write and `+2 −1` for a two-for-one Edit or Write overwrite.
- [ ] No-op, failed, unmeasurable and older calls have no displayed suffix. Measuring counts does not affect writes or add file content to events.
- [ ] Reload preserves the counts and shows them in the terminal log.

## Blocked by

None.

## Source

Approval: `5a86cee2a40b5ae7dbac6571befc63c26a35fd3a`; baseline: `7aa339eac26eac6a3a6caefacab093aff5a369fb`. `specs/changes/spec.md`, `changes-09`; frames `changes-review`, `data-changes`.
