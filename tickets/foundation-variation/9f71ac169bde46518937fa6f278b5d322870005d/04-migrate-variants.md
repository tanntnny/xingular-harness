# Migrate existing full-copy variants

**Ticket:** `4 of 5`

## Outcome

Each space scope stored as a full copy is migrated once into an overlay, as a restorable version, without changing old fingerprints.

## Acceptance checks

- [ ] **fv-06** (Migrate existing variants): Run the migration on a copy of real data with a chat c1 the person edited. c1 is pinned, and c2 and c4 are inherited. A second start adds no version. Restoring the pre-migration version reproduces its fingerprint. An old run's `variantVersion` still resolves.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/foundation-variation/spec.md`
- **Scenarios:** fv-06
- **Frames:** `foundation-upgrade`, `data-build-resolve`
