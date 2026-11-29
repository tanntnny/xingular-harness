# Subagent allowlist and private subagents

**Ticket:** `3 of 4`

## Outcome

Each agent spawns only the shared profiles its allowlist names, plus its own private subagents.

## Acceptance checks

- [ ] **caps-05** (Subagent allowlist and private subagents): Give Chat an allowlist of `researcher` only. Chat's index lists only `researcher`, and a spawn of `worker` is refused. A private c5 subagent defined in Code is not spawnable from Chat.

## Blocked by

[agent-capabilities 01](../../agent-capabilities/9f71ac169bde46518937fa6f278b5d322870005d/01-per-agent-plugins.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/agent-capabilities/spec.md`
- **Scenarios:** caps-05
- **Frames:** `capability-choice`, `data-capabilities`
