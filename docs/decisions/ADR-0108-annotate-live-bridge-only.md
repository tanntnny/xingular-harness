# ADR-0108: Annotate live captures through the page bridge only

## Decision

Annotate live has one capture target, the **page bridge**: a page that loads the loopback bridge script (`annotations/bridge.ts`). The agent puts the script in the project with `page_notes_attach` (`detect`, then `inject` into the entry file) and the person opens the dev page in any browser or web view. The `web` target (an isolated capture browser) and the `cdp` target (a DevTools port, with page discovery and app launch) are removed, with their server methods (`annotations.capture.discover`, `discoverPages`, `launch`, `open`), the `annotate_live_discover_pages` tool, and the `web`, `cdp` and `endpoint` fields of `annotate_live_open`.

`annotate_live_open` takes an optional `pageId` only. It starts the bridge and **waits** (45 s by default, and until the run is stopped) for a page to connect. One connected page is used without asking. Several come back as a list; the agent asks the person once and calls again with the chosen `pageId`. No page after the wait is an error that tells the agent to ask the person to open or reload the dev page. The agent injects into the one candidate entry file without asking, and asks only when there are several candidates or none.

The App adds no capture surface of its own. `/annotate:` is the only entry point there too; its website tabs show the toolbar only when the page they open loaded the bridge script, like any other browser. A Tauri or Electron dev project shows it in its own window, never in the App's tabs.

## Reason

Three target kinds made the agent ask the person which mechanism and which page to use, even when exactly one page was connected. The bridge needs no flags on the person's browser or app, works in every web view, and its flow can be fully automatic. A page that is not connected is something the person can fix in one step (open or reload), so the agent waits instead of asking.

## Consequences

The stronger assurance of the capture browser, where the helper ran in an isolated script world the page could not reach, is gone. The Harness cannot tell a person's click from a script the page runs, and the toolbar's script and token are visible to the page. This was already true of every bridge target, and the mitigations in ADR-0106 apply to all captures: page text is data, the agent stays in the annotated UI and asks before going beyond it, and the restore never overwrites an edit it did not make.

Apps that cannot load a script tag cannot be annotated. A page served over https may refuse a script or request to the loopback address. `page_notes_attach` edits the person's source file between `xagent:annotate` markers and removes it on `cleanup` and at exit; a crash can leave the block in the file.

`annotations.capture.*` loses four methods and the `kind` choice of `attach`; `NoteApp.kind` is `bridge` (stored `cdp` values still read back); the public types `CaptureTargetSpec` and `LivePageTarget` narrow to the bridge. This supersedes the target-selection paragraph of ADR-0106 and the choose-even-for-one rule of ADR-0102, and the "use the capture browser" consequence of ADR-0106.
