# ADR-0099: Update detection follows the running version's npm channel

## Decision

The Harness checks whether npm has a newer `@xingular/harness` and says so; installing stays a
person's action.

**Channel.** A version with an `-unstable` prerelease follows npm's `unstable` dist-tag; any other
version follows `latest`. Only a newer version on the same channel counts. The two channels do not
share an order (the 1.x line is a reset below older 2.x–5.x development versions), so comparing
across them would offer a "newer" version that is older or a different line.

**Check.** One request to the registry's dist-tags document
(`/-/package/@xingular%2fharness/dist-tags`), three seconds at most, with a generic user agent. The
answer is cached in `<stateDir>/update-check.json` for a day; `/update`, `xagent update` and
`update.status { fresh: true }` ask again. Any failure is `unknown`, never an error, and never delays
startup: the terminal asks after its first screen.

**Off switches.** `XINGULAR_HARNESS_NO_UPDATE_CHECK=1`, a set `CI`, and a source checkout (a `.git`
folder beside `package.json`) report `disabled`. `XINGULAR_HARNESS_UPDATE_REGISTRY` names another
registry (a mirror or a test server) and, being explicit, also checks from a checkout.

**Installing is not a protocol method.** `update.status` is read-only. A global npm install changes
the person's machine outside any session, so only the person starts it: `/update` (after a
confirmation) or `xagent update` (after a prompt), each running `npm install -g
@xingular/harness@<exact version>` in the person's own terminal process, never in the long-lived
harness, whose environment may differ. No model tool and no host can trigger it. After an install the
running harness is the old one until the windows reopen; the daemon client already replaces a daemon
of another version when nothing uses it (ADR-0083).

## Consequences

The App bundles its own Harness, so it reports the status (a Settings banner and `/update` in chat)
and cannot install; a new App build carries the update. App self-update is a separate decision.

One registry request a day per state directory reveals to npm that this version is in use. The opt-out
covers people who do not want that.
