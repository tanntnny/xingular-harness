# Pin from the terminal session picker

**Ticket:** 2 of 2

## Outcome

In `/session`, a person pins the selected saved session with one key, sees a **Pinned** group above the
rest of the list, and finds the pin still there after quitting and starting the terminal again.

## Acceptance checks

- [ ] The picker's hint offers the pin key, and the row it acted on reads as pinned.
- [ ] Pinning and unpinning never resume, pause or end the session, and the selection stays on the same
      session after the write.
- [ ] Pinned rows come first in a **Pinned** group, newest pin first; unpinned rows keep the catalog's
      order. Search filters both groups and keeps the pin state visible on a row.
- [ ] Quitting the terminal and running `/session` again in the same folder shows the same pins.
- [ ] Another folder's picker shows no pins.
- [ ] An unreadable store still lists and resumes sessions, says pins could not be read and offers no
      pin action; a failed write keeps the last confirmed state and names the session.
- [ ] `docs/terminal-tui.md` and `CHANGELOG.md` describe the action.
- [ ] `npm run typecheck`, `src/terminal/tui/sessionPicker.test.ts` and `npm test` pass.

## Blocked by

- [`01-pin-store-and-methods.md`](01-pin-store-and-methods.md)

## Source

- Approval: `44d67ec250e1ff42fb517124e8074adad5d18389`
- Baseline: None
- Spec: `specs/session-pins/spec.md` (scenarios `pins-01`–`pins-06`)
- Frames: `session-pins` in `specs/user-flow.excalidraw`, `session-pins-data` in `specs/data-flow.excalidraw`
