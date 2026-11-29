# Trust checked when adopting

**Ticket:** `2 of 4`

## Outcome

Adopting a version that turns on untrusted plugin code is refused until the code is trusted.

## Acceptance checks

- [ ] **caps-04** (Trust and code): adopt a draft that turns on an untrusted code plugin: refused. Trust it, then adopt: it works. Update the plugin's code, and the next turn is refused until it is trusted again.

## Blocked by

[agent-capabilities 01](../../agent-capabilities/9f71ac169bde46518937fa6f278b5d322870005d/01-per-agent-plugins.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/agent-capabilities/spec.md`
- **Scenarios:** caps-04
- **Frames:** `capability-choice`
