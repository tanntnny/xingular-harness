# Offer and resolve one or two contextual actions

**Ticket:** 1 of 1

## Outcome

The agent offers short contextual choices. A person can send, open, or dismiss them from a host including the terminal; a dismissal survives replay without a new run.

## Acceptance checks

- [ ] **next-01–02**: Emit and save one/two actions plus optional copy, replace the earlier offer, reject invalid new input, and replay a legacy four-action record without rewriting it.
- [ ] **next-03–04**: Preserve ordinary reply, mode, draft-only and open routing; check all required tool lists and ship the new limit with producer guidance that does not inject Revise.
- [ ] **next-05**: Exercise the terminal context and Alt shortcuts for reply, draft, open and dismiss. New sends clear the strip; dismissal does not send.
- [ ] **next-06**: Exercise a scoped dismissal, duplicate retry, stale/wrong offer refusal, running-state refusal and replay with no new run or message.

## Blocked by

None.

## Source

Approval `37fd57346f6c072d5bcf99ecc9f6e22df95964e7`; baseline `7aa339eac26eac6a3a6caefacab093aff5a369fb`; `specs/next-steps/spec.md`; scenarios `next-01–06`; frames `plan-folder`, `data-next-steps`, `spec-approve`, `changes-review`.
