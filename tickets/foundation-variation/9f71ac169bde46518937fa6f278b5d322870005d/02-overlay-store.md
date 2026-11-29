# Variation overlay: inject, edit, remove, drafts and adoption

**Ticket:** `2 of 5`

## Outcome

A Variation is a per-file overlay over its Foundation; saves validate the resolved build, drafts never move the head, adopting does, and versions can be diffed, tagged and restored.

## Acceptance checks

- [ ] **fv-02** (Inject, edit and remove): Add a skill, edit c2 and remove c3, then save. The new version shows one injected, one pinned and one removed file. Save a c2 that pushes the always-on text over the cap. The save is refused and the head is unchanged.
- [ ] **fv-07** (History, drafts and adoption): save a draft. The head is unchanged and turns use the old build. Adopt it, and the next turn uses it. Diff the two versions: only the edited files are listed. Restore the old one: the head moves back, and a restore entry is recorded.

## Blocked by

[foundation-variation 01](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/01-foundation-and-build.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/foundation-variation/spec.md`
- **Scenarios:** fv-02, fv-07
- **Frames:** `variation-edit`, `data-build-resolve`, `meta-agent-proposal`
