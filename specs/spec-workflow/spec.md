# Spec workflow

## Goal

Planning a product change keeps its rigor: a living spec, two product-wide boards and tickets cut
from an approved version. What changes is that it uses only the parts every harness has:
- files;
- git;
- the Changes view;
- chat messages.

The agent writes the spec draft as ordinary uncommitted files. The person reviews them in Changes
and approves by saying so in the chat. The agent then commits the spec files, and that commit is the
approved version that `$to-ticket` reads.

Today approval is a special screen with its own button and git ref:
- **Spec Review** lives in App → Files → Spec Review and in the terminal's Files → Spec Review.
- **`visualSpec.approve`** writes an isolated commit (`commit-tree`, fixed identity, `--no-gpg-sign`)
  to `refs/xingular/visual-spec/approved` (`src/visualSpec/git.ts:157-181`).
- **The skills:** `plan-spec` sends the person to Spec Review (`builtin/skills/plan-spec/SKILL.md:28-36`),
  and `to-ticket` reads that ref.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw), the
[glossary](../GLOSSARY.md), [Changes](../changes/spec.md) and [Next steps](../next-steps/spec.md).

## Scope

- **In scope:**
  - what `plan-spec` and `to-ticket` tell the agent to do;
  - the approval commit, its trailers and its safety;
  - `xagent specs check` and `xagent specs commit`;
  - removing Spec Review and `visualSpec.*`;
  - the family's spec workflow text in `AGENTS.md`.
- **Out of scope:**
  - the format of a spec and the boards, which does not change;
  - ticket contents, which do not change apart from where the approval comes from.

## Decisions

### Drafting

`plan-spec` writes `specs/<capability>/spec.md`, the two boards and the agreed glossary entries in a
normal turn. In Plan mode, its plan file says which specs, scenarios and frames it will write, and
"Start implementing" writes them.

### Ready for review

When the draft is written, the agent runs `xagent specs check`. It then ends with `next_steps`:
- open `{changes: {scope: 'uncommitted', paths: ['<root>specs/']}}` as "Review the spec changes";
- the reply "Approve the spec".

The person can type feedback in the composer instead of approving.

If the spec files were already committed without approval, the open step uses the `branch` scope
instead, so the person still sees the change.

### Only the person approves

- The approval is the person's own message in this conversation, approving this capability. It can be
  the reply step, or typed words such as "approve" or "looks good, approve it".
- The agent never commits an approval on its own judgment, in a goal or super run it started itself,
  or from a subagent.

### Committing the approval: `xagent specs commit <capability>`

The agent runs this command after the approval. It:
1. **Runs the checks** in `xagent specs check`.
2. **Refuses when it cannot commit safely:**
   - HEAD is detached;
   - a merge or rebase is in progress;
   - the spec paths have conflicts.
3. **Commits only the spec paths, through a temporary index.** The spec paths are:
   - `specs/<capability>/`;
   - both boards;
   - `specs/GLOSSARY.md`;
   - under `v1/` and the like, the same paths in that spec root.

   Each is committed as the whole file, as it is in the working tree. The commit:
   - starts from HEAD's tree;
   - has the message `Spec: <capability>`;
   - carries the trailer `Spec-Approved: <capability>`, and `Spec-Root: <folder>` for a nested
     spec root.
4. **Moves the current branch with a compare-and-swap.** It then refreshes only the spec paths in the
   real index.

What this guarantees:
- **The person's other work is untouched:** every other staged and unstaged change, and the working
  tree, stay as they were.
- **No commit hooks run.** A hook such as lint-staged stashes unstaged work, and this commit holds
  only spec files. This matches today's approval commit.
- **Signing follows** the repository's `commit.gpgsign`.
- **Already committed:** when the spec files are already committed and unchanged, the approval is an
  empty commit with the same trailers, so the approval is still recorded.
- **Boards are approved whole.** A board and the glossary are product-wide. The commit holds the
  whole file as reviewed, including other frames that changed. Changes listed every changed frame,
  so the person approved what they saw.

### Finding the approved version

- `to-ticket` finds the approval with `git log -1 --format=%H --grep='^Spec-Approved: <capability>$'`
  on the current branch.
- Its baseline is the previous such commit. If there is none, the baseline is the latest approval
  under `refs/xingular/visual-spec/approved` that changed the capability. If that is missing too,
  there is no baseline.
- Requirements are read from the approval commit's spec files, diffed against the baseline.

### Old approvals still count

- With no trailer commit, `to-ticket` reads `refs/xingular/visual-spec/approved` as before.
- Tickets already under `tickets/<capability>/<sha>/` keep their meaning.
- Nothing writes that ref any more.
- **Squash merges:** they keep the trailer when the squash message keeps it. Tickets keep the SHA
  they were cut from, which may then live only on the merged branch.

