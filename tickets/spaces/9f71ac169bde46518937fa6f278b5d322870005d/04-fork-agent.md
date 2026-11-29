# Fork an agent

**Ticket:** `4 of 4`

## Outcome

A person can fork an agent into a new agent in the same space, with its own Variation history.

## Acceptance checks

- [ ] **spaces-06** (Fork an agent (last phase)): fork Chat as "Tutor". `agents.list` for Chat shows both. A turn on Tutor records its own scope and Chat's Foundation. Edit Tutor, and Chat's head is unchanged.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/spaces/spec.md`
- **Scenarios:** spaces-06
- **Frames:** `variation-edit`, `data-build-resolve`
