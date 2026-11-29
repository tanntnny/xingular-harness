# Inspect any space agent at any build

**Ticket:** `1 of 3`

## Outcome

`agents.inspect` returns the four delivery groups with owner, state, tokens and exact text for any space agent and build.

## Acceptance checks

- [ ] **inspect-01** (Inspect a space's agent): for each space, the joined section texts equal the session-launch system prompt for that build. Each c1–c8 section names its component, and Foundation sections show no edit pointer.
- [ ] **inspect-02** (Inspect any build): inspect a draft and the head. Only the edited section differs. Inspect a build from a previous release, and the result flags that its Foundation text is today's.
- [ ] **inspect-04** (Tools, skills and subagents): for Code, the tools group includes the worktree tools under their plugin, with schemas. The index lists `explorer`, `worker` and `researcher` unless the agent's allowlist narrows them.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/agent-inspection/spec.md`
- **Scenarios:** inspect-01, inspect-02, inspect-04
- **Frames:** `agent-inspect`, `data-build-resolve`, `data-capabilities`
