# ADR-0095: Native desktop control

## Decision

Desktop control becomes a Harness-native, optional built-in plugin (`desktop`, ADR-0094) built on the `agent-desktop` program, instead of a host-backed tool only the App can supply. It supersedes the approved-window stance of ADR-0050 for the Harness's own tools.

The program comes from the pinned npm package, which already contains the native binary and the macOS helper. The Harness checks both against SHA-256 digests pinned for that exact version and runs them directly, as the package's own launcher would; the install script never runs and nothing is downloaded. Only macOS is supported until the others are verified.

Approval is per application, by bundle id, asked as a question card the first time a reply uses it and optionally remembered on the device. Terminals, System Settings, the keychain, the password manager and script editors can never be approved, because a click there would run commands outside the file and shell boundaries or change what the machine allows. Actions that send, spend, delete or change an account, and the Return key, need a fresh human decision. Only the headless accessibility action is used: no physical input, no forced shortcuts, no sessions or traces. Everything the program prints reaches the model as untrusted data.

## Consequences

The terminal and the App share one capability, and the host-backed gap recorded as PAR-007 narrows to the App still carrying its own bridge. Window-level confinement is not claimed: ADR-0050's single-window capture is replaced by per-app approval, because the program scopes by app and window id but the Harness cannot prove what else is visible. Accessibility is granted to the application that launches the Harness, which may not be the terminal in use when the long-lived daemon started it; readiness text says so. Screenshots persist in session history like browser screenshots. The unregistered `computer/` interaction, approval-transaction and terminal-capture modules are removed; `computer/screenshot.ts` (a public export) stays for hosts that supply their own tools and is deprecated. `INV-BND-2` no longer lists "computer use" as an application concept; it now names the App's native bridge.
