# Planning folder

## Goal

A plan is a file in the project, not a record in the Harness data root. Plan mode researches and
asks. It may write only inside the conversation's **planning folder**, `.xagent/plan/`, and leaves
at most one **Plan draft** (`plan.md`) per turn. The person reads it as an ordinary file and may edit
it. They then answer in the chat, for example by pressing a Next step that sends "Start implementing
the plan".

Today:
- **Plan mode cannot write anything** (`src/sessions/planMode.ts:28-41`, Bash in the read-only
  sandbox).
- **A plan ends with a `<proposed_plan>` block** (`parsePlanOutcome`, `planMode.ts:267-287`, also
  used by `runner.ts`, `tui/planMode.ts` and `opentui/model.ts`), or with `<plan_blocked>`. The
  Harness copies the plan into its own draft store (`src/plans/`, `<data root>/plans/<conversation>/`).
- **Mockups are written there** with `plan_draft_write`, guarded by `expected_revision`.
- **Approval and revision are special run inputs** (`SessionRunInput.planDraft {action: 'implement' |
  'revise'}`, `sessions.ts:186-188`) that the hosts drive from buttons.

All of that is replaced.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw), the
[glossary](../GLOSSARY.md), [Next steps](../next-steps/spec.md) and [ask_user](../ask-user/spec.md).

## Scope

- **In scope:**
  - what Plan mode may write;
  - the layout of the planning folder and its file kinds;
  - how a plan turn ends;
  - the git exclude;
  - design tools on `.fig` files;
  - the events and run-record fields hosts read;
  - the terminal surface;
  - removing the draft store and its tools, methods, inputs and package exports.
- **Out of scope:**
  - how the App shows planning files (App `specs/planning-files`);
  - the Next steps tool itself;
  - Changes (`specs/changes`).

## Decisions

### Where the folder is

The planning folder is `<cwd>/.xagent/plan/`. `cwd` is the conversation's working folder:
- the project or managed worktree;
- for a chat without a project, the conversation's own workspace folder.

### What Plan mode may write

- **`write` and `edit`:** admitted only when the target, resolved through symlinks, is inside the
  planning folder.
- **Refused targets:**
  - a path with `..` that leaves the folder;
  - a symlink inside the folder that points out of it.
- **The folder itself must be real:**
  - `<cwd>/.xagent` and `<cwd>/.xagent/plan` must be real directories, not symlinks. The Harness
    creates them when they are missing.
  - If either is a symlink, plan writes are refused with a message saying why. This guards against a
    repository that commits `.xagent/plan -> ../src`.
  - Plan writes are also refused when the planning folder would be inside the Harness profile folder
    or data root, for example when the cwd is the home folder and `~/.xagent` is the profile.
- **Bash and monitors:** stay in the read-only sandbox. No other write tool is admitted.

### Fresh writes only

- `write` that replaces an existing planning file is refused unless this run has read that file since
  it last changed. This protects the person's edits and another conversation's plan.
- `edit` already works on the current text, so it fails when the text it names has changed.
- Creating a new file needs no read.

### The layout, one folder per plan

- `.xagent/plan/<slug>/plan.md` is the **Plan draft**. Its first line is `# <Title>`.
- `.xagent/plan/<slug>/sketches/*.html` are **Sketch drafts**: self-contained pages with no network
  use. Hosts show them inert.
- `.xagent/plan/<slug>/designs/*.fig` are **Design drafts** (OpenPencil).
- Any other file is scratch, kept for the agent's own notes.
- The slug is lowercase kebab case. The agent picks one that is not already in the folder for a new
  plan, and reuses its own slug when revising.
- Every file here is a **planning file**.

### How a plan turn ends

- **Plan ready:** the turn wrote or edited a `plan.md`. The run records that file. If the turn wrote
  more than one, the last one written is the plan; the others are still listed as planning files.
- **No plan:** no `plan.md` was written. This is valid, for example when the feature already exists
  or the agent cannot go on without information it could not get. The reply says why.
- The old **blocked** outcome is folded into no plan.
- There is no `<proposed_plan>` or `<plan_blocked>` block, and no repair turn.

