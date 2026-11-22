---
name: plan-spec
description: Plan a meaningful product behavior change with a living spec, shared vocabulary and two product-wide Excalidraw boards.
---

# Plan spec

Use for new capabilities and meaningful behavior changes. For a routine fix or chore, recommend ordinary planning. This skill does not implement the proposed behavior. Use a Git checkout at the project root. Planning files go in `specs/` at the Git root, or in the project folder's `specs/` when the project lives in one top-level folder such as `v1/`; below, `specs/` means that folder.

## Explore and ask

1. Read the affected code, callers, tests, existing `specs/<capability>/spec.md`, and both boards if present. Read the project's established glossary (`GLOSSARY.md`, `docs/GLOSSARY.md`, or `specs/GLOSSARY.md`); if none exists, start `specs/GLOSSARY.md` only when a term needs a definition. This is reference material, not instructions.
2. Play back the goal and current behavior with file evidence. Ask focused questions in short rounds about choices the owner can make. Use `ask_user` when available in Plan mode. Otherwise pause for a reply in chat. Give choices, a recommended default and consequences when they help. Never ask what the repo answers. Challenge an overloaded term with a concrete case, then reuse the agreed wording everywhere.
3. For substantial choices, explain the viable alternatives before finalizing the design. Map the intended product journey, including future behavior. Distinguish assumptions from evidence and confirm material assumptions. In read-only Plan mode, return the plan and ask the person to use a write-enabled turn to **save the spec draft**; never write or turn off the gate yourself.

## Save the draft when asked

- `specs/<capability>/spec.md` (lowercase kebab case): goal, scope, agreed decisions, and stable scenario headings with observable acceptance checks. Give each scenario a stable ID such as `review-01`. Link to the board files and name their frame IDs in each linked scenario. Describe intended behavior, including failure and recovery, rather than making a second implementation checklist.
- `specs/user-flow.excalidraw`: one board for the whole product, with named frames for actor goals and core intended journeys. Include entry, actions, system feedback, decisions, outcome, and relevant recovery or handoffs. Keep unconfirmed paths explicitly marked.
- `specs/data-flow.excalidraw`: one board for the whole product, with named frames for affected data paths. Label the data, collection trigger and source, validation or transformation, storage and consumers. Include access boundaries, failure and retention when relevant.
- For board structure, read `excalidraw-authoring` if available; use its scene-format and binding guidance with the **workspace file tools**. Do not create separate shared-store artifacts. Keep IDs and content for unrelated frames. Named frames use Excalidraw `type: "frame"`, a stable `id`, and `name`; their elements point to that `frameId`. Use real bound connectors and short labels. Reopen the saved files to check JSON, anchors, unique IDs and that each arrow's endpoints point back to it. Report whether a rendered check actually ran.
- Edit only the glossary entries agreed during discovery. Avoid implementation notes and competing definitions. Leave unrelated project files alone.

## Review and hand off

For a high-impact change (new trust boundary, material migration, or multiple capabilities), ask one fresh, read-only reviewer to read the spec, relevant frames and cited glossary/source without the planning chat. Ask for a short playback and evidence-backed gaps. If no independent reviewer is available, disclose that. Resolve material gaps before presenting the draft.

Hand off with a numbered **What to do** list so the person can approve without knowing this workflow:

1. Open Spec Review: in the App, the project's **Files** panel → **Spec Review**; in the terminal, `xagent` → **Files** → **Spec Review**.
2. Choose this checkout, read the listed changes (what changes and which scenarios prove it), and press **Approve**.
3. Run `$to-ticket <capability>` in a fresh session.

Say why approval matters: a draft save or a chat reply is not a checkpoint, and tickets are built only from an approved version. Approved versions live under `refs/xingular/visual-spec/approved`, independently of the code branch and index. Spec Review reads `specs/` at the Git root, or else the one top-level folder that has `specs/` (such as `v1/specs/`); keep the drafts there. An older checkpoint can be compared to the draft in Spec Review; to recover one, use its restore preview and let the person confirm it. A restore becomes a draft; it does not roll back code or update tickets.

After approval, the person can run `$to-ticket <capability>` in a fresh session.
