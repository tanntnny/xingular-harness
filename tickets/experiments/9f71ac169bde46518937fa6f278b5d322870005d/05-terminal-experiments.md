# Terminal experiment command and page

**Ticket:** `5 of 5`

## Outcome

`xagent experiment` and an Experiments page start, watch, cancel and read experiments.

## Acceptance checks

- [ ] **exp-08** (Watch, cancel and read from the terminal): cancel an experiment mid-run. Finished trials keep their results, running ones are marked cancelled, and the page shows the experiment as cancelled.

## Blocked by

[experiments 02](../../experiments/9f71ac169bde46518937fa6f278b5d322870005d/02-experiment-service.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/experiments/spec.md`
- **Scenarios:** exp-08
- **Frames:** `experiment-run`
