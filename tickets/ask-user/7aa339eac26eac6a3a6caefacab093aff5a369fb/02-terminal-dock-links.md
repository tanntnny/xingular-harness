# The terminal question dock shows the links

**Ticket:** `2 of 2`

## Outcome

In the terminal's question dock, a linked choice shows its path and the question lists its files; `o` opens the focused choice's file in the file reader as source, never in a browser.

## Acceptance checks

- [ ] **ask-04** (The terminal dock shows the links): A dock test renders the path line for a linked choice; `o` opens the reader on that file; no browser opener is called.

## Blocked by

- [ask-user 01](01-file-links.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/ask-user/spec.md`
- **Scenarios:** ask-04
- **Frames:** `sketch-question`
