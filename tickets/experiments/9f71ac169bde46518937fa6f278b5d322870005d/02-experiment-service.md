# Experiment service: plan, estimate, cap, isolation, metrics

**Ticket:** `2 of 5`

## Outcome

An experiment runs versions × cases × repetitions in throwaway workspaces under a required cost cap and records each trial's metrics.

## Acceptance checks

- [ ] **exp-02** (Start an experiment): Start with 2 versions × 2 cases × 1 repetition: 4 trials are planned and the estimate is shown. Start without a cap: refused.
- [ ] **exp-03** (Trials run in isolation): Run an experiment: the person's sessions and Wiki are unchanged. Every trial's run record has the probe trigger and the chosen build. A trial on a case with a missing snapshot is recorded as failed, and the rest run.
- [ ] **exp-05** (The cost cap stops the experiment): set a cap below the cost of two trials. The experiment ends partial, its spend is at most the cap plus one in-flight request, and the remaining trials are marked not run.

## Blocked by

[experiments 01](../../experiments/9f71ac169bde46518937fa6f278b5d322870005d/01-cases.md), [spaces 02](../../spaces/9f71ac169bde46518937fa6f278b5d322870005d/02-turn-records-build.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/experiments/spec.md`
- **Scenarios:** exp-02, exp-03, exp-05
- **Frames:** `experiment-run`, `data-experiment`
