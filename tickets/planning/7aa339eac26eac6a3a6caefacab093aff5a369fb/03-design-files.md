# Design drafts are `.fig` files

**Ticket:** `3 of 4`

## Outcome

The agent can make and render a design as a `.fig` file with `design_import_html {file, html}` and `design_render`; each call returns the file hash and a later call must pass it. In Plan mode the target must be inside the planning folder.

## Acceptance checks

- [ ] **plan-05** (Design drafts are `.fig` files): A plan-turn import into `share/designs/x.fig` writes the file and returns a hash, and a render with that hash returns an image; a render with a stale hash is refused; an import into `designs/x.fig` at the checkout root is refused in Plan mode and allowed in a normal turn.

## Blocked by

- [planning 01](01-gate-and-exclude.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/planning/spec.md`
- **Scenarios:** plan-05
- **Frames:** `plan-folder`, `data-planning-files`
