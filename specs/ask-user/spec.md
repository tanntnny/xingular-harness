# ask_user file links

## Goal

When the agent asks a question about something it drew, the person should see the drawing from the
question itself. A question can link planning files, and each choice can link its **Sketch draft**.
Hosts show these links where the question is, so the person never has to find the sketch somewhere
else in the chat.

Today a question has text, choices with descriptions, and an optional ASCII `sketch` of up to 24 × 80
characters (`src/tools/askUser.ts:20-85`, `sessions/contracts.ts:160-234`). There is no way to point
at a file. A sketch the agent wrote in Plan mode is only a card further up the chat, which a person
answering in the composer does not see.

See the [user flow](../user-flow.excalidraw), the [glossary](../GLOSSARY.md) and the
[planning folder](../planning/spec.md).

## Scope

- **In scope:**
  - the `files` and `sketchFile` fields;
  - their validation;
  - what `question.requested` carries;
  - the terminal dock.
- **Out of scope:**
  - how the App shows the links and its isolated sketch preview (App `specs/planning-files`);
  - the answer format, which does not change.

## Decisions

- **The fields:**
  - A question may have `files`: up to six paths under the cwd, for example the plan's sketches.
  - A choice may have `sketchFile`: one path under the cwd.
  - Both name files that exist when the question is asked.
- **Kinds come from the path:** each link is reported with its path relative to the cwd and its kind,
  using the planning folder's rule (`plan`, `sketch`, `design` or `other`). A file outside the
  planning folder is `other`.
- **The ASCII sketch stays:** `sketch` is still the quick layout that the terminal can draw inline.
  `sketchFile` is the real page. A choice may have both. With `uiSketch: true`, every choice needs a
  `sketch` or a `sketchFile` (today it must have a `sketch`, `contracts.ts:181-183`).
- **The answer does not change:** it is still `{selected, text?, notes?}`. Following a link does not
  answer or dismiss the question.
- **Prompt:** in Plan mode, when choices differ visually, write one Sketch draft per choice, link each
  one with `sketchFile`, and list them in `files`.

## Intended behavior

### ask-01 — A question links its sketches

The agent asks a question with two choices, each with a `sketchFile`, and lists both in `files`. The
`question.requested` event carries the links as relative paths with their kinds.

- **Check:** in a plan turn on a fixture with `share/sketches/a.html` and `b.html`, an `ask_user`
  call with `uiSketch: true`, both links and no ASCII sketches emits `question.requested`. Its
  question has `files: [{path, kind: 'sketch'} × 2]`, and each option has its `sketchFile`.
- **Frames:** `sketch-question`, `data-planning-files`.

### ask-02 — Bad links are refused

A link to a missing file, to a path outside the cwd, or more than six `files`, makes the tool call
fail with a message naming the field. No question is shown.

- **Check:** one call per case returns the validation error, and no `question.requested` is emitted.
- **Frames:** `sketch-question`.

### ask-03 — Following a link keeps the question open

Opening a linked sketch does not answer, skip or dismiss the question. The answer is the same shape
as before.

- **Check:** a host test opens a link and then answers with the first choice. The tool result is
  the usual `describeAnswer` text for that choice.
- **Frames:** `sketch-question`.

### ask-04 — The terminal dock shows the links

In the terminal's question dock, a choice with a `sketchFile` shows its path under the description.
The question's `files` are listed under its text. `o` opens the focused choice's linked file in the
terminal's file reader, as source.

A terminal has no isolated page viewer. It never renders a sketch in the person's browser, where the
sketch's scripts could run with network access. The person can still open the path themselves.

- **Check:** a dock test renders the path line for a linked choice, and `o` opens the reader on that
  file. No browser opener is called.
- **Frames:** `sketch-question`.
