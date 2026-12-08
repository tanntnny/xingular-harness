# Harness terminal frontend

Status: terminal behavior and message-delivery contract
([known drift D-20](architecture/README.md#known-drift)).
Decision: [ADR-0001](decisions/ADR-0001-owned-terminal.md),
[ADR-0006](decisions/ADR-0006-opentui-only-terminal.md),
[ADR-0009](decisions/ADR-0009-xharness-command.md),
[ADR-0021](decisions/ADR-0021-required-command-namespaces.md),
[ADR-0024](decisions/ADR-0024-xagent-command.md),
[ADR-0026](decisions/ADR-0026-contextual-question-wireframes.md),
[ADR-0027](decisions/ADR-0027-connected-sketch-display.md),
[ADR-0028](decisions/ADR-0028-xingular-agent-product-identity.md).

## OpenTUI terminal

OpenTUI/Solid, built from [`src/terminal/opentui/`](../src/terminal/opentui/), is the only terminal
frontend. It needs Bun 1.3.14 or newer for its build and runtime:

```sh
npm run build:tui
node dist/cli.js terminal
```

`npm run build` builds `dist/terminal-opentui.js`; without Bun the build fails, because there is no
second frontend to fall back to. The harness passes `--conditions=browser` when it launches the
bundle so Solid resolves to its client build, not its server build. `XINGULAR_HARNESS_BUN`
overrides the Bun executable.

[`app.ts`](../src/terminal/opentui/app.ts) owns the terminal lifecycle and reuses the shared
`TerminalRuntime`, session replacement, commands, decisions, account pinning and run records. It
projects the runtime's snapshot and transcript into an OpenCode-inspired view, with a native
OpenTUI textarea for the prompt and `Ctrl+K` for the command palette. `Return` sends or queues a
follow-up; `Cmd+Return`, `Ctrl+Return` or `Alt+Return` steers a running reply, and `Shift+Return`
inserts a newline. Typing `/` at the start of the draft filters matching commands, and typing `$` at any word start
filters matching skills; `Tab` inserts the selected entry and leaves the cursor after it. A `$`
entry replaces only the token being typed, so text before and after it stays in place.
With an empty composer, unmodified Up recalls the latest non-empty user message from the active session.
With a draft, unmodified Up browses older history and Down browses newer history when the caret is at
either absolute draft endpoint (start or end). Down past the newest entry restores the draft, cursor
and attachments that were present when history browsing began. At non-endpoint positions, Up on the
first visual line moves the cursor to the first character and Down on the last visual line moves it
to the final character; elsewhere, Up/Down move the caret normally. Ctrl+Up/Down remain explicit
history shortcuts from anywhere. History includes
user messages and Bash commands from the active Pi session; recalled Bash commands return to `!`
mode. Executed slash commands from this terminal instance are included too, across session switches.
`/new` and `/session` (also `/resume`) switch the saved-message and Bash history to that session.
The `/session` page marks each conversation that is working, waiting, paused, interrupted or failed at the row's right edge (an open idle one reads `○ open`, and one whose last reply completed with todo items open reads `○ N todos open`, ADR-0119); `Ctrl+P` pauses the reply the selected session is working on, and `Ctrl+E` pressed twice ends the session. Enter on a paused or interrupted conversation reopens its history and says so; send a message such as "continue" to pick it up. A reply that completes with todo items open shows one notice, `N todo items left open · next: <first open item>. Send "continue" to resume.`, which never reaches the model.
The terminal requests the kitty keyboard protocol when supported so modified keys can be distinguished. On macOS, Option shortcuts in terminals without that protocol require configuring Option to send Escape (in Apple Terminal: Settings → Profiles → Keyboard → Use Option as Meta key; in iTerm2: Profiles → Keys → Left/Right Option Key → Esc+). This changes Option's normal text-entry behavior. Cmd shortcuts work only when the terminal forwards them; Cmd+Backspace deletes from the cursor to the start of the current composer line when reported, and Ctrl+U provides the same editing action otherwise. Modified Enter shortcuts likewise depend on the terminal reporting the modifier distinctly. In the composer, `Tab` opens up to eight matching filesystem entries for the path token at the cursor, or current-folder entries when the token is empty. The list has no heading or hint row. Up/Down select; Enter or Tab inserts the selection; Escape closes the list. Directories end in `/`, and Bash mode escapes shell-special characters. Use `/effort` or Shift+Up/Down to change effort. The command palette opens above the composer under a muted (`dim`) top rule, and has no other border. Its rows align slash commands and descriptions in two columns: the command column sizes to the widest visible name, bounded to preserve description space, and both columns wrap instead of truncating. The plan-choice rule, question block's top-only divider, and `/btw` block's top rule use the same muted color as the normal composer divider. The console has no background of its own: the renderer, root surface
and transcript are transparent, so the terminal's own background shows through, while panels,
dialogs and the scrim stay opaque. The composer has no panel background: it is bounded by a top and
a bottom rule, with the working status and spinner above it and a wrapping status bar below it. The
bar keeps the rows its figures took: a hovered link's destination takes the first row and the rows
below keep the figures, so pointing at a link never moves the transcript. Its
fixed-width left gutter shows `❯` on the first input row and leaves continuation rows blank, including
explicit newlines and soft wraps; Bash mode shows `!` on the first row instead. In plan mode the
gutter reads `plan ❯` on the first row, in the plan blue, and its continuation rows stay blank. The status bar shows the working folder's name and Git branch together as `<repo>:<branch>`, followed by the account, model and effort separated by spaces, and input (`↑`) and output (`↓`) token counts with each glyph adjacent to its count; `|` separates the groups. Token counts
are cumulative across the session's recorded usage, including entries before compaction and across runs; input includes cache reads. The cache hit rate is a separate recent-request diagnostic. Counts below 1,000 show as whole numbers and larger counts use K/M/B suffixes. A leading `!`
enters Bash mode: the chevron becomes `!`, and the marker and both rules use the `bashMode` colour.
In plan mode, the marker and rules use the plan blue and the gutter reads `plan ❯`; in the normal prompt, the marker matches the divider. The command body keeps the normal
text color. Every terminal animates the same star
glyphs (`·✢✳✶✻✽`) while working, with Ghostty's existing variant; there is no ASCII line fallback.
Extension dialogs, pages, custom editors, widgets, headers and footers keep using Pi's component
API through [`dialogHost.ts`](../src/terminal/opentui/dialogHost.ts): a small fake `TUI` renders
`Component.render(width)` ANSI into stacked overlays and forwards raw key sequences. Extensions
never receive an OpenTUI renderable or a second account. A theme an extension selects still colors
its own components, while the OpenTUI chrome keeps the fixed OpenCode-inspired palette. Component
UI is supported; an extension that draws only by writing raw ANSI through the TUI terminal is not.

Most pages become centered dialogs. The page commands `/permissions`, `/log`, the `/model` and
`/history` pickers, and
the `select`, `confirm`, `input` and `editor` dialogs (such as `/effort` and the Thinking setting),
take 80% of the terminal, capped at 100 columns by 30 rows, on a flat panel in the console's panel
colour. A full-screen scrim dims the console behind the panel so the transcript stays faintly
visible. Centered Harness dialogs fit their rendered content, capped by the available dialog
height, with two columns of horizontal padding. They have no top rule, and the muted key hint
has one blank row above and below it. Shortcut behavior remains available. Bracketed paste and the
clipboard-paste shortcut insert text into the active dialog input or search field, using that
component's input semantics; images and file attachments remain composer-only. Searchable lists share
the same glyph, placeholder, spacing, and muted result note, with search context included on that
row. A terminal too small for a 30-column by
12-row dialog falls back to the full-screen page chrome. A plugin's full-screen surface stays full
screen. `/settings` fills the terminal with its category tabs, search, settings list and full-screen
page chrome. `/accounts` also fills the terminal with Accounts/Pools tabs and search. Wide terminals
show selected-account details beside the list; opening an account reveals grouped actions in that
inspector. On compact terminals, opening an account replaces the list with a full-page detail view
and its grouped actions. `Enter` opens the selected account; `Esc` returns to the list. Tab and
Shift+Tab move focus between tabs, the list and (when open) actions; Left/Right changes a focused
tab and Up/Down moves the focused list or action list. Search, section and account selection survive
returning and resizing.
Account actions are grouped by Session, Account, Sign-in and Remove; pool
actions are grouped by Manage and Remove. Existing confirmations and account-service calls remain
unchanged. The Harness resource browser and all its shortcuts use a full-screen page with persistent
resource-section tabs.

The frontend is verified with a real isolated PTY and a loopback provider. Run
`python3 scripts/verify-terminal.py --welcome-only --sizes 40x20,80x24,120x40` to check the empty
welcome, product label, accent colors and `/help` transition. Run
`python3 scripts/verify-terminal.py --composer-only` for recognized slash-command colors in the composer
and a user bubble, enabled-skill colors in the composer (leading and after text), unknown-token and argument colors,
explicit-newline and soft-wrap checks of both prompt gutters, and normal/plan/Bash mode exclusivity.
Run it with `--sizes 40x20,80x24,120x40` for compact through wide layouts. Use `--dialog-paste-only` to verify bracketed paste into a centered
input dialog, `--file-completion-only` for filesystem completion, insertion and pointer-motion invariance,
`--history-only` for active-session history across `/new` and `/session`, `--resume-only` for the full-screen searchable, unnumbered two-line saved-session picker, `--help-only` for `/help` replacing the welcome screen with grouped two-column output that wraps without per-command gaps, `--questions-only` for multi-select marker glyphs, recommended choices,
selected-row and Continue/Submit colors, pointer-motion invariance, `--jump-latest-only` for scroll-away badge visibility and click-to-latest (screen-level click assertions use optional `pyte`), and choice-backed “Something else” answers, `--draft-only` for a composer draft surviving a question dock and the run's end (the dock swaps the composer out and back in), or `--thinking-only` for `/thinking` visibility toggles. The full suite covers a complete turn, `read`, `bash` approval, `ask_user_question` approval and picker, plugin overlay/widget/status
disposal, a completed run record with usage and decision events, `/help`, `/permissions`,
`/settings`, `/model`, palette selection, confirm cancel, and Ctrl+D exit. `--questions-only` checks
recommended choices, bounded literal ASCII sketch previews, focus-driven preview changes and answer
colors; run it with `--sizes 40x20,80x24,120x40` for compact through wide layouts. At 80 columns and
above it also checks wrapped notes and free-text; the narrowest run keeps the sketch and answer
interaction compact. The normal turn omits question tools; plan-mode flows exercise `ask_user` batches
and `ask_user_question` cancellation. Live-provider behavior, exact OpenCode parity and concurrent
session tabs are not established.

## Native subagents (2026-10-18)

Interactive terminal turns use the same `harness.subagents` service as SDK callers. The bridge
registers the current run's effective tools, resolved model, thinking level and pinned account
through its private control channel; a read-only terminal narrows child capabilities and broker
access. `spawn_subagent` returns immediately, `wait_subagents` joins selected children, and
`wait: true` on spawn returns an inline result. Native receipts deduplicate automatic delivery.
The terminal joins outstanding children before its final reply, projects child approvals/questions
with their original run IDs, and stops descendants when interrupted or disposed. Connected apps
need not be enabled. `TerminalPrepareInput.subagents: null` disables the capability.

The terminal also projects the latest parent's subagent descendants into rows under the status line
and a searchable `/subagents` page. The rows poll a private monitor route once per second
during a turn and make a final read at settlement. They sit one blank row below the status line, with
no heading, and each reads: the status mark, the agent profile name in its colour (`subagent` for a
copy of the parent), the title the parent gave the child (PROP-0030), and `n of m tasks` from the
child's own todo list. At most three show, active first, then `+N more · /subagents`. The
`/subagents` page uses a colored profile and normal-color title on the first line, then muted account,
effective model, effort and cumulative usage metadata on the second. One blank row separates each
two-line entry. The page also shows status, elapsed time and the latest tool name. Runtime metadata
stays in the private terminal projection.
Usage contains safe token/cache/cost/context totals, not per-request payloads or reasoning summaries.
The projection is read-only, flat across nested descendants, and scoped to the latest parent run in
this terminal session; finished rows remain visible until the next parent run starts. The page also
pins a `main` row for the parent run itself, with the same details; the rows under the status line
leave it out. Reopening a conversation (a new launch, `/resume`, or a switch) rebuilds the rows from
the branch's latest parent run and its saved child runs, with their final status, until the next run
starts. A switch to a conversation without one clears them, as does disposal. It never includes tool
arguments (beyond the title), output or todo item text.

An interrupted or failed child keeps its saved conversation. The next reply is told which children
stopped before it answers, and the parent continues one with `spawn_subagent { continue: <runId> }`,
which reopens that child's own history with its profile and tools (ADR-0043). Esc therefore does
not lose a child's progress.

`/artifacts:` (optionally with search words) opens the full-screen Artifacts page over the shared
artifact store (ADR-0111). Tab and shift+tab change the type shown; typing filters; enter opens
the actions for the selected artifact: read it as text, edit one of its text files in your editor
(saved as a new revision, refused if the artifact changed meanwhile), read or add comments, export
to a folder or file path, rename, duplicate, or remove. ctrl+n makes a new artifact from a type,
ctrl+d removes, ctrl+r reloads. `/artifacts:new <type> <title>` makes one without opening the page.
The agent can also call the gated `artifact_import_web` tool to copy one generated HTML file by absolute path into a web artifact, or replace one at a specified revision, without copying its content into the conversation.
A terminal shows every type as text; it has no visual editor.

### Plans are files

In Plan Mode (`/plan` or `/plan <brief>`), the agent may write only in the planning folder
`.xagent/plan/` of the session's folder, one folder per plan: `<slug>/plan.md` is the Plan draft,
`<slug>/sketches/*.html` are Sketch drafts and `<slug>/designs/*.fig` are Design drafts. Every other
write is refused, Bash stays in the read-only sandbox, and the folder is kept out of git through the
repository's local `info/exclude`. A plan turn that wrote a `plan.md` ends ready; one that wrote none
ends with the agent's explanation and no plan.

Under a ready plan, a line shows the Plan draft's title and path. Press Enter with an empty composer,
or click the line, to read it in the reader; edit it in your own editor like any file. The agent's
Next steps appear as a numbered strip with optional context, for example `1 Start implementing · 2 View plan`.
Alt+1 or Alt+2 chooses a reply, opens a file or Changes, or declines the offer, depending on the action.
A reply is sent as your own message and switches execution mode only if the action specifies it. Alt+Shift+number
puts a reply in the composer for editing. A decline replaces the controls with **Declined** across reopening,
without sending a message or deleting the draft. Escape only hides the strip. Sending a new message clears it.

In a question, a choice with a linked Sketch draft shows its path; `o` opens the focused choice's file
in the reader as source. The terminal never opens a sketch in your browser.

### Changes

`/changes [uncommitted|turn|branch] [path…]` opens what changed in this session's folder: the
uncommitted work (the default), the last turn, or the branch against its base. `u`, `t` and `b`
switch scope; Enter opens a file's unified diff, with a frame summary for a board. In a diff, `c`
comments on the line under the cursor and `s` sends every comment as one message. A reply whose turn
changed files ends with a line such as `3 files changed (+120 −4) · /changes`.

`/session-meta:` (or `/session-meta:list [query]`) opens the full-screen Cases page when the `session-meta`
plugin is enabled: saved cases newest first, with their date, title, project, run count, last
status and tags. Enter reads the note and frozen transcript; ctrl+d moves the case to trash after a
confirmation; ctrl+r reloads; typing filters. `/session-meta:save <note>` saves the current conversation
with the person's note (the reply in progress is not included), and `/session-meta:remove <id>` removes
one. `/session-meta:sweep [focus]` sends a sweep request in the current conversation: the agent loads the
`case-sweep` skill, groups the saved cases, and writes a report plus one proposal per pattern. The
plugin ships switched off; enable it in `/plugins` and reopen the terminal.

`/agents` opens the Agents page (PROP-0029): built-in, global, project and variant profiles with
their tools, plugins, variant, model and instructions. Enter on a row edits a person's own profile
in `$VISUAL`/`$EDITOR`, copies one, or deletes one after confirmation; New profile writes a template
in the project or global folder and opens it.

Real scripted Pi execution over the actual terminal socket verifies result delivery, decision
routing, and the monitor's parent scoping and summary redaction. It does not establish live-provider
behavior. See
[ADR-0003](decisions/ADR-0003-shared-asynchronous-subagents.md) for recovery and lifecycle details.

## Ownership and process boundary

Harness owns its interactive terminal application in
[`src/terminal/opentui/`](../src/terminal/opentui/). [`app.ts`](../src/terminal/opentui/app.ts)
owns terminal lifecycle, submission, commands, decisions and run records;
[`root.tsx`](../src/terminal/opentui/root.tsx) owns composition, the transcript, the composer,
palette and dialogs. It does not construct Pi's `InteractiveMode`. Pi 1.4.0 supplies the
persistent agent session, model and auth runtime, native JSONL history, tool execution and rich
content components.

The parent process calls `Terminals.prepare()`, spawns its returned specification in a PTY or
inherited terminal, and eventually calls `dispose()`. Its command is Bun with
`--conditions=browser` and the built `dist/terminal-opentui.js`; it requires no global `pi`
command. `TerminalAssets` is `{ node, cli, piExtension, openTui }`, and the existing `prepare`,
`send`, `state`, `input` and `dispose` contracts remain in place. The `piExtension` path remains
the final prepared extension argument. The runtime recognizes that bridge position and loads its
trusted, bundled factory inline after the selected disk extensions.

```text
Harness parent: account + compiled context + trusted resources + run writer
       | launch specification / existing session socket
Harness terminal child: OpenTUI application + persistent Pi AgentSessionRuntime
       | typed native events / plugin UI callbacks
Harness screen: transcript above the composer, with centered page dialogs and blocks
```

[`runtime.ts`](../src/terminal/tui/runtime.ts) builds a public `AgentSessionRuntime` around
`createAgentSession`, `ModelRuntime`, `SessionManager` and `DefaultResourceLoader`. Events and
subscriptions survive session replacement. Before replacement it detaches extension UI; after
replacement it binds a fresh `ExtensionUIContext` in `tui` mode. Presentation reads frozen
`TerminalSnapshot` values; submission, interruption, navigation, decision polling and decision
responses pass through `TerminalRuntime`. Native components retain a scoped SDK adapter for
rich Markdown, tool and extension rendering. Native history remains owned by
Pi; Harness run records remain written through the existing controller/run store.

A persistent child retains queues, session-local extension state and interactive UI between
prompts. Reusing `sessions.run` for each prompt would recreate and dispose a session for every
turn and overlap the terminal controller's run lifecycle. That API remains the embedding and
unattended execution path.

## Screen layout

[`root.tsx`](../src/terminal/opentui/root.tsx) draws the terminal on OpenTUI's alternate screen.
An empty conversation shows a welcome header in the top-left corner
([`homeHeader.ts`](../src/terminal/opentui/homeHeader.ts)): Bolt, the package's own orange robot
mascot, with four lines beside it — the product name and package version, the model, thinking level
and account (plus `plan mode` or `rc` when on), the working folder with `~` for home and its Git
branch, and `Welcome back!` with a blue `/help` hint. When npm has a newer version on this
package's channel, the first line adds `→ <version> available` in orange and the hint becomes
`/update` (ADR-0099). `python3 scripts/verify-terminal.py --update-only` checks this against a local
fake registry and declines `/update`, so it never installs. Long folders keep their first and last parts.
A host product name replaces `Xingular Agent` in the first line. Below 40 columns the mascot is
dropped and the lines stand alone. Once a message
exists, a scrollable transcript fills the space above the composer. Assistant replies, plan bodies,
and other transcript Markdown use one renderer. Single-line notices
can appear with the welcome, while multiline notices such as `/help` switch to the transcript layout
so their output cannot overlap it. The composer is a single top and bottom rule, with the gutter leading the input row (`plan ❯` in plan mode, `!` in Bash mode),
and the textarea in the middle.
The working status row shows the active verb with a soft, warm glint that feathers across it and
fades past its edges, followed by run duration and the latest completed assistant response's output
rate, formatted as `(time, tok/s)`; the spinner and metrics stay steady, and duration updates during a run.
Until response usage is available, the rate shows `— tok/s`. On settlement, the completion verb and
final run statistics stay in that row until the next run replaces them; they do not become a transcript
entry. Notifications, queue announcements and retry updates—including retries while summarizing
context or branches—are one-line transcript entries at the point they occur, so subsequent chat
moves them up rather than keeping them pinned at the bottom.

When the verb would hide what the reply is doing, the working line names it instead
(`src/terminal/opentui/workingPhase.ts`): `Waiting on 2 subagents · last activity 12s ago (Read)`,
`Paused on monitor: <title> · waiting for <condition>` (while background monitors run, a clickable filled
blue-purple `1 Monitor` / `N Monitors` badge sits in front of the working verb row; when paused on a
monitor, the spinning glyph turns into `⏸`, the working verb row turns grey without shimmer, and
clicking the badge or running `/monitors` opens the Monitors page to inspect commands, output tails
and stop running monitors with `Ctrl+X`),
`Running Bash: impeccable live-poll · 1m 23s` (a tool past ten seconds; a lone Bash call is named by its command, and past five minutes the row adds `· Esc to stop`), `Waiting for the model · no output for 1m 15s`
(past one minute of silence), `No progress for 6m · Esc to stop` (past five), and
`Reconnecting 2/8 · retry in 12s · Connection error` while a failed model request waits to be
retried. The verb returns as soon as the reply produces output again. A model request that fails for
a transient reason is retried up to eight times over about four minutes (`src/pi/retryPolicy.ts`;
a person's own `retry` settings win) before the reply ends with the error in the transcript.

**Command status (INV-TUI-9).** A slash command that waits shows the working row too, once it has
waited 250 ms: the spinner, what it is doing and the time it has taken. For example `/update` shows
`Checking for updates…`, then `Installing 2.4.0 with npm… (Esc cancels)`; `/reload`, `/remote-control`,
`/export`, `/new`, `/session`, `/fork`, `/clone`, `/history` (summarizing a branch), `/desktop:`,
`/session-meta:save` and `/variant:refine` name their wait the same way. `(Esc cancels)` appears when
Esc can stop the command; Esc stops it (the `/update` install ends its npm child). A command that
cannot be stopped says so when Esc is pressed. A message typed while a command runs gets
`/update is still running. Press Esc to cancel it.` (or says it cannot be cancelled). A page shows
the wait at the foot, led by a spinner: `⠋ Installing the package… 4s`. Every Harness call a command
page makes is named this way (`describeCall`), so plugin, marketplace, accounts, worktree, agents,
variant and annotate actions do not look stuck. Esc still leaves a page while one of its actions runs.

While context compaction runs, the transcript shows a centred divider labelled `Compacting context`
with the animated working spinner before the text; it changes to `Retrying compaction` during a retry
and disappears when compaction ends. The working line shows the same status in place of the working verb. During a run it keeps the run's
clock; a `/compact` while idle shows the spinner with its own clock. Compaction does not start a new
session or hide earlier chat. After it, the transcript shows, in order: the whole conversation from
before the compaction (rebuilt from Pi's session history, kept messages included); a rule labelled
`Context compacted · <tokens> tokens`; the summary printed as a normal reply; an `End of summary`
rule; then the work that followed. The summary is shown by default. Clicking either rule hides or
shows it, and Ctrl+O shows every summary again. On a narrow screen the rule drops the click hint, then
the token count. Earlier compactions in the same session keep their own rules and summary in place.
Notices stay after the message they followed. The model sees the summary and recent messages plus a
bounded, hidden checkpoint of the active request, todo list and plan instructions when available,
for a compaction that happened during the running reply. It is built once per compaction and sits
unchanged right after the summary until the run settles, so later requests keep the provider cache. The visible
transcript remains a presentation of the full history, not the model context.
Transcript entry ids follow positions in the displayed message list, so when a rebuilt list moves a
different kind of entry onto an id, the renderer builds a new component for it instead of reusing the
old layout, and each entry draws inside its own error boundary. A run therefore keeps updating live
through a compaction; it does not need `/resume` to show its later output.
A successful copy shows a temporary, opaque toast anchored at the terminal's top-right. Interactive blocks and widgets remain docked above the composer. A wrapping status bar
below the composer shows `<repo>:<branch>`, account, model, effort and token totals, with `|` between groups. After
the input token count it shows cache hit rate as `R<percentage>%`: cache reads divided by input
tokens over the last 10 model responses in the current context (`CACHE_HIT_WINDOW`), so a collapse
shows within a few requests instead of being averaged away by a healthy start. Responses without
prompt tokens, such as aborted ones, are skipped. Below 70 percent the rate and its `⚠` are coloured
warning yellow; below 40 percent, they are coloured error red. Cache hit warnings appear in the status
bar only; they do not add a transcript notice. A single response only writes the cache, so the rate is
judged once the window holds two, and a window with no cache reads or writes is not judged, since its
provider may not report them. The footer shows status messages without a shortcut-hint row. Press `?` with an empty
composer to open the shortcut reference. Transcript entries include
messages, thinking, tools, notices and extension ANSI components. Image blocks returned by tools
appear as separate image-result entries immediately after their tool call, within the scrollable
transcript; they move up with newer chat. The `/settings` Show images option controls whether the
image data is rendered. Mouse-wheel scrolling and PgUp/PgDn
move the transcript without moving the composer; Ctrl+Home and Ctrl+End jump to its beginning and
end. A narrow `▕` thumb marks transcript position at the right edge; its mouse and keyboard scrolling remain native. The transcript has one blank row between each pair of entries, including assistant replies,
thinking, tools, image results, notices, summaries, custom messages, user messages, plan cards and
Bash entries. User, plan and Bash bubbles also have one blank row of internal padding above and below
their content; other entries have no internal vertical padding. Bubble padding is additional to the
inter-entry gap. A plan card carries its title as an underlined header in the plan blue, then one
blank row before the plan body. A tool, a custom message type and a running child's activity are
labelled with their name in CamelCase—`todo_write` reads `TodoWrite`, `computer-screenshot` reads
`ComputerScreenshot`, and `xingular-slice-continue` reads `XingularSliceContinue`—while the todo
card reads `Todo` and an approval prompt names its tool the same way. Internal lines within an entry
stay together. The transcript stays
pinned to the latest message until you scroll away. While scrolled away, a `↓ Jump to latest` badge overlays the
transcript's lower-right corner; clicking it returns to the newest message and hides the badge.
`Ctrl+End` remains an alternate way to jump to the end. A primary click in the transcript or empty
welcome area focuses the composer. Dragging to select text anywhere in the TUI—including the
composer, transcript, widgets, dialogs and pages—copies the selected plain text when selection ends;
a simple click does not copy. `/copy` and `Ctrl+X` continue to copy the latest assistant reply.

Pointer movement does not change selection, focus, tab state or styling in the prompt, panels or
pages. Keyboard navigation remains available; a primary click selects and activates list rows, and
clicks on page tabs switch sections. In `/accounts`, clicking an account opens its inspector or
compact detail view, and clicking an action runs the existing account flow. Question choices stage
their answer until the question's action is clicked. Dialogs preserve their existing confirmation
safeguards. OpenTUI keeps terminal mouse-motion reporting enabled for drag-to-select text, but the
TUI ignores motion as an interaction; terminals or multiplexers that do not report motion retain
keyboard navigation. ANSI-only custom UI without a mouse handler remains keyboard-driven.

A mouse report the terminal delivers in two pieces across the input parser's timeout arrives as
printable keys. The composer and every single-line field drop the report's `<button;column;row>`
tail instead of keeping it, so a stray scroll never becomes a draft, a filter or a prompt; text typed
at human speed is untouched even when it spells the same shape. Recorded text never prints a
reported sequence on a page, and a bare tail that was recorded stays visible as recorded evidence.

Page dialogs and blocks are absolute overlays, so the transcript stays behind them. The screen
restores the terminal's alternate-screen state when the application exits.

### Markdown transcript

Assistant replies, plan-card bodies and Markdown image-result text share one style map. Heading
levels use the Harness palette; links are blue and underlined, and their labels are shown where the
address can still be opened. A link under the pointer is drawn as one solid block, the pointer turns
into a hand where the terminal reports OSC 22, and the first row of the status bar names where it
goes; the bar keeps the rows it had, so the transcript does not move under the pointer. The gesture
that opens a link is the platform's: **Ctrl+click** on Windows and Linux, and **⌘+click** on macOS.
The terminal mouse protocol carries Ctrl but not ⌘, so the Harness opens on Ctrl+click wherever the
terminal reports it, and on macOS the terminal opens the emitted OSC 8 link on ⌘+click itself. A
plain click stays with the text, and a press that drags is a selection, not a link. A link is
opened only when the press and release stay in one cell, because OpenTUI reports every release
after starting a selection as dragging. Either way the link opens with the operating system's
handler for its kind: a web address in the browser, `mailto:` in the mail client, a file in its
default application, a folder in Finder. A click that opens a link leaves the composer focused.
`core/links.ts` decides what may open (ADR-0047): a relative path resolves against the session's
folder, and an application bundle, an installer, a launchable script or an executable file is
refused with a notice instead of being run. The launcher receives the address as one argument
without a shell. Off macOS the Harness conceals destinations because it handles Ctrl+click itself;
on macOS the terminal's answer stands, so a terminal without OSC 8 support shows the address and
the macOS launch forces OSC 8 emission for the terminals that do.
Inline code uses a subtle panel fill. Fenced code appears in a bordered panel labeled with the
opening fence's language; JavaScript, TypeScript/TSX, Zig and other bundled grammars use tree-sitter,
while Python, shell and JSON receive lightweight token highlighting. Unknown or unlabeled languages
remain readable in the same panel, with `CODE` shown when no language is given. The code itself
stays selectable and copyable, and the panel updates while a reply streams. Emphasis, quotes, list
markers, tables, dividers and task-list markers use the existing titanium palette. Images display their alt
text and are not fetched or rendered as image files.

## Todo block

`todo_write` is registered in terminal sessions (PAR-001). Each call renders in the transcript as
a todo block: a status mark, `Todo · n of m done`, then one line per item with `✓` (done, success
colour), `●` (in progress, warning yellow, bold) or `○` (pending, dim). Each row reserves a one-cell
status column and one-cell gap; item text and wrapped lines share the same starting column. A call
whose arguments are not a todo list, or that failed, stays an ordinary tool row. The prompt's
Progress group says the list shows progress and is not the scope of the work, asks the model to keep
it current, and says a reply that ends with open items is sent back; unfinished work remains
unfinished rather than being marked complete.

`/todo` (alias `/checklist`) appends a snapshot of the current list: the same header and rows, with
no status mark on the header, because it is not a tool call. It reads the latest non-side-question
run of this terminal's native session and makes no model request; an empty list is a one-line
notice.

## Blocks and pages

Terminal surfaces draw shared parts from [`chrome.ts`](../src/terminal/tui/chrome.ts): a header
(the title in bold accent, then the tabs), a blank row, the body, and a dim italic hint. Full-screen
pages and blocks have an accent rule across the top; centered dialogs have no rule and leave a blank
row above and below the hint. The active tab is a filled pill; the
others are plain text. Tabs wrap onto a second row, and when two rows are not enough the header
collapses to the active tab with its place, `‹ Accounts 1/7 ›`. A single-tab surface shows its title
alone, with an optional dim note at the right (a countdown or a count). The decision is recorded in
[ADR-0101](decisions/ADR-0101-terminal-visual-language.md).

- A **page** is a full-screen surface or a centred dialog, and it declares which (`presentation`).
  `/plugins` (Discover, Installed, Marketplaces, Errors and Stats tabs), `/marketplace` (`/hub`), `/accounts`,
  `/trajectory`, `/usage`, `/agents`, `/subagents`, `/monitors`, `/settings` and the resume picker fill the screen.
  `/log`, `/permissions`, `/doctor`, `/model` and `/history` are centred dialogs, inset two cells on
  each side, with a blank row above and below the hint.
- A **block** docks above the composer, like the slash-command list. Approvals, questions and the
  `select`, `confirm`, `input` and `editor` dialogs use it when the terminal is too small for a centred
  dialog. It is as tall as its body and has no closing rule. OpenTUI renders Harness-managed centred
  dialogs with the same header.
- A **list** (`FilterList`) sits under the header with a rounded search box. The box is grey while idle
  and accent while the list is focused or has a query; its count (`N of M`) appears only while a query
  narrows the list. Rows sit under group headings, which are bold and muted, or yellow for *Needs
  attention*. A heading lines up with the glyph column, not with the `❯` gutter. The selected row has the
  `❯` marker and an accent label, and no filled bar. A row may carry a status glyph and aligned columns
  (Name, Type, Source); a narrow terminal drops the lowest-priority column first. `↑ more above` and
  `↓ more below` mark a window that is cut.
- Glyphs come from one table, [`glyphs.ts`](../src/terminal/tui/glyphs.ts): `✓` done or on, `✗` failed,
  `⚠` needs attention, `○` waiting or off, `●` live, `‖` paused and `!` stopped. Every glyph is one cell
  wide, and a surface asks for a named state with `statusMark`.

The accent `#b3b9f4` draws the rule, the title, the selected label and the active search border. Attention
is `#f5c344`, error `#ed7482`, success `#6cb86e`, and muted text `#999999`. The idle search border is
`#a8a8a8`, and the active tab's pill is `#ffffff` with `#0c0c0d` text. Those page colours have no theme
token; they live in `PAGE_COLORS`, which has a light pair. Composer palettes and question choices
use light-coloured text and a chevron for selection, while active tabs retain their filled background.

`/context` is a full-screen page with Request and Growth tabs: one bar that gives each kind of
context its own colour — foundation blue, variant orange, your application green, conversation
amber, the same four values as the App's `--data-1..4` tokens — with the track for free space and a
`│` where Pi would start compacting, a legend naming every run, then one row per contributor (`❯` on the selected one, `·` for a section that arrives per request) reading
`tokens` and `share`, group headings carrying their own total, the reserve and free space, and an
On demand list. `space` folds a group, `enter` shows the text a row contributed, `g` regroups rows
by owner or by kind, `c` compacts after a confirmation, and `v` opens `/harness`. It reads
`terminal.context` and draws no figure it did not receive.

`DialogPanel` takes a `variant` (`block` by default). `ui.select` accepts a harness-owned `page`
option, which Pi's own dialogs ignore, so the same extension code runs in either terminal.

The broad Harness resource browser (PROP-0013) unifies Overview, Foundation, Variant, Prompt,
Plugins, Skills, MCPs and Tools. `/harness` opens Overview; `/prompt`, `/skills`, `/mcp` and
`/tools` open sections. Prompt holds reusable prompts and rules, and Skills holds every skill the
session can offer, grouped Yours, Third-party and Built-in. A Yours skill is created, imported,
edited in the person's own editor (validated when it closes) and deleted here; the others are
read-only. `/plugins` reviews skill requests alongside plugin proposals.
`/plugins` opens a full-screen manager with Discover, Installed, Marketplaces, Errors and Stats
tabs; trust and proposal review are available under Installed. `/marketplace` and its `/hub` alias open that same
manager on Marketplaces. The Marketplaces tab lists the Xingular Hub, the two built-in Claude Code
marketplaces (Enter to refresh or hide one; "Restore built-in marketplaces…" brings them back), and
the marketplaces you added; "Add marketplace…" takes `owner/repo`, a GitHub URL or a folder. Discover
lists every catalog entry in one flat list, most-installed first (entries without a published count follow), and marks those that cannot install (`⚠ unavailable`) or
install in part (`partial`). A heading gives the selection position and the catalog's origin; under
the search box a counts line totals each marketplace, and `ctrl+s` narrows the list to one marketplace
before wrapping back to all of them. `ctrl+r` refreshes the catalog. Each row takes two lines: a check
or circle for the install state, the bright name, a muted marketplace and either the published install
count or the version, then the muted description. Entries with a published count show it as `1.1M
installs`; the catalog's optional `stats.installs` is authored metadata and the harness never measures
it.
The install confirmation names the exact commit a snapshot comes from. Installed keeps a searchable inventory; Discover uses the full width and opens a scrollable `Details…`
page from Enter. Errors lists every part that failed to load, with catalog, marketplace and proposal
failures beside it. Stats is a read-only inventory of plugins, parts by kind and state, sources, and
marketplace entries and receipts. The existing Accounts, Permissions, Settings, Trajectory and Log
pages retain their own tabs.

`/settings` → Context includes the shared compaction guard: it allows four context-compaction events
per reply by default, and failed attempts count. Zero removes only this threshold; configured
work-slice limits remain. The setting is stored in the Harness state directory, shared with the App,
and separate from Pi's Auto compaction. Changes apply to later replies, while automatic budget
continuations keep the policy and compaction count they started with.

The `/settings` Browser tab selects the isolated browser or Brave profile,
with explicit confirmation before selecting Brave, and shows extension pairing and connection status.
Brave site access is granted separately from its toolbar popup; the in-page badge offers Pause and
Stop. The extension controls normal tabs only (never Incognito) and does not request history or
cookie permissions or export cookies. If it disconnects, browser calls fail without switching
backends. **Private address access** is off by default; enabling it asks for confirmation and allows
agent browsing and annotation capture to reach localhost and private networks.

Within the broad `/harness` browser, resource sections share Installed/Discover and source filters.
Installed includes locally present resources; current-session availability comes only from the runtime
loader and active tool registry. Discover uses the unfiltered Marketplace catalog with All/Community/Official
channel filters and an explicit refresh. No matching Community entries is an empty result, never replaced with
built-in resources. The view preserves search across source switches and restores section selection.

Plugins Discover shows catalog entries from all channels, while Installed shows local plugins and
receipts with actions to open the matching management surface. On each page entry, cached/bundled entries
appear first, then the remote catalog refreshes; the status keeps the origin, last-refresh time and any
stale/error feedback visible. Manual refresh remains available. Catalog installs are pinned to the
selected version, and Marketplace uninstalls remove only receipt-owned resources. Registry/document entries
offer a bounded payload Preview; Pi packages have no JSON payload Preview.

The `/plugins` manager keeps local switching, code trust and settings separate from public discovery.
Installed provides local package installation, update and removal. Marketplace-owned packages remain pinned
to exact catalog versions; removal goes through Marketplace receipt cleanup, and updating requires an explicit
version replacement.

The browser fills the terminal (PROP-0014), with Overview, Foundation, Variant, Prompt, Plugins,
Skills, MCPs and Tools as persistent top tabs. The section dropdown and sidebar are removed.
When the strip cannot fit, it shows the active tab and its position with previous/next navigation.
At 88 content columns, inventory sits beside an inspector containing metadata, actions and readable
content. Enter focuses the inspector. Its action rows group related tasks under Use, Inspect, Manage,
Access and Remove. Compact terminals show details/content within the active tab; resizing preserves
the selected resource and content position, clamped to the available height.

Tab/Shift+Tab focuses tabs, source, filter, toolbar actions, list and (when available) inspector.
Left/Right changes the focused tab or control; Enter on the tab strip returns to the inventory.
Ctrl+F focuses search. Escape returns from content to actions, returns to the list, clears search,
then closes. Mouse clicks select tabs directly, activate resource actions and focus filters;
wheel scrolling targets the list or inspector under the pointer. Other command pages keep their
centered presentation; `/settings`, `/accounts`, `/plugins` and `/marketplace` use full-screen page layouts.
Closing the browser preserves the composer draft and attachments.

Foundation explains fixed runtime ownership; it is read-only. Variant shows c1–c8 with the
prepared version and current head separately. It previews pinned files from the preparation
snapshot and compares their text with the latest saved version. No in-place editing or adoption
is added. Library skills and rules are added through `terminal.components.add`, which commits a
validated future version. Directory-backed variants stay read-only.

Skill browsing is independent of the Skill commands setting. Use inserts `$name` without submitting. Ctrl+K opens a separate command filter; choosing a browser section keeps
the existing draft text and attachment labels. Canceling the filter restores that draft. OpenTUI completes
loaded skills for a `$` at any word start; Enter or Tab inserts the selected skill rather than sending.
Plugin contributions, settings, attachment and code trust share one detail flow. Package install
and removal delegate to existing services; installing never trusts or activates code.

MCPs supports local stdio and remote HTTP forms, masked credentials, explicit scope,
saved disabled defaults, explicit testing and OAuth sign-in. Browsing never starts an MCP process.
Saved test results show timestamps rather than claiming a live connection. Release-owned plugin
connections such as REA appear even when disabled: inspect the row to manage the owning plugin's
attachment and settings. Their displayed scope state is not a live connection or a grant of tool
approvals; reopen the terminal to apply skill changes. A Hub connector document
is inert: a separate setup action validates supported remote-definition fields before opening the
normal connection form. Other document kinds stay inspectable data. Tools show their owner,
parameters, active state and saved approval; each call still passes the gate.

The typed model is `terminal/browser.ts`; the protected adapter is `terminal/browserControl.ts`.
The browser accepts resource IDs for bounded regular-file previews, not arbitrary paths. Local
skill import rejects symbolic links and limits bytes, files and traversal. The Skills and Prompt tabs
also create inert starter items; Prompt imports bounded Markdown files as prompts or rules. See
[source study and wireframes](study/tui-resource-browser.md),
[PROP-0013](architecture/proposals/PROP-0013-resource-browser.md) and
[ADR-0015](decisions/ADR-0015-resource-browser.md).

## Annotate live (ADR-0106)

There is no annotate page. `/annotate: [what to change]` sends one ordinary message to the
current conversation (the selected model and effort, history and permissions are the message's own); the agent opens
the floating toolbar on the page and waits for your batches. If Annotate live is off, typing the command switches it on everywhere and
shows a notice. The toolbar in the browser or app window is the interface: comment, queue, send, **3 options**, Before/After, Apply,
Discard. Nothing is added above the composer, and the terminal has no keys for it. The agent injects the toolbar script into the project's entry file and tells you which dev page to open; it connects on its own to the one page that loads it, and asks (in a chat table) only when several pages are connected or several entry files could serve the page (ADR-0108). A stale choice is listed again. It also asks in the conversation when a conflict stops a Before/After move.

The first run after an upgrade shows a one-time notice that the old saved annotations were deleted. Stopping the run ends the live session; queued and
unreviewed work is kept for the next `/annotate:`. See [11 Terminal](architecture/11-terminal.md#annotate-live-command-adr-0106).

## Pending messages and barriers

The terminal shows pending steering, follow-up and deferred plan/Bash inputs above the working
line, one row per item: `Steer:` or `Follow-up:` in the accent blue for the two native queues, and a
muted `Plan:`, `Bash:` or `Prompt:` for deferred input, followed by the single-line text. A steering
message is intended for the active reply; a follow-up waits until it finishes. With no active reply,
a normal message starts a turn. Pi's steering and follow-up settings determine delivery within
those queues. Click a native `Steer` or `Follow-up` row, or use `/follow-up`, to open the queue
page. It separates the two kinds, edits the selected message, sends the next eligible item,
or removes the selection. Editing keeps attached images with that queued message; identical text is
still distinguished by a stable local queue identity.

A queued plan or `!` Bash command is a barrier: it runs as a standalone turn after the current
response, and subsequent inputs wait behind it rather than entering Pi's native queues and
crossing the barrier. On a successful reply, Pi keeps its configured queue behavior. After an
explicit user stop (`Esc`, `Ctrl-C` or `/stop`), the terminal sends one unconsumed steer before any
follow-up and returns the rest to Pi. It does not dispatch at retry boundaries, after a final
provider error, or after a non-user interruption. `Alt+Up` restores queued text to the draft;
queued images are dropped with a warning. Pi's queue projection can briefly include an item already
taken for delivery; the queue page gives duplicate text stable local identities. Deferred Plan/Bash
work retains its barrier ordering and is not released by the native queue page.

## `/goal` (ADR-0072)

`/goal <objective>` starts a long run on an objective; see page 11 for the rules. Bare `/goal` shows
`Goal`, `Status`, `Objective`, `Rounds`, `Time used`, the last check and the commands that apply.
The status bar adds one group while a goal exists: `Pursuing goal (2m, round 3/30)`, `Goal paused
(/goal resume)`, `Goal stalled (/goal resume)`, `Goal hit usage limits (/goal resume)`, `Goal unmet
(30/30 rounds, 8h 0m)` or `Goal achieved (1h 12m)`. Replacing an unfinished goal asks first. Esc or
Ctrl-C on a running goal pauses it; `/goal resume` continues. The transcript shows the objective as
the person's message: Codex's continuation rules are a hidden note (ADR-0089).

## Plan mode and thinking keys

Use `/plan <brief>` for one read-only planning request. A plan waits outside Pi's native follow-up
queue until the active response settles, then runs by itself. Later messages remain behind it, even
when Pi's follow-up mode is `all`. During that run the session narrows to read-only inspection
(`read`, `grep`, `find`, `ls`), web search/page reading, questions (`ask_user`, `ask_user_question`)
and recall (history and Wiki reads, `memory_facts`). The parent may also run Bash in the
OS-enforced locally read-only sandbox: network and SSH are available, but local writes are limited to
a discarded per-command temporary directory. Remote changes are not technically blocked; the prompt
instructs the agent to use network access for research only (ADR-0110). It may delegate bounded research to a named profile whose effective tool and
plugin allowlists qualify for research; the child inherits plan mode and receives only the
intersection of the parent's frozen capabilities, profile and plan-research set. Children cannot
write, run commands, ask the user, use connectors or spawn more children; they remain bounded by the
configured work-slice policy without gaining `checkpoint_write`, and the Harness records an
evidence-derived checkpoint if the child stops at a boundary. Normal mode omits both question tools
from the active set; the plan request enables registered questions and research delegation
temporarily and restores the normal set when it settles, including on failure or interruption.
Providers may mark individual calls as safe for research; every other call is blocked before
approval. Edits, writes, memory writes and connected-app tools remain unavailable to parent and
child; generic browser controls are also blocked. Sandboxed read-only Bash is the parent's only
plan-mode shell exception; children cannot run commands. The plan instructions arrive as a
request-scoped prompt section, which the next ordinary request withdraws.

Normal and plan share one model and effort. Every selection the person makes (the model picker,
`/effort`, Shift+Up/Down, Ctrl+P) is saved for the account, so a new conversation starts on it;
Shift+Tab changes only the tools and the composer, never the model or effort. A resumed conversation
keeps the model and effort recorded in its own history while the account can use them. When the
conversation's model is not offered by the account or holds no credentials there — a different
account, a signed-out provider, a retired model — the conversation starts on the account's saved
selection, with its effort, skipping a model the account cannot use. That start is the terminal's
own change: it is written into the conversation, never into the person's saved selection, and the
terminal says in one notice which model it replaced and which it used. With no usable saved model,
Pi's own fallback applies and its message is shown. The selection lives in the account's
`choices.json`; the App keeps its own account, model and effort on each App Thread (App ADR-0023).

A bare `/plan` toggles plan mode, and Shift+Tab cycles between normal and plan mode. Normal, plan
and Bash are mutually exclusive composer modes. While plan mode is on, each submitted message is sent
as a plan request through that same queue, and the composer's top and bottom rules take the plan colour.
Commands still run as commands. The model may run Bash during a plan request, only in the read-only sandbox scope (PROP-0043); your own `!` commands are not part of the plan. Entering Bash with a leading `!` exits plan mode; Shift+Tab from Bash
switches to plan mode and keeps the draft text. Turning plan mode off returns to normal mode. The old
on/off/toggle forms are rejected; a bare `/plan` is the switch.

A reply saved before plans became files may hold a `<proposed_plan>` block; the terminal still shows its
text as a card. New plans are files (see **Plans are files**).

A recognized leading slash command uses the selected theme's link color while typing and in its
user-message bubble. Only the command token is accented; arguments and unknown slash tokens keep the
normal text color. Recognition follows the active command registry, including built-in commands and
aliases, loaded extension and prompt commands, and enabled skill invocations written as
`/skill:name`.

SDK session runs receive plan instructions as a dynamic context update, leaving the stable system
prompt unchanged; their session gate refuses calls outside the read-only set. The standalone
terminal applies the same instructions and tool restrictions to each plan request. Shift+Up and
Shift+Down step the thinking level within the levels the model supports, and do not wrap. Use `/thinking` to toggle transcript thinking visibility, or `/thinking show` and `/thinking hide` to set it explicitly. This changes only whether thinking blocks appear in the transcript; it does not change model reasoning or effort, and it shares the Hide thinking setting with Ctrl+T and `/settings`.

## Bash command mode

Typing or pasting `!` at the start of the composer enters Bash mode: the first-row prompt marker
changes from `❯` to `!`, and the `!` and the composer rules use the `bashMode` theme color while the
command body keeps the normal text color. Continuation rows keep their blank gutter. Entering Bash
exits plan mode; Shift+Tab from Bash switches to plan mode and preserves the draft. Plan mode colors
the marker and rules blue; in the normal prompt, the marker matches the divider color. Backspace on
an empty Bash body returns to the normal prompt. Submitting while a reply is active queues
the command as a standalone turn; it does not steer the current model request.

The terminal checks Bash policy before using Pi's native `executeBash`. Ordinary `!command` runs
workspace-scoped; `!outside <command>` explicitly requests human-only approval before the command
runs once with broader filesystem access. The complete command is shown as escaped, scrollable
approval details; if the terminal is too small to show both details and choices, the request is
denied. Shell output never triggers approval or replay. Output streams into the transcript while the
command runs, so browser-login URLs are visible before the
command finishes; the running item shows that Escape stops the command. The native result is
recorded in run activity and session history before the model is prompted to read and explain it.
This does not attach interactive stdin to the shell. SDK callers may opt into this behavior with
`SessionRunInput.initialBashCommand`; it is restricted to a new interactive user turn and the
session runner applies the same Bash gate and explicit outside-scope request.

## Reference and reproduced presentation

The reference is **Oh My Pi 18.11.3**, identified from npm and GitHub on 2026-10-17; its release
publication timestamp was 2026-10-16T21:45:36Z. Inspection used the shipped npm package sources,
not an arbitrary checkout of upstream main. The source repository is
[can1357/oh-my-pi](https://github.com/can1357/oh-my-pi).

| Inspected artifact | SHA-256 |
|---|---|
| `@oh-my-pi/pi-coding-agent@18.11.3` npm tarball | `b4a4eaf8057a7591f4ca83be293780489fd72b174e6a629d4704320165177f09` |
| `@oh-my-pi/pi-tui@18.11.3` npm tarball | `d28351b1309474eaf02f9be0fdd59c099ba9b8baeec811ef61349facf7a3565c` |
| Native `omp` artifact used for observation | `d518310d647d467a2c5c3f2d38e34489a761996d766395c03b37c61a2203d02b` |

In the extracted `pi-tui` package, `src/theme/defaults/titanium.json` establishes the titanium
palette and its indexed-color fallbacks. Harness adapts these into
[`theme.ts`](../src/terminal/tui/theme.ts) and
[`opentui/theme.ts`](../src/terminal/opentui/theme.ts). The OpenTUI status bar shows the project name and
branch together as `<repo>:<branch>`, followed by account, model and current-session
input/output totals. Input totals add cache reads and exclude cache writes; its `R<percentage>%`
hit rate is cache reads divided by input over the last 10 responses, not the session total. A rate under 70 percent carries the `⚠` glyph and
colour described in the composer status bar, and under 40 percent it is red. Token counts below 1,000 show as whole numbers;
larger counts use floor-rounded K/M/B suffixes without decimals. The band carries no context-use
reading; `/context` reports the share of the window.

The OpenTUI composer follows the observed composer of Claude Code 2.1.302, reproduced from its
visible values; no code is copied. The command palette follows the same borderless convention.
Startup selects the Harness titanium presentation without rewriting the user's saved theme
settings. The shipped OMP light palette is also available as `light`. The Pi components switch with it;
the OpenTUI chrome stays on the dark palette, a known drift recorded in the architecture index. Missing
Pi-specific color tokens use documented Harness fallbacks in `theme.ts`.

The frontend exposes capabilities already present in Harness/Pi. It does not import OMP's
agent runtime, tools, providers, MCP implementation, task system or other product features.
OpenTUI owns screen composition and transcript rendering. Dialogs and extensions continue to use
Pi's component API through `dialogHost.ts`. Image blocks returned by tools appear as separate
scrollable image-result entries, rendered inline when `/settings` Show images is on; Markdown
images continue to show alt text only. This is an implementation of the requested terminal
presentation; complete visual or behavioral parity with every OMP surface has not been established.

Full upstream copyright and MIT permission notices are in [NOTICE.md](../NOTICE.md).

## Runtime compatibility adapter

Most integration uses public Pi exports. [`piAdapter.ts`](../src/terminal/tui/piAdapter.ts)
contains the remaining presentation dependencies and requires exactly Pi **1.4.0** before
loading them. The shared [`runtime.ts`](../src/pi/runtime.ts) loader imports Pi first, then invokes
the same HTTP dispatcher hook as Pi's CLI before any Harness Pi runtime is used. This reapplies
the process `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` settings after Pi's bundled Undici has
loaded. Account and model checks, sessions, maintenance, plugin discovery and installation,
pricing, and the standalone terminal all use this loader. It is process-wide and coalesces
concurrent initialization.

| Internal dependency | Reason |
|---|---|
| `dist/bundle/chunks/chunk-MM3LKT73.js:configureHttpDispatcher` | Restore Pi's environment-aware HTTP proxy dispatcher after the SDK import |
| `dist/extensions/index.js` builtin inventory | Preserve selected `llama.cpp`, `codemode`, `tool-search` and MCP builtins with the CLI's replacement semantics |
| `dist/modes/interactive/theme/theme.js:setThemeInstance` | Keep public native rich components on the same active theme as the Harness screen |
| `dist/core/tools/renderers/index.js:withBuiltInRenderers` | Preserve existing read/edit/bash/write formatting without replacing tool execution |
| `dist/utils/clipboard.js` and `clipboard-image.js` read helpers | Preserve explicit user clipboard paste behavior; these are not called during inspection or startup |

The adapter is initialized once; its global theme setter and renderer lookup are synchronous
thereafter. A Pi dependency upgrade must update this adapter deliberately and rerun the
terminal compatibility tests. The dispatcher compatibility check also pins the private Pi bundle
chunk and fails with a clear error if that hook moves or disappears. A local proxy fixture test
checks that a Pi HTTP request reaches the configured proxy without contacting an external host.
These module imports do not instantiate `InteractiveMode`.

## Attachments: images and large pastes

Images are sent to the model as image content in the same user message, not as file paths
(`TerminalRuntime.submit(text, followUp, images)` and `submitPlan(text, images)` pass Pi's
`PromptOptions.images`). [`attachments.ts`](../src/terminal/opentui/attachments.ts) holds the
draft's attachments; [`composerMarks.ts`](../src/terminal/opentui/composerMarks.ts) keeps one
virtual OpenTUI extmark on each label, so the label is drawn in the `attachment` colour and the
cursor, Backspace and Delete treat it as one unit.

- **Cmd+V, drag and drop.** The composer intercepts the terminal's bracketed paste. An empty paste
  (what terminals send when the clipboard holds only an image) reads the clipboard; a paste made
  only of existing image paths — escaped, quoted, `file://` or one unescaped path — attaches those
  files. `Ctrl+V` (and `Alt+V`) on macOS, `Ctrl+V` elsewhere, read the clipboard directly, and a
  `super+v` key from a terminal that forwards Cmd+V does the same.
- **Labels.** An image shows as `[Image #n]`. A paste of more than three lines or 800 characters
  shows as `[Pasted text #n +L lines]` (or `… N chars]`). Numbering restarts after each send.
- **Deleting.** Backspace or Delete next to a label removes it whole. A word or line delete that
  cuts into a label removes the rest of it, and the attachment goes with it.
- **Sending.** Pasted text is put back in place of its label; image labels stay in the text so the
  model can refer to "Image #1", and the images follow in label order. Sent user messages colour
  `[Image #n]` the same way. Images are resized with Pi's `resizeImage`; one that cannot be
  shrunk and is over 5 MB is refused.
- **Refusals.** A model whose `input` lacks `image` refuses the attach with a notice naming the
  model. Bash mode and plugin editors take no images. A slash command or Bash command sent with
  images runs without them, with a warning. Alt+Up (dequeue) restores queued text and drops
  queued images; deferred images produce a warning.

Finder-copied file paths are read before clipboard image pixels. On macOS, `.heic` and `.heif`
files are converted with `/usr/bin/sips` to private temporary PNGs, preserving the copied path
order and leaving the originals untouched; temporary files are removed when the terminal shuts
down. Clipboard image pixels go through Pi's native adapter, which reads PNG/TIFF on macOS and
normalizes TIFF to PNG. `python3 scripts/verify-terminal.py --attachments-only` checks a dropped
image path, label colour, collapsed pastes, whole-label Backspace and Alt+Backspace, and that the
loopback provider receives an image part and the expanded text. Whether a given emulator sends an
empty bracketed paste for an image-only clipboard has to be checked by hand in that emulator.

## Accounts, history and resource trust

The child requires the prepared absolute `PI_CODING_AGENT_DIR`; there is no fallback to a
personal Pi profile. Provider authentication and model catalogs use that account's files.
The selected account stays pinned. The existing `/accounts` command requests a parent-managed
restart to use a different account while resuming the conversation.

An initial `--session` option or `/session` target (also accepted as `/resume`) must resolve inside the prepared history directory,
including symlink targets, and its stored absolute working folder must match the terminal's
canonical working folder. `/import` may copy an explicitly selected external native JSONL file
only when its recorded working folder matches. A caller cannot override a foreign recorded
folder to borrow the current project's permissions. Lifecycle navigation and reload refuse an
active response; cancel it first. Opening a conversation from another working folder requires
opening that folder's terminal and preparing a fresh context/resource scope.

Navigation revalidates resource trust before tearing down the current runtime. The resource
loader suppresses its own discovery and uses only the prepared extensions,
skills, prompts and themes. Before **every** loader reload, including startup and native
session replacements, the child calls protected `terminal.resources`. The parent reruns
`Plugins.loading` for the original scope and compares selected paths and content/trust
identities with the preparation snapshot. Changed, detached or revoked code requires review
and a fresh terminal. Explicit `/reload` validates before invalidating the current session.
The Harness approval extension remains last, so it gates the final tool arguments.

## Private control and user decisions

The environment contains a session socket address and bearer token. The frontend claims a
second key once with `control.claim`, before plugin code loads. [`control.ts`](../src/terminal/control.ts)
retains it in a process-local promise shared with the bridge; it is never written to disk or
placed in the environment. It survives `/new`, resume, fork and reload.

The private key is required for `terminal.policy`, `terminal.approval`, `terminal.pending`, `terminal.pending.wait`,
`terminal.approve`, `terminal.answer`, `terminal.draft`, `terminal.interrupt` and
`terminal.resources`, as well as existing account and plugin mutations. A model-spawned shell with
only the environment token cannot submit policy or approval decisions, change permissions, or
answer its own pending questions. The application renders decisions obtained from the existing
controller and returns the person's answer through these calls.
The frontend waits on revisioned decision snapshots instead of polling continuously; a bounded wait
and reconnect resynchronize the inbox after a lost connection.

Approval prompts offer **Allow once**, **Always allow this tool everywhere** when the host policy
marks the decision rememberable, and **Deny**. A tool grant covers every call with that tool name
in Pi terminal sessions using this device's local Harness state directory; for example, Bash grants
cover every Bash command. `/permissions` lists those grants and lets the person revoke them. Its
Full Permission switch approves future eligible prompts across those terminal sessions, asks for
confirmation when enabled, and is off by default. Neither choice approves an already-pending
request. Hard denials and disabled tools remain enforced; human-only requests stay manual unless
the host explicitly permits Full Permission for them. Chat approvals keep their separate profile.

The editor sends exact draft state to `terminal.draft`; host delivery waits for that state
instead of overwriting a draft. Interruption resolves pending socket-backed questions and
approvals in the run registry before awaiting Pi abort. Disposal uses that order too, avoiding
a tool waiting forever on a question after the screen has closed. Native `session_shutdown`
clears controller readiness and stops that session's poller; the replacement's `session_start`
restores readiness while retaining the same process control claim.

The bridge registers the shared `ask_user` batch tool alongside the single-question
`ask_user_question` contract; only plan requests activate them. Each question has a concise 1–2 word
label, at least one choice, and at least one recommended choice; recommendations remain visual and
never preselect. Choice-based questions also retain a free-text “Something else” answer. A pending
question occupies the composer position in a flat block, not a modal, with the chat transcript
above it. The dock fits its content and grows to at most two-thirds of the terminal height. Each
question keeps its measured body height across choice, note and sketch-preview changes; switching
tabs restores that question's height, so the dock can grow or shrink between questions. Terminal
resizes clear the measurements and recalculate each height as its question is shown. When content
overflows, its body scrolls while tabs and answer/action controls stay outside that region.
The final choice sits one blank row above “Something else”. The block has only a muted top divider
and separates its hint from the content by one blank line; below 60 terminal columns, it uses a
compact hint. While the dock is active, PageUp/PageDown scroll its body and Ctrl+Home/End jump to
its beginning/end instead of the transcript. Focused choices and note fields are brought into view.
A tab strip shows each question label above the active question title, with one blank row below the tabs
and below the title;
clicking a tab or using Left/Right changes questions without discarding staged answers. The header has
no pager controls, and the block cannot be collapsed. Choices and descriptions appear above the numbered free-text answer and Continue or Skip
action. Selected choices fill the whole row with subtle dark green; Continue and Submit uses a
green-filled button, while Skip remains neutral. While the block is active, the chat composer and
its lower status bar are hidden. Tab and Shift+Tab move through the available controls; `n` opens a
note for the focused selected choice. Its editor appears below that choice, aligned with the description
column, and begins with an accent-colored `Note:` label. Tab only visits note fields that are already
open. Notes are submitted by choice label and cleared when that choice is deselected. Notes and
free-text answers wrap across lines. Tab takes precedence over normal thinking and plan-mode shortcuts. Up
and Down navigate choices. Enter selects a choice, activates the focused action, or submits the
answer or note field. Escape cancels the pending question and interrupts the run. A refused answer
keeps the dock, its choices, notes and typed text, shows the reason inside the dock, and can be
submitted again after the change; writing a different answer clears the message.

Questions may set `uiSketch: true` to enable a choice sketch preview. Every choice must then include
an ASCII sketch of 1–24 LF-separated lines, no more than 80 printable ASCII characters per line
(1,943 bytes maximum), and at least one visible character. Tabs, CR, controls, escape sequences and
non-ASCII text are rejected. Without the flag, choice sketches are rejected. Tool guidance asks for
contextual UI wireframes with actual panel/table structure and neighboring elements, consistent
across alternatives, rather than isolated decorative diagrams; quality is not a schema guarantee.

The dock uses one shared measured layout for all choices: marker gutter, one-third label cell,
two-cell gap, and remaining description cell. Boundaries align across rows at every width, including
compact terminals; both cells wrap independently, missing descriptions keep their cell, and columns
never stack. Recommendation text becomes `(Rec.)` when the label column is fewer than 14 cells.
Multi-select choices use `✓` when selected and `○` when unselected, matching checklist glyphs;
single-choice options remain numbered.

One shared border-only monospace preview below the choices follows the keyboard-focused choice. It has no visible caption or extra left rule. Under the approved
[PROP-0026](architecture/proposals/PROP-0026-connected-sketch-display.md) /
[ADR-0027](decisions/ADR-0027-connected-sketch-display.md), amended by
[ADR-0080](decisions/ADR-0080-fixed-width-question-sketch-canvas.md), and
[PROP-0028](architecture/proposals/PROP-0028-normalize-question-wireframes.md) /
[ADR-0029](decisions/ADR-0029-normalized-question-wireframe-borders.md) amendments,
the terminal display uses a bounded structural projection in
`src/terminal/opentui/sketchPanel.ts`: recognized ASCII table-border rows—including title-bearing
top rules—and enclosed vertical table edges become connected box-drawing glyphs. Internal framed
tables keep their original widths and positions. Within a high-confidence frame, a missing side
edge may be filled or a displaced edge moved only through whitespace to matched corner columns;
interior text and ambiguous rows remain literal. The display uses a fixed 80-column content canvas:
short rows are padded and bare standalone hyphen dividers expand to 80 columns, attaching to the
outer single-line frame with `├` and `┤`. The outer frame stays within the available dock width;
Shift+arrows pan the canvas when it overflows. Prose, content operators, ordinary pipes and
unrecognized rows remain literal; there is no global `+|-` substitution. The original validated
ASCII source, including whitespace, is persisted untouched; padding, normalization and projected
glyphs are display-only.

A bounded two-axis viewport exposes all overflow without wrapping, reflow, truncation or
Markdown/ANSI interpretation. Shift+arrows pan the sketch; ordinary arrows retain question/choice
navigation. Hosts may keep literal previews of that same source. The preview does not change the
selected answer, and sketch metadata is not included in the answer event. The 80×24 source bounds
and dock layout remain as specified by
[PROP-0025](architecture/proposals/PROP-0025-contextual-question-wireframes.md) and
[ADR-0026](decisions/ADR-0026-contextual-question-wireframes.md). Isolated production PTY evidence
for [PROP-0026](architecture/proposals/PROP-0026-connected-sketch-display.md) and
[PROP-0028](architecture/proposals/PROP-0028-normalize-question-wireframes.md) is retained under
`docs/evidence/terminal-wireframe-normalization/`; it does not claim every-emulator rendering or
live-model sketch quality.

Recommended choices appear first with a warning-colored marker, without changing their labels or
preselecting them; every question requires at least one recommendation. A single-choice question
allows at most one recommendation, while multi-select questions may recommend several. The frontend stages each answer locally and submits the complete
batch together through protected `terminal.answers`; a single question uses `terminal.answer`. The
registry validates answers before resolving the request. If a request disappears, its block and
staged answers are discarded.

Plugin UI methods carry a generation guard, including methods a plugin retained before an
`await`. Session replacement, reload and disposal revoke the old generation. Outgoing native
event subscriptions and custom transcript components detach before native invalidation.
Cleanup failures cannot prevent terminal restoration. Fatal asynchronous errors restore the
terminal and exit with failure; startup failures and suspend/resume use the same lifecycle.

The command registry supplies help and slash completion for Harness commands, loaded extensions
and prompts. `/session` selects a saved session and shows where each stands, with pause and end keys (`/resume` remains an alias), and `/history` navigates
branches in the current session (`/tree` remains an alias). `/btw <question>` asks a side question;
`/side` is its alias. Help and the slash-command palette show each pair once, as `/session (resume)`,
`/history (tree)` and `/btw (side)`; aliases still match palette searches.
With no path argument, `/session` opens a full-screen searchable page. Each unnumbered row shows a
normal-color title and a muted second line with relative activity time, `<project>:<branch>` and JSONL
file size separated by ` · `. One blank line separates each session. Enter resumes the selected
session; account and folder scope checks
remain enforced. Supplying an explicit path continues directly without opening the picker.
`Ctrl+B` pins or unpins the selected session (`specs/session-pins`): pinned rows read `pinned` at the
row's right edge, sit in a `Pinned` group above the rest, newest pin first, and stay pinned after the
terminal exits until they are unpinned. Pinning only changes that bookmark: it never resumes, pauses
or ends a session, and the pinned list is per history folder. An unreadable pin store leaves the list
and its resume, pause and end keys working and says pins cannot be read.
The `$` palette completes enabled skill invocations using the same two-column palette as slash
commands, at any word start in the draft; `/skills` always browses skills. Choosing a skill inserts
`$name` at the caret without submitting. Every recognized `$name` that names a loaded skill uses the
blue accent in the composer, while its arguments, unavailable names and ordinary currency text keep
the normal color. Sending a message that contains `$name` makes that skill required for the request:
the terminal appends its text and the requirement as a hidden request-scoped message, and the
person's wording is sent unchanged. `/help` renders the command list as one
transcript entry, grouped under Core, Run, Model, Session, Inspect, Harness, Plugins and Prompts;
command names and descriptions wrap in aligned columns, with no blank rows between choices. `/plugins`
opens the focused local manager; its Packages tab installs, updates and removes packages with protected
Harness operations. Settings use `plugins.configure`; on/off settings and bounded whole-number settings
keep their existing ranges. Saved settings are read when the plugin next uses them and do not require a
restart. The standalone
terminal no longer has separate `/login`, `/trust`, `/bug`, `/changelog`, `/share`, `/scoped-mode` or
`/import` commands. `/btw <question>` (or `/side <question>`) starts a separate Harness run with the
main run's effective instructions, visible conversation and redacted public tool inputs/results.
Hidden reasoning and image bytes are excluded; the side run has no tools. Its block puts the
question after `/btw`, shows the normal animated spinner while answering, renders the answer as
Markdown, and separates the answer and hint by one blank row; it has no status labels. Headings,
emphasis, lists, quotes, links, tables and fenced code keep the theme's markdown colours, and a
streaming answer re-renders as it grows. PageUp/PageDown, or the mouse wheel over the block, browse
an answer taller than the block; Ctrl+X copies the full answer. Alt+M or Ctrl+] (`app.sideQuestion.expand`,
rebindable in `keybindings.json`) switches the block to a full-page height: the answer window grows
to the terminal height less the composer, footer and working line, keeps that height while the
answer streams, and follows a resize; the footer names the key and says `full page` or `collapse`.
A new question or a dismissal starts compact again. Escape or either command with no
question dismisses the dock and interrupts
only that side run; the main reply continues. `/stop` interrupts the current main reply. The `/accounts` page handles sign-in
and sign-out. `/skills` browses every skill by owner, edits and deletes the person's own, and
`/prompt` browses prompts and rules; a confirmed skill or rule addition creates a variant version for
future sessions while the current terminal keeps its pinned version. A new Yours skill is on demand
from the next reply; `/reload` or a restart picks it up in a running session. `/reload` applies trusted resource and keybinding changes.

`/variant:` opens Variant management when its plugin is enabled. Components lists all eight
components for inspection only; Versions offers switch, restore, compare, tag and selective component
restore; Refinements and Variant library use the existing review, adoption and archive-recovery flows.
A switch waits for the current reply, then restarts the frontend on the chosen version and resumes the
same conversation at the next turn boundary; the prompt cache starts over, and a version tuned for
another model says so. `/variant:refine [--k N] [--mode parallel|sequential] [--model id]
[--executor-model id] [guidance]` replays the latest request from its turn snapshot after a
confirmation, then runs in the background with a `refine` status item. `/variant:refine status`,
`/variant:refine stop` and `/variant:refine review` show progress, stop a job or review candidates.
Review shows the selector's pick, candidate changes and output; adoption can add an optional tag and
switches this conversation to the adopted version (PROP-0052). Turning off Variant management hides
its page and both command routes and blocks refinement and experience-library mutations.

`/trajectory` opens the newest recorded run for the current native conversation; `/trajectory <run-id>`
opens a selected run from that conversation. The full-screen page keeps searchable Runs and Events
tabs. In Events, the list sits beside the selected event's JSON on wide terminals and stacks above it
on compact terminals. Type to search run IDs, goals, event types, timestamps, summaries and payload
text; `[` and `]` change runs, up/down selects events, PageUp/PageDown scrolls event details, and
`Shift+C` copies the selected event JSON. Active runs refresh while the page is open. The protected
terminal socket scopes both the run list and event reads to the current terminal and native session file.

`/log` opens a centered page dialog with separate Harness diagnostics and current-conversation
run-event views. The diagnostic file is read at its captured size in bounded socket chunks. Tab/Shift+Tab
switches views; arrows, PageUp/PageDown, Home and End scroll; Escape closes. Fetch
diagnostics retain available error stacks and safe request metadata, while the viewer redacts secrets
and URL queries and omits response bodies, prompts and message contents. Embedded hosts without a
`harness.log` still show the conversation's recorded run events.

## Slash command ownership

Harness core commands are unprefixed and live in the core terminal command registry, independently
of feature-plugin command metadata: `/doctor`, `/worktree`, `/trajectory`, `/subagents`, and `/agents`.
`/history` (also `/tree`) continues to navigate session branches. `/mcp` opens the MCP server manager;
there is no `/connections` command or alias. Feature descriptors and their services remain registered;
only these terminal routes move out of the plugin command registry. Other plugin-owned commands continue to use
`/<owner-prefix>:<command>`. The annotations plugin uses only `/annotate:`, a root-only command with no named route that sends an ordinary message. Pi package extensions use their normalized package name
as owner prefix unless `harness.commandPrefix` overrides it; loose extensions use their normalized
extension name. A plugin prefix collision or a duplicate command within one owner is rejected with
owner paths in the diagnostic. The former owner-qualified and `/plugin:<command>` routes of promoted
Harness commands remain hidden compatibility aliases for one release, omitted from help and
completion. Prompt templates and `/skill:<name>` keep their existing forms.

## Input performance profile

`npm run profile:terminal-latency` (`scripts/profile-terminal-latency.py`) types into the real
terminal in a PTY and times each key until it is visible on a virtual screen, while idle, after a
long tool history, while a reply streams, and with an approval or question waiting. It can run pure
Pi and opencode the same way for comparison; method and results are in
[EXP-0002](experiments/EXP-0002-opentui-typing-latency/results.md).
`npm run profile:terminal-input` still measures the local draft-control socket on its own.

How the frontend keeps typing fast:

- **Rendering on demand.** The renderer is not started in continuous mode, so a key is drawn as soon
  as it arrives instead of waiting for the next fixed tick; `maxFps` is 120.
- **Fine-grained view.** `root.tsx` keeps the application view in a Solid store and reconciles each
  update by item id, so a streamed delta updates one markdown block in place (`streaming` is passed
  to `<markdown>`) and a keystroke does not redraw the transcript.
- **Coalesced background updates.** `change()` publishes runtime events at most once per frame,
  33 ms while a run is active. A person's input (keys, the composer, the question dock) publishes at
  once and synchronously, in order with the composer's own events.
- **Draft read at key time.** The composer reports its text in a microtask, after all keys of one
  input chunk; the root reads the composer before each key so Enter never sends a stale draft.
- **Cached derived data.** Finished messages keep their transcript items until their position or tool
  results change; session statistics refresh at most every 250 ms during a run.
- **Kept connections.** Session-socket requests ask to `keep` their connection, so per-key draft
  updates reuse a connection instead of opening one each.
- **Held polls.** The native process asks the controller for its next command with a `poll` that
  carries `waitMs` (20 s); the controller holds the request until a command arrives or the wait ends
  (capped at 25 s), and a newer poll takes over from one still parked. The loop leaves at least
  100 ms between polls, so a harness that answers at once is polled at the old 10 Hz, never in a
  spin. A `poll` without `waitMs` answers at once.
- **No process for the branch.** The status bar's Git branch is looked up through `git` only when
  `.git/HEAD` changes (a stat every 3 s); a folder that is not a repository is looked at every 30 s.
- **No swallowed keys.** While a question is active, an unused printable character moves focus to
  “Something else” and is typed there when free text is allowed; it never creates a hidden chat draft.

## Verification and remaining limits

Release-candidate verification, 2026-10-19: clean `npm ci` and `npm run ci` passed—541 tests
(two skipped), typecheck, build and standalone proof. In the sibling App, typecheck, layer check and
sidecar build passed; its renderer tests passed (561), but one sidecar screenshot assertion and two
Rust tests failed in the broader in-progress App worktree. Those failures do not touch the Harness
release files; the App changes were not included in this package.

OpenTUI verification, 2026-10-20: the OpenTUI unit tests cover the transcript model, palette,
Bash mode, dialog geometry, composer, theme and component host. Targeted PTY probes against the
production bundle cover centered page dialogs at 40×20, 80×24 and 120×40, palette ranking, and
Bash mode through its approval gate; see
[docs/evidence/terminal-2026-10-20-console-tui](evidence/terminal-2026-10-20-console-tui/README.md).
The full `scripts/verify-terminal.py` run under OpenTUI stops at `/settings` because the verifier
sends the command and Return in one burst; the targeted probes send them separately. Run
`python3 scripts/verify-terminal.py --sizes 80x24 --click-focus-only` to check composer focus from
the empty welcome area, transcript text and blank transcript space in an isolated PTY.

Earlier fullscreen-layout verification, 2026-10-18, covered the removed Pi frontend's dock,
notice clipping, regular flow and exit copy. It is retained as history in
[docs/evidence/terminal-2026-10-18-fullscreen](evidence/terminal-2026-10-18-fullscreen/verification.json).

Earlier verification, before the fullscreen layout: Harness typecheck, **419 passing tests / two platform skips**, build and standalone proof
passed on 2026-10-17. A final cleanup-order adjustment was rechecked with all **91 frontend
tests**, typecheck, build and standalone proof. Coverage includes the real isolated persistent SDK/socket boundary,
exact history scope and symlink rejection, resource-trust refusal before new/reload, event and
UI rebinding, retained stale plugin callbacks, immutable snapshots, commands, keybinding reload,
modal/focus behavior, grouped answers, Unicode widths and cleanup failures. Tests make no
external provider request.

The controlled production PTY verifier exercises the real CLI, persistent SDK, native tools,
final gate/socket and run writer using a loopback OpenAI-compatible SSE fixture. See the
[retained result](evidence/terminal-2026-10-17-followup/verification.json) and its compressed
ANSI captures. The earlier [three-size result](evidence/terminal-2026-10-17/verification.json)
is retained separately. Fixture responses verify transport and actual runtime/tool behavior;
they do not establish commercial-provider or OAuth availability.

The final three-size acceptance run covers 40×20, 80×24 and 120×40, live resizing, streaming,
thinking, actual read/bash execution, approval allow/deny/Escape, grouped and single questions,
question cancellation, account switching/restart, new/resume, trusted plugin custom overlays,
widgets/status, light-theme switching, tool expansion and scrolling. It also checks
suspend/resume, fatal asynchronous plugin failure and plugin startup failure. Normal exits
restore terminal attributes, bracketed paste and cursor visibility; failure cases restore them
and exit 1. Each report binds the exact CLI and verifier SHA-256 digests.

After the user reported that the global command still displayed Pi, inspection found an older
installed 0.1.6 bundle despite the checkout sharing that version. The checkout build was packed
and installed locally, without publication or account-data changes. The installed CLI now matches
the tested build byte for byte and passed all 14 isolated PTY groups at 80×24. See the
[global installation evidence](evidence/terminal-2026-10-17-followup/global-install/README.md).
Already-running sessions need to exit and relaunch to load the replacement.

A direct REA comparison of the pinned OMP executable and Harness at 80×24 captures startup and
settings without output truncation; both exit 0. The [readable comparison](evidence/terminal-2026-10-17-followup/reference-comparison.md)
retains exact frame/evidence IDs. It established matching centered welcome/composer geometry,
rounded settings framing (since replaced by [pages](#blocks-and-pages)) and the need for flat settings rows at 80 columns; the latter was
corrected using the shipped SettingsList's minimum editable-pane width. Product lockups, tips,
capability tabs, setting names, paths and unavailable-model guidance differ deliberately.
This is bounded visual review, not proof of equivalence for every OMP surface.

The App sidecar build passed, and its actual bundled `dist/cli.js` passed the same **14 PTY
interaction groups at 80×24**, including account restart, suspension and both failure cleanup
cases. Its [separate report](evidence/terminal-2026-10-17-followup/app-bundle/verification.json)
binds that bundle digest. App typecheck, layer/UI checks, all **29 sidecar tests**, and **215 Rust tests** passed (one Rust
test ignored). The full renderer run remains blocked by the existing untracked
`PendingRequestDock.test.ts:68` expectation for `Planner needs your answer`; those App UI files
were preserved. The combined App test script stops there, so sidecar tests were run separately.

The user-authorized personal Codex live attempt used a disposable Harness profile and only
an unexpired copied access token. Codex returned **“The usage limit has been reached”** before
a successful response or tool execution. Harness persisted the failed run and restored the
terminal; the source sign-in file was unchanged and the disposable credentials were deleted.
The [live report and capture](evidence/terminal-2026-10-17-followup/live-codex/README.md) retain
this quota failure explicitly. Successful live streaming/tool acceptance remains open until
account capacity is available. GitHub gist publication, actual OS clipboard pixel transfer,
Windows behavior and every terminal emulator remain unverified. HEIC/HEIF file staging has focused
conversion tests; that does not establish Finder or Warp OS interaction. Rich image/diff rendering
and clipboard adapters have focused compatibility tests; that does not establish OS interaction. These changes shipped in
`@xingular/harness` 2.0.0 (commit `44471bc`), while the complete plan's acceptance remains
open pending the required integration and provider evidence.

To reproduce the controlled scenario after building:

```sh
npm run build
python3 scripts/verify-terminal.py --save-evidence docs/evidence/terminal-2026-10-17-followup
```

Complete REA records are retained as compressed JSON in the follow-up evidence directory; the
[evidence manifest](evidence/terminal-2026-10-17-followup/rea-artifacts.json) records their IDs,
digests, coverage and sizes. The earlier REA IDs below are inherited ledger references; only
new portable records in that manifest are independently available from this checkout.

### REA evidence ledger

- `ev_f372e317bc5780ef895531421d5ec29e62fcea219ed9e8f792bc132805ac4f07`:
  shipped JavaScript static analysis; 13 selected files, 935 unselected. Semantic limits were
  3,000 per file and 25,000 globally. This is bounded static evidence, not whole-program or runtime coverage.
- `ev_3f4ebe0f81050df8144f3fb02fb712753350635dffbe1f37c1606fc45cca610f`:
  focused shipped welcome implementation evidence.
- `ev_5d7ec70517e2e0da4258e5236ab93b9f4c269086dd7664c8b760e0375fba512b`:
  native OMP observation; animation caused output truncation, so it is incomplete runtime evidence.
- `ev_12f82d325a8a2cf48c1f1783b4737696caf3ec98c7d8063910c9ddece4ad4028`:
  owned frontend 80×24 menu/startup capture described above; no output truncation.

Evidence IDs refer to the investigation's retained REA ledger. The package digests and source
paths above allow artifact identity to be re-established; a fresh session does not implicitly
inherit that retained ledger.

- `ev_4438bf7b94a78ee2d13d0fe3b7a22238671d48b29a68f8beafbf942b9cee930c`:
  supplemental static inspection of nine selected shipped files: default band composer,
  composer integration, light palette, selector, approval/question dialogs, errors and generic
  tool rendering. 939 inventoried files remain outside scope; semantic limits were 2,500 per
  file and 20,000 globally. Source parsing did not execute the package.
- The portable OMP/Harness runtime evidence IDs and selected frame numbers are recorded in
  the readable comparison and manifest linked above. An earlier OMP capture sent input before
  startup completed; it is retained as incomplete evidence and excluded from the comparison.

## Agent-managed session names

Agents can use `session_name({ name: string })` to name work before their first other tool call
when a request needs tools or changes state, and revise the name only when the objective changes.
Names submitted by agents are short imperative
sentences with at most six words. The agent may revise a manual name; `/name` remains
available and manual names have no new word limit. Pi stores the name in native history,
so resuming the same conversation restores it without another model request.

A substantive first turn also gets a provisional name through the terminal policy when the
session is unnamed; a refused or failed name leaves it unnamed. Each turn appends a hidden
`xingular-session-state` message with the current name and this run's empty todo, with the
previous run's list as context; the message is request-only and does not enter the stable pack.

The working line shows `Working (2m, 50 tok/s) – Add web browser integrations`; the name
also stays on the completion line. Unnamed sessions have no separator, and narrow terminals
truncate trailing text. Renaming refreshes the line through Pi's existing metadata event.

## `/doctor`

Checks accounts/models, tools, MCP, plugins/skills, variant/prompt validity, runtime assets, storage
and startup recovery. The summary keeps mode, progress, account/model and status counts visible above
the findings. Each finding is one row: a status glyph in the active theme's tone (`✓` pass, `⚠` warning or blocked,
`✗` fail, `○` disabled or unverified), then the check, its category and how it was verified, in aligned
columns. Evidence and any next step sit beneath it; narrow layouts stack the same fields. The counts line
above names each status in words.

`r` refreshes, `t` retries one local finding, `l` selects live checks, `c` cancels, Up/Down scroll by
line, PgUp/PgDn or the mouse wheel by page, and Home/End jump to the first/last finding. Escape
closes/cancels. Live
checks show their costs and isolated resources before confirmation. Providers without diagnostic
callbacks are reported unverified. See [Doctor](doctor.md).

## Resource browser verification (2026-10-22)

The [retained evidence](evidence/terminal-resource-browser/README.md) records three-size PTY
acceptance, pointer/filter and resize behavior, skill completion/insertion and preserved drafts,
with zero model requests. Isolated idle/history/stream input profiling reported no missed keys
and p95 14.81/14.27/17.32 ms. The manifest binds both the CLI and OpenTUI bundle to their digests.
Live external connector authentication and community package installation were not exercised.


## Full-screen browser verification (2026-10-23)

[PROP-0014](architecture/proposals/PROP-0014-fullscreen-browser-tabs.md) and
[ADR-0016](decisions/ADR-0016-fullscreen-browser-tabs.md) replace the browser's centered layout
with full-screen section tabs and a responsive inventory/inspector. The
[retained PTY evidence](evidence/terminal-fullscreen-browser/README.md) covers 40×20, 80×24 and
120×40, keyboard and pointer tab selection, filter interaction, resizing and draft preservation,
with zero model requests. The manifest binds the CLI, OpenTUI bundle and verification script.

Harness typecheck, full tests (893 passing, three platform skips), build and standalone proof
passed. The final focused browser/page/command run passed 75 tests. Agent app typecheck, layer
checks, frontend tests, all 40 sidecar tests and 240 Rust tests passed (one Rust test ignored).
Sidecar tests were rerun with two workers and a 30-second timeout after four five-second timeouts
under concurrent load. Socket-backed Harness and PTY checks required sandbox escalation;
verification used local fixtures and disposable session data.
