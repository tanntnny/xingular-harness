# Pin store and `sessions.pins` methods

**Ticket:** 1 of 2

## Outcome

A host can pin and unpin one saved session in one catalog through the Harness, and read back the
confirmed, ordered state after a restart. Nothing about pins reaches a prompt, a tool or a run record.

## Acceptance checks

- [ ] `sessions.pins.set { catalogId, sessionId, pinned, catalog }` refuses a `sessionId` the given
      `catalog` does not list, and refuses an empty `catalogId` or one with a control character.
- [ ] Pinning an already-pinned session answers the same `pinnedAt` as before; unpinning an unpinned
      session answers `pinned: false` and changes nothing else.
- [ ] `sessions.pins.list { catalogId, sessionIds }` answers only stored pins among those ids, newest
      pin first, tie-broken by session id, and reads nothing into a run.
- [ ] A restart keeps pins: a second read of the same data root answers the same list.
- [ ] Two catalogs in one data root never see each other's pins.
- [ ] A store file that does not parse or cannot be read fails the call with a message the caller can
      show; it never answers an empty list as if nothing were pinned.
- [ ] The store holds no session title, transcript, account id or caller path.
- [ ] `npm run typecheck` and the new `src/sessions/pins.test.ts` pass.

## Blocked by

None.

## Source

- Approval: `44d67ec250e1ff42fb517124e8074adad5d18389`
- Baseline: None
- Spec: `specs/session-pins/spec.md` (scenarios `pins-01`–`pins-06`)
- Frames: `session-pins-data` in `specs/data-flow.excalidraw`
