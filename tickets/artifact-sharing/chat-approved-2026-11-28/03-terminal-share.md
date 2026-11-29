# Share from the terminal

**Ticket:** `3 of 3`

## Outcome

In `xagent`, the Artifacts page offers **Share on network** (link plus QR code), a **Shared** badge and **Stop sharing**; `artifacts:share [search]` opens the same flow.

## Acceptance checks

- [x] **share-09**: a terminal test chooses Share on network and sees the URL and QR lines.
- [x] **share-09**: Stop sharing clears the badge.
- [x] `artifacts:share [search]` opens the same flow.

## Blocked by

[artifact-sharing 01](01-share-links-and-page-server.md)

## Source

- **Approval:** none in Spec Review; the owner approved the draft in chat on 2026-11-28 and asked to bypass Spec Review
- **Baseline:** None
- **Spec:** `specs/artifact-sharing/spec.md`
- **Scenarios:** share-09
- **Frames:** `share-create`, `share-stop`
