# The terminal shows the plan as a file

**Ticket:** `4 of 4`

## Outcome

When a plan turn ends ready, the terminal shows the Plan draft's title and path with the Next steps strip, and Enter opens the file in the reader. `/plan review` is gone; `/plan` and Shift+Tab still switch Plan mode.

## Acceptance checks

- [ ] **plan-07** (The terminal shows the plan as a file): A terminal test of a ready plan turn sees the title, the `.xagent/plan/…/plan.md` path and the Next steps strip, and Enter opens the reader on that file; a no-plan turn shows only the reply; `/plan review` reports an unknown subcommand.

## Blocked by

- [planning 02](02-outcome-from-files.md)
- [next-steps 02](../../next-steps/7aa339eac26eac6a3a6caefacab093aff5a369fb/02-terminal-strip.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/planning/spec.md`
- **Scenarios:** plan-07
- **Frames:** `plan-folder`
