# Foundation module and build identity

**Ticket:** `1 of 5`

## Outcome

Each space has a Foundation with its own default c1–c8 text, and every run records its full build (Foundation release, Foundation defaults, Variation version).

## Acceptance checks

- [ ] **fv-01** (A fresh agent inherits everything): for each space, `variants.get head` lists every component as inherited. The build's text equals the Foundation defaults.

## Blocked by

None

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/foundation-variation/spec.md`
- **Scenarios:** fv-01
- **Frames:** `variation-edit`, `data-build-resolve`
