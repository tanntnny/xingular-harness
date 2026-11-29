# Trial checks and the refinement wall

**Ticket:** `3 of 5`

## Outcome

Case checks run in each trial's retained workspace, results are summarised per version, and refinement never sees them.

## Acceptance checks

- [ ] **exp-04** (Metrics and checks per trial): A trial that writes the required file passes its `file` check. A trial that does not, fails it. The summary's pass rate for each version matches its trials.
- [ ] **exp-07** (Refinement never sees check results): put a check-result file in the evidence folder of a test refinement: the refinement stops at the tripwire.

## Blocked by

[experiments 02](../../experiments/9f71ac169bde46518937fa6f278b5d322870005d/02-experiment-service.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/experiments/spec.md`
- **Scenarios:** exp-04, exp-07
- **Frames:** `experiment-run`, `data-experiment`
