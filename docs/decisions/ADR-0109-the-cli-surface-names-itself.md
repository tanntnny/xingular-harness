---
id: ADR-0109
title: The CLI surface names itself through the product name
status: accepted
created: 2026-11-14
updated: 2026-11-14
related:
  - ADR-0072
  - ADR-0079
---

# ADR-0109 — The CLI surface names itself through the product name

> Amends [ADR-0072](ADR-0072-codex-prompts-and-goal.md) only in where the identity line's product
> name comes from: a surface supplies it, and no prompt section branches on the surface.

## Context

The first line of every compiled pack was `You are an AI agent running in <productName>.` The
terminal and a host compile the same prompt (`INV-PAR-1`, `prompt/surfaceParity.test.ts`), so a
sentence that says "CLI" needs a name that differs per surface without the compiler learning about
surfaces. The caller already carries one — `CallerContext.surface` is `'cli'` for a terminal session
(`terminal/terminals.ts`) and `usesCli` exists in `core/caller.ts` — and branching on it was the
obvious build and the wrong one: the parity test compiles a `surface: 'cli'` caller and a host
caller and asserts the two render identically.

## Decision

The standalone terminal sets its own product name, `TERMINAL_PRODUCT_NAME`
(`Xingular Agent CLI`, `core/env.ts`), in `createStandaloneHarness`; `DEFAULT_PRODUCT_NAME` stays
`Xingular Agent` for an application that gives none, and `serve --name` still overrides both. The
identity section reads `env.productName` and says `running on`, never `running in`, so the CLI reads
as a surface and the App reads as a product.

Nothing else changes: no prompt section inspects `surface`, `usesCli` stays a caller predicate for
hosts that want it, and the phrase a session sees remains recorded per run in `context.json`.

## Consequences

- A terminal session's prompt says `Xingular Agent CLI`; a host's says whatever `productName` it
  supplies, and unmodified hosts still see `Xingular Agent`.
- The name is not only prompt text: the welcome header, `XINGULAR_HARNESS_NAME`, the remote-control
  page and manifest, session titles, the MCP client name and a fresh Wiki's `home.md` all read
  `env.productName`. They now say `Xingular Agent CLI` under the standalone terminal. A data root
  that already has `wiki/home.md` keeps its old line; nothing migrates or rewrites it.
- The identity section's recorded size grows by the length of the suffix (4 characters for the CLI
  name against the budget of 1,000), and cache reuse after the change must be measured with real
  application requests and the account owner's permission (`INV-PRM-8`).
- No server protocol, storage or capability changes; `docs/parity.md` gains no row.

## Alternatives

- **Branch the identity on `caller.surface === 'cli'`.** Rejected: it breaks `INV-PAR-1` and the
  parity test that enforces it, and would need an exception to a rule the whole product rests on.
- **A separate launch field carrying an identity label.** Rejected: a second name source beside
  `env.productName`, used by one sentence, is a second thing to keep consistent.
- **Set `DEFAULT_PRODUCT_NAME` to `Xingular Agent CLI`.** Rejected: it names every host's product
  after one surface, including the desktop application.
