# Next steps

## Goal

At a decision point, the agent can offer one or two context-specific actions beneath a reply.
A reply sends a message, an open action shows a file or Changes, and a dismiss action closes the
current offer without sending anything. The desktop host presents these in a card; the terminal
keeps a compact strip. Button labels describe the task; Accept and Deny are examples, not defaults.

See the [user flow](../user-flow.excalidraw) (`plan-folder`, `spec-approve`),
[data flow](../data-flow.excalidraw) (`data-next-steps`), [glossary](../GLOSSARY.md),
[planning](../planning/spec.md), [spec workflow](../spec-workflow/spec.md), and [Changes](../changes/spec.md).

## Scope

The Harness owns offer validation, prompt guidance, history and replay, dismissal, and the terminal
surface. Host-specific styling and tool-permission approvals are outside this capability.

## Decisions

- **Offer:** `next_steps {title?, description?, steps}` accepts one or two actions. The optional title
  and description explain the decision; without them, the heading is “Next steps” with no subtitle.
  A label is at most 40 characters. A single action can stand alone. With two actions, at most one can
  be explicitly marked primary; an unmarked pair does not imply a recommendation by position.
- **Reply:** `kind: reply` carries the ordinary message (at most 2,000 characters), optional `mode`
  (`plan` or `normal`), and optional `send`. The host switches mode if specified; `send: false`
  or the host's edit shortcut fills the composer without sending. A sent reply follows the normal
  user-message path and has no special trust or policy treatment.
- **Open:** `kind: open` targets either an existing file under the working folder or Changes with an
  optional scope (`uncommitted`, `branch`, or `{turn: runId}`) and relative path prefixes. It sends
  nothing and remains usable on old offers shown by a host with a historical surface, unless the
  offer has been explicitly dismissed. The terminal strip does not surface old offers.
- **Dismiss:** `kind: dismiss` closes the whole current offer and replaces its controls with
  “Declined”; the label itself does not determine behavior. It sends no message, starts no run,
  changes no execution mode, and leaves attached drafts and Changes intact. It is not a security
  approval. While a reply is running, dismissal is temporarily unavailable. It becomes eligible
  again when the run ends only if no newer user message or replacement offer has superseded it.
- **Durability:** All hosts use a Harness operation, scoped to the conversation and originating run and
  offer identity. The Harness verifies the target is the current eligible offer and provides one
  durable resolution on record/replay. An identical retry returns the recorded result; a stale or
  mismatched target cannot close another offer. On failure, the host reports the error without
  claiming the decision closed.
- **Compatibility:** The tool returns immediately; only the last offer in a reply counts. Keep old
  records and events readable (including arrays of up to four) without rewriting them. Hosts show
  at most the first two legacy actions in original order. After a newer user message, reply actions
  are inert; during a run they are unavailable. Opening a target is not a dismissal.
- **Guidance:** Offer actions at meaningful decision points, not every reply and not instead of
  `ask_user`. A ready plan may offer Start implementing plus View plan if useful; spec review offers
  Review spec changes and Approve the spec. Do not generate a stock Revise button. The person can
  still give feedback through the composer.

## Intended behavior

### next-01 — Offer one or two actions

The tool emits `next_steps.offered` with the run identity, the actions, and optional context; it saves
the last offer on the run. The call does not wait for the person.

- **Check:** A fake-session run offers View changes alone, then View plan and Start implementing with
  context. The event and `runs.get` round-trip the fields, and the second offer is current.
- **Frames:** `plan-folder`, `data-next-steps`.

### next-02 — Reject invalid new offers without corrupting history

- **Check:** Reject zero, three, or four actions, conflicting primary markers, overlong labels, files
  outside the folder or missing targets, and invalid Changes scopes without emitting an offer.
  Separately decode/replay an existing four-action offer and show two in original order without
  rewriting the saved event.
- **Frames:** `data-next-steps`.

### next-03 — Reply and open are distinct

- **Check:** A clicked reply and the equivalent typed reply produce the same run request, with Plan
  mode preserved where specified. Draft-only does not run. Open routes to the selected file or
  Changes scope and never adds a message or run.
- **Frames:** `plan-folder`, `spec-approve`, `data-next-steps`.

### next-04 — Available in every space and in Plan mode

- **Check:** The resolved tool lists for Chat, Code and Bench include it in normal and Plan mode;
  subagents do not get it. The new validation and bundled producers ship together: the plan and
  spec guidance produces valid offers of at most two actions and no stock revision action. The
  spec-review action uses the branch scope when the draft is already committed.
- **Frames:** `plan-folder`, `spec-approve`, `data-next-steps`.

### next-05 — The terminal strip

Under the latest reply, show the supplied context and at most two numbered actions above an empty
composer. Alt+number activates an action; Alt+Shift+number fills a reply draft. An open action shows
Changes or the file; a dismiss action shows the declined state without running the model. A new user
message clears the active strip.

- **Check:** Exercise the keys for reply, editable reply, open, and dismissal in a terminal fixture;
  assert a new send clears the active strip and dismissal does not create a send.
- **Frames:** `plan-folder`, `changes-review`, `data-next-steps`.

### next-06 — Dismissal stays closed across reopening

- **Check:** Dismiss a live offer and reload through another host/session read: it is declined with no
  active controls, no new message or run, and the draft still exists. Retry the same request and find
  one saved resolution. Reject an offer from a different conversation, a replaced offer, and an
  unresolved offer that has gone stale or is blocked by a running reply. If the running reply ends
  without a new offer or user message, the original offer becomes eligible again. A failed call
  never reports a declined state.
- **Frames:** `data-next-steps`.
