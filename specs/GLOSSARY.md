# Glossary

Shared words for the Harness, the `xagent` terminal and the App. The App's own
[`specs/GLOSSARY.md`](../../agent-app-electron/specs/GLOSSARY.md) adds screen words and points back here.

## Spaces and agents

**Space**: A product area with its own pages, storage and default agent. There are three:
- **Chat** keeps its files in managed storage.
- **Code** works in local folders.
- **Bench** is where you inspect, edit, version and experiment on every agent.

A space replaces what was called a *preset*. The old word is still accepted on input. On disk, Bench
keeps the id `workbench`, and `office` is read as Chat. A space is not an execution mode.

**Execution mode**: How one turn runs: normal, plan, goal or super. It works the same in every space.

**Agent**: What answers in a space: the space's Foundation plus one Variation scope. Each space ships
one default agent:
- **Chat** in Chat
- **Code** in Code
- **Meta Agent** in Bench

An agent belongs to one space only. A **fork** is a new agent in the same space, made from another
agent's Variation (`basedOn`). Forks are the last phase of this work.

**Meta Agent**: Bench's default agent. It reads runs, versions and experiment results, and proposes
Variation changes as drafts. It never edits a Foundation, and it never adopts its own proposal.

**Subagent profile**: A shared, task-shaped helper that any agent may spawn, such as explorer, worker,
researcher or one of yours. There is one catalog for all spaces. Each agent's Variation says which
profiles it may spawn.

## What an agent is made of

**Foundation**: The part of an agent that ships with a Harness release and is never edited at run time.
It includes:
- the Harness sections (identity, role, autonomy, permission, steering, writing, reporting);
- tool definitions and their group guidance;
- default skills and default plugins;
- the space's **default c1–c8 text**.

A Foundation is identified by its **release** (the package version) and its **defaults** (a fingerprint of
the default c1–c8 text).

**Variation**: The editable, versioned part of an agent, adapted from Harness². It is an overlay over
the Foundation's eight components (c1–c8). A file can be in three states:
- **inherited**: it is not in the overlay, so the Foundation default applies and follows every release;
- **pinned**: it was edited, so the Variation's text applies;
- **removed**: it is marked `null`, so the component is absent.

Each saved overlay is a **version**, named by its fingerprint. In code, data and the protocol a
Variation is still a `variant`: the `variants.*` methods and the `variants/<scope>/` store.

**c1–c8**: The eight Variation components, numbered as in Harness²:
- **c1** system prompt
- **c2** guardrails
- **c3** memory
- **c4** tool guidance
- **c5** subagents
- **c6** skills
- **c7** scripts
- **c8** plugins

"c1–c8" always means these components. Refinement's candidates are labelled `r1..rk`.

**Build**: The exact harness a run used: Foundation release, Foundation defaults and Variation version,
for example `1.0.3 · d41c… · a1b2c3d4`. Every run records its build, and every metric is keyed by it.

**Base changed**: The state of a pinned file whose Foundation default has changed since it was edited.
You can keep the pinned text, take the new default, or merge the two.

**Needs rebase**: The state of a Variation whose resolved build fails validation after a release, for
example because it goes over the always-on cap. Turns keep running on the last valid build until you
fix the overlay.

**Draft**: A saved version that does not move the head. Edits from Bench and every Meta Agent proposal
start as drafts. **Adopting** a draft moves the head to it. A Plan, Sketch or Design draft is a different
thing: a file in the planning folder.

## Sessions

**Catalog**: The list of saved sessions a host shows, and the namespace its pins belong to. It is one
space's history folder in the terminal, and one space's saved conversations in the App. Two catalogs
never share pins.

**Session pin**: A person's bookmark on one saved session in one catalog. Pinned sessions are listed
first, newest pin first, in `/session` and in the App's **Pinned** section. Ending a session keeps its
pin; removing the session removes it. No turn reads a pin, and no model sees one.

## Artifacts

**Artifact**: A typed, versioned object that a person and an agent both edit, such as a document,
deck, sheet, design, whiteboard, data set or web page. It lives in the shared artifact store, not in a
project folder or the files vault. Its **head revision** is the latest saved version.

**Share link**: A link that opens one artifact on another device, made by a person and never by the
agent. Anyone with the link can open it, on the computer's private network or Tailscale. It shows
the head revision, runs the page sandboxed, and lists its files. A viewer cannot change anything.
Stopping the share makes the link dead.

## Planning and review

