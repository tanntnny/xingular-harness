# Per-agent plugin choices in the Variation

**Ticket:** `1 of 4`

## Outcome

Each space has default plugins, each agent can switch plugins on or off as a versioned Variation choice, a project off wins, and old choices still apply.

## Acceptance checks

- [ ] **caps-01** (Foundation defaults per space): Inspect each space's fresh agent: its plugin list matches its Foundation defaults. Install a new plugin: it is off for all three agents.
- [ ] **caps-02** (Switch a plugin for one agent): Switch on a plugin for Chat only: Chat's next turn has its tools, and Code's doesn't. The two Chat versions differ only in the plugin choice file.
- [ ] **caps-03** (A project switches a plugin off): in a project that switched off web, a Chat turn has no web tools. The same agent outside the project has them, and no new Chat version is made.
- [ ] **caps-07** (Old runs and old choices): load data with an old agent-scope switch: the effective plugin set is the same as before. Resume a run recorded before the change: it resumes with its frozen capabilities.

## Blocked by

[foundation-variation 02](../../foundation-variation/9f71ac169bde46518937fa6f278b5d322870005d/02-overlay-store.md)

## Source

- **Approval:** `9f71ac169bde46518937fa6f278b5d322870005d`
- **Baseline:** None
- **Spec:** `specs/agent-capabilities/spec.md`
- **Scenarios:** caps-01, caps-02, caps-03, caps-07
- **Frames:** `capability-choice`, `data-capabilities`
