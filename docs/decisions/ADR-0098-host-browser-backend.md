# ADR-0098: A host may supply the browser a run drives

## Decision

`HarnessOptions.browserHost` lets an embedding application give a run its own browser, one a person already uses (the App's built-in browser). `BrowserBackendSelection` gains `host`. The host is a function from a world context to a `RemoteBrowser`: an object that answers the named operations the connected Brave extension already answers (`tabs.list`, `tabs.create`, `page.snapshot`, `page.element`, …) with `{ ok, value | error }`.

**One implementation of the safety rules.** The host browser runs through `RemoteBrowserSession`, the class `BraveBrowserSession` now extends, and through the same `browserTools`. Snapshot-scoped refs, refusal of password, card and one-time-code fields, fresh approval for consequential actions with revalidation afterwards, and "a person present" are therefore the Harness's, not each host's. A host cannot weaken them, because it only moves bytes. We did not add a second tool set for hosts, and we did not let a host register `browser_*` tools of its own: the first tool of a name wins, so those would have been silently dropped, and they would have had to repeat the gate.

**Default, not override.** While `browser.json` holds no saved backend, a host that supplies a browser is the default. Once a person chooses `isolated` or `brave`, that choice is final, and the host is not asked. If a person chooses `host` and no host is connected (the terminal, a diagnostic run) every `browser_*` call refuses before any effect; nothing switches to another browser (`INV-PAR-3`). A diagnostic probe never uses the host's browser.

**Tab ids.** A host tab is `w` plus its number, so ids from two backends never collide in one transcript.

**Not covered.** Daemon mode (`DaemonLaunch`) carries data only and cannot carry the host function, so a daemon run keeps the isolated browser. A host that wants the daemon to drive its browser needs a hub method for `RemoteBrowser.request`; that is not designed here.

## Consequences

The terminal keeps the isolated Chromium browser as its surface. The host's browser is a host-backed capability in the sense of `INV-PAR-3`. The earlier "native WebKit provider" that refused refs, snapshots and key presses is superseded for hosts that use this option: such a host implements the refs itself.
