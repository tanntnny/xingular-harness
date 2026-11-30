# Session pins

## Goal

Keep a short list of saved sessions at hand. A person pins a saved session in `/session`, and it
stays at the top of that list after it is closed, after the terminal exits and after the app is
restarted, until they unpin it.

See the [user flow](../user-flow.excalidraw) frame `session-pins`, the [data flow](../data-flow.excalidraw)
frame `session-pins-data` and the [glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - pinning and unpinning one saved session;
  - where pins are stored and what they are keyed by;
  - the order pinned sessions are listed in;
  - the terminal action in `/session`;
  - what a pin does when its session is ended, resumed, forked or removed.
- **Out of scope:**
  - project, agent and artifact pinning, which are separate (`pinned` on a Variation file is
    unrelated);
  - reordering pins by hand, named pin lists, and sharing a pin with another person;
  - a model tool, a prompt section or a run input for pins: a pin is a person's bookmark, and no
    turn may read it;
  - copying native history between folders, which `/session` already refuses.

## Decisions

- **A pin is the Harness's, keyed by a catalog.** The person's saved sessions are listed by a catalog
  the host owns: the terminal's own history folder for a space and, in the App, that app's saved
  conversations. A pin therefore belongs to one **catalog namespace** and one **session id** inside
  it, and a session's title, path and transcript are never part of its identity. Two namespaces never
  see each other's pins.
- **The Harness stores pins, the host lists sessions.** The Harness never decides which sessions a
  host may show; it validates that a pin names a session the catalog it was given already lists, and
  it answers with confirmed state. A pin for a session that is not listed is refused, and a stored
  pin whose session is gone is ignored rather than repaired silently.
- **Pinning is idempotent and clears the same way.** Pinning a pinned session keeps its place and
  its original pin time; unpinning an unpinned session succeeds and changes nothing. A write answers
  with the session's state so the caller never guesses.
- **Order is newest pin first**, with the session id as the tie-break so two pins made in the same
  millisecond still sort stably. Unpinning puts the session back in the catalog's own order, which
  the host already produces; a pin never reorders anything it does not own.
- **A pin outlives the session's state, not the session.** Ending (pausing or archiving) a session
  keeps its pin, so reopening it returns it to the top of the list. Removing the session removes the
  pin. Forking or cloning makes a new session, which starts unpinned.
- **Failure is visible and local.** If the pin store cannot be read, `/session` still lists and
  resumes sessions, says that pins could not be read, and keeps pinning unavailable; it never shows
  an empty pin list as if nothing were pinned. If a write fails, the list keeps its last confirmed
  state and reports the error; the row stays selectable.

## Intended behavior

### pins-01 — Pin a saved session

In `/session`, the selected saved session can be pinned from the keyboard, and the row then reads as
pinned.

- **Check:** with three saved sessions, press the pin key on the second row: it reads as pinned, and
  the action hint on that row offers unpinning. Pressing the key again leaves one pin, not two. No
  session is resumed, paused or ended by either press.
- **Frames:** `session-pins`, `session-pins-data`.

### pins-02 — Pinned sessions are listed first

Pinned rows form a **Pinned** group at the top of the list, newest pin first, and the rest of the
list keeps the catalog's own order. Typing a search filters both groups without changing which rows
are pinned.

- **Check:** pin the oldest of four sessions, reopen the list: the Pinned group holds it alone, then
  the other three in activity order. Type a query that matches one pinned and one unpinned row: both
  still read as pinned or not, and the pinned one is still above. Clearing the query restores the
  two-group list.
- **Frames:** `session-pins`.

### pins-03 — A pin survives a restart, and a new terminal session sees it

Pins belong to the catalog, not to the running terminal process.

- **Check:** pin one session, quit the terminal, start `xagent` again in the same folder and run
  `/session`: the session is pinned and first. Start a second terminal in the same folder at the same
  time: it lists the same pin, and unpinning it there is what the first terminal shows after its next
  read.
- **Frames:** `session-pins-data`.

### pins-04 — Ending and reopening a session keeps its pin

- **Check:** pin a session whose reply is paused. End it from `/session` (`Ctrl+E` twice): it leaves
  the list and its pin is kept in the store. Reopen it by the host's existing reopen path, then run
  `/session` again: it is pinned and first. Fork it: the fork is listed unpinned.
- **Frames:** `session-pins`, `session-pins-data`.

### pins-05 — Another catalog's pins stay out

A folder, a data root or a resource folder with its own catalog has its own pins.

- **Check:** pin a session in folder A, then run `/session` in folder B: nothing is pinned there.
  Pinning in B leaves A's pin as it was. Emptying A's history folder and listing A again shows no
  pinned rows and no error.
- **Frames:** `session-pins-data`.

### pins-06 — A bad store never takes the list down

- **Check:** make the pin store unreadable, then run `/session`: sessions still list with their
  status and still resume, the list says pins could not be read, and the pin action reports that it
  is unavailable. Make the store writable again and reopen the list: pinning works and earlier pins
  return. With a store that refuses the next write, the row keeps its last confirmed state and the
  error names the session.
- **Frames:** `session-pins`.
