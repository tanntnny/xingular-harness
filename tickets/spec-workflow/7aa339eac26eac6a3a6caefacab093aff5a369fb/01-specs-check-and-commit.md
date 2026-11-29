# `xagent specs check` and `xagent specs commit`

**Ticket:** `1 of 2`

## Outcome

A person or the agent can check a spec root and, after the person approves, commit only a capability's spec paths with a `Spec-Approved: <capability>` trailer, leaving all other work exactly as it was.

## Acceptance checks

- [ ] **specflow-06** (`xagent specs check`): CLI tests on four fixtures: a valid root exits 0; a missing `spec.md`, an unbound arrow, a duplicate ID and a conflict marker each exit 1 naming the problem and its path.
- [ ] **specflow-02** (Approving commits only the spec): In a fixture with an unrelated staged file, an unrelated unstaged edit, a failing `pre-commit` hook and a new spec, `xagent specs commit share` makes one commit whose diff from its parent is only the spec paths, with `Spec-Approved: share`; the unrelated file stays staged and the edit unstaged, byte for byte; the hook is not run; a second run with nothing changed makes an empty commit with the same trailer.
- [ ] **specflow-03** (Unsafe states are refused): A detached HEAD, a merge in progress, a conflicted spec file and a failing check each exit 1 with the reason, and `git rev-parse HEAD` is unchanged.

## Notes

- Signing follows `commit.gpgsign`. A nested spec root adds `Spec-Root: <folder>`.
- Uses the board validator in `src/specs/boards.ts`; move it here if [changes 01](../../changes/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-scopes-and-diffs.md) has not.

## Blocked by

None

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/spec-workflow/spec.md`
- **Scenarios:** specflow-06, specflow-02, specflow-03
- **Frames:** `spec-approve`, `data-spec-approve`