### `xagent specs check [folder]`

For the spec root, it checks that:
- at least one `specs/*/spec.md` exists;
- both boards are valid, by the current rules: a named frame, unique IDs, bound arrows, and no arrow
  characters used as text;
- there are no conflict markers in the spec files.

It exits 0 or 1, and prints each problem with its path. The validator moves from
`src/visualSpec/scenes.ts` to `src/specs/boards.ts`, and Changes uses it too.

### Removed

- `src/visualSpec/{contracts,git,service,methods}.ts` and the `visualSpec.*` methods.
- `terminal.visualSpec.*`.
- The Files page's Spec Review entry (`src/terminal/tui/pages/filesPage.ts`).

`VISUAL_SPEC_PLUGIN` still registers the two skills.

### The family workflow

In the root, Harness and App `AGENTS.md`, step 2 becomes: the owner reviews the draft in Changes and
approves it in the chat. The agent commits the spec with `xagent specs commit`, and that commit is the
checkpoint.

## Intended behavior

### specflow-01 — The draft is reviewed in Changes

After `plan-spec` writes a spec, the person opens "Review the spec changes" and sees only the files
under `specs/`, as uncommitted changes. Boards are listed by frame.

- **Check:**
  - The skill text names `xagent specs check` and `next_steps` with the two actions above, without a canned Revise action.
  - In a fixture checkout with a new `specs/share/spec.md`, an edited board and an unrelated edit,
    `changes.status {scope: 'uncommitted', paths: ['specs/']}` lists the two spec files only. The
    board has a frame summary.
- **Frames:** `spec-approve`, `data-changes`.

### specflow-02 — Approving commits only the spec

After the person approves, `xagent specs commit share` makes one commit on the current branch that
holds only the spec paths and has the trailers. The person's other work stays exactly as it was.

- **Check:** in a fixture checkout with an unrelated staged file, an unrelated unstaged edit, a
  `pre-commit` hook that would fail, and the new spec, the command:
  - creates one commit whose diff from its parent is only the spec paths, with
    `Spec-Approved: share`;
  - leaves the unrelated file staged and the edit unstaged, both byte for byte;
  - leaves the hook unrun;
  - after a second run with nothing changed, makes an empty commit with the same trailer.
- **Frames:** `spec-approve`, `data-spec-approve`.

### specflow-03 — Unsafe states are refused

`xagent specs commit` refuses, with a message saying why, on any of these:
- a detached HEAD;
- a merge in progress;
- a conflicted spec file;
- a failing `xagent specs check`.

The branch does not move.

- **Check:** one fixture per case. Each run exits 1 with the reason, and `git rev-parse HEAD` is
  unchanged.
- **Frames:** `data-spec-approve`.

### specflow-04 — Tickets come from the approval commit

`$to-ticket <capability>` finds the latest `Spec-Approved: <capability>` commit and diffs it against
its baseline. It writes tickets under `tickets/<capability>/<full sha>/`. With only an old approved
ref, it uses the ref.

- **Check:**
  - The skill text gives the `git log --grep` lookup, the baseline rule and the fallback to
    `refs/xingular/visual-spec/approved`.
  - In a fixture with two approval commits, the lookup returns the newer one, and its baseline is the
    older.
  - In a fixture with one old-ref approval and then one trailer commit, the baseline is the old-ref
    approval.
- **Frames:** `spec-approve`, `data-spec-approve`.

### specflow-05 — No approval yet

When there is no approval commit and no old ref for the capability, `to-ticket` says the spec has not
been approved. It offers Next steps to review the changes and to approve, and offers an unapproved
preview of the breakdown that it never writes.

- **Check:** the skill's "No approval yet" text names Changes, the "Approve the spec" reply and the
  unwritten preview. It no longer names Spec Review.
- **Frames:** `spec-approve`.

### specflow-06 — `xagent specs check`

The command passes on a valid spec root. On a broken one it lists each problem with its path:
- a missing `spec.md`;
- an unbound arrow;
- a duplicate ID;
- a conflict marker.

- **Check:** CLI tests on four fixtures (one valid, three broken) give exit 0 and exit 1 with the
  named problem.
- **Frames:** `data-spec-approve`.

### specflow-07 — Spec Review is gone

No `visualSpec.*` method exists. The terminal Files page has no Spec Review entry. The skills no
longer mention it.

- **Check:**
  - `visualSpec.history` is an unknown method.
  - The Files page's first rows are the project's files.
  - Searching `builtin/skills` for "Spec Review" finds nothing.
- **Frames:** `spec-approve`.
