# 10 Server protocol

## Purpose

A host that is not a Node program embeds the harness as a child process and talks to it over
newline-delimited JSON on stdin and stdout. The protocol exposes the same in-process API a Node
application uses, run events as they are saved, state-change notices, and calls from the harness
to the host for the extension points the host supplies.

## Components

| Type / function | Module | Role |
|---|---|---|
| `RpcPeer`, `Transport`, `stdioTransport`, `PROTOCOL_VERSION` | `server/rpc.ts` | Framing, requests, replies, host calls. |
| `methods(harness)` | `server/methods.ts` | Merges Foundation handlers with built-in plugin handlers from `BuiltinPluginRegistry` and rejects overlapping ownership. |
| `serve`, `attach` | `server/serve.ts` | Registers the table, forwards events and notices. |
| `remoteSecrets`, remote policy, directory, tools | `server/remote.ts` | Extension points supplied by the host over the protocol. |
| CLI `serve` | `src/cli.ts` | `serve --state <dir> --data <dir> --name <product> [--builtins <dir>] [--host-secrets] [--host-policy] [--host-tools] [--host-directory]`. |

## Approval controls

`approvals.get` includes the optional `outsideWorkspace` grant. `approvals.setOutsideWorkspace { on }` changes that shared grant. `approvals.setToolGroup { key, group, on }` changes a dynamic group grant in an approval profile. An `approval.requested` event may carry `rememberOutside: true` when its boundary permission may be saved; the host must present it as a distinct, cross-project choice.

## Personal shell

`personalShell.status` reports `{ available, reason }`. `personalShell.create { cwd, cols, rows }` returns `{ id }`. `personalShell.attach { id, cursor? }` returns `{ id, data, cursor, truncated, exited, exitCode }`: `data` is base64 PTY bytes since the cursor, and `truncated` reports lost retained output. A null cursor begins at the host's earliest retained output. `personalShell.write { id, data }` sends text; `resize { id, cols, rows }` changes dimensions; `close { id }` closes the host process. Dimensions are integers 1–1000. An absent backend returns `host_unavailable`. A host supplies the same methods as reverse calls with `serve --host-personal-shell`, or on the daemon socket after `host.register { name, personalShell: true }`. The daemon routes only to the registered originating connection, substitutes an opaque daemon identifier for the host identifier, and refuses other connections even if they know it. Close forgets the identifier after host success; disconnect, replacement or withdrawal forgets all identifiers for that connection. Replacement or withdrawal requests a best-effort close on the former connection; a dropped connection cannot be called. A reconnect, even under the same name, cannot resume shells: the host must clean up its PTYs on disconnect. A create interrupted by disconnect or timeout has an unknown host outcome, so the host must also clean up pending creations. Socket access is restricted to the OS user; host names are not authenticated identities, and another process with access to that socket can replace a registration. Shell traffic is person-owned, not a model tool or run event. The host is responsible for PTY lifetime, buffering and access isolation (ADR-0090).

## Project files (ADR-0114)

`files.projects` lists the registered projects as `{ id, name, rootPath }`. Every other `files.*` method takes a `projectId`; the folder is that project's canonical root, never a path from the client. `files.list { projectId, path? }` returns entries (folders first, `.git` hidden, symlinks listed but not followed). `files.read { projectId, path }` returns `{ kind: 'text' | 'binary' | 'too-large', path, size, text? }`, with text capped at 2 MiB. `files.write { projectId, path, text }` creates or replaces a text file whose folder exists. `files.create { projectId, path, kind: 'file' | 'directory' }` never replaces a name. `files.rename { projectId, from, to }` stays inside the project. `files.delete { projectId, path }` removes a link as a link. `files.search { projectId, query }` returns names up to 200 results. The terminal reaches these as `terminal.files.*`. They are person actions: no model tool calls them and no run gate applies.

## Contracts

```text
host → harness   { v: 1, id, method, params }        harness → host   { v: 1, id, result | error }
harness → host   { v: 1, event }                     a run event, validated, after it is saved
harness → host   { v: 1, notice }                    state changed: read it again
harness → host   { v: 1, id, call, params }          host → harness   { v: 1, id, result | error }
```

- stdout carries only protocol lines; diagnostics go to stderr.
- Run events use the validated, persisted payload schemas in page 02. `question.requested` may carry
  the optional bounded ASCII sketch metadata described there; the server relays it without changing
  answer payloads or the protocol framing (PROP-0024).
- `harness.methods` lists every method. Groups in the table: `accounts`, `harnesses`, `runs`,
  `connections`, `plugins`, `wiki`, `cases`, `refine`, `capabilities`, `hub`, `terminal`, `approvals`,
  `harness`, `subagents`, `monitors`, `agents`, `sessions`, `sideQuestions`, `library`, `recall`, `context`,
  `worktrees`, `annotations`, `commands`, `usage`, `browser`, `workSlice`.
- `artifacts.*` reads and writes the shared artifact store (ADR-0111): `artifacts.types`,
  `artifacts.list { type?, query?, sessionId?, limit? }`, `artifacts.get { id }`,
  `artifacts.read { id, revision?, paths? }` (text files as `text`, binary assets as base64 `data`),
  `artifacts.digest { id }` (the artifact as plain text), `artifacts.create { type, title, files? }`,
  `artifacts.update { id, files?, remove?, replace?, expectedRevision?, message? }` (a different head
  is the error `conflict`), `artifacts.rename`, `artifacts.duplicate`, `artifacts.remove` (to
  `trash/artifacts/`), `artifacts.revisions`, `artifacts.restore { id, revision }`,
  `artifacts.export { id, format, destination? }` (base64 `data`, or a written `path` when a
  destination is given), and `artifacts.comments.list|add|resolve`. Every change emits the notice
  `artifacts.changed { id }`. `artifacts.slides.discovery` returns structured layouts, themes and format guidance; `artifacts.slides.previewConversion { id, revision? }` returns a lossy legacy conversion proposal and warnings without writing. The terminal reaches the same methods as `terminal.artifacts.*`.
