# ADR-0096: Session status, pause and end

## Decision

A session list shows one status per conversation, and a person can pause or end a session from it. Both front ends read the same vocabulary from the Harness (`working`, `waiting_for_approval`, `waiting_for_input`, `paused`, `interrupted`, `failed`, `idle`) through `sessions.status`, and act through `sessions.pause` and `sessions.end` (the terminal reaches them as `terminal.sessions.*`).

Pausing is an interrupt, not a new run state. `paused` is a derived reading of a run that settled `interrupted` with `user_abort`; no run field, run state or `INV-RUN-*` rule changes. Ending a session interrupts a busy reply and then closes the live session (and a detached terminal that held it). The run index gains a `native_session_id` column (migration 9) so a list of Pi histories finds each one's newest run without reading every run file; `syncRuns` backfills it.

## Consequences

The TUI `/session` page (also `/resume`) shows the status and takes the pause and end keys. `/resume` stays an alias of `/session`. The App derives its sidebar `paused` from its own thread record (a cut-off reply nothing is working on, the state its Continue offer already uses) and pauses through its existing stop path; its "End session" stops the reply, waits for it to settle and archives the session, because archiving refuses while a reply runs.

`continueFrom` cannot be combined with `live: true`, and both front ends run live sessions, so a paused conversation is picked up by sending a message into its reopened history, not by the structured continuation prompt. PAR-003 stays open for that.
