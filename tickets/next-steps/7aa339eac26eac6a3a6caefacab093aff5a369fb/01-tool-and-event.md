# The `next_steps` tool, its event and run record

**Ticket:** `1 of 2`

## Outcome

The agent can offer one to four Next steps (reply or open) in any space and in Plan mode. The run emits `next_steps.offered` and saves the steps; a reply step, once sent, is an ordinary person message.

## Acceptance checks

- [ ] **next-01** (Offer next steps): A fake-session run calls `next_steps` with a reply and an open step: one `next_steps.offered` event with both, and `runs.get` shows them; a second call in the same run replaces the first; the tool result tells the agent to end its reply.
- [ ] **next-02** (Invalid steps are refused): Zero or five steps, a label over 40 characters, an open `file` that is missing or outside the cwd, and an unknown `changes` scope each return a validation error naming the field, with no `next_steps.offered` event.
- [ ] **next-03** (A reply step runs like a typed message): A typed "Start implementing" and a reply-step "Start implementing" give run records that differ only in ids and times; a reply step with `mode: 'plan'` produces `effectiveMode: 'plan'`.
- [ ] **next-04** (Available in every space and in Plan mode): The resolved tool lists for Chat, Code and Bench include `next_steps`; `planModeTools` keeps it; a spawned subagent's tool list omits it.

## Notes

- Prompt guidance: offer Next steps only at decision points (plan ready, spec ready, tickets written).

## Blocked by

None

## Source

- **Approval:** `7aa339eac26eac6a3a6caefacab093aff5a369fb`
- **Baseline:** None
- **Spec:** `specs/next-steps/spec.md`
- **Scenarios:** next-01, next-02, next-03, next-04
- **Frames:** `plan-folder`, `spec-approve`, `data-next-steps`
