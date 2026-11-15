# ADR-0106: Annotate live

## Decision

Annotating a running local app is one optional, built-in capability under the `annotations` plugin id, off until switched on. Its `/annotate:` command, the `annotate-live` skill, the `annotate_live_*` tools and a one-shot monitor helper ship together. `/annotate:` is an ordinary message sent through the same path as any other (`host.run`), so the run has the selected model, effort, account, history, workspace, variant, tools, permissions and mode; typing it switches the capability on everywhere and says so. The floating page toolbar is the only interface. `/annotate:notes`, `/annotate:submit`, `/annotate:clear`, the full-screen page, the saved-note store and its send and review methods are removed.

When `/annotate:` does not identify one exact page, the agent discovers connected Page Bridge and DevTools pages, shows their sanitized labels in a table in the conversation, and waits for the person's choice. It repeats discovery after the person replies and resolves the choice to the exact current window; stale or ambiguous choices are shown again rather than defaulting to a page. This flow lists live pages only, does not expose bridge credentials, and adds no new interface.

The Harness owns a durable, append-only **journal** per session (`<state>/annotate-live/sessions/<session>/journal.jsonl`). Comments, ordered batches with frozen notes, Before and After snapshots, decisions, conflicts and the agent's outbox of events are records in it; the toolbar queue, the review and the outbox are projections. The agent waits on a one-shot `monitor` that reads the journal, prints the first unacknowledged event and exits; it answers through tools that the Harness executes. Batches are released one at a time in submission order, and the next only after Apply or Discard. The toolbar pump is run-scoped; the journal is what survives.

A move between Before and After checks every path first, writes nothing unless all still match, and re-checks each file immediately before an atomic rename. It never overwrites an edit it did not make; it stops and the agent asks the person. Alternatives are three variants written into the source inside one wrapper, cycled in the page, and accepted into the ordinary review. On first use after the upgrade all legacy annotation records are permanently deleted, restart-safely, and the person is told once.

## Departures from the handoff

The owner chose a simpler transport than the handoff proposed. There is **no authenticated, run-bound helper channel** and no separate trusted confirmation path for page-origin actions: the helper only reads the journal, with the session id as its only binding, and the page's actions are written to the journal as untrusted data. The safety net is instead that page text is data, the agent stays inside the annotated UI and asks in the conversation before going beyond it and on every conflict, and the restore never overwrites an edit. A model or effort change gets no special restart logic; it follows the existing Harness behavior for a change during a message.

## Reason

A monitor is run-scoped and cannot own a durable queue, so the queue has to be a file the Harness writes and the helper reads; the workspace sandbox allows reads of the state folder but not writes, which keeps the helper harmless. An event that stays until acknowledged makes lost replies and restarts repeat work instead of losing it, and idempotent tools make the repeat safe. Rebuilding every review from the journal also makes the restart and migration cases the same code as the normal one.

## Consequences

For a **bridge** target the Harness cannot tell a person's click from a script the page runs, and does not claim to. A person who needs more assurance uses the capture browser, where the helper runs in an isolated world. The restore's check and rename cannot be one atomic step in the file system; an edit landing inside that window is reported as a conflict rather than kept silently. Removing the note store and its methods is a protocol break: hosts must stop calling `annotations.*` notes, send and review methods and `terminal.annotations.*`; the App retires `AnnotatePanel`. The migration is irreversible. A hot reload re-registers the bridge window at the same address and replaces the stale one at once.
