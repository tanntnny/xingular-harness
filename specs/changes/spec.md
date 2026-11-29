# Changes

## Goal

Let a person review what changed in a working folder, as every coding harness does: a list of
changed files and their diffs, for a chosen **scope**. The scopes are:
- uncommitted work;
- what one turn changed;
- the whole branch against its base.

The person can comment on lines and send all the comments to the agent as one message. Changes is
also where a spec draft is reviewed, so specs need no review screen of their own.

Today:
- The Harness has no diff methods: `worktrees.status` returns counts only (`src/worktrees/service.ts:164-170`).
- `visualSpec.compare` covers spec files only.
- The App runs its own `git status` / `git diff HEAD` in the main process (`electron/main/runStore.ts:453-561`).
- The terminal has no diff page.
- A turn's start snapshot exists (`RunRecord.workspaceSnapshot`, `sessions.ts:869-873`), but nothing
  records the end of the turn.
- `file.changed` is emitted only by the terminal runner, and always as `modified` (`piExtension.ts:750-752`).

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw), the
[glossary](../GLOSSARY.md) and the [spec workflow](../spec-workflow/spec.md).

## Scope

- **In scope:**
  - the `changes.*` methods and their scopes;
  - the turn end snapshot and the change summary on a run;
  - `file.changed` from both runners;
  - how boards are summarized;
  - review comments on a person's message;
  - the terminal `/changes` page.
- **Out of scope:**
  - staging, reverting and committing from the view (a later version);
  - the App's panel (App `specs/changes-panel`);
  - pull requests.

## Decisions

- **Methods:**
  - `changes.status {cwd, scope, paths?}` returns `{scope, base, files: [{path, oldPath?, status,
    additions, deletions, binary}]}`. The status is one of `added`, `modified`, `deleted`, `renamed`
    or `untracked`.
  - `changes.diff {cwd, scope, path}` returns `{path, binary, truncated, hunks: [{oldStart, oldLines,
    newStart, newLines, lines: [{kind: context|add|remove, oldLine?, newLine?, text}]}], board?}`.
  - Every path in `changes.*`, in its `paths` filter and in a review comment is relative to the top
    of the repository, as git reports it. `paths` filters by prefix, for example `["specs/"]` or
    `["v1/specs/"]`.
  - Both are read-only, and both refuse a `cwd` that is not a known conversation folder, project or
    worktree.
- **Scopes:**
  - `uncommitted`: the index and the working tree against HEAD, with untracked files that are not
    ignored.
  - `turn {runId}`: the run's start snapshot against its end snapshot. Edits the person makes after
    the turn do not show.
  - `branch`: HEAD plus uncommitted work against the merge-base with the base. The base is the
    worktree's `baseRef`, or else `origin/HEAD`, or else `main` or `master`.
  - A scope that cannot be computed returns `{unavailable: reason}`. The reasons are `not-git`,
    `no-base` and `no-snapshot`.
- **The turn end snapshot:**
  - At the end of every person's turn, the Harness takes a second `snapshotWorkingTree`, with the same
    2-second limit, and saves it as `workspaceSnapshotEnd`.
  - If either snapshot is missing, `turn` falls back to the start snapshot against the live tree,
    labelled `since-start`.
- **Change summary:**
  - The run record gets `changeSummary {files, additions, deletions}` from the turn scope.
  - It is omitted when nothing changed or the folder is not in git.
  - Hosts show it as the turn's change card.
- **Ignored files never show:** snapshots and `uncommitted` follow git's ignore rules, so the
  planning folder (`.xagent/`, excluded locally) stays out.
- **`file.changed`:** both runners emit it for `write` and `edit`, as `added` for a new file and
  `modified` otherwise. Bash changes are not reported; the turn scope catches them. In the headless
  runner, this means a slice that only edited files now counts as progress for slice continuation
  (`sessions.ts:635`). That is intended.
- **Per-call line counts:** A successful `edit` or `write` can record `lineChanges {additions, deletions}` on its `tool.completed` event in both runners. The counts compare the text immediately before and after that call. A new file starts empty; an overwrite counts only changed lines. Missing, unsupported, or unmeasurable results omit the field, and measuring a diff does not change whether a write succeeds. Only counts are added to the event. These counts work outside git and are separate from the turn-wide Change summary. The terminal log shows the counts on the completed call when either side is nonzero.
- **Boards:**
  - A changed `.excalidraw` file has a `board` summary that lists the frames added, changed and
    removed, by name, as well as its text diff.
  - This reuses the frame comparison now in `src/visualSpec/scenes.ts`, which moves to
    `src/changes/boards.ts`.
- **Limits:**
  - A file over 1 MB, or a diff over 5,000 lines, is `truncated`.
  - A binary file has no hunks.
  - `status` lists at most 2,000 files, and says when it stopped.
