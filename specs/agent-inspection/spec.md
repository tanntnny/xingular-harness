# Agent inspection

## Goal

Let a person see exactly what any agent gives the model, for any build, and see who owns each part:
- each space's default agent, including the Meta Agent;
- each subagent profile;
- each fork.

This is the data behind Bench's Map and the terminal's `/space inspect`. It generalises today's preset
inspection to any agent and to the Foundation and Variation split.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - one read-only inspection call for any agent and build;
  - four groups in the order the model receives them;
  - the owner and state of each part;
  - exact text;
  - the terminal view.
- **Out of scope:**
  - editing ([foundation-variation](../foundation-variation/spec.md));
  - the App's layout (App `specs/bench-map`).

## Decisions

- **Inspection is read-only.** It never starts a session or calls a model.
- **There are four groups, in delivery order:**
  1. **System prompt**: one entry per `##` section, in prompt order.
  2. **Context updates**: the dynamic sections and what triggers them.
  3. **Tools**: by group, with name, description, input schema and owning plugin.
  4. **Skills and subagents index**: what the model is told it can load or spawn.
- **Owners** are Foundation, Variation (with its cN), App, or Plugin (named).
- **State** is shown for Variation parts only: inherited, pinned, removed or base changed.
- **Each entry** carries its token estimate and its delivery (system prompt or context update).
- **The exact text** matches what a session on that build would get, apart from per-turn dynamic values,
  which are shown as placeholders.

## Intended behavior

### inspect-01 — Inspect a space's agent

Inspecting Chat at its head returns the four groups. The system-prompt group lists each section in
prompt order with heading, owner, state, tokens and text. The totals give each owner's share.

- **Check:** for each space, the joined section texts equal the session-launch system prompt for that
  build. Each c1–c8 section names its component, and Foundation sections show no edit pointer.
- **Frames:** `agent-inspect`, `data-build-resolve`.

### inspect-02 — Inspect any build

The same call takes a version, a tag or a draft. Inspecting an old build shows the Foundation that
build recorded, if this release still has it. Otherwise it shows the current Foundation and says so.

- **Check:** inspect a draft and the head. Only the edited section differs. Inspect a build from a
  previous release, and the result flags that its Foundation text is today's.
- **Frames:** `agent-inspect`.

### inspect-03 — Inspect the Meta Agent and subagent profiles

The Meta Agent is inspected like any other agent. A subagent profile is inspected as its child run
would see it: the Foundation's child sections, its role section, and its own Variation if it pins one.
The result also shows the tools it is narrowed to.

- **Check:** inspecting `explorer` shows its role section and only its allowed tools. Inspecting the Meta
  Agent shows its role and its Bench tools.
- **Frames:** `agent-inspect`.

### inspect-04 — Tools, skills and subagents

The tools group lists every tool the agent would have, by group. Each tool has its description, its
input schema, the plugin that provides it, and whether it needs approval. The index group lists:
- the skills the model is told about, with their trigger text;
- the subagent profiles this agent may spawn.

- **Check:** for Code, the tools group includes the worktree tools under their plugin, with schemas.
  The index lists `explorer`, `worker` and `researcher` unless the agent's allowlist narrows them.
- **Frames:** `agent-inspect`, `data-capabilities`.

### inspect-05 — Terminal view

In `xagent`, `/space inspect [space] [section]` shows the groups as a list. You can open one section's
exact text and copy the whole prompt. `/preset inspect` still works.

- **Check:** `/space inspect chat` lists the sections with owners and tokens. Opening "Guardrails" shows
  c2's text and its state.
- **Frames:** `agent-inspect`.
