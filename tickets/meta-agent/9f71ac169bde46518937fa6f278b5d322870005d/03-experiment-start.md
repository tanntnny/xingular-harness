# Start an experiment with approval

**Ticket:** `3 of 3`

## Outcome

`experiment_start` asks the person for approval and a cost cap before any experiment runs.

## Acceptance checks

- [ ] **meta-03** (Test a proposal): `experiment_start` without approval is denied. With approval, the experiment runs the draft and the head with the stated cap.

## Blocked by

[meta-agent 01](../../meta-agent/9f71ac169bde46518937fa6f278b5d322870005d/01-role-and-read-tools.md), [experiments 02](../../experiments/9f71ac169bde46518937fa6f278b5d322870005d/02-experiment-service.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/meta-agent/spec.md`
- **Scenarios:** meta-03
- **Frames:** `meta-agent-proposal`, `experiment-run`
