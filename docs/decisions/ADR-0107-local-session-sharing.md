# ADR-0107: Local session sharing with scoped credentials

## Decision

A trusted host or terminal may grant a native local client access to one explicitly selected live
conversation. The Harness owns an ephemeral loopback HTTP listener and in-memory random credentials,
separate from the privileged host socket and phone pairing. The listener exposes only projected
history and events, messages, interruption and current decisions through the existing live-session
port. It cannot register or replace a host. Grants end on revocation, live-session end, data-root
change or shutdown. The terminal copies credentials only on explicit request.

The endpoint rejects browser Origin headers, DNS-rebinding Host values, unrecognized methods and
slash or shell commands. Approval through it is one-time, never a standing permission. Native
clients must protect their bearer credential; a same-user process which obtains it has the grant's
authority. See architecture page 10 for the wire contract and page 15 for the shared projections.

## Consequences

Native clients can join a conversation without controlling the daemon or changing the original
host. They poll bounded event buffers and resnapshot when they fall behind. The original host retains
its policy and ownership. This mechanism does not authenticate same-user processes and does not
replace a person-owned host sharing UI or prove that any host has implemented one.
