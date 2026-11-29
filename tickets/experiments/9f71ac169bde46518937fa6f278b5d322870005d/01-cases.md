# Cases with versioned checks

**Ticket:** `1 of 5`

## Outcome

A finished run can be saved as a case with checks, and editing checks makes a new case version.

## Acceptance checks

- [ ] **exp-01** (Save a case): Save a case from a run: it lists its request and snapshot. Add a `file` check: the case is at version 2, and version 1 is kept.

## Blocked by

None

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/experiments/spec.md`
- **Scenarios:** exp-01
- **Frames:** `experiment-run`, `data-experiment`