### Every write is visible

- Each write or edit under the folder emits `planning.file.saved {path, relativePath, kind, created}`,
  where `kind` is one of `plan`, `sketch`, `design` or `other`.
- The run record keeps `planFiles` (relative paths and kinds) and `planFile` (the plan, if any).

### Kept out of git, locally

- On the first plan write in a git checkout, the Harness appends the folder's path from the top of
  the repository, anchored, to `$(git rev-parse --git-common-dir)/info/exclude`. Examples:
  `/.xagent/plan/` for a project at the top, and `/v1/.xagent/plan/` for a project in `v1/`.
- It does nothing when `git check-ignore` already ignores the folder.
- It never edits `.gitignore`.
- Turn snapshots leave out ignored files (`src/worktrees/snapshot.ts`), so planning files never show
  in Changes, in a change summary or in `git add -A`.

### Designs are files

- `design_import_html`, `design_render` and `design_run` take a `file` target, a `.fig` path under the
  cwd, as well as an artifact id.
- Each result returns the file's `hash`. A later call on an existing file must pass
  `expected_hash`, and a mismatch is refused with "changed since you read it".
- In Plan mode only a `.fig` inside the planning folder is admitted.
- The draft-store design variants are removed.

### Approving and revising are messages

- "Start implementing the plan in `.xagent/plan/<slug>/plan.md`" is an ordinary message in a normal
  turn. The agent reads the file itself.
- To request changes, the person types a message in a plan turn, and the agent edits the same
  `plan.md`. There is no stock Revise action.
- The Harness adds no hidden approval to messages. An explicit Next steps dismissal, if offered,
  closes only the offer; it does not modify the plan.

### Planning files belong to the person

- Deleting a conversation does not delete its planning files from a project. They are ordinary files.
- A chat without a project keeps them in its own workspace folder, which goes with the conversation.

### Prompt

The plan section (`PLAN_INSTRUCTIONS`):
- names the folder, the layout and the one-plan rule;
- says to read before replacing;
- asks the agent to link Sketch drafts from `ask_user`;
- asks the agent to end a ready plan with one or two contextual `next_steps` actions, ordinarily
  "Start implementing" with `mode: 'normal'`, optionally alongside "View plan" when useful.

### Removed

- The draft store `src/plans/*`, `PLAN_DRAFTS_PLUGIN`, and the `PlanDraftStore` export from the
  package index. This is a breaking change, noted in `CHANGELOG.md`.
- The `plans.*` methods, the `plans.changed` notice and the `plan.draft.saved` event.
- The tools `plan_draft_list`, `plan_draft_read` and `plan_draft_write`.
- The `SessionRunInput.planDraft` and `disablePlanningDrafts` inputs, and the `xingular-plan-draft`
  hidden note.
- In the terminal: `terminal.planning.*`, the "Plan ready" review choice, the Artifacts page's plan
  review mode and `/plan review`.
- The data already in `<data root>/plans/` is left on disk and is no longer read. Old run records
  still load.

## Intended behavior

### plan-01 — Plan mode writes only the planning folder

In a plan turn, the agent can create and edit files under `.xagent/plan/`. Anything else it tries to
write is refused with a message that names the planning folder. Reading, searching, sandboxed Bash,
research subagents and `ask_user` work as before.

- **Check:**
  - **Admitted:** in a plan turn on a fixture checkout, `write .xagent/plan/share/plan.md` succeeds,
    and an `edit` of it succeeds.
  - **Refused**, each with nothing written:
    - `write src/a.ts`;
    - `write .xagent/plan/../a.ts`;
    - a write through `.xagent/plan/link` (a symlink to `src/`);
    - any write when `.xagent/plan` is itself a symlink to `src/`;
    - any write when the cwd's `.xagent` is the Harness profile folder.
  - Bash `touch x` in the checkout still fails in the sandbox.
  - The same cases hold for the terminal guard.
- **Frames:** `plan-folder`, `data-planning-files`.

### plan-02 — The plan's files have kinds, and replacing one needs a read

