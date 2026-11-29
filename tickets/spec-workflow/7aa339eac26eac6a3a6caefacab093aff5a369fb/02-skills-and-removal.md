# Skills use Changes and the approval commit; Spec Review is removed

**Ticket:** `2 of 2`

## Outcome

`plan-spec` ends a draft with `xagent specs check` and Next steps (review in Changes, approve, revise); `to-ticket` reads the latest `Spec-Approved` commit, falling back to the old ref. `visualSpec.*`, `terminal.visualSpec.*` and the Files page Spec Review entry are gone.

## Acceptance checks

- [ ] **specflow-01** (The draft is reviewed in Changes): The skill text names `xagent specs check` and `next_steps` with the three steps; in a fixture with a new `specs/share/spec.md`, an edited board and an unrelated edit, `changes.status {scope: 'uncommitted', paths: ['specs/']}` lists only the two spec files and the board has a frame summary.
- [ ] **specflow-04** (Tickets come from the approval commit): The skill gives the `git log --grep` lookup, the baseline rule and the fallback to `refs/xingular/visual-spec/approved`; with two approval commits the lookup returns the newer and its baseline is the older; with one old-ref approval then one trailer commit, the baseline is the old-ref approval.
- [ ] **specflow-05** (No approval yet): The skill's "No approval yet" text names Changes, the "Approve the spec" reply and the unwritten preview, and no longer names Spec Review.
- [ ] **specflow-07** (Spec Review is gone): `visualSpec.history` is an unknown method; the terminal Files page's first rows are the project's files; searching `builtin/skills` for "Spec Review" finds nothing.

## Notes

- `VISUAL_SPEC_PLUGIN` still registers the two skills.
- Update `docs/terminal-tui.md` and `CHANGELOG.md`.

## Blocked by

- [spec-workflow 01](01-specs-check-and-commit.md)
- [changes 01](../../changes/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-scopes-and-diffs.md)
- [next-steps 01](../../next-steps/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-tool-and-event.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/spec-workflow/spec.md`
- **Scenarios:** specflow-01, specflow-04, specflow-05, specflow-07
- **Frames:** `spec-approve`, `data-changes`, `data-spec-approve`
