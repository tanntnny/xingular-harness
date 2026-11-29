# Trend along an agent history

**Ticket:** `4 of 5`

## Outcome

A metric can be read as a trend along the head lineage for one case set and check version.

## Acceptance checks

- [ ] **exp-06** (Trend along an agent's history): run the same case set on three successive versions, and the trend returns three points in lineage order. Change a case's checks, and the trend for the new check version starts empty.

## Blocked by

[experiments 03](../../experiments/9f71ac169bde46518937fa6f278b5d322870005d/03-trial-checks.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/experiments/spec.md`
- **Scenarios:** exp-06
- **Frames:** `experiment-run`, `data-experiment`
