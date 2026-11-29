# Next steps strip in the terminal

**Ticket:** `2 of 2`

## Outcome

Under a reply that offered Next steps, the terminal shows a numbered strip above the empty composer; Alt+number sends a reply step, Alt+Shift+number fills the composer, and open steps go to `/changes` or print the file path.

## Acceptance checks

- [ ] **next-05** (The terminal strip): A terminal test with an offered strip: Alt+1 sends the first reply's message as the person's message; Alt+Shift+2 fills the composer with the second; after any send the strip is gone; an open step opens `/changes` with its scope and paths, or prints the file path.

## Blocked by

- [next-steps 01](01-tool-and-event.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/next-steps/spec.md`
- **Scenarios:** next-05
- **Frames:** `plan-folder`, `changes-review`
