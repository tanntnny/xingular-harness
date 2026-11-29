# Versioned subagent profile edits

**Ticket:** `4 of 4`

## Outcome

Editing a subagent profile in Bench gives it a Variation history with reset to Foundation.

## Acceptance checks

- [ ] **caps-06** (Edit a subagent profile with history): Edit `explorer`'s instructions. A new scope with one version appears. The next child run of `explorer` records that build. "Reset to Foundation" brings back the built-in text.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/agent-capabilities/spec.md`
- **Scenarios:** caps-06
- **Frames:** `variation-edit`, `capability-choice`