- `cases.save { note, title?, tags?, runId? | sessionId? | nativeSessionId? }` freezes the settled
  runs of one conversation into a case; `cases.list { query?, tag?, project?, since?, limit? }`,
  `cases.read { id, offset?, limit? }` and `cases.remove { id }` read and remove it. Removal moves
  the case folder to `trash/cases/`; run records are untouched (page 08).
- `monitors.list { runId }` returns the run's background commands (id, title, command, status, reason,
  exit code, deadline, whether a wait is parked on it, last line); `monitors.stop { runId, monitorId }` stops one
  and returns how it ended. A person can see and stop a monitor but not start one: only the model does
  (ADR-0097). The notice `monitors.changed { runId }` says to read the list again.
- Host calls (only with the matching `--host-*` flag): `secrets.get|set|delete`,
  `policy.scope|authorize|approval|connections`, `tools.call`. The host registers tools with
  `tools.register` and names with `directory.set`, and describes its parts with
  `plugins.describe`.
- `refine.start` takes `{ task, k?, mode?, improver?, executor?, baseVersion?, retainWorkspaces?, id? }`;
  `refine.candidates` returns each execution with `workspace: string | null` (page 05, PROP-0002, PROP-0003).
  A task may carry `guidance` and `workspace: { kind: 'git-snapshot', repo, commit }` (PROP-0052).
- `refine.fromRun { runId? | sessionId?, guidance? }` returns `{ task, run, notes }`, a task that
  replays a typed turn from its snapshot. `refine.candidateDiff { id, label }` returns `{ label, files }`
  and `refine.candidateOutput { id, label }` a filename → text map. `refine.adopt` takes an optional
  `tag` (PROP-0052).
- `variants.components {}` lists reusable library items; `variants.readComponent { id }` reads an enumerated document up to 256 KiB. `variants.createComponent { kind, name }` creates an inert starter item through the bounded import path. `variants.importComponents { kind, items }` imports bounded inert bundles, and `variants.addComponent { scope, id, variant? }` returns a validated candidate without saving it. `variants.installComponent { scope, id }` adds an item to the latest saved variant and returns its fingerprint and whether it was already present. Only skills and rules can be added to a variant; prompts stay in the library. Open conversations keep their pinned versions.
- `library.list { scope }` returns adopted and archived legacy entries. `library.read { scope, area, task, archive? }` reads an adopted experience and variant or, with `archive: true`, the preserved legacy experience and variant. `library.recover { scope, area, task }` validates and saves an archived variant as a new version; it preserves the archive and requires Variant management to be enabled. Only adopted entries can be forgotten through `library.forget`.
- `variants.tag { scope, name, version }` and `variants.untag { scope, name }` return the scope's tags;
- `presets.list {}`, `presets.get { preset? }` and `presets.seed { preset? }` read and seed the domain presets (`chat`, `workbench`, `code`; `office` is legacy). `presets.inspect { preset, cwd?, projectId?, accountId?, model?, context?, launch?, tools? }` returns what a new session in that preset tells the model: `sections` in prompt order (`owner`: `base`, `preset`, `variant`, `application` or `plugin`; `delivery`; `edit` names the c1–c8 file a person may change), the exact `prompt.text`, `tools`, the `plugins` reaching it and off for it, `totals` by owner and the pinned variant version. It reads only (ADR-0116). `presets.reset { preset }` saves the preset's own c1, c2 and c4 as a new version; `variants.restore` undoes it.
  `variants.tags { scope }` reads them; `variants.resolve { scope, ref }` returns `{ fingerprint, version }`
  for a fingerprint, prefix, tag or `head`; `variants.revert { scope, from, components }` saves a new
  head with those components taken from `from`. `variants.restore` accepts any reference. Lineage rows
  carry `tags`; a version record may carry `tunedFor` (PROP-0052).
- Run records may carry `workspaceSnapshot` (page 02, PROP-0052); hosts tolerate the additive field.
- `runs.todo { runId }` returns the run's latest todo list, `[]` when it wrote none (PROP-0006,
  renamed by PROP-0045). `runs.checklist` is the deprecated pre-rename alias.
- `runs.continuation` returns `todo`; `checklist` remains a deprecated mirror of it for one release.
- Run records include optional nullable `workspaceRoot`, the canonical root whose files a run may
  modify by default (page 02). New Harness runs set it; older records may omit it. Hosts must
  tolerate the additive field and must not nominate or widen the root.
- `agents.list { cwd? }` returns `{ profiles, problems }`; `agents.get { cwd?, name }` one profile;
  `agents.create { cwd?, name, scope: 'global' | 'project', from? }` writes the template or a copy
  and refuses an existing file; `agents.remove { cwd?, name, scope }` deletes a person's own file.
  `subagents.spawn` takes `agent` as a profile name and returns `agent` and `unavailableTools`
  (PROP-0029). It takes an optional `title` (at most six words); without one the child's title is
  the first line of its brief (PROP-0030). With `continue: <runId>` it continues a stopped child of
  this conversation instead (no `agent` or `tools`; `brief` and `title` optional) and returns
  `continued`, the run it continued (ADR-0043).
