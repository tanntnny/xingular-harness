# ADR-0097: The monitor tool parks a tool call and belongs to its run

## Decision

The model gets three harness tools, `monitor`, `monitor_wait` and `monitor_stop`, to run a command in the background and either stream its output while it works or pause until it ends. They are one built-in plugin (`monitor`), on by default for every session with harness tools.

**Pausing is a parked tool call, not a run state.** `monitor` with `wait: true`, and `monitor_wait`, block inside the tool call, as `wait_subagents` does. The run stays `running`, makes no model request and spends no tokens while parked; it resumes when a selected monitor ends, a line matches (`resumeOn: "match"`), the wait time passes, or the run stops. We did not add a `waiting_for_monitor` status: `waiting_for_approval` and `waiting_for_input` are derived from decisions a person owes, and a new status would touch `ACTIVE_STATUSES`, the protocol, continuation and every host. A host that wants to show the pause reads the `monitor.parked` and `monitor.resumed` events.

**A monitor belongs to the run that started it.** It is killed when that run ends or is interrupted, so nothing outlives a run (`INV-RUN-1`) and a live session never carries a process from one run into the next. In notify mode the model is told that monitors end when its reply ends, and that `wait` is how to carry a result across. We did not make monitors session-scoped, because a later run would then act on a process its pinned account, variant and capability set never started.

**One spawn path.** A monitor runs through the same sandboxed shell as `bash` (`createWorkspaceBashOperations`): the OS sandbox, the hard-link scan, the read-only scope in plan mode, process-group kill. `workspaceWriteScope: "outside"` asks once, human-only and not rememberable, before the command starts, because a command that is already running cannot be asked later. In plan mode `monitor` follows the Bash rule (read-only, no `outside`, the denied-command list). `monitor_wait` and `monitor_stop` act only on the run's own monitors and are read-only.

**Notify mode reaches the model as hidden messages.** Lines that match `match` (all lines when there is none) are delivered at turn boundaries and at the end of a reply through the same extension hooks subagent results use, as a hidden custom message wrapped as untrusted data. The system prompt never changes (`INV-PRM-1`, `INV-PRM-2`). Delivery is bounded: 32,000 characters at a time, a queue of 500 lines, a monitor that notifies more than 2,000 lines or 100,000 characters is stopped as `too_noisy`, and a reply that is ending may be continued by monitor lines at most three times. Delivery is at most once and is not replayed after a restart; a monitor does not survive one.

**The stall watch pauses only for a parked wait that still has time.** A reply whose only running tools are `monitor` or `monitor_wait` is not stalled until the longest parked deadline plus five minutes has passed, so a hung monitor cannot park a run for ever. It is a separate rule from the subagent wait (ADR-0078), because a monitor has no run of its own to watch.

**Events are bounded records, not a transcript.** `monitor.started`, `monitor.output` (batched each second, at most 100 lines each and 300 events a monitor), `monitor.parked`, `monitor.resumed` and `monitor.ended`. The run log keeps what the model was told, not every byte the command wrote.

The description of `monitor` is the guidance: when to use it (multi-hour/15+ minute jobs such as model training, persistent dev servers/watchers, and long-horizon condition polling), when not to (ordinary commands, builds, typechecks, linters and test suites — use `bash` instead; interactive programs), and how to choose between the two modes. A model picks a tool by that text, so tests assert it.

## Consequences

The command budget of `INV-TOOL-10` is for commands the model waits on in one call; a monitor deliberately outlives it (default 15 minutes, at most two hours) because the model does not wait on a single call to a deadline (`INV-TOOL-11`).

Adding the tools changes the stable tool section of the prompt once, and a cache write follows (`INV-PRM-8`).

Two things are not done. A harness that crashes leaves a detached process group behind, and `monitor.ended` cannot be written for a run that has already finished (`emit` is a no-op then), so a killed monitor's end is known only by its process being gone. A reaper that reads `monitor.started` for runs recovered as `harness_restart` is the follow-up. The in-process terminal (`XINGULAR_TERMINAL_RUNTIME=inprocess`) does not register the tools yet, and neither terminal has a `/monitors` page or status rows; the default client terminal runs structured sessions and has the tools. Both are recorded as PAR-025.
