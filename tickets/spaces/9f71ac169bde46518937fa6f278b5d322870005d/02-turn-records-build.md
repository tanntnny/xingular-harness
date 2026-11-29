# A turn runs on its space agent and records the build

**Ticket:** `2 of 4`

## Outcome

A turn in a space runs on that space's default agent, and its run record carries the full build, kept by continuations.

## Acceptance checks

- [ ] **spaces-02** (A turn runs on its space's agent): a turn in each space records `preset`, `variantScope`, `variantVersion`, `foundationRelease` and `foundationDefaults`. Move the head, then continue the run, and the build is unchanged.

## Blocked by

[spaces 01](../../spaces/9f71ac169bde46518937fa6f278b5d322870005d/01-space-registry.md), [foundation-variation 01](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/01-foundation-and-build.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/spaces/spec.md`
- **Scenarios:** spaces-02
- **Frames:** `space-switch`, `data-build-resolve`
