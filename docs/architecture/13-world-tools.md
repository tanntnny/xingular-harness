# 13 World tools

The Foundation owns the generic isolated browser engine, per-session contexts and profiles,
network policy, and lifecycle. Built-in World plugins contribute the user-facing web search/page
tools, browser tools and annotations through the existing tool-provider surface. The same
backend-neutral browser tools can also target an explicitly paired Brave extension, which controls
normal tabs on origins separately permitted by the person; Incognito is excluded, and the
extension never requests history or cookie permissions or exports cookies (page content can still
reflect the person's active sign-in). Every tool passes the same capability and policy gate. Web requests use the
public-address guard; isolated-browser requests use the device-local private-address setting. Read
page content is untrusted. Sending, purchasing, deleting, changing accounts and granting access
require explicit human approval. Sensitive fields are not filled by the agent. A disconnected or
paused Brave bridge refuses calls and never switches to another backend.

The App owns its WebKit browser UI, its private-tab policy, windows and the native computer bridge; the
browser it drives for a run enters the Harness only as a `RemoteBrowser` (ADR-0098). These application objects do not enter the Harness.
Other hosts may add backend capabilities and diagnostics through ToolProvider or WorldPart.

Browser configuration is device-local. The selected backend is either the isolated engine or
Brave. The extension bridge listens only on loopback, pairs with a short-lived code, and persists
its bearer token and extension origin in owner-only state. Pairing validates the extension origin; subsequent calls require the bearer token and reject a mismatched Origin when present because service-worker fetches may omit that header. The extension uses the browser debugger
API. Chrome host grants can cover every port on a host, so the extension separately records each exact allowed origin (scheme, host and port) and checks it before exposing a tab; the loopback bridge permission alone never enables site access. It does not request history or cookie access or export cookies.
User-configured CDP attachment is explicit; diagnostics never attach to it. Doctor browser probes
instead use disposable headless profiles and an offline synthetic page. Their input runs only after
live-check confirmation, and their resources are released on completion, timeout or cancellation.
Desktop control is Harness-native (the `desktop` plugin below, ADR-0095). The `computer_*` host
contract after it applies only to a host that still supplies its own computer tools; without one,
those are blocked.

## Desktop control (ADR-0095)

`desktop` is a built-in plugin that ships off (`optional`, risk `sensitive`; page 06). It drives the
`agent-desktop` program from the pinned npm package, which reads other applications through the
operating system's accessibility tree and acts on elements by ref. Only the checked release runs:
`desktop/binary.ts` takes the native file and the macOS helper from the installed package and refuses
them unless their SHA-256 digests match those pinned for version 1.2.0. Installing the package runs no
script and nothing is downloaded; macOS is the only verified platform. The tools are `desktop_apps`,
`_windows`, `_snapshot`, `_find`, `_screenshot`, `_wait`, `_click`, `_type`, `_set_value`, `_select`, `_toggle`,
`_scroll` and `_press` (`desktop/contracts.ts`).

- **Apps.** A person approves each app, by bundle id, the first time a reply uses it (Allow once,
  Always allow, Always allow all apps, Deny; a question card, so Full Permission cannot answer it). Always is kept on this
  device in `desktop.json`, which only a person writes. An option to always allow desktop control
  (`alwaysAllow: true` in `desktop.json`, or via `xagent desktop always-allow on`, `/desktop:` or
  `desktop.setAlwaysAllow`) permits any non-forbidden application without per-app prompts. Terminals, System Settings, the keychain, the
  password manager and script editors can never be approved: through them a click would run commands
  outside the workspace and shell boundaries or change what the machine allows. An app with no bundle
  id cannot be approved. The program is always given the bundle id, never the name the model typed.
- **Presence.** Every call needs an attended, top-level run; unattended, probe and child runs get
  nothing. No tool is `readOnly` or plan-mode safe, because reading another app's window is not a
  read-only act. The part checks its own switch, so a host that applies no contribution filter still
  offers nothing until a person turns the plugin on.
- **Actions.** Sending, buying, deleting, account and access changes, and the Return key, go through
  `askForAction`: a fresh human decision that no standing approval answers (`world/actions.ts`).
  Typing or setting a value in a password-like field is refused. Typed text travels on standard input,
  never in the process list, and is not echoed back. A ref is remembered with its app, role and name
  when a snapshot is taken, so an action knows what it touches before it runs; the program refuses a
  stale ref itself. An app with several windows (many own a system window too) answers an ambiguous
  target; `desktop_windows` lists the ids and `windowId` scopes the next call.
- **The child.** `desktop/runner.ts` runs it with no shell, a scrubbed environment, its own process
  group (killed whole on timeout or interrupt), a state folder under the Harness state directory with
  mode 700, and a cap on its output. `--headed`, `--force`, sessions, traces, debug files and the
  cursor overlay are never passed, so input is the headless accessibility action and quit shortcuts
  stay protected. The program's own advice on retrying is relayed: only "safe" means safe.
- **Results** are untrusted (the `desktop_` prefix). Passwords' values are not shown. Screenshots
  need macOS Screen Recording, are taken to a private temporary file and removed, and (like browser
  screenshots) are kept in the session's history.
- **Readiness.** `desktopAvailability` reads the package and the last permission check; it starts
  nothing. The doctor check runs `status`, which never prompts. Accessibility is granted to the
  application that launches the Harness, which for the long-lived terminal daemon may differ from the
  terminal in use; the guidance names "the app that launches the Harness". `desktop.status`,
  `desktop.config`, `desktop.setAlwaysAllow`, `desktop.approve` and `desktop.revoke` are person acts, not model tools.

A host that supplies its own computer tools creates the Harness with `desktop: false` (like
`browser: false`): the plugin then leaves the plugin list, the world parts and the list the agent may
request. `xagent desktop` and `/desktop:` show readiness and manage the approved apps; the live run on a
real app is an opt-in test (`XINGULAR_DESKTOP_LIVE=1 npx vitest run src/desktop/live.test.ts`).

Single-window confinement is not claimed. The program can scope a snapshot or screenshot to one
window with `--window-id`, but approval is per app, not per window, and the Harness does not prove
what else is on screen. The earlier approved-window contract below stays for hosts that supply their
own tools.

## Approved-window screenshot contract

`computer/screenshot.ts` defines an opt-in host provider adapter for `computer_screenshot`.
The backend must capture exactly one currently approved window, excluding the desktop, other windows
and overlays even when they overlap, and refuse if it cannot guarantee that scope. It must not
fall back to a display capture. Coordinates supplied to a host's related interaction tools, if any,
are relative to the returned image pixels. The tool goes through the ordinary provider and gate,
returns an image to the model, and is not plan-mode safe by default. Image content is untrusted.
The contract itself does not prove that a host implements these requirements. In particular, the
existing macOS host capture has not yet adopted this contract and captures a display; it must not
be represented as approved-window-only capture. The standalone terminal has no capture backend.

The coordinate-based interaction adapter, the per-action approval transaction and the terminal
capture bridge that once sat beside it were never registered and are retired (ADR-0095): desktop
control now has its own ref-based tools and per-app approval. `computer/screenshot.ts` stays as the
public, opt-in adapter for a host that still supplies its own `computer_screenshot`, and is
deprecated in favour of `desktop_screenshot`. `computer/volatileImages.ts` is an unregistered
experiment that sanitizes computer screenshot results before Pi session persistence and restores
their images to an in-memory request projection; it is not connected to a runtime and cannot protect
host logs or provider retention. `native/computer/` contains disabled capture and picker
prototypes: isolation and continuous approval are not established.


## Shared browser contract and host backend limits (PROP-0040, ADR-0082)

`browser/contracts.ts` owns the backend-neutral names and input schemas for `browser_*` tools;
providers adapt those definitions rather than inventing host-specific selectors. The isolated Harness
backend and the connected Brave adapter support accessibility snapshots and snapshot-scoped refs.
The Brave adapter relays calls through the paired extension, enforces the extension's exact-origin allow list and
network policy, and invalidates refs when the page or debugger attachment changes. A native WebKit
host backend (the older, source-only provider) supports navigation, tab management, visible-text reads, page
screenshots and page-level scrolling without a ref.

A host that has its own browser now supplies it with `HarnessOptions.browserHost` (ADR-0098). It answers the
same named operations as the Brave extension, and runs through `RemoteBrowserSession` and `browserTools`, so
refs, sensitive-field refusal, approval and "a person present" are the Harness's. It is the default browser
of a run until a person chooses another in Browser settings; a chosen `host` with no host connected refuses
every call and never switches to another backend. The isolated Harness browser and Brave extension stay
separate device-selected backends and are the terminal's. A host plugin's `surfaces` description labels its
fallback and limits; it does not assert full browser parity.

Plugin ownership and the Foundation boundary are recorded in PROP-0012, ADR-0014 and PROP-0020.
World providers are assembled through `BuiltinPluginRegistry`; no eighth extension point is added.

An embedding host may set `browser: false` to disable the generic browser provider and its plugin
descriptor, then supply its own provider. `HarnessOptions.browserExtension` keeps the Harness-owned
Brave bridge available alongside that host provider. The App uses both options: its WebKit provider
remains separate, and Brave mode supplies `browserToolsForSession` from the Harness. Provider calls
are pinned to the selected backend and never fall through to another browser.

## Annotate live (ADR-0106)

Annotate live is one optional, built-in capability under the `annotations` plugin id. It ships off
and is switched on through the capability mechanism (`INV-CAP-*`); its `/annotate:` command, the
`annotate-live` skill, the tools below and the monitor helper arrive together, on the next turn after it is switched on.
It is separate from the browser part, so a host that sets `browser: false` keeps it.

A person points at parts of their running local app with the page toolbar and sends **batches**. The
**same agent in the same conversation** fixes each batch, or writes three alternatives, and the person
reviews it in the toolbar. There is no separate annotation page, panel or composer control, and no saved note store.

**Tools** (`annotations/part.ts`). `annotate_live_open` starts or resumes the session of the conversation, starts the page bridge, **waits** for a page that loaded its script (45 s by default; it stops at once when the run ends) and turns the toolbar on there; it returns the monitor command and what was recovered (ADR-0108). One connected page is used without asking. Several come back as a list of page ids, titles and sanitized addresses (no bridge credential, no query string or fragment) for the agent to ask the person about once; the next call passes the chosen `pageId`, which is refused when that page is gone rather than replaced by another. No page after the wait is an error telling the agent to ask the person to open or reload the dev page. `annotate_live_begin` starts a batch an event announced (it takes the Before snapshot and returns the notes). `annotate_live_ready` hands a batch to review, or with `variants: 3` hands over three alternatives. `annotate_live_ack` acknowledges an event. `annotate_live_status` is read-only.
`page_notes_attach` discovers entry files and injects or removes the bridge in an explicitly named file (ADR-0102); with one candidate the agent injects without asking, and with several or none it asks once. Discovery scans nested directories without following symlinks, skips hidden, dependency and build directories, and reports an incomplete scan; candidates are hints rather than proof that a file serves the desired page.

**The journal** (`annotations/live/journal.ts`). Each session has an append-only JSONL journal under
`<state>/annotate-live/sessions/<session>/`: comments, ordered batches (frozen copies of their notes and prompt), the Before and After
snapshots, decisions, conflicts, and the agent's outbox of events with their acknowledgements. Everything else is a projection of it.
Only the Harness writes it; replaying it after a restart, a reconnect or a new run gives the same state. Transitions are idempotent by
batch and event id.

**The monitor helper** (`builtin/skills/annotate-live/scripts/annotate-poll.mjs`). The agent waits on a one-shot `monitor`, which
reads the journal, prints the first unacknowledged event and exits: `batch`, `accept`, `conflict`, `resume`, `exit`, or `timeout`.
It takes no credential and cannot write; the workspace sandbox lets it read the state folder. An event stays in the outbox
until acknowledged, so a restarted monitor repeats it instead of losing it, and the agent's calls are safe to repeat. The monitor is
run-scoped, as every monitor is: it cannot own the queue, which is why the queue is the journal.

**Order and review.** Batches are released to the agent one at a time, in submission order; the next is released only after the person
presses Apply or Discard on the current one. The toolbar shows **Before** / **After**, **Apply**, **Discard** and **Annotate more**. A move
between Before and After (`annotations/live/restore.ts`) checks every path first and writes nothing unless all still hold the content the
move expects, then re-checks each file immediately before an atomic rename. An edit the person or another tool made is never overwritten:
the move stops, the toolbar says so, and the agent receives a `conflict` event that tells it to ask the person in the conversation.
Where the Before state could not be saved or the changes cannot be counted, **Discard** is refused for the same reason.

**Alternatives.** A batch sent with **3 options** asks for three alternatives. The agent writes them into the source inside one wrapper
(`data-annotate-variants` with `data-annotate-variant="1|2|3"` children) for an identifiable local HTML, JSX/TSX, Vue, Svelte or Astro source,
and refuses or asks when the target is unsupported or ambiguous. The toolbar cycles them in the page (a change to the page only) and **Use this**
sends an `accept` event; the agent splices the chosen variant in and the batch enters the ordinary Before/After review.

**Lifetime and restart.** The toolbar pump lives only as long as its run: a finished, stopped or interrupted run ends the live session, and the toolbar goes away.
The journal keeps queued batches, a batch in progress and a review waiting for a decision. The next `/annotate:` recovers them: a queued batch comes back as a `batch`
event, a batch in progress as a `resume` event (the agent inspects the working tree before replaying anything), a review as the toolbar's review. A reload or hot reload of the page
reconnects by itself: a bridge window that registers the address of one with no live poll replaces it at once. Changing the model or effort needs no special handling.

**Migration.** On first use after the upgrade every legacy annotation record in `<data root>/annotations/` (unsent, shared and resolved) is permanently deleted
and the person is told once (`annotations/live/migrate.ts`). A marker file under the live folder makes it restart-safe: a crash midway resumes, the notice stays pending
until it has been shown, and the live folder is never inside what is deleted.

**Toolbar.** In the page helper (`annotations/pageScript.ts`) a persistent closed-Shadow-DOM floating toolbar is mounted inside the live page or app window. When **Pick** is active,
hovering outlines a component and a click (or a drag over text) opens a comment popover with two choices: **Annotate** and **Annotate & send**. Turning **Pick** off lets the person click buttons and links
to route across pages normally while the toolbar stays mounted across navigations (`sessionStorage` preserves `pickActive`).
  - Numbered pins and the expandable queue drawer show the queued comments. The toolbar's prompt input and **Send** send them as one batch; **3 options** asks for alternatives instead of one fix.
  - **Retargeting to a container.** While the popover is open, its **Parent** and **Child** chips (`Alt+↑` / `Alt+↓`) move the target one level at a time through the composed tree, open shadow hosts included, so a note can be about the card rather than the button inside it. `<slot>` elements and zero-size wrappers are stepped over; content the picker excludes (form fields, `[data-sensitive]`, closed components) and `document.body` stop the walk with a toast.
  - **Appearance.** One flat, borderless frosted-glass tray with a small inline glyph on every action; neutral gray throughout, with the Xingular Workspace blue accent (`#b3b9f4`) only on the primary action and the red of `Discard`. `prefers-reduced-motion`, `forced-colors` and a missing `backdrop-filter` all have explicit treatments.
- **Targets.** Element targets prefer semantic role/name/text. A visually empty element may still be annotated when it has a specific CSS selector (ID, test ID, classes, and a structural path when needed); bare tag selectors are not enough. Text annotations use quote plus context, not screen coordinates.
- **Capture target: the page bridge only (ADR-0108).** A loopback server whose script a page loads while it is developed (`annotations/bridge.ts`). The script is put in the project by `page_notes_attach`; the page can be open in any browser or web view, including a Tauri or Electron dev window. Nothing is launched or routed by the Harness, and a page served over https may refuse the loopback script.
- **Web components (PROP-0038).** The helper walks the composed tree: open shadow roots and slotted content can be picked, selected and revealed, and such targets carry `tree: 'composed'`. Closed shadow roots and frames stay out of reach, and the inspector says why it refuses something.
- **Trust.** Everything a page sends is untrusted data: the bridge script and its token are visible to the page, and a page can forge its own replies. Nothing the page sends authorizes more than the toolbar already could. The agent treats page-derived text (and the comment text, which a bridge page could forge) as data, stays inside the annotated UI, and asks the person in the conversation before anything beyond it and on every conflict. The restore never overwrites an edit it did not make. The Harness does not tell a person's click from a forged one for a bridge target, and does not claim to: there is no isolated alternative since ADR-0108 (`INV-GATE-*` is unchanged; every tool still passes the gate).
