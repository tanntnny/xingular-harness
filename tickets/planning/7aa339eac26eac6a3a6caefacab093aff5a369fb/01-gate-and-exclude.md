# Plan mode writes only the planning folder, kept out of git

**Ticket:** `1 of 4`

## Outcome

In a plan turn the agent can create and edit files only under the real `.xagent/plan/` folder of its working folder; everything else is refused with a message naming the folder. Replacing a file needs a fresh read, and the first write adds the anchored folder path to the repository's local exclude.

## Acceptance checks

- [ ] **plan-01** (Plan mode writes only the planning folder): In a plan turn, `write` and `edit` of `.xagent/plan/share/plan.md` succeed; `write src/a.ts`, `write .xagent/plan/../a.ts`, a write through a `.xagent/plan/link` symlink to `src/`, any write when `.xagent/plan` is a symlink, and any write when `.xagent` is the Harness profile folder are refused with nothing written; Bash `touch x` still fails in the sandbox; the same cases hold for the terminal guard.
- [ ] **plan-02** (Replacing a file needs a read (this part only)): A `write` over `share/plan.md` changed on disk after the run read it is refused; after a new read it succeeds.
- [ ] **plan-04** (The planning folder stays out of git): A first plan write at a repository top appends `/.xagent/plan/` to `info/exclude`, and a second leaves it unchanged; a project in `v1/` appends `/v1/.xagent/plan/`; `git status --porcelain` shows nothing under either; an existing `.gitignore` rule leaves `info/exclude` unchanged; in a linked worktree the common directory's exclude changes; a non-git folder gets no exclude.

## Blocked by

None

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/planning/spec.md`
- **Scenarios:** plan-01, plan-02, plan-04
- **Frames:** `plan-folder`, `data-planning-files`
