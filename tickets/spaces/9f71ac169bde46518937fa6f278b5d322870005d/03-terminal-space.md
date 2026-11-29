# Terminal /space and orthogonal execution modes

**Ticket:** `3 of 4`

## Outcome

`/space` shows and switches the space in xagent, and execution modes stay independent of the space.

## Acceptance checks

- [ ] **spaces-04** (Switch space in the terminal): `/space bench` relaunches the session. The next run's record shows the Bench build, and the status line names "Bench".
- [ ] **spaces-05** (Execution modes are separate): in Bench, turn on plan mode. The run's record shows the Bench build with `effectiveMode: plan`.

## Blocked by

[spaces 01](../../spaces/9f71ac169bde46518937fa6f278b5d322870005d/01-space-registry.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/spaces/spec.md`
- **Scenarios:** spaces-04, spaces-05
- **Frames:** `space-switch`
