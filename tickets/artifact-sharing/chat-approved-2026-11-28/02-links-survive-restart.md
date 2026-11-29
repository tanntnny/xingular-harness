# Links survive a restart

**Ticket:** `2 of 3`

## Outcome

After the Harness restarts, saved shares are served again on the same kind of address and the saved port, so an old link keeps working; when the address or port changed, the list shows the new URL.

## Acceptance checks

- [x] **share-08**: with an injected address, create a share, restart the Harness, GET the URL → 200.
- [x] **share-08**: with the address changed (or the port taken) before the restart, `artifacts.share.list` returns a URL with the new address or port.
- [x] `<stateDir>/artifact-shares.json` is owner-only (0600) and written atomically.

## Blocked by

[artifact-sharing 01](01-share-links-and-page-server.md)

## Source

- **Approval:** none in Spec Review; the owner approved the draft in chat on 2026-11-28 and asked to bypass Spec Review
- **Baseline:** None
- **Spec:** `specs/artifact-sharing/spec.md`
- **Scenarios:** share-08
- **Frames:** `data-share-serve`
