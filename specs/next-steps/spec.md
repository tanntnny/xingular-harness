# Next steps

## Goal

At a decision point, the agent can offer the person a few **Next steps** under its reply. There are
two kinds:
- a **reply** sends an ordinary message, exactly as if the person had typed it, such as "Start
  implementing the plan" or "Approve the spec";
- an **open** step shows a file or the Changes view, such as "Review the spec changes".

This one generic tool replaces the workflow buttons the hosts have today:
- Implement and Request revision on a plan draft;
- Approve in Spec Review;
- Implement and Keep planning on the plan card.

The person stays in the chat, and every decision is a message they can read back.

Today the nearest thing is `render_ui` `actions` blocks (`src/tools/openui.ts:34-38`). Only the
chat, workbench and office spaces have them (`src/presets/tools.ts:8-20`), and the terminal shows
them as plain text.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw), the
[glossary](../GLOSSARY.md), the [planning folder](../planning/spec.md) and
[Changes](../changes/spec.md).

## Scope

- **In scope:**
  - the `next_steps` tool and its validation;
  - the `next_steps.offered` event and run-record field;
  - what a reply step and an open step mean to a host;
  - the terminal strip;
  - the prompt guidance.
- **Out of scope:**
  - the App's chips (App `specs/next-steps`);
  - the Changes view (`specs/changes`).

## Decisions

- **The schema:** `next_steps {steps}` takes 1–4 steps. Each label is at most 40 characters.
  - **Reply:** `{kind: 'reply', label, message, mode?, send?}`.
    - `message` is the text sent, up to 2,000 characters.
    - `mode` is `plan` or `normal`; the host switches its composer to it before sending. Without
      `mode`, the reply is sent in the composer's current mode, which stays as it is.
    - With `send: false` the text goes into the composer for the person to finish, for example
      "Revise the spec: ".
  - **Open:** `{kind: 'open', label, target}`. The target is one of:
    - `{file}`: a path under the cwd that exists;
    - `{changes: {scope?, paths?}}`: a Changes view, where the scope defaults to `uncommitted` and
      `paths` are prefixes from the top of the repository, as in `changes.*`.
- **It does not wait:**
  - The tool returns at once with "Shown to the person. End your reply; they will choose or type."
  - Only the last call in a reply counts.
- **A reply is just a message:**
  - The host sends `message` through its normal send path (`sessions.run` / `followUp`), with the plan
    flag when `mode` is `plan`.
  - The Harness does not mark, trust or treat that message differently from a typed one.
  - There is no approval state behind it.
- **Where it is offered:**
  - Every space and every execution mode, including Plan mode, where it is plan-mode safe.
  - Not to subagents, which never talk to the person.
- **Stale steps:** steps belong to one run.
  - Its reply steps can be used only while no newer person message exists in the conversation.
  - A host may keep stale steps on screen, disabled, so the history reads correctly.
  - Open steps stay usable, because they send nothing.
- **Prompt:** offer Next steps only at decision points:
  - a plan is ready;
  - a spec is ready for review or approval;
  - tickets are written;
  - a choice between two or three clear follow-ups.

  In Chat, follow-up suggestions are kept to three at most (App `chat-03`). Never on every reply, never as a substitute for `ask_user` when the agent is blocked on an answer,
  and never for an action the agent could take itself.

## Intended behavior

### next-01 — Offer next steps

The agent calls `next_steps` with one to four steps. The run emits `next_steps.offered {runId,
steps}` and saves the steps on the run record. The tool result tells the agent to end its reply.

- **Check:**
  - A fake-session run calls `next_steps` with a reply and an open step. It emits one
    `next_steps.offered` event with both, and `runs.get` shows them on the record.
  - A second call in the same run replaces the first.
- **Frames:** `plan-folder`, `data-next-steps`.

### next-02 — Invalid steps are refused

The tool refuses each of these, without emitting an event:
- zero steps, or five;
- a label over 40 characters;
- an open `file` that does not exist or is outside the cwd;
- an unknown `changes` scope.

- **Check:** one tool call per case returns a validation error naming the field, and the run has no
  `next_steps.offered` event.
- **Frames:** `data-next-steps`.

### next-03 — A reply step runs like a typed message

When the person picks a reply step, the host sends its `message` as the person's next message. The
turn that follows has the same request, run record and history entry as if they had typed it. With
`mode: 'plan'`, it is a plan turn.

- **Check:** a typed "Start implementing" and a reply-step "Start implementing" give run records that
  differ only in ids and times. A reply step with `mode: 'plan'` produces `effectiveMode: 'plan'`.
- **Frames:** `plan-folder`, `spec-approve`.

### next-04 — Available in every space and in Plan mode

`next_steps` is listed in Chat, Code and Bench, and in normal and plan turns. A subagent's tool list
does not include it.

- **Check:** the resolved tool lists for each space include `next_steps`. `planModeTools` keeps it. A
  spawned subagent's tool list omits it.
- **Frames:** `data-next-steps`.

### next-05 — The terminal strip

Under a reply that offered Next steps, the terminal shows a numbered strip above the empty composer,
for example `1 Start implementing · 2 Revise the plan together`.
- **Alt+number** sends a reply step.
- **Alt+Shift+number** puts its text in the composer.
- An open step opens `/changes` with its scope and paths, or prints the file path.
- The strip disappears once the person sends any message.

- **Check:**
  - A terminal test with an offered strip: Alt+1 sends the first reply's message as the person's
    message.
  - Alt+Shift+2 fills the composer with the second.
  - After any send, the strip is gone.
- **Frames:** `plan-folder`, `changes-review`.
