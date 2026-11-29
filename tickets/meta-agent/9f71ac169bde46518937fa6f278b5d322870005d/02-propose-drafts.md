# Proposals as drafts the Meta Agent cannot adopt

**Ticket:** `2 of 3`

## Outcome

`variation_propose` saves validated drafts with evidence, and adopting stays with the person.

## Acceptance checks

- [ ] **meta-02** (Propose a change as a draft): A proposal that edits Chat's c2 creates a draft with source "proposal" and the session's run id. Chat's head is unchanged. An invalid proposal, for example one over the cap, is refused, and the reply says why.
- [ ] **meta-04** (The person adopts or rejects): The Meta Agent calls the adopt method: refused. The person adopts: the head moves, and the next Chat turn uses it. The person rejects another draft: it stays listed as rejected.

## Blocked by

[meta-agent 01](../../meta-agent/9f71ac169bde46518937fa6f278b5d322870005d/01-role-and-read-tools.md), [foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/meta-agent/spec.md`
- **Scenarios:** meta-02, meta-04
- **Frames:** `meta-agent-proposal`, `data-proposal`
