# Xingular Harness — notes for coding agents

The family-level guide is [`../AGENTS.md`](../AGENTS.md). The embedding guide for
application authors is [`README.md`](README.md).

## Where the work goes

This repository is the harness and the `xagent` terminal. The desktop app is
[`../agent-app-electron`](../agent-app-electron/AGENTS.md); the Tauri app in `../agent-app` is retired
and read-only. `../Harness` is a symlink to this folder, so existing `../Harness/...` paths resolve.

## Docs and spec workflow

Planned behaviour lives in [`specs/`](specs/GLOSSARY.md) and in tests. The workflow is in the
family guide's "Docs and spec workflow": `plan-spec` drafts, the owner reviews in Changes and
approves in the chat, the agent commits the spec with `xagent specs commit`, `$to-ticket` cuts
tickets from that commit, and tests come first. `specs/GLOSSARY.md` holds the words that the Harness, the
terminal and the App share. The removed governance records are kept in
`../outputs/governance-removal-backup-2026-11-17/`.

## One capability surface

Every capability a person uses is built here, and the standalone terminal (`xagent`) surfaces
it. A host such as the App is a richer presentation of the same capabilities. A request that names
the App ("add X to the App") is still Harness work first when X is something a person or a model
can do: build the capability, its server methods, any model tools, and its terminal surface here,
then the host's screen. Only presentation that cannot exist in a terminal stays host-only, and the
host registers it.

## Foundation and variants

The harness has a fixed half, the **foundation**, and a mutating half, a **variant** (one c1–c8
tree for one scope). Refinement and improvers change only a variant, through one validated door.
Before a change, decide which half it is: if an agent or improver could legitimately change it, it
is variant data; if it needs a release, it is the foundation. Use the two words in code, docs, data
and the protocol; do not write "harness tree". Specs and screens call the variant a **Variation**;
`specs/GLOSSARY.md` defines both words.

## Rules agents break most often

- No application's name or concept in the harness, except the canonical `Xingular Agent` product
  default; other names come from `env.productName` and `Directory`.
- The prompt is assembled only in `src/prompt/compile.ts`; changing state never enters the system
  prompt.
- Variants, the prompt and the Wiki stay synchronous.
- The harness is the only loader, and the gate is the last extension.
- A run pins its account, variant version and capability set.
- Refinement is answer-free and never acts in the world.

## Style

TypeScript, two-space indent, single quotes, no semicolons, comments only where the reason is not
obvious.

## Checks

```sh
npm run typecheck
npm test
npm run prove     # after changing the server, the CLI, or startup
```

After a change, also run the checks of the App (`npm run typecheck`, `npm test`,
`npm run check:layers`, `npm run check:ui` in `../agent-app-electron`). Its sidecar tests include one
that parses every reply of this package with the interfaces' schemas.

Tests use a fake Pi session and never make a model request. Whether a prompt change keeps the
provider's cache has to be measured with real requests from the application
(`../agent-app-electron/scripts/probe-live.mjs`), and only with the account owner's permission. The
dedicated prompt-cache probe (`probe-chat-cache-app.py`) exists only in the retired Tauri checkout, so
a cache measurement has no Electron equivalent yet.

A tool flow, skill or prompt can also be proved with a real model, without asking again, on the
owner's existing opencode account and only `opencode-go/deepseek-v4.1-flash` at low effort. Use the
App's end-to-end test (`sidecar/src/annotateLive.e2e.test.ts`, which injects a script, opens a real
page and checks the tool calls) as the pattern; the account, credential handling and limits are in
[`../AGENTS.md`](../AGENTS.md#real-model-runs).
