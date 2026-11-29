# Changes: scopes, diffs, turn snapshots and change summary

**Ticket:** `1 of 3`

## Outcome

A person or the agent can list and read what changed in a git folder (uncommitted, one turn, or the branch) through `changes.status` and `changes.diff`. Boards are summarised by frame, both runners report written files, and a turn that changed files records its change summary.

## Acceptance checks

- [ ] **changes-01** (Uncommitted changes): A fixture repository with one modified, one staged added, one deleted, one renamed and one untracked file returns those five statuses and the right counts; a file matched by `.gitignore` or `info/exclude` is absent; the modified file's diff has the expected hunk line numbers.
- [ ] **changes-02** (What one turn changed): A fake-session run that writes `a.ts` records `workspaceSnapshot`, `workspaceSnapshotEnd` and `changeSummary {files: 1}`; editing `b.ts` afterwards does not add it to the turn scope; with the end snapshot removed, the scope reports `since-start` and includes `b.ts`.
- [ ] **changes-03** (The branch against its base): A worktree created from `main` with one commit and one uncommitted edit lists both files; a repository with only an orphan branch returns `{unavailable: 'no-base'}`.
- [ ] **changes-04** (Boards and large files): Editing one frame label and adding a frame in `specs/user-flow.excalidraw` gives a `board` summary with one changed and one added frame, by name; a changed PNG is `binary` with no hunks; a 2 MB text file is `truncated`.
- [ ] **changes-06** (Both runners report written files): In the headless and terminal runners' fake-session tests, a new file gives `{change: 'added'}` and an edit gives `{change: 'modified'}`.
- [ ] **changes-08** (Outside git): A fake-session run in a non-git temp folder has no `changeSummary`, and `changes.status` returns `{unavailable: 'not-git'}`.

## Notes

- Paths are relative to the repository top.
- The board validator and frame logic move from `src/visualSpec/scenes.ts` to `src/specs/boards.ts` here, so [spec-workflow 01](../../spec-workflow/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-specs-check-and-commit.md) reuses them.

## Blocked by

None

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/changes/spec.md`
- **Scenarios:** changes-01, changes-02, changes-03, changes-04, changes-06, changes-08
- **Frames:** `changes-review`, `data-changes`
