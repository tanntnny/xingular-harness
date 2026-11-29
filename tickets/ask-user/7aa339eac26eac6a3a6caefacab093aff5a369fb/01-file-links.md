# `ask_user` links its sketches and files

**Ticket:** `1 of 2`

## Outcome

The agent can ask a question whose choices carry `sketchFile` and whose `files` list up to six linked files. `question.requested` carries them as relative paths with kinds, and following a link never answers the question.

## Acceptance checks

- [ ] **ask-01** (A question links its sketches): In a plan turn with `share/sketches/a.html` and `b.html`, an `ask_user` call with `uiSketch: true`, both links and no ASCII sketches emits `question.requested` with `files: [{path, kind: 'sketch'} × 2]` and each option's `sketchFile`.
- [ ] **ask-02** (Bad links are refused): A missing file, a path outside the cwd, or more than six `files` each fail with a message naming the field, and no `question.requested` is emitted; with `uiSketch: true` a choice with neither `sketch` nor `sketchFile` is refused.
- [ ] **ask-03** (Following a link keeps the question open): A host test opens a link and then answers with the first choice; the tool result is the usual `describeAnswer` text.

## Blocked by

- [planning 01](../../planning/7aa339eac26eac6a3a6caefacab093aff5a369fb/01-gate-and-exclude.md)

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/ask-user/spec.md`
- **Scenarios:** ask-01, ask-02, ask-03
- **Frames:** `sketch-question`, `data-planning-files`
