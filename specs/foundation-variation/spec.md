# Foundation and Variation

## Goal

Every agent is built the same way:
- a **Foundation** that ships with a release and is never edited at run time;
- a **Variation**, a versioned overlay that can inject, edit or remove the eight c1–c8 components.

A release improves every file you have not edited, and never overwrites one you have. This replaces
the copy of each preset's c1/c2/c4 text into the stored variant. That copy stops following releases
after its first automatic refresh, which is why prompts go stale today.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - what belongs to the Foundation and to the Variation;
  - the three file states (inherited, pinned, removed);
  - versions, drafts, adopting, tags, restore and diff;
  - the build a run pins;
  - release upgrades, base changes and needs-rebase;
  - migrating existing variants.
- **Out of scope:**
  - per-agent plugin, skill and subagent choices ([agent-capabilities](../agent-capabilities/spec.md));
  - the screens that show all this (App `specs/bench-versions`).

## Decisions

- **The Foundation** holds:
  - the Harness sections;
  - tool definitions and their group guidance;
  - default skills and default plugins;
  - the space's default text for every c1–c8 file.

  Only a release changes it.
- **The Variation** is an overlay. A file left out is inherited, an edited file is pinned, and a file
  marked `null` is removed.
- **A version's fingerprint** covers the overlay's files and its removals, so two different overlays
  never share a fingerprint.
- **A run pins its build:** Foundation release, Foundation defaults and Variation version.
- **Validation applies to the resolved build**, never to the overlay alone. A build that fails after a
  release never fails a turn: the agent keeps its last valid build and is flagged "needs rebase".
- **Old variants** stored as full copies still read exactly as before, with their fingerprints
  unchanged. A space's own scope is migrated once into an overlay. The migration is a version of its
  own, so you can restore the old one.
- **Drafts don't change anything live.** Edits from Bench and proposals start as drafts. Nothing changes
  what a turn runs on until someone adopts it.

## Intended behavior

### fv-01 — A fresh agent inherits everything

A new space scope has an empty overlay. Every c1–c8 file is inherited from its space's Foundation, and
the compiled prompt is exactly the Foundation's.

- **Check:** for each space, `variants.get head` lists every component as inherited. The build's text
  equals the Foundation defaults.
- **Frames:** `variation-edit`, `data-build-resolve`.

### fv-02 — Inject, edit and remove

A person or an adopted proposal can change the Variation in three ways:
- **Inject:** add a file the Foundation does not have, such as a new skill, subagent or script.
- **Edit:** change a Foundation file, which pins it.
- **Remove:** mark a Foundation file `null`.

Each save is validated against the resolved build. A save that fails changes nothing and says why.
A save that passes makes a new version with a note and the components it touched.

- **Check:**
  1. Add a skill, edit c2 and remove c3, then save. The new version shows one injected, one pinned and
     one removed file.
  2. Save a c2 that pushes the always-on text over the cap. The save is refused and the head is
     unchanged.
- **Frames:** `variation-edit`, `data-build-resolve`.

### fv-03 — A release reaches inherited files

When a release changes a Foundation default, every agent that inherits that file uses the new text on
its next turn, with no new Variation version. A pinned file keeps its text.

- **Check:**
  1. Change the default c4 text in a test Foundation. An agent with c4 inherited compiles the new text.
  2. An agent with c4 pinned compiles its own text.
  3. Both report the new Foundation defaults in their build.
- **Frames:** `foundation-upgrade`, `data-build-resolve`.

### fv-04 — A pinned file whose base changed

When the Foundation default under a pinned file changes, that file is marked **base changed**. You can
compare three texts: the base you edited from, the new default and your text. Then you choose one of:
- **keep mine**, which pins again on the new base;
- **take the default**, which inherits again;
- **save a merge**, which pins the merged text.

Each choice is a new version. Doing nothing keeps the pinned text running.

- **Check:**
  1. Pin c2, then change the default c2. `variants.get` marks c2 as base changed and returns all three
     texts.
  2. "Take the default" makes a version with c2 inherited.
  3. Turns before and after the choice use the expected text.
- **Frames:** `foundation-upgrade`.

### fv-05 — Needs rebase

If a release makes an agent's resolved build invalid (for example, a new default skill whose trigger
line the pinned c2 lacks, or always-on text over the cap), the agent is flagged **needs rebase**. Its
turns keep running on its last valid build and say so once. The flag clears when a saved version
resolves cleanly.

- **Check:** make a test release that breaks a pinned agent's build. The next turn runs on the previous
  build and records it, and `variants.get` reports needs-rebase with the validation message. After a
  fixing save, the flag is gone.
- **Frames:** `foundation-upgrade`, `data-build-resolve`.

### fv-06 — Migrate existing variants

On first start after this change, each space scope whose head is a full copy is migrated once:
- a file identical to the newest text the Harness itself wrote becomes **inherited**;
- every other file stays **pinned**, with the base it was edited from.

The migration is recorded as its own restorable version, and running it again changes nothing. Other
scopes, such as an assistant's own scope, are not migrated and still read as before.

- **Check:**
  1. Run the migration on a copy of real data with a chat c1 the person edited. c1 is pinned, and c2
     and c4 are inherited.
  2. A second start adds no version.
  3. Restoring the pre-migration version reproduces its fingerprint.
  4. An old run's `variantVersion` still resolves.
- **Frames:** `foundation-upgrade`, `data-build-resolve`.

### fv-07 — History, drafts and adoption

Each Variation scope keeps its lineage. A version records its parent, source (seed, edit, refinement,
proposal, migration, import or restore), note, time and the components it changed.

You can do these things:
- **Diff** two versions, file by file, as resolved text or as overlays.
- **Tag** a version, untag it, or restore it.
- **Save a draft**, which never moves the head.
- **Adopt a draft**, which moves the head after checking plugin-code trust.

- **Check:** save a draft. The head is unchanged and turns use the old build. Adopt it, and the next turn
  uses it. Diff the two versions: only the edited files are listed. Restore the old one: the head moves
  back, and a restore entry is recorded.
- **Frames:** `variation-edit`, `meta-agent-proposal`.

### fv-08 — Terminal surface

In `xagent`, the Variant page shows each c1–c8 file as inherited, pinned, removed or base changed. It
lets you edit, save as a draft, adopt, diff and restore, and it has **Reset to Foundation** for one file
or for all of them.

- **Check:** reset c2 to Foundation from the terminal. A new version shows c2 inherited, and the next
  turn's prompt has the default c2.
- **Frames:** `variation-edit`.
