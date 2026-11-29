# Plan outcome from files; the plan-draft store is removed

**Ticket:** `2 of 4`

## Outcome

A plan turn reports each planning file with its kind, ends `plan_ready` on the last `plan.md` it wrote or `no_plan` without one, and implementing or revising is an ordinary message. The draft store, `plans.*`, `planDraft` and `<proposed_plan>` parsing are gone, and the Plan-mode prompt describes the folder and ends with Next steps.

## Acceptance checks

- [ ] **plan-02** (The plan's files have kinds): A plan turn writing `share/plan.md`, `share/sketches/a.html`, `share/designs/b.fig` and `share/notes.md` emits four `planning.file.saved` events with kinds `plan`, `sketch`, `design` and `other`; `created` is true on the first write and false on a later edit; `planFiles` lists all four.
- [ ] **plan-03** (A plan turn ends ready, or with no plan): One `plan.md` gives `plan_ready` with that path; two give `plan_ready` with the second and both in `planFiles`; none gives `no_plan` with the reply kept; a reply containing `<proposed_plan>` or `<plan_blocked>` is plain text and no draft is made.
- [ ] **plan-06** (Implementing and revising are ordinary messages): A `sessions.run` still carrying `planDraft` has no effect (no draft read, no hidden plan note); a revising plan turn that edits `share/plan.md` ends `plan_ready` on the same path; `plans.list` is an unknown method.

## Notes

- The `design` row of plan-02 needs [planning 03](03-design-files.md) for `design_import_html` to a file; until then the check writes the `.fig` with `write`.

## Blocked by

- [planning 01](01-gate-and-exclude.md)
- [next-steps 01](../../next-steps/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-tool-and-event.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/planning/spec.md`
- **Scenarios:** plan-02, plan-03, plan-06
- **Frames:** `plan-folder`, `data-planning-files`