- `runs.continuation { runId, sessionDir? }` returns a `Continuation` (its `checkpoint` is the last
  work-slice handoff), and `sessions.run` accepts `continueFrom` (page 02, PROP-0007) and `workSlice`
  (PROP-0041). `harness.status` reports `recovery.interruptedRunIds`.
- `update.status { fresh? }` returns `{ state: 'available' | 'current' | 'unknown' | 'disabled',
  current, channel, latest?, checkedAt?, reason?, installCommand }`: whether npm has a newer version
  on this package's channel (`unstable` for `-unstable` versions, else `latest`). A check from the
  last day is reused unless `fresh`. It is read-only; there is no install method (ADR-0099).
- `workSlice { enabled?, maxToolCalls?, maxMinutes?, maxNewTokens?, maxCompactions?, maxSlices?, continue? }` on
  `sessions.run` configures that reply. The work-slice budgets default to no limit (ADR-0081): no call,
  time or new-token cap, so nothing ends or continues at a budget. A budget-ended reply can continue
  up to `maxSlices` (8 by default); compaction-thrash is a handoff and is not auto-continued.
  Automatic budget continuations keep the resolved policy and compaction count. Separately, the
  default guard ends the reply on the next tool call after four context-compaction events; failed
  attempts count. A token cap, when set, counts new input, cache writes and output, never the cached
  prefix (PROP-0044).
  `maxCompactions: 0` disables only the compaction threshold; `enabled: false` turns the whole guard
  off for that run. `workSlice.settings.get {}` reads `{ maxCompactions }`; `workSlice.settings.update
  { maxCompactions }` stores this device-level default in `work-slice-settings.json` under the state
  directory, shared by all accounts and projects using it. The terminal and App expose it in Settings
  → Context. An explicit `workSlice` object on `sessions.run` takes precedence over launch
  configuration; its omitted fields use the saved default. Without an explicit object,
  `XINGULAR_WORK_SLICE=maxCompactions=N` overrides the saved value. `XINGULAR_WORK_SLICE=off` in the
  launching process turns the whole guard off for every run in it. Setting changes apply to later
  replies; the resolved policy and compaction count carry into automatic budget continuations. A value outside its range is refused with `invalid_request`
  before the run record is written.
- The run-event stream adds `checkpoint` (the bounded handoff) and `heartbeat` (steps, elapsed time,
  last tool, compactions, slice, call budget). Hosts must accept both; an unknown event type is still
  relayed in order (INV-RUN-3).
- `terminalCode` gains `needs_person` and `unfinished` (ADR-0072, ADR-0075): a goal that settled with
  work left — `needs_person` when it ended `blocked`, `unfinished` when it was paused, stalled or
  limited. Both are `interrupted`, carry a `checkpoint`, and are not auto-continued; a host should
  offer the person Continue, as it does for `slice_complete`. An ordinary reply with open todo items
  settles `completed`. Extension notices arrive as `extension.notice` events (for example
  `work-slice` and `goal`).
- `sessions.run` accepts `goal { objective, rounds?, hours? }` (ADR-0072, INV-RUN-16) for a person's
  own top-level run; it is refused with `invalid_request` for a plan, command, unattended or child
  run, or an empty or over-long (4,000 character) objective. The objective is the request text, and
  the goal's own prompt — who set it and Codex's continuation rules — is a hidden `xingular-goal`
  note, so no surface shows the harness's text as the person's message (ADR-0089). The run continues
  in place while the goal is active. Goal rounds, claim checks and stops arrive as
  `extension.notice` events with `extension: 'goal'`; a claim check's model request is one more
  `usage.updated` request. Run records carry `goalMode` (`goalId`, `objective`, `status`, `limits`,
  `rounds`, `timeUsedSeconds`, `claimed`, `lastReason`) while a goal exists; `goal` stays the
  request text. A goal active at a work-slice boundary is carried into the continuation run, and an
  objective that differs from the carried one is the person's edit and replaces it.
- `runs.steer { runId, text, hidden? }` (ADR-0089) hands the text to a live reply. With `hidden: true`
  it is saved as a hidden message for the model alone and emits no `message.steered`, which is how a
  `/goal edit` or `/goal resume` reaches a running reply.
- Run streams also carry `tool.refused` with the call id, name, refusal code and bounded reason.
  Run records expose nullable `terminalCode`; `terminalReason` remains descriptive text. Older
  records and events may omit the code. Trajectory search exposes both fields (pages 02 and 08).
