# Space registry and old names

**Ticket:** `1 of 4`

## Outcome

The Harness lists Chat, Code and Bench as spaces, with presets.* as aliases, and maps office and bench to their spaces.

## Acceptance checks

- [ ] **spaces-01** (List the spaces): `spaces.list` and `presets.list` return the same three entries. Bench reports the id `workbench`, the label "Bench" and the default agent "Meta Agent".
- [ ] **spaces-03** (Old names keep working): a turn with `preset: 'office'` records Chat's build. A turn with `bench` records `workbench`. A turn with `team` is refused. A run record written before this change still loads.

## Blocked by

None

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/spaces/spec.md`
- **Scenarios:** spaces-01, spaces-03
- **Frames:** `space-switch`, `data-build-resolve`
