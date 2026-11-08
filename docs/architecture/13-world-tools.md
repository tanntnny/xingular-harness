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

The App owns its shared WebKit browser UI, private/shared tab policy, selected-file uploads,
windows and the native computer bridge. These application objects do not enter the Harness.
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
  Always allow, Deny; a question card, so Full Permission cannot answer it). Always is kept on this
  device in `desktop.json`, which only a person writes. Terminals, System Settings, the keychain, the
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
  `desktop.config`, `desktop.approve` and `desktop.revoke` are person acts, not model tools.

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
host backend supports navigation, tab management, visible-text reads, page screenshots and
page-level scrolling without a ref. It does not support accessibility snapshots, snapshot refs or
ref-based click/type/select/scroll/screenshot, browser waits or keyboard presses. Native page
screenshot implementation and authorization checks are present, but live host capture acceptance
remains open.

For an unsupported operation the native provider returns an explicit `browser_unsupported` refusal
with “Nothing was done”; it never treats a snapshot ref as a selector and never silently switches to
another backend. The isolated Harness browser and Brave extension are separate device-selected
backends, not fallbacks for a host's native provider. The App's `browser_upload` remains its own
WebKit-only operation and is absent from the shared Brave tool set. A host plugin's `surfaces`
description labels its fallback and limits; it does not assert full browser parity.

Plugin ownership and the Foundation boundary are recorded in PROP-0012, ADR-0014 and PROP-0020.
World providers are assembled through `BuiltinPluginRegistry`; no eighth extension point is added.

An embedding host may set `browser: false` to disable the generic browser provider and its plugin
descriptor, then supply its own provider. `HarnessOptions.browserExtension` keeps the Harness-owned
Brave bridge available alongside that host provider. The App uses both options: its WebKit provider
remains separate, and Brave mode supplies `browserToolsForSession` from the Harness. Provider calls
are pinned to the selected backend and never fall through to another browser.

## Page notes (PROP-0017)

The `annotations` world part offers `page_notes_list` and `page_notes_read`, read-only, to SDK and
terminal sessions. It is separate from the browser part, so a host that sets `browser: false` keeps
it. A tool returns only notes a person shared with the calling session or agent; quoted page text
and element names are marked untrusted. Capture happens in a visible capture browser in the
terminal, or in a host's own web view running the same page helper (`annotations.pageScript`).

**Inspector, sending and app targets (PROP-0018, PROP-0048).**

- **Inspector.** In the page helper's inspector, hovering outlines a component and a click (or a drag over text) opens a comment popover inside the page, with two choices: Annotate and Annotate & send.
  - With a session, every note is shared with it at once and is pending (unsent) until sent.
  - `annotations/delivery.ts` sends all of a session's pending notes as one message, with the
    person's request last when given, and sends notes held back while the session was busy when its
    run ends, trying again while the session still answers busy.
  - The page-note tools are read-only. Only the person resolves a note.
- **Targets.** Element targets prefer semantic role/name/text. A visually empty element may still be
  annotated when it has a specific CSS selector (ID, test ID, classes, and a structural path when
  needed); bare tag selectors are not enough. Reveal checks for one live match and preserves any
  captured semantic/context evidence, otherwise reporting ambiguous or unresolved. Text annotations
  continue to use quote plus context, not screen coordinates.
- Besides the browser window, capture can use an app's own windows:
  - **DevTools port:** an app started with a DevTools port, on a loopback address only. It uses the app's existing windows, routes nothing, and never closes the app. `discover` probes loopback ports 9222–9230 and ports used before (a Node inspector is skipped); `launchApp` starts a program (the one inside a macOS `.app`) with `--remote-debugging-port` on a free loopback port and attaches. A started app keeps running.
  - **Page bridge:** a loopback server whose script an app loads while it is developed (`annotations/bridge.ts`), for web views without a DevTools port.
- **Web components (PROP-0038).** The helper walks the composed tree: open shadow roots and slotted content can be picked, selected and revealed, and such targets carry `tree: 'composed'`. Targets without it resolve by the document-only rules as before. Closed shadow roots and frames stay out of reach, and the inspector says why it refuses something.
- **Trust.** In Chromium targets the helper runs in an isolated script world, so the page cannot forge a comment. A send from the bridge, or from a host web view without isolation, waits for the person to confirm it.
