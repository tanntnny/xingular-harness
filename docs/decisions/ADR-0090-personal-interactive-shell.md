# ADR-0090: Person-owned interactive shells

## Decision

An interactive personal shell is a host-backed Harness capability, separate from agent Bash, model tools, run events and approval policy. The person controls it through `personalShell.status/create/attach/write/resize/close`. The host supplies `PersonalShellBackend` and owns its PTYs, process lifetime, isolation and bounded output retention. Attach polls ordered base64 PTY bytes using an opaque cursor and reports truncation and process exit. A null cursor starts at the earliest retained output. Hosts must not treat shell traffic as agent activity or make it available to models.

The in-process backend is optional; stdio `serve --host-personal-shell` forwards calls to its host. A shared daemon routes calls only to the originating connection registered with `personalShell: true`, and maps opaque shell identifiers to that connection until close, disconnect, or replacement. Without one, operations fail with `host_unavailable`; the standalone terminal reports unavailability in `/doctor` and `/tools`. No standalone PTY is started on the person's behalf.

## Consequences

The capability adds an eighth optional extension point. A host must explicitly implement a PTY backend and frontend, protect shell identifiers and traffic, bound its buffers, and preserve cursor order. Shell input is a person's direct action, not subject to the agent workspace sandbox; the host must make this distinction clear. No host implementation or cross-surface acceptance is claimed by this decision.