Each file written under the folder is reported with its kind:
- `plan.md` directly inside a plan folder is `plan`;
- `sketches/*.html` is `sketch`;
- `designs/*.fig` is `design`;
- any other file is `other`.

The run record lists them. Replacing a file with `write` needs a fresh read of it.

- **Check:**
  - A plan turn writes `share/plan.md`, `share/sketches/a.html`, `share/designs/b.fig` (through
    `design_import_html`) and `share/notes.md`. It emits four `planning.file.saved` events with
    kinds `plan`, `sketch`, `design` and `other`. `created` is true on the first write and false on a
    later edit.
  - `planFiles` lists all four.
  - A `write` over `share/plan.md` changed on disk after the run read it is refused. After a new read,
    it succeeds.
- **Frames:** `plan-folder`, `data-planning-files`.

### plan-03 — A plan turn ends ready, or with no plan

A plan turn that wrote a `plan.md` ends **plan ready**, and the run records it. When it wrote
several, the last one is the plan. A plan turn that wrote none ends **no plan**, with the agent's
explanation as the reply.

- **Check:** in fake-session runs:
  - one `plan.md` gives `plan_ready` with that path;
  - two give `plan_ready` with the second, and both are in `planFiles`;
  - none gives `no_plan`, and the reply is kept;
  - a reply that contains a `<proposed_plan>` or `<plan_blocked>` block is plain text, and no draft is
    made.
- **Frames:** `plan-folder`.

### plan-04 — The planning folder stays out of git

The first plan write in a git checkout adds the folder's anchored path to the repository's local
exclude file, once. `git status` never lists planning files. The project's `.gitignore` is never
touched. A folder that is not in git gets no exclude.

- **Check:**
  - A first plan write at the top of a fixture repository appends `/.xagent/plan/` to
    `info/exclude`. A second write leaves the file unchanged.
  - A project in `v1/` of a repository appends `/v1/.xagent/plan/`.
  - `git status --porcelain` shows nothing under either folder.
  - When `.gitignore` already ignores the folder, `info/exclude` is not changed.
  - In a linked worktree, the common directory's exclude file is the one that changes.
- **Frames:** `data-planning-files`.

### plan-05 — Design drafts are `.fig` files

In Plan mode, the agent can make a design with `design_import_html {file:
".xagent/plan/<slug>/designs/x.fig", html}` and render it with `design_render`.
- Each call returns the file's hash, and a later call must pass it.
- The same `file` target outside the planning folder is refused in Plan mode.
- In a normal turn it may name any `.fig` under the cwd, under the usual tool gate.

- **Check:**
  - A plan-turn import into `share/designs/x.fig` writes the file and returns a hash. A render with
    that hash returns an image.
  - A render with a stale hash, after the file changed on disk, is refused.
  - An import into `designs/x.fig` at the checkout root is refused in plan mode, and allowed in a
    normal turn.
- **Frames:** `plan-folder`, `data-planning-files`.

### plan-06 — Implementing and revising are ordinary messages

After a plan is ready, the person answers in the chat:
- "Start implementing the plan in `.xagent/plan/share/plan.md`" runs a normal turn in which the agent
  reads that file.
- Typed feedback in Plan mode runs a plan turn in which the agent edits the same `plan.md`.

The person may edit `plan.md` first, and the agent works from what is in the file.

- **Check:**
  - A `sessions.run` that still carries a `planDraft` field has no effect from it: no draft is read,
    and the request has no hidden plan note.
  - A revising plan turn that edits `share/plan.md` ends `plan_ready` on the same path.
  - `plans.list` is an unknown method.
- **Frames:** `plan-folder`.

### plan-07 — The terminal shows the plan as a file

When a plan turn ends ready, the terminal shows a line with the Plan draft's title and path, and the
Next steps strip. Enter on that line opens the file in the terminal's file reader. A no-plan turn
shows only the reply. `/plan` and Shift+Tab still switch Plan mode. `/plan review` is gone.

- **Check:**
  - A terminal test of a ready plan turn sees the title, the `.xagent/plan/…/plan.md` path and the
    Next steps strip. Enter opens the reader on that file.
  - `/plan review` reports an unknown subcommand.
- **Frames:** `plan-folder`.
