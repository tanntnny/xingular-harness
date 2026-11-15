---
id: ADR-0089
title: The typed command is the message; expansions are hidden notes
status: accepted
created: 2026-11-06
updated: 2026-11-06
related:
  - ADR-0072
  - ADR-0071
---
# ADR-0089 — The typed command is the message; expansions are hidden notes

## Context

Pi expands a prompt template (`/name args`) and a skill command (`/skill:name args`) before the
resulting text enters the agent, and it says so
([prompt-templates.md](../../node_modules/@earendil-works/pi-coding-agent/docs/prompt-templates.md)).
The transcript therefore showed the expansion as the person's own message. A template command of a
few words turned into a paragraph the person never wrote, and `/skill:name` put a whole `SKILL.md`
body in their message list. `/goal` had the same problem from the other side: the harness built
`provenance + continuationPrompt` (about 6.6 thousand characters) as the run's text, so the person's
objective appeared under Codex's audit rules
([sessions.ts](../../src/sessions/sessions.ts)).

Every studied harness shows the person's own words at that point:

| Harness | What the model gets | What the transcript shows |
|---|---|---|
| Codex | The goal text as the first prompt ([long-running work](https://learn.chatgpt.com/docs/long-running-work)) | The goal text |
| Claude Code | The condition as the first turn's directive ([`/goal`](https://code.claude.com/docs/en/goal.md)) | The condition, then each verdict |
| opencode | The command's template as the prompt ([commands](https://opencode.ai/docs/commands/)) | Not documented |
| pi | Template and skill expansions, inline in the agent ([docs](../../node_modules/@earendil-works/pi-coding-agent/docs/extensions.md)) | The expansion |

The harness already had the mechanism for the other answer: a custom message with `display: false`
reaches the model and stays out of every surface. `hiddenNotes` used it for `$skill` mentions and
the context update.

## Decision

1. **The person's text is the visible message.** A goal start shows the objective. A template or
   skill command shows the command as typed (`/review the cache`), not what Pi made of it.
2. **Expansions are hidden notes with `display: false`.**
   - A goal start adds one `xingular-goal` note: who set the goal, then the continuation prompt. The
     server builds it, so the terminal client and the App get the same text ([sessions.ts](../../src/sessions/sessions.ts)).
   - A template or skill expansion adds one `xingular-command` note beginning
     `Expanded from /<name> <args>:`. The harness expands it itself
     ([promptExpansion.ts](../../src/commands/promptExpansion.ts)) and calls Pi with
     `expandPromptTemplates: false`, so Pi does not expand it a second time. The router
     ([runtimeRouter.ts](../../src/commands/runtimeRouter.ts)) is the one place this happens, for the
     server runner and the in-process terminal alike.
3. **The harness owns the substitution rules.** Pi's `expandPromptTemplate` is not exported
   (`exports` publishes only the package root), so `promptExpansion.ts` mirrors
   `parseCommandArgs`, `substituteArgs` and `expandPromptTemplate`. They must track Pi.
4. **A hidden steer exists.** `runs.steer` and `terminal.live.steer` take `hidden: true`: the text is
   saved as a hidden message with `deliverAs: 'steer'` and emits no `message.steered`. A `/goal edit`
   or `/goal resume` into a running reply uses it, so the edit's prompt is not the person's message.
5. **Two runtime methods carry the goal's own text.** `startGoal(objective)` and
   `goalSteer(content)` on the terminal runtime name the intent once, so each runtime sends the
   harness's text its own way: the server builds it for the socket runtime, and the in-process
   runtime sends a hidden note before prompting the objective.
6. **An edited objective wins over an inherited one.** A run that continues a slice restores the
   previous run's active goal ([sessions.ts](../../src/sessions/sessions.ts)); when the objective it
   was given differs, the person edited it, and the edit applies. Before this, the edit could be
   replaced by the old objective while the message showed the new one.
7. **Unchanged:** the request each command makes, the run record (`goalMode`), the tools, the goal's
   rounds and time, the caps, and the completion check. Only the visible text and the placement of
   the harness's own text move.

## Consequences

- A transcript holds what the person wrote. The model still receives the full template, skill body
  and goal rules, in the same request, before the person's message.
- `hiddenNotes` grows by one entry per goal start. The limit of 8 applies to what a caller sends
  (`SessionRunInput.hiddenNotes`), so a caller with 8 notes plus a goal note still works.
- The hidden note is sent before the prompt, the same order `$skill` mentions already use.
- A phone driving the session sees no `message.steered` for a goal edit. The terminal shows its own
  `Goal updated` notice.
- Provider caching is not measured. The request bytes are the same; the cache prefix now holds a
  custom message where it held a user message. Measuring that needs real requests with the account
  owner's permission ([AGENTS.md](../../AGENTS.md)).
- A plugin command that calls `sendUserMessage` itself still shows its text. That is the plugin's
  choice, not the harness's.

## Alternatives considered

- **Let Pi expand and ask it to hide the expansion.** Pi has no option to expand a prompt template
  into a hidden message; it expands into the message itself.
- **Show nothing at all for a goal start (pi's hidden-message pattern).** Rejected: Codex and Claude
  Code both show the objective, and a transcript with no trace of the request is harder to read.
- **Deep-import Pi's `expandPromptTemplate`.** Rejected: `exports` does not publish it, and a deep
  import would break on Pi's next packaging change.
- **Keep the expansion visible and only hide `/goal`.** Rejected by the person: the same complaint
  applies to every command that fills a prompt.