- **Review comments:**
  - `sessions.run`, `sessions.followUp` and `runs.steer` accept `reviewComments`, up to 50 of
    `{path, scope, side: old|new, line, endLine?, quote, text}`. Each `text` is at most 2,000
    characters, and each `path` must be inside the repository.
  - The Harness adds them to the person's message as a quoted block, one entry per comment, in the
    form `path:line` + the quoted lines + the comment.
  - The run record keeps them, so every host shows the same message.
  - A message may be only comments, in which case the text is "Please address these review comments."
- **Terminal:**
  - `/changes [scope] [path…]` opens a page with a scope switcher, the file list and a unified diff.
  - `c` adds a comment on the line under the cursor, and `s` sends all comments as one message.
  - Under a reply whose run changed files, a line reads `3 files changed (+120 −4) · /changes`.

## Intended behavior

### changes-01 — Uncommitted changes

In a git folder, `changes.status {scope: 'uncommitted'}` lists every changed file with its status
and line counts. `changes.diff` returns that file's hunks.

- **Check:**
  - A fixture repository with one modified, one added (staged), one deleted, one renamed and one
    untracked file returns those five statuses and the right counts.
  - A file matched by `.gitignore` or `info/exclude` is absent.
  - The diff of the modified file has the expected hunk line numbers.
- **Frames:** `changes-review`, `data-changes`.

### changes-02 — What one turn changed

After a turn, `changes.status {scope: {turn: runId}}` lists only what that turn changed, even after
the person edits other files. When the end snapshot is missing, it compares the start with the live
tree and says `since-start`.

- **Check:**
  - In a fake-session run that writes `a.ts`, the run record has `workspaceSnapshot`,
    `workspaceSnapshotEnd` and `changeSummary {files: 1}`.
  - Editing `b.ts` afterwards does not add it to the turn scope.
  - With the end snapshot removed from the record, the scope reports `since-start` and includes
    `b.ts`.
- **Frames:** `changes-review`, `data-changes`.

### changes-03 — The branch against its base

`changes.status {scope: 'branch'}` in a managed worktree compares against its `baseRef`. In a plain
checkout it uses `origin/HEAD`, or else `main` or `master`. With no base it is unavailable.

- **Check:**
  - A worktree created from `main` with one commit and one uncommitted edit lists both files.
  - A repository with only an orphan branch returns `{unavailable: 'no-base'}`.
- **Frames:** `data-changes`.

### changes-04 — Boards and large files

A changed board lists its frames as added, changed or removed. A binary file has no hunks. A file
over the limit says it is truncated.

- **Check:**
  - Editing one frame's label and adding a frame in `specs/user-flow.excalidraw` gives a `board`
    summary with one changed and one added frame, by name.
  - A changed PNG is `binary` with no hunks.
  - A 2 MB text file is `truncated`.
- **Frames:** `changes-review`, `data-changes`.

### changes-05 — Review comments reach the agent as one message

The person comments on two lines and sends them. The agent receives one message that quotes each
commented line with its path and line number, followed by the comment. The run record keeps the
comments.

- **Check:**
  - `sessions.followUp {text: '', reviewComments: [two]}` produces a request whose person message
    contains both `path:line` entries, their quoted lines and texts, and the default sentence.
  - `runs.get` returns the two comments.
  - A comment whose path is outside the repository is refused.
- **Frames:** `changes-review`, `data-changes`.

### changes-06 — Both runners report written files

A `write` of a new file and an `edit` of an existing one each emit `file.changed`, in the headless
runner and in the terminal runner.

- **Check:** in each runner's fake-session test, a new file gives `{change: 'added'}` and an edit
  gives `{change: 'modified'}`.
- **Frames:** `data-changes`.

### changes-07 — Changes in the terminal

`/changes` opens the uncommitted scope of the session's folder. `t` switches to the last turn and `b`
to the branch. A file opens its unified diff. Comments added with `c` are sent together with `s`.

- **Check:**
  - A terminal test opens `/changes` on a fixture with two changed files, opens one, and comments on a
    line.
  - Pressing `s` sends one message with the comment block.
  - `/changes turn` shows only the last turn's files.
- **Frames:** `changes-review`.

### changes-09 — Line counts for individual file calls

The activity record preserves the additions and deletions from each successful Edit or Write. Reloading the record does not recalculate counts from disk.

- **Check:** In both runners, writing a new three-line file records `+3 −0`; replacing one line with two records `+2 −1` on an overwrite and on an Edit. An unchanged write, a failed call, an unmeasurable preimage and an older record without counts display no suffix. A completed call with counts shows them in the terminal log after reload.
- **Frames:** `changes-review`, `data-changes`.

### changes-08 — Outside git

In a folder that is not in git, such as a chat with no project, every scope is unavailable with
`not-git`. Turns there have no change summary.

- **Check:** in a fake-session run in a non-git temp folder, the record has no `changeSummary`, and
  `changes.status` returns `{unavailable: 'not-git'}`.
- **Frames:** `data-changes`.
