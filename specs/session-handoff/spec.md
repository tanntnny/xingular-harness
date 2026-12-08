# Session handoff and remote attach

## Goal

Let a person move any session (idle or actively running) from one paired computer to another and
continue running it natively there (**Session handoff**), or open and steer a live session that
keeps executing on a paired remote computer (**Remote attach**), with one-click escalation to pull
the session locally.

See [glossary](../GLOSSARY.md) and [device sync](../device-sync/spec.md).

## Scope

- **In scope:**
  - `sessions.handoff.send`, `sessions.handoff.list`, `sessions.handoff.accept`,
    `sessions.handoff.cancel`;
  - Quiescing an active run safely at a tool boundary before bundling;
  - `SessionHandoffBundle` packaging (runs, Pi `.jsonl`, `continuationOf`, `.xagent/plan/`,
    referenced files/artifacts, Chat managed `workspace/`, or Code Git bundle + staged/unstaged
    patches + untracked files);
  - Safe worktree hydration (`xagent/handoff-<shortId>`) on target Git repositories without
    clobbering existing working trees;
  - Cross-OS handoff continuation prompt section extending `src/sessions/continuation.ts`;
  - `sessions.remote.list`, `sessions.remote.attach`, `sessions.remote.send`,
    `sessions.remote.control`, `sessions.remote.pull` over paired peers;
  - `xagent` terminal commands `/handoff` and `/attach`.
- **Out of scope:**
  - Silently transferring standing tool approvals across devices;
  - Auto-starting model work without explicit person intent (`INV-RUN-4`).

## Decisions

- **Safe quiesce, never mid-write kill.** Moving an active run requests a graceful pause
  (`pauseSession`) and waits for the run record and Pi history to settle before reading
  `continuationOf`.
- **Zero-clobber Git hydration.** Target Code repositories never receive patches onto the user's
  dirty working tree. Hydration creates a fresh worktree (`xagent/handoff-<shortId>`), imports any
  unpushed `git bundle` commits, applies staged/unstaged patches, and unpacks untracked files inside
  that worktree.
- **Explicit resume only (`INV-RUN-4`).** Setting `moveAndResume: true` is an explicit person action
  on the handoff request. Machine B enforces its own local `ToolPolicy` and maps the session's
  `provider/model` to a local authenticated account (pausing in `needs_account` or `needs_folder`
  when local input is required).
- **Direct Peer or Async Queue.** If the target device is online over Tailscale/LAN, the bundle
  pushes directly; if offline, it encrypts into the Async Store (`handoffs/<targetDeviceId>/`) for
  pickup on wake.

## Intended behavior

### handoff-01 — Move an idle or active Chat session

`sessions.handoff.send` packages history, runs, `continuationOf`, `.xagent/plan/`, and managed
`workspace/` files, sets the source lease to the target device, and delivers the encrypted bundle.
`sessions.handoff.accept` imports the state and injects the cross-OS handoff continuation section on
the next run.

- **Check:** End-to-end two-daemon test transfers a Chat session with managed files and verifies the
  target daemon's continuation section names source/target OS and remapped `cwd`.

### handoff-02 — Move a Code session with uncommitted Git state

`gitDelta` captures unpushed commits (`git bundle`), staged/unstaged binary patches, and non-ignored
untracked files. Accepting on the target machine creates a fresh worktree `xagent/handoff-<shortId>`
with identical file contents and leaves the target's main working tree untouched.

- **Check:** Two temp Git repos sharing a bare origin: commit + stage + edit + untracked file on A,
  handoff to B → B's handoff worktree matches A byte-for-byte while B's original checkout is clean.

### handoff-03 — Remote attach and pull

A paired device lists live sessions on a remote peer, attaches to receive streaming events, sends a
prompt or approval decision, and invokes `sessions.remote.pull` to trigger a full handoff back to
itself.

- **Check:** Loopback paired-peer test attaches to a live session on daemon A, streams deltas,
  answers a pending approval, and pulls the session to daemon B.