**Planning folder**: `.xagent/plan/` in a conversation's working folder: the project or worktree, or
the conversation's own workspace folder for a chat with no project. It is the only place Plan mode may
write. Each plan has its own folder, `.xagent/plan/<slug>/`. Git leaves it out through the
repository's local exclude file. Every file in it is a **planning file**. Spec files are not planning
files.

**Plan draft**: The plan itself, `.xagent/plan/<slug>/plan.md`, whose first line is `# <Title>`. A
plan turn leaves one, or none when nothing needs building. The person reads and may edit it as an
ordinary file.

**Sketch draft**: A self-contained HTML page in `.xagent/plan/<slug>/sketches/` that shows a UI
idea. Hosts show it inert: no scripts and no network. A question's choice can link its sketch.

**Design draft**: An OpenPencil `.fig` file in `.xagent/plan/<slug>/designs/`.

**Changes**: The review of what changed in a working folder, for one **scope**: **uncommitted**
(the working tree and index against HEAD), **turn** (what one turn changed, from its start and end
snapshots) or **branch** (against the merge-base with the base branch). Ignored files never show.

**Change summary**: The files, additions and deletions a turn made, saved on its run.

**Review comment**: A comment on a line or range in Changes. Comments are sent together as part of one
message from the person, and quoted to the agent with their path and line.

**Next steps offer**: One or two context-specific actions the agent places under a reply with
`next_steps`, optionally with a title and description. A **reply step** sends an ordinary message or
fills the composer; an **open step** shows a file or Changes; a **dismiss step** closes the current
offer without sending or starting a run. These actions are separate from tool-permission approvals.

**Approved spec**: The commit `xagent specs commit <capability>` makes after the person approves in
the chat. It holds only the spec files and carries the trailer `Spec-Approved: <capability>`.
`$to-ticket` builds tickets from it. Approvals made before this change live under
`refs/xingular/visual-spec/approved`.

## Measuring

**Case**: A saved request, built from a real run, that an experiment can replay. It has its workspace
snapshot and optional checks.

**Check**: A test you attach to a case. It has one of three kinds:
- **command**: the exit code of a command run in the trial's workspace;
- **file**: a file exists, or matches a pattern;
- **rubric**: questions answered by the experiment's model.

Checks are versioned with the case.

**Experiment**: Agent versions × cases × repetitions, each run in a throwaway workspace. Every
**trial** records its build, its metrics and its check results. Check results stay in experiment
records and never reach refinement.

**Refinement**: Harness²'s blind improvement loop for one scope. It replays a request, proposes
candidate Variations, and has a blind selector pick one. It sees no scores. Its chosen candidate is a
draft.

## Sync and handoff

**Device**: One computer or VM running a Harness daemon or host, identified by a persistent
`deviceId`, a human-readable label, its OS/arch, and an Ed25519/X25519 keypair. Private keys live
only in the device's `SecretStore`.

**Sync vault**: A person's end-to-end encrypted sync boundary, keyed by one 32-byte symmetric
**Vault Key** shared among paired devices. All blobs and logs are encrypted client-side before
leaving the device.

**Sync scope**: The rule in `sync-policy.json` that decides which spaces, projects, conversations
and shared stores replicate across devices (Chat auto-syncs by default; Code is opt-in per project
or session).

**Direct peer**: A paired device reachable directly over Tailscale or a private LAN using sealed
NaCl RPC, enabling instant sync, session handoff, and remote attach with no cloud server.

**Async store**: A pluggable remote store (Local/Cloud-Synced Folder, BYO S3 / Cloudflare R2, or a
Sync Hub) holding content-addressed encrypted blobs and per-device append-only logs so offline
machines converge when they wake.

**Project locator**: A device-local mapping from a synced logical project ID to that computer's own
local folder path (`project-locators.json` in Agent; `folder_locators` in Workspace). Local paths
never replicate as global truth.

**Session lease**: The device that currently owns active execution for a synced session
(`ownerDeviceId`), preventing two computers from running turns concurrently on the same thread.

**Session handoff**: Moving a session (active or idle) from one computer to another by quiescing
any active run, transferring a signed, encrypted **Handoff bundle** (native history, runs,
`continuationOf` state, and managed files or Git commits/patches/untracked delta), hydrating it
safely on the target computer, and optionally continuing execution there.

**Remote attach**: Opening and steering a live session that continues executing on a paired remote
device, with one-click **Pull to this computer** to convert it into a full session handoff.
