# Agent capabilities

## Goal

Plugins, skills, connectors and subagent profiles are installed and trusted once, in one shared
library. Each agent then chooses which of them it uses, and those choices are part of its versioned
Variation, so an experiment can show what a plugin changes. Today there is no way to switch a plugin
on for one space, and the agent-scope switch can't tell spaces apart.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - the shared library;
  - Foundation defaults per space;
  - per-agent on/off in the Variation;
  - project switch-off;
  - trust;
  - the subagent profile catalog and per-agent allowlist;
  - versioning edits to a subagent profile.
- **Out of scope:**
  - installing from the marketplace;
  - the plugin package format.

## Decisions

- **Shared library:**
  - Installing, updating, removing, trusting, credentials and settings happen once, for everyone.
  - Trust stays global, by code hash.
- **The choice is layered, highest first:**
  1. a project's **off**
  2. the agent's Variation choice
  3. the space Foundation's default
  4. the global choice
  5. the plugin's own default

  A required plugin can't be switched off.
- **The agent's choices are Variation files:**
  - plugin on/off goes with c8;
  - skill on/off goes with c6;
  - the subagent allowlist goes with c5.

  So they version, diff and inherit like every other component.
- **Subagent profiles:**
  - There is one shared catalog of profiles for all spaces: built-in, yours, project and plugin.
  - An agent's allowlist narrows which profiles it may spawn.
  - An agent can also keep private c5 subagents of its own.
- **Profile edits:** a built-in profile is Foundation. Editing it in Bench gives it its own Variation
  scope that the profile pins, so its history is kept.
- **Plugin-shipped agents and profiles** cannot set permissions, hooks or connectors.
- **A run snapshot** records the Variation version its capabilities came from. Old snapshots without it
  still resume.

## Intended behavior

### caps-01 — Foundation defaults per space

A new agent uses its space's default plugins: Chat has generative UI and office documents, Code has
worktrees and subagents, and Bench has the Meta Agent's tools. A plugin installed later is off for every
agent until it is switched on, unless its own default is on.

- **Check:**
  1. Inspect each space's fresh agent: its plugin list matches its Foundation defaults.
  2. Install a new plugin: it is off for all three agents.
- **Frames:** `capability-choice`, `data-capabilities`.

### caps-02 — Switch a plugin for one agent

Switching a plugin on for Chat saves a new Chat version that records the choice. The plugin's tools,
sections and skills appear in Chat's next turn, and nowhere else. Switching it back off is another
version. Diffing the two versions shows only that choice.

- **Check:**
  1. Switch on a plugin for Chat only: Chat's next turn has its tools, and Code's doesn't.
  2. The two Chat versions differ only in the plugin choice file.
- **Frames:** `capability-choice`, `data-capabilities`.

### caps-03 — A project switches a plugin off

A project can switch any optional plugin off for every agent that works in it. Its off wins over the
agent's on. The agent's Variation is not changed.

- **Check:** in a project that switched off web, a Chat turn has no web tools. The same agent outside the
  project has them, and no new Chat version is made.
- **Frames:** `capability-choice`, `data-capabilities`.

### caps-04 — Trust and code

A plugin that runs code needs trust before any agent can use it. Trusting it once covers every agent.
Adopting a version that turns on an untrusted plugin is refused and names the plugin. A new version of
the plugin's code needs trust again.

- **Check:** adopt a draft that turns on an untrusted code plugin: refused. Trust it, then adopt: it
  works. Update the plugin's code, and the next turn is refused until it is trusted again.
- **Frames:** `capability-choice`.

### caps-05 — Subagent allowlist and private subagents

Each agent may spawn only the shared profiles its allowlist names, or all of them when it has no
allowlist. The model is told only about the allowed ones, and a spawn of any other is refused with a
clear message. An agent's private c5 subagents are spawnable only by that agent.

- **Check:**
  1. Give Chat an allowlist of `researcher` only. Chat's index lists only `researcher`, and a spawn of
     `worker` is refused.
  2. A private c5 subagent defined in Code is not spawnable from Chat.
- **Frames:** `capability-choice`, `data-capabilities`.

### caps-06 — Edit a subagent profile with history

Editing a profile in Bench gives that profile its own Variation scope and pins it. Every later edit is a
version, with diff and restore, as for agents. Resetting it to Foundation returns to the built-in text.

- **Check:**
  1. Edit `explorer`'s instructions. A new scope with one version appears.
  2. The next child run of `explorer` records that build.
  3. "Reset to Foundation" brings back the built-in text.
- **Frames:** `variation-edit`, `capability-choice`.

### caps-07 — Old runs and old choices

Agent-scope switches saved before this change are read as a layer under the Variation, so nothing
changes until the person switches again. A run whose snapshot has no Variation version still resumes.

- **Check:** load data with an old agent-scope switch: the effective plugin set is the same as before.
  Resume a run recorded before the change: it resumes with its frozen capabilities.
- **Frames:** `data-capabilities`.
