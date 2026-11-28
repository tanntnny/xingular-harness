# Spaces

## Goal

Make a **space** the one choice of what you are working in: Chat, Code or Bench. Each space brings its
own default agent, built from that space's Foundation and its own Variation. Every run records which
space and which build it used. Spaces replace presets. Today a preset only picks a stored prompt
variant, and Workbench is not passed through every path.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - the space registry: Chat, Code and Bench;
  - each space's default agent and storage kind;
  - choosing a space from the terminal and the server;
  - what a run records;
  - accepting the old preset names;
  - forking an agent (last phase).
- **Out of scope:**
  - how a Foundation and a Variation are put together ([foundation-variation](../foundation-variation/spec.md));
  - the App's pages for each space (App `specs/space-navigation`).

## Decisions

- The three spaces are Chat (`chat`, managed storage), Code (`code`, local folders) and Bench
  (`workbench` on disk, labelled Bench, local folders).
- `office` is read as Chat, and `bench` is accepted on input as Bench.
- The run record keeps its `preset` field and values, so older builds and the retired app still read
  new runs.
- `presets.*` server methods stay as aliases of `spaces.*`.
- A space is not an execution mode. Plan, goal and super work the same in every space.
- An agent belongs to one space. A fork stays in its source's space.

## Intended behavior

### spaces-01 — List the spaces

Asking the Harness for its spaces returns Chat, Code and Bench, in that order. Each one comes with its
label, its description, its storage kind, its default agent, and its Foundation release and defaults.
Legacy ids are not listed.

- **Check:** `spaces.list` and `presets.list` return the same three entries. Bench reports the id
  `workbench`, the label "Bench" and the default agent "Meta Agent".
- **Frames:** `space-switch`, `data-build-resolve`.

### spaces-02 — A turn runs on its space's agent

A turn started in a space runs on that space's default agent. Its build is resolved from that space's
Foundation and the agent's Variation head. The run record names the space, the agent's Variation scope
and the full build. A continuation of the run keeps the same build, even if the head has moved since.

- **Check:** a turn in each space records `preset`, `variantScope`, `variantVersion`,
  `foundationRelease` and `foundationDefaults`. Move the head, then continue the run, and the build is
  unchanged.
- **Frames:** `space-switch`, `data-build-resolve`.

### spaces-03 — Old names keep working

A request that names `office` runs in Chat. A request that names `bench` or `workbench` runs in Bench.
Any other unknown space is refused with a message that lists the three spaces. Existing run records
and thread data are read unchanged.

- **Check:** a turn with `preset: 'office'` records Chat's build. A turn with `bench` records
  `workbench`. A turn with `team` is refused. A run record written before this change still loads.
- **Frames:** `space-switch`.

### spaces-04 — Switch space in the terminal

In `xagent`, `/space` shows the current space. `/space chat|code|bench` relaunches the session on that
space's default agent and says which build it now uses. `/preset` still works and behaves the same way.

- **Check:** `/space bench` relaunches the session. The next run's record shows the Bench build, and the
  status line names "Bench".
- **Frames:** `space-switch`.

### spaces-05 — Execution modes are separate

Plan, goal and super modes can be used in any space. Changing the mode never changes the space or the
build, and changing the space keeps the mode the person chose, unless that space's default mode applies
to a new session.

- **Check:** in Bench, turn on plan mode. The run's record shows the Bench build with
  `effectiveMode: plan`.
- **Frames:** `space-switch`.

### spaces-06 — Fork an agent (last phase)

You can make a new agent in a space from an existing agent, for example a Tutor made from Chat. The
fork's first version copies the source's current Variation, records `basedOn`, and from then on has
its own history. A fork uses its space's Foundation and appears in that space's agent list. Deleting a
fork never touches its source.

- **Check:** fork Chat as "Tutor". `agents.list` for Chat shows both. A turn on Tutor records its own
  scope and Chat's Foundation. Edit Tutor, and Chat's head is unchanged.
- **Frames:** `variation-edit`, `data-build-resolve`.
