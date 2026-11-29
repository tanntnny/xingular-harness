# Release upgrades, base changed and needs rebase

**Ticket:** `3 of 5`

## Outcome

A release reaches every inherited file, a pinned file whose base changed can be kept, reset or merged, and an invalid resolved build falls back to the last valid one.

## Acceptance checks

- [ ] **fv-03** (A release reaches inherited files): Change the default c4 text in a test Foundation. An agent with c4 inherited compiles the new text. An agent with c4 pinned compiles its own text. Both report the new Foundation defaults in their build.
- [ ] **fv-04** (A pinned file whose base changed): Pin c2, then change the default c2. `variants.get` marks c2 as base changed and returns all three texts. "Take the default" makes a version with c2 inherited. Turns before and after the choice use the expected text.
- [ ] **fv-05** (Needs rebase): make a test release that breaks a pinned agent's build. The next turn runs on the previous build and records it, and `variants.get` reports needs-rebase with the validation message. After a fixing save, the flag is gone.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/foundation-variation/spec.md`
- **Scenarios:** fv-03, fv-04, fv-05
- **Frames:** `foundation-upgrade`, `data-build-resolve`