- `sessions.run` accepts `live: true` (ADR-0083): the Pi session stays open for the conversation's
  next run. `sessions.live`, `sessions.close`, `sessions.followUp` and `sessions.followUp.clear`
  manage live sessions (page 02). `sessions.followUp { sessionId, text, context? }` accepts an
  optional context note of at most 8,000 characters (a longer or non-text one fails with
  `invalid_request`) that reaches that run as hidden context: it is data about the request, never
  the person's message text. `sessions.status { nativeSessionIds, sessionDir? }`, `sessions.pause
  { sessionId }` and `sessions.end { sessionId }` serve a session list: where each saved history
  stands, an interrupt of the reply a live session is working on, and an interrupt plus close (page
  02). A terminal makes the same calls as `terminal.sessions.{status,pause,end}`. A run refused
  because the live session is replying fails with `session_busy`. `sessions.remoteControl.{start,stop,rotate,confirm,status,status.wait}
  { sessionId, ... }` pair a phone with a live session (page 15); they fail with `not_found` when
  the conversation has no live session.
- Errors carry a stable `code`, a message and an optional hint (`core/errors.ts`).

## Local session sharing

`sessions.share.grant { sessionId }` returns `{ id, token, url }` for an explicitly named live
session; it refuses an absent live session. `sessions.share.stop { id }` revokes that grant and
returns `{ stopped }`. These are trusted host calls, not model tools. The separate HTTP listener binds
only `127.0.0.1` on an ephemeral port, accepts only `POST /session` with the exact loopback Host,
rejects every Origin, and requires `X-Session-Grant: <id>` and `Authorization: Bearer <token>`.
Do not expose credentials to web pages or logs. The bearer grants conversation authority to any local
process that possesses it; same-user process isolation and credential delivery are the host's
responsibility. It never registers a host or exposes daemon RPC.

The JSON body is `{ method, params? }` and replies are `{ result }` or `{ error }`. `snapshot`
returns `{ title, state, events, pending, cursor }`, with the last 400 projected history events;
`events { cursor }` returns `{ events: [{ sequence, event }], cursor, truncated }`, retaining the
last 1,000 events and at most 4 MB per grant. Poll again using the returned cursor; if `truncated` is true, take a
new snapshot. `pending` returns `{ revision, requests }`. The other permitted calls are `send
{ text, context? }`, `interrupt`, `approve { requestId, decision }`, `answer { requestId, answer }` and
`answers { batchId, answers }`. Their validation and decisions use the live-session port; slash and
shell commands are refused and approval cannot create a standing grant. `send` accepts the same
bounded context note as `sessions.followUp` (at most 8,000 characters, refused with a 400
`invalid_request` beyond it), and the note reaches that run as hidden context rather than as the
message text the person sent. Events and pending requests
use the remote-control projections. Pending requests carry `reviewable: false` when the projection
omits decision details; those decisions must be resolved in the originating application and the
sharing endpoint refuses to resolve them. Credentials are memory-only and are revoked on stop, session
end, root change or harness shutdown. Calls already dispatched when a grant is revoked may have
already taken effect. The listener closes on harness shutdown (ADR-0107).

The terminal's control-key routes `terminal.sessionShare.grant` and `terminal.sessionShare.stop
{ id }` are scoped to its current live session; `/rc local` copies the JSON credentials to the
clipboard and `/rc local stop <id>` revokes one. The in-process terminal without a live session
reports it unavailable. A host must build its own explicit sharing UI; no host acceptance is claimed.

## Browser configuration and extension (ADR-0082)

Browser settings are device-local, not variant or project settings. `backend` selects the isolated
Harness browser or the explicitly paired Brave extension; a disconnected Brave backend refuses
calls and never falls back. Extension status never returns its bearer token.

| Method | Input | Reply |
|---|---|---|
| `browser.config` | `{}` | `BrowserConfig`: backend, headed, CDP URL, executable path, private-address policy and allowed domains |
| `browser.configure` | partial `BrowserConfig` | Updated `BrowserConfig`; selecting isolated from Brave stops and revokes the extension bridge |
| `browser.extension.status` | `{}` | `BrowserExtensionStatus`: stopped/pairing/waiting/connected/paused, paired/connected/paused flags, loopback port and last heartbeat |
| `browser.extension.start` | `{}` | `{ status, pairingCode?, expiresAt? }`; a new pair code is `port:CODE`, expires after five minutes, and is returned only while pairing |
| `browser.extension.stop` | `{}` | Stopped `BrowserExtensionStatus`; revokes the pairing and rejects pending browser calls |

Normal Harness shutdown closes the bridge while preserving the pairing for reconnection. Explicit
stop revokes it. Pairing validates the extension origin. Every later bridge request requires the
random bearer token, and any supplied Origin must match the paired extension; service-worker fetches
may omit Origin. Loopback authentication is not a substitute for the extension's exact-origin site
allow list.

## Marketplace sources

`hub.list { refresh? }` returns the catalog, receipts and imported marketplaces;
`hub.get { id, version, preview? }` reads item metadata; `hub.preview { id, version, offset? }`
returns a verified payload page; `hub.install { id, version }` installs the exact item;
`hub.uninstall { id, version }` removes only its receipt-owned resources; and
`hub.readDocument { id, version }` reads an installed document. Installations do not attach a plugin,
trust code or grant tools. Pi packages require an exact npm version or full Git commit.

`hub.marketplaces.add { source }` imports a Claude Code marketplace (`owner/repo`, a GitHub URL, a
public `raw.githubusercontent.com` manifest, or a local folder);
`hub.marketplaces.refresh { id }` refreshes it, preserving the cached entries on failure;
`hub.marketplaces.remove { id }` removes the source without deleting installed receipts; and
`hub.marketplaces.restoreDefaults {}` shows the built-in marketplaces again. Two Claude Code
marketplaces are built in (`anthropics/claude-plugins-official`, `anthropics/skills`). Removing a
built-in one hides it, and adding its source again restores it. `hub.list { refresh: true }`
refreshes the catalog and every visible marketplace in one pass; without `refresh` it never reads
the network. Each marketplace method returns the updated `hub.list` overview. Its optional
`marketplaces` array describes sources and refresh status, with `builtin: true` on built-in ones, and
its optional `hiddenDefaults` lists the built-in marketplaces the person hid, and each receipt in `installed` carries `packageSource`, the package source Pi's settings name for it (computed on listing, never stored). All additions are
optional; there is no protocol version change.

Claude plugin installation supports exact-version npm entries and full-commit GitHub entries as Pi
packages, and sub-folders, relative paths of a commit-pinned GitHub marketplace, and entries that
declare skills, commands or agents as immutable snapshots, whose receipt delivery is
`{ kind: 'snapshot', repo, sha, path, sha256, files, bytes, overlay }`. Relative paths in a local
marketplace remain inspectable but installation fails before writing a package configuration or
receipt. Source restrictions and compatibility are on page 06 and ADR-0100. These are person-facing
operations, not model tools. Hub receipt path checks have a validation-to-use race and staged
uninstall has no automatic crash recovery; see D-38.

## Plugin proposals

| Method | Input | Reply |
|---|---|---|
| `plugins.proposals.create` | `{ name, description, files }` (path-to-text object) | pending `Proposal` |
| `plugins.proposals.list` | `{}` | `Proposal[]`, including decided records |
| `plugins.proposals.preview` | `{ id }` | revalidated `Proposal` with current content hash |
| `plugins.proposals.accept` | `{ id, hash }` | accepted `Proposal` |
| `plugins.proposals.reject` | `{ id, hash }` | rejected `Proposal` |

A `Proposal` has `id`, `name`, `description`, `files`, generated `manifest`, `hash`, `createdAt`,
`status` and optional `decidedAt`. Both decisions require the pending proposal's current preview
hash; acceptance installs it switched off without trusting code. These methods expose trusted host
operations, not an assertion that a host has built a review UI. Protected terminal control routes
`plugins.proposals.list|preview|accept|reject` delegate to the same service when configured; they
require the terminal control key. The model tool can create only. Validation and trust details are
on page 06.

## Context attribution (PROP-0049)

| Method | Input | Reply |
|---|---|---|
| `context.attribution` | `{ runId }` | `ContextAttribution`: the model and window, the measured `used` and its `share`, `source` (`measured` or `estimate`), the request index, the compaction reserve and `free`, one row per contributor (`tokens`, share, owner group, `always`, `estimated`, budget, cut, tool breakdown, note), `history` of the window at each request, `compactions`, `onDemand` variant components, group totals and the reconciliation `note` |
| `context.runDetails` | `{ runId }` | Recorded status, effective mode, model, effort, variant, workspace, tool names, connectors, successful named `skill_load` calls and observed activated extensions; unknown observations are `null`, not inferred from available contributions |
| `terminal.context` | `{ runId?, section? }` | `{ attribution, text }` for the selected run in this terminal's native conversation, or its latest run when omitted; one row's text when `section` names it |

The rows are read from what the run recorded — `runs/<id>/context.json` for the sections and their
rendered sizes, `context.snapshot` for the prompt, the update and every tool schema, `usage.updated`
for the provider's own figure. Nothing is written. A row is estimated at four characters per token;
the conversation row is the measured total less the rows above it, so the rows add up to the figure
the provider reported rather than to an estimate of their own. When the pack carries no rendered
sizes, or the snapshot was truncated, the reply says the split is approximate. `terminal.context`
checks a supplied run against the terminal's native conversation; without one it resolves the latest run. Skill observations cover `skill_load`, not direct file reads; extension observations are unavailable when the loader cannot establish ownership, including terminal runs.

## Usage (PROP-0042)

| Method | Input | Reply |
|---|---|---|
| `usage.summary` | `{ scope?: "session" \| "account" \| "project" \| "all", sessionId?, accountId?, projectId?, period?: "today" \| "7d" \| "30d" \| "all", timezoneOffsetMinutes? }` | `UsageSummary`: totals, cache hit rate, latency, day/model/provider/account/session breakdowns, unpriced count, ledger time |
| `usage.limits` | `{ accountId?, refresh?: boolean }` | `UsageLimitsReport`: per account and provider, the reading source, reason, observed time and limits |
| `usage.sync` | `{}` | `{ runs, indexed, lastIndexedAt }` |

The methods are contributed by the built-in `usage` plugin module and read only derived or stored
data; `refresh: true` is the only form that may contact a provider, once per due provider. The
terminal reaches the same service through protected `terminal.usage.summary|limits`, whose scope
comes from the terminal session, never from the request.

## Commands and session controls (PROP-0040)

`commands.list { cwd?, accountId?, agentId?, projectId? }` returns `ListedCommand[]`: `name`,
optional `aliases`, `args`, `description`, `owner`, plus `group`, `source`
(`core | plugin | extension | prompt | skill`) and optional core `kind` (`session | page | local`).
Core metadata comes from `commands/registry.ts`; effective plugin contributions supply other routes.
Under the approved ADR-0061 contract, plugin-owned extension commands and package-owned prompt
templates are listed only by their owner-qualified `/<owner-prefix>:<name>` routes, with an
explicit root `/<owner-prefix>:` only for a declared default (a package uses
`harness.defaultPrompt` for its own template). No bare plugin alias is listed or dispatched.
Standalone templates, `/skill:<name>`, core commands and their core aliases retain their existing
forms. Owner-prefix and same-owner route collisions fail closed with owner diagnostics, not a
winner chosen by discovery order. Discovery, completion and dispatch share these rules;
listing neither runs a command nor proves surface acceptance. This is an approved contract, not
a claim that every surface has implemented or passed it.

For the methods below, `ref` means `{ sessionDir, sessionFile?, cwd? }`.

| Method | Input | Reply |
|---|---|---|
| `sessions.tree` | `ref` | `SessionTree`: file, leaf, entries and user-message fork points |
| `sessions.navigate` | `ref + { entryId }` | `{ leafId, editorText? }`; no summary/model request |
| `sessions.fork` | `ref + { entryId, targetDir }` | `{ sessionFile, editorText }` |
| `sessions.clone` | `ref + { targetDir }` | `{ sessionFile }` |
| `sessions.rename` | `ref + { name }` | `{ name }` |
| `sessions.lastReply` | `ref` | `{ text: string | null }` |
| `sessions.export` | `ref + { path }` | `{ path }`; absolute `.jsonl` branch export |
| `sessions.reload` | `{}` | `{ reloaded: true }`; reloads persistent hooks; structured turns load resources fresh |

`sessions.run` also accepts `command` for compact, navigation with optional summary, or HTML
export instead of prompt submission (page 02). These retain tracked run lifecycle and pins.
Saved-history helpers currently validate file scope but do not themselves fence active work;
host adapters must not infer concurrency safety from method availability.

## Socket transport and the long-lived harness (ADR-0083)

`server/socket.ts::serveSocket` serves the same framing on a Unix socket, readable and writable by
its owner only, with one peer per connection; a closed connection stops receiving events and
notices. `connectHarness` is the matching client. The long-lived harness (page 11) adds
`daemon.status` → `{ pid, version, startedAt, variantScope, windows, hosts, live, detached }` and
`daemon.stop` on its own socket only. `version` is the package version and `windows` the count of
terminal sessions the harness serves (detached ones included) and `hosts` the names of the hosts
connected; a daemon older than the handshake reports neither. A client that starts a window compares `version` with its own (page 11).

| Method | Input | Reply |
|---|---|---|
| `terminal.detach` | `{ sessionId }` | `{ detached, activeRunId }`; a client terminal with a running reply keeps it without a window, anything else is disposed |
| `terminal.detached` | `{}` | `{ sessions: DetachedTerminal[] }`: session id, folder, history folder, account, active run, history file, time |
| `terminal.takeRelaunch` | `{ sessionId }` | the `TerminalRelaunch` the session asked for, or null |

`terminal.prepare` accepts `attach: true` to reconnect to a detached session of the same id, folder,
history folder and account. A terminal that starts a window compares the daemon's package version
and CLI build with its own (page 11). The private `terminal.live.*` routes are listed on page 11.

## Hosts on the long-lived harness (ADR-0084)

A host that embeds the harness gives it its secret store, policy, names, tools, connected-apps broker
and refine host in-process. A host that connects to the daemon's socket gives the same things as calls
the harness makes back to it, with the same names the stdio host calls use (`secrets.*`, `policy.*`,
`directory.set`, `tools.register`/`tools.call`/`tools.diagnose`, and for a broker `broker.list`,
`broker.call`, `broker.revision`; for refinement `refine.workspace`, `.session`, `.cleanup`,
`.deliverable`). A client answers them with `HarnessClient.handle`.

- `host.register { name, secrets?, policy?, directory?, tools?, broker?: { names, note? }, refine?, personalShell? }`
  makes the connection a host and replies `{ name, resumed }`, the sessions that name already owns.
  `name` is the host's own; the harness names no host (INV-BND-2).
- A session belongs to the host whose call started its run. Every call a host's connection makes runs in a
  call context (`AsyncLocalStorage`), and a run that starts inside it (a side question, a refinement, a
  subagent, a doctor probe) is claimed for that host when it starts. A subagent's run also belongs to the host of
  the run that started it. Owners are kept (least recently used forgotten first) for as long as the daemon runs,
  so a host that reconnects under its name finds its sessions again.
- A host hears only the run events of its own sessions. Any other client hears every event, as before.
- Calls are routed by the session's owner. A run with no host (a terminal's) is gated, named and given
  tools as with no host at all. When the owner is not connected, a call that needs it (`scope`, `authorize`,
  a secret, a broker call) waits for it to register again, two minutes by default; after that it fails with
  `host_unavailable`. An approval then has no facts (`unattended`) and connections are empty: nothing is
  approved on a host's behalf in its absence. A sign-in link (`connections.openUrl`, `accounts.loginEvent`) goes
  to the connection whose call asked for it, or, for a call no host made, to the clients that are not hosts.
- The host's tools reach only its own sessions; a tool the harness itself offers a host's session (a
  paired browser's) wins over a host tool of the same name.
- `harness.open` with the root already open returns the recovery already made and changes nothing, so
  a second host cannot mark the first host's running replies interrupted. A different root is refused
  (`harness_busy`) while terminal windows use the harness.
- A daemon a host starts gets its construction options from a launch file, `xagent daemon run
  --host-config <file>` (`DaemonLaunch`, page 11). `OAUTH_CLIENTS_ENV` carries sign-in client secrets,
  never the file.

## Invariants

- **INV-SRV-1** `src/server/methods.ts` is the contract for every non-Node host. Adding a method
  to an existing group is an additive change (update this page). Renaming, removing, or changing
  the params or result shape of a method is an architecture change.
- **INV-SRV-2** A method handler calls the same in-process API a Node application uses. The server
  holds no logic of its own beyond parameter checking.
- **INV-SRV-3** Events reach the host only after they are persisted and redacted (`INV-RUN-3`).
- **INV-SRV-4** Changing the framing or `PROTOCOL_VERSION` is an architecture change. A transport
  that carries the same framing (stdio, the owner-only socket) is not; a new one is listed here.
- **INV-SRV-5** The harness works with none of the host calls supplied (`INV-EXT-2`).
- **INV-SRV-6** After a change to the server, the CLI or startup, `npm run prove` must pass: it
  starts the server on a throwaway data root with no application present and exercises accounts,
  variants, the Wiki, the prompt, connected apps, a recorded session, a plugin hook and the
  refinement demo. The App's sidecar tests parse every reply with its schemas and must pass too.
- **INV-SRV-7** A host on the long-lived harness is not a second writer: the daemon is the only
  process writing a state folder's data root for it. What only the host has is answered by calls,
  routed by the session's owner (above). A host that embeds its own harness is a separate writer, as
  before; it is the fallback and the kill switch, not the default (ADR-0085).

Built-in feature modules may contribute handlers through `BuiltinPluginRegistry`, but the
`methods(harness)` result remains the public contract. Plugin module ownership does not rename
methods or change their params, result shapes or authorization paths (PROP-0020).

## Source map

`src/server/*.ts`, `src/cli.ts`, `src/core/errors.ts`, `scripts/prove-standalone.mjs`.

## Doctor jobs (PROP-0011)

| Method | Input | Reply |
|---|---|---|
| `doctor.start` | `{ context: { caller, cwd, accountId, model, tools, variant?, capabilities? }, mode?: "local" \| "live", checks?: string[], confirmed?: boolean }` | `DoctorReport` |
| `doctor.read` | `{ id }` | `DoctorReport` |
| `doctor.cancel` | `{ id }` | `DoctorReport` |

A trusted host attests confirmation for the exact selected live checks. Live mode requires both
`confirmed: true` and non-empty `checks`. Terminal equivalents are `terminal.doctor.*`; every call
requires the control key and each job belongs to its originating terminal. The terminal supplies
its account and pinned variant; the controlled frontend supplies its current model and tool list.

Reports carry job state (`running`, `completed`, `cancelled`), progress, timestamps, selected
account/model, findings, and available live-check notices. Findings distinguish `local` from
`live` and statuses `pass`, `warning`, `fail`, `disabled`, `blocked`, `unverified`. Schemas and
Node types are exported. Jobs are in-memory until shutdown; real live-run records remain.

## Side questions (PROP-0019)

| Method | Input | Reply |
|---|---|---|
| `sideQuestions.start` | `{ question, cwd, caller, context?: { instructions?, transcript?, references? }, parentRunId?, parentSessionId?, accountId?, model?, effort?, runId?, sessionId? }` | `{ runId, sessionId, nativeSessionId }` |
| `sideQuestions.read` | `{ runId, sessionId, afterSequence? }` | `{ run: RunRecord, events: RunEvent[] }` |
| `sideQuestions.interrupt` | `{ runId, sessionId }` | `{ runId }` |

The Harness builds bounded context from the parent's persisted effective prompt and public events
plus the surface's visible transcript. Read and interrupt require the side run's session id. The
standalone terminal exposes the same operations through control-key-protected
`terminal.sideQuestions.*` calls; its caller identity, account and working folder come from terminal
preparation, not client-supplied values.

Remote `tools.register` may include `diagnostics: [{ id, category, title, tools, probe?: { notice,
tool, input, contains } }]`. The host answers `tools.diagnose({ id, context })` with `{ status,
evidence, remedy? }` for local inspection. A probe is a declared registered tool call through
the gate, with an expected response marker; it cannot supply arbitrary executable code.

## Private terminal resource controls (PROP-0013)

These methods are session-socket controls, not additions to the public host RPC table. All
require the claimed terminal control key; account, working directory and variant pin come
from preparation, never from the request.

| Method | Input | Reply |
|---|---|---|
| `terminal.browser.config` | `{}` | `{ allowPrivate }`, the device-local private-address setting |
| `terminal.browser.configure` | `{ allowPrivate: boolean }` | `{ allowPrivate }`, updated setting |
| `terminal.browser.snapshot` | `{ refresh?: boolean }` | `BrowserSnapshot`: resources, plugins, safe connection records, pinned/latest variant identity and Hub overview |
| `terminal.browser.read` | `{ id, latest?: boolean }` | `{ content }`, bounded enumerated resource content |
| `terminal.browser.importSkill` | `{ path }` | `{}`, validated bounded local bundle imported into the existing library |
| `terminal.browser.hubPreview` | `{ id, version, offset? }` | Existing `HubPreviewPage` |
| `terminal.browser.hubDocument` | `{ id, version }` | Existing verified installed document |
| `terminal.browser.connections.appClients` | `{}` | Existing available application OAuth catalog IDs |
| `terminal.browser.connections.save` | `{ input: ConnectionInput }` | Existing safe `Connection` record |
| `terminal.browser.connections.test\|signIn\|signOut\|remove` | `{ id }` | Existing connection service result |
| `terminal.usage.summary\|limits` | `{ scope, period, timezoneOffsetMinutes }` / `{ refresh? }` | Existing usage service result, scoped to this terminal's account and project |
| `terminal.usage.allLimits` | `{ refresh? }` | All-account provider limits; refresh reads providers due under the configured cache interval, without changing the pinned account |
| `terminal.usage.headers` | `{ provider, status, headers }` | `{}`; only limit-bearing headers, throttled, stored as an account limit reading |

Remote control (page 15, ADR-0056) adds these protected controls:

| Method | Input | Reply |
|---|---|---|
| `terminal.remoteControl.start` | `{ interface?: 'auto' \| 'tailscale' \| 'lan' }` | `RemoteStatus`; listening on one Tailscale or private address |
| `terminal.remoteControl.stop` \| `rotate` | `{}` | `RemoteStatus`; stopped, or a new link with every device unpaired |
| `terminal.remoteControl.confirm` | `{ requestId, allow }` | `RemoteStatus`; the person's answer to a pair request |
| `terminal.remoteControl.status` \| `status.wait` | `{}` / `{ revision }` | `RemoteStatus`; the wait returns at once for a changed revision, otherwise within 20 seconds |

Protected `plugins.install { source }`, `plugins.update { pluginId? }` and
`plugins.remove { pluginId }` delegate to the package service. Removing a Hub-owned package routes
through Hub's receipt-aware uninstall; a floating update refuses Hub-owned packages, while an
update-all skips them. Optional matching callbacks extend `PluginControl`; hosts without them
receive a clear unsupported-operation error. No protocol version or persisted schema changes.

## Worktrees (PROP-0016)

| Method | Input | Reply |
|---|---|---|
| `worktrees.list` | `{ repo? }` | active `WorktreeRecord[]` (of the repository `repo` is in) |
| `worktrees.removed` | `{ repo? }` | removed records that `restore` can bring back |
| `worktrees.status` | `{ id }` | `WorktreeStatus`: exists, head, changed paths, commits since it started |
| `worktrees.create` | `{ repo, name?, baseRef?, branch?, kind?, carryChanges?, setup? }` | `{ worktree, carried, included, setup }` |
| `worktrees.branch` | `{ id, name }` | the record, on branch `<prefix><name>` |
| `worktrees.handoff` | `{ id, direction: "toSource" \| "toWorktree", move? }` | `{ direction, patched, copied, stash }` |
| `worktrees.remove` | `{ id, force? }` | `{ worktree, snapshot }` |
| `worktrees.restore` | `{ id }` | the record |
| `worktrees.prune` | `{ repo?, keep? }` | `{ removed, failed }` |
| `worktrees.adopt` | `{ path }` | the record (kind `permanent`, origin `adopted`) |
| `worktrees.setup.trust` | `{ repo, hash }` | `{}` |

Errors: `not_a_repository`, `repository_empty`, `worktree_exists`, `branch_exists`,
`worktree_in_use`, `worktree_has_work`, `worktree_removed`, `worktree_missing`, `not_a_worktree`,
`handoff_target_dirty`, `handoff_conflict`, `git_failed`, `git_unavailable`. The terminal reaches the
same service through `terminal.worktrees.*` routes, which need the control key (`INV-TUI-4`).

## Annotate live (ADR-0106)

The conversation, the batches and the review live in the agent's run and the session's journal; a host
does not send notes or decisions through the server. It starts the page bridge, and watches the live session; pages load the bridge script from the project the agent injected it into (ADR-0108). There is no note store, send or review method.

| Method | Input | Reply |
|---|---|---|
| `annotations.pageScript` | `{}` | `{ script }`: the page helper, with `__ARGS__` for one operation |
| `annotations.live.status` | `{ sessionId }` | `{ queuedComments, batches: [{ id, mode, status, view, changedFiles, noteCount }], waitingEvents, ended }`; fails when the session has no live session |
| `annotations.capture.attach` | `{ key, kind?: bridge, name? }` | `{ kind: bridge, app, windows, bridge }`; the only target is the page bridge |
| `annotations.capture.target` | `{ key }` | `{ kind: bridge, attached, app, inspecting, windows }` |
| `annotations.capture.selectWindow` | `{ key, window }` | `{}` |
| `annotations.capture.release` | `{ key }` | `{}` |
| `annotations.bridge.start` | `{}` | `{ port, token, scriptUrl, snippet }` |
| `annotations.bridge.candidates` | `{ cwd? }` | `{ files, primary: null, incomplete }`: discovered absolute entry paths and whether discovery was cut short |
| `annotations.bridge.inject` | `{ cwd?, file }` | `{ ok, file, port, scriptUrl, snippet }`; an explicit entry file is required |
| `annotations.bridge.cleanup` | `{ cwd?, file? }` | `{ ok }` for a file, or `{ cleaned }` for active injections |

Removed by ADR-0106: `annotations.list|read|create|update|delete|share|unshare|revokeBinding|import|markPending|queue|dequeue|queued|pending|confirm|confirmAll|clear|createAndAct|compose|delivered|send|review.*`,
`annotations.capture.inspect|setPick|stopInspect|next`, and every `terminal.annotations.*` call. A host that called them presents the toolbar through the page helper and the live session instead.
Removed by ADR-0108: `annotations.capture.discover|discoverPages|launch|open` and the `web` and `cdp` kinds of `annotations.capture.attach`.

Notice: `annotations.changed { sessionId, ids }` after any change to a live session's journal (`ids` is empty: read `annotations.live.status`).

Errors: `invalid_request` (a missing or unknown session, a bad target), `invalid_data`.

## Links (ADR-0047)

A link a person clicks is a person's action, not a model tool call: nothing here is in
`HARNESS_TOOLS`, so the gate, standing approvals and redaction never see it. `core/links.ts` holds
the one allowlist both front ends use, and `openLink` is the only door into the operating system.

| Method | Input | Reply |
|---|---|---|
| `links.open` | `{ target, base? }` | `OpenedTarget`: `{ kind: "web", url }`, `{ kind: "mail", address }`, `{ kind: "file", path }` or `{ kind: "directory", path }` |

`target` is what the link says; `base` is the absolute folder a relative target is resolved
against, and without it a relative target is refused. `linkTarget` classifies without touching the
filesystem (`http`/`https`, `mailto`, `file`, an absolute path, or a relative path under `base`),
and `openableTarget` then checks what it names: a regular file or a directory, never an application
bundle, an installer, or a launchable script, and never a file with an executable bit set, because
`xdg-open` runs one. The address is passed to `open`/`xdg-open`/`rundll32` as one argument, never
through a shell.

Errors: `link_not_openable`, with a message a person can read, and `invalid_request` when `target`
is missing. The opener is `HarnessOptions.linkOpener`, so a host with its own native opener keeps
the policy and replaces only the spawn.
