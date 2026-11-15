# 09 Accounts and connectors

## Purpose

**Accounts** are isolated Pi identities: each has its own agent folder, credentials, sessions and
history, so one person can use several providers and subscriptions without them mixing.
**Connectors** (connected apps) are MCP servers a session reaches through a broker, with scoped
access, approval of non-read calls, and redaction. The **Hub** installs exact catalog versions of
skills, prompts, rules and Pi packages.

## Components

| Type / function | Module | Role |
|---|---|---|
| `Accounts` | `accounts/accounts.ts` | Accounts and pools: `resolve`, `context`, `runtime`, `models`, `status`, sign-in (`loginStart`, `loginStatus`, `loginRespond`, `loginCancel`), `setApiKey`, `signOut`, terminal accounting. |
| `isolateProcess`, `ensureSharedDir`, `sharedDir` | `accounts/env.ts` | Isolated launch environments. |
| account store, audit | `accounts/store.ts` | The registry and audit log. |
| `SecretStore`, `secretKey`, `fileSecretStore`, `memorySecretStore` | `accounts/secrets.ts` | Where credentials live (page 01). |
| `ConnectedApps` | `mcp/service.ts` | The broker: `grant`, `session`, `expose`, `tools`, `revokeRun`, `callUnattended`, traces. |
| `Connections` | `mcp/connections.ts` | Saved connections, scopes, secrets, `redactEvent`, `scrub`. |
| `McpManager` | `mcp/manager.ts` | MCP clients. |
| OAuth | `mcp/oauth.ts` | Sign-in; an application's own registered clients (`AppOAuthClients`). |
| `Hub` | `hub/hub.ts`, `hub/schema.ts` | Catalog, preview, install, uninstall, receipts. |

## Contracts

- **Account folder.** Every Pi session gets its account's own agent folder
  (`PI_CODING_AGENT_DIR`) under the account state folder (`HarnessOptions.accountsDir`, by default
  `<state dir>/accounts/`). Settings, skills, prompts and instructions are shared through links to
  `_shared/pi/`; credentials, sessions and history stay in the account's own folder. The registry,
  the account folders and their shared settings are one identity: a launch that points
  `accountsDir` at another state's folder (`--account-state`) also uses that state's `SecretStore`,
  so both launches sign in as the same accounts.
- **Resolution.** A new session may name an account, a pool, or neither (the default). Once
  started, it stays on that account.
- **Sign-in progress** lives in the running process only. `accounts.loginStatus` recovers the
  current code or prompt with a revision; it is never written to account files.
- **Broker tools.** `mcp_list_tools` and `mcp_call_tool`. A connection reaches a session only if
  its scope allows the caller and the policy's `connections` keeps it. Calls that are not reads
  are approved through the gate. Each call's redacted result is traced in `mcp-context.json`.
- **Bundled REA connector.** The optional, initially disabled `rea` plugin supplies a virtual stdio connector through the broker. Its scoped plugin attachment and the run's frozen connector and contribution IDs must all allow access; every operation requires approval. It launches the pinned `rea-agents` runtime only when needed and uses its matching shipped skill. The plugin's timeout setting defaults to 450 seconds. The terminal Connections browser lists it even when disabled, with management through its owning plugin; this is an inventory projection, not a saved connection or a live-health check. The runtime reports a clear error when the REA package is absent or the Harness's Node version does not meet REA's stricter requirement.
- **Bundled tldraw connector.** The optional, initially disabled `tldraw` plugin supplies a virtual stdio connector and skill. Its scoped attachment and the run's frozen connector and skill must all allow access; every operation needs approval. The broker exposes only the four read tools: the upstream mutation tools can produce invalid records. The pinned local runtime is an optional Harness dependency, started only when needed. The server can access absolute paths outside its default directory with the user's OS permissions; its validation does not establish full tldraw schema correctness.
- **Workspace mutation approval.** A Workspace connector's `x_workspace_mutation_apply` consumes a fresh, unexpired preview bound to its session, run and connection, then requires a new explicit human decision for that exact call. Full Permission, saved grants and `readTools` cannot approve it. Read-only sessions cannot preview or apply. Denial consumes the preview. Other connector operations retain their existing approval behavior.
- **MCP deadlines.** Saved connections have a `callTimeoutSeconds` value from 1 to 1,800; old definitions default to 60 seconds. A client timeout does not prove that the server stopped or that an operation had no effects, and the broker does not automatically replay the call.
- **`apps.expose(tools)`** offers the application's own tools through the broker, which is how a
  terminal session reaches them.
- **Marketplace (`hub.*` API).** `hub.list`, `get`, `preview`, `install`, `uninstall`,
  `readDocument`, and `hub.marketplaces.add`, `refresh`, `remove`, `restoreDefaults`. Pi packages
  need an exact npm version or a full Git commit. Claude Code marketplaces (two built in, others
  added) list plugins that install as Pi packages or as commit-addressed snapshots held in
  `<data root>/hub/snapshots/` (ADR-0100). A name written `marketplace/plugin[@version]` resolves to
  one exact item. Documents are saved as
  inert JSON. The `/marketplace` view (also `/hub`) filters Community entries for display; the
  service and other callers retain the full catalog. Installed shows receipts from every channel and links
  to the matching local management surface. A configured package with no discoverable receipt-owned
  plugin is incomplete and remains manageable by its exact source. On page entry, cached/bundled
  content is shown before a remote refresh, and origin, refresh time and failure status remain visible
  (PROP-0047).

## Invariants

- **INV-ACC-1** Accounts are isolated. A session runs in its account's own Pi folder, never in
  `~/.pi`. The process drops inherited credential variables (`*_API_KEY`, `*_AUTH_TOKEN`,
  `*_OAUTH_TOKEN`, `*_ACCESS_TOKEN`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`)
  before any session starts.
- **INV-ACC-2** An account is never exchanged for another. A pinned session that cannot use its
  account fails. Changing account for a terminal is an explicit person's action that restarts
  the child.
- **INV-ACC-3** The harness never writes a secret to its own files; it asks the `SecretStore`.
  The default file store is owner-only (`0600`).
- **INV-ACC-4** A terminal's `/accounts` goes through the session socket's `accounts.*` calls, and
  every one needs the session's control key. A command the model runs in the shell cannot make
  an account change.
- **INV-ACC-5** A credential has one copy. A terminal's Pi keeps no `auth.json`: it reads its own
  account's credentials with `accounts.credentials.read`/`list`, and a refresh or sign-in holds the
  store's cross-process lock from `accounts.credentials.lease` to `accounts.credentials.commit`
  (`terminal/credentialStore.ts`, at most 20 seconds, then the lease lapses unchanged). Like every
  `accounts.*` call they need the control key, so the model's shell never sees a token. Two copies of
  a rotating refresh token, each under its own lock, let the second refresh send a spent token and
  fail with `invalid_grant`. An `auth.json` a terminal of an older version left is folded in under the
  lock, a newer stored token never replaced, and removed once no other process has a terminal on the
  account.
- **INV-MCP-1** Connector secrets live in the `SecretStore`; `connections.json` holds no secret.
  Run events and traces are redacted before they are stored or shown.
- **INV-MCP-2** A session reaches only the connections its scope and the policy allow, and loses
  them when its run ends (`revokeRun`).
- **INV-MCP-3** An application's OAuth client is usable only by a catalog entry it lists, and
  nothing of it is stored.
- **INV-MCP-4** Hub installation grants no attachment, trust, credential or permission. Writes
  are serialized; existing registry files are never overwritten; uninstall removes only the exact
  receipt's resources and revokes its attachment choices. Every removal route for a Hub-owned Pi
  package, including `plugins.remove`, goes through Hub's receipt-owning uninstall operation. A
  floating plugin-package update must not change a Hub-owned package; replacement uses an explicit
  exact catalog version (PROP-0047). Source matching prevents a same-named unrelated package from being removed or treated as receipt-owned.
  Receipt-owned document, registry and snapshot paths are anchored at the canonical data root and reject
  symbolic links encountered during path checks. A snapshot receipt owns one folder, named from the
  receipt, and is `installed` only while that folder matches its digest; uninstall unregisters its
  package source after the folder moves and restores both if it cannot finish. Uninstall stages these resources with recovery
  metadata before mutation; if rollback cannot finish, it retains the staging directory and reports
  its path for recovery. The checks and later operations use ordinary paths, so a same-user
  filesystem change can race validation and use. A process crash during staged uninstall can leave
  recovery data that must be restored manually; there is no automatic startup recovery. See known
  drift D-38.

## Data

```text
<state dir>/accounts/         registry, per-account Pi agent folders, _shared/pi/, audit log, per-account state (health, plan, limits)
<state dir>/accounts/<id>/choices.json  the model and effort last selected on that account
<state dir>/secrets.json      default SecretStore (owner-only)
<state dir>/connections.json  connected apps, no secrets
<state dir>/hub/catalog.json  catalog cache
<state dir>/hub/marketplaces/<id>.json  one marketplace's cached entries and the commit they were read at
<data root>/hub/              installed documents and provenance
<data root>/hub/marketplaces.json  marketplaces the person added
<data root>/hub/marketplace-defaults.json  built-in marketplaces the person hid
<data root>/hub/snapshots/<name>/  one installed Claude plugin snapshot per receipt
<data root>/runs/<id>/mcp-context.json
```

`choices.json` is the account's own model memory: it holds no credentials and is removed with the
account. A conversation this account cannot continue on the model in its history starts on this
selection, with its effort, skipping a model the account cannot authenticate; the terminal records
the start in the conversation, never in `choices.json`. Earlier releases stored one entry per mode;
the newest valid entry becomes this one selection, and the next save writes the flat shape. See
[ADR-0064](../decisions/ADR-0064-account-model-fallback-on-resume.md) and
[ADR-0087](../decisions/ADR-0087-one-model-and-effort-selection.md).

## Source map

`src/accounts/*.ts`, `src/mcp/*.ts`, `src/hub/*.ts`. Decision:
[ADR-0005](../decisions/ADR-0005-app-provided-oauth-clients.md).

## Account and connector diagnostics

`Accounts.inspect` reads credentials and a non-refreshing Pi model catalogue through a read-only
credential store. It never refreshes OAuth tokens or verifies a key over the network. `/doctor`
labels this local readiness. A selected live model probe sends one synthetic request, caps output
at 64 tokens, and records usage through the normal run writer. It never substitutes an account.
MCP live diagnostics connect and list tools on the selected scoped connector, without calling
connector tools or starting sign-in. Disposable grants and clients are closed afterwards.

## Provider limits (PROP-0042)

A limit reading says what a provider itself reported: a plan window, a credit balance, a rate
limit, or a configured organization limit. Three sources are used, in order:

1. **Response headers** on the account's own model requests. Each account runtime's providers are
   wrapped so `onResponse` sees status and headers; a terminal session's own runtime forwards only
   the limit-bearing headers to the parent over the control-key-protected session socket.
   `usage/limits/normalize.ts` understands `anthropic-ratelimit-*`, Anthropic unified plan windows,
   `x-codex-*` and `x-ratelimit-*`, plus `Retry-After` on a 429. Raw headers are never stored.
2. **The provider's own usage endpoint**, read with `Models.getAuth(provider)` so OAuth refresh
   stays in Pi's serialized credential path: OpenRouter `GET /api/v1/key`, DeepSeek
   `GET /user/balance`, Anthropic's organization `rate_limits` for an admin API key (configured
   limits, not usage), ChatGPT/Codex `GET https://chatgpt.com/backend-api/wham/usage`, and
   OpenCode Go `GET https://opencode.ai/zen/go/v1/usage`. A Codex request carries the account id
   from the access token's JWT claim; an OpenCode Go request carries the account's API key.
   The request is a bounded HTTPS GET that refuses redirects, caps its body, and never puts a
   credential in an error. An endpoint reading replaces every limit for that provider; a header
   reading only merges the windows it saw.
3. **Unavailable**, with a reason. No percentage is invented; local usage is shown instead.

Undocumented endpoints require the usage plugin's `experimentalProbes` setting. Readings are
cached for `refreshMinutes` (default 10) and refreshed on a page open or an explicit refresh, never
by a background timer. They are stored in the account's existing state (`limits`,
`providerLimits`), never in a new file, and no credential is written. A reading carries both `usedPercent` and the additive
`remainingPercent`. The Limits page is a centered dialog: each window is a label and reset line
above a quota-left bar, green at 50% or more left, amber from 20–49%, and red below 20%. It adds
the local seven-day ledger without a label, so a provider's zero reading and this app's own use
are not confused.

## Terminal connection setup

The unified browser exposes existing connection save/test/sign-in/sign-out/remove services through
private terminal controls (PROP-0013). New definitions are saved disabled. Saving does not connect,
sign in or approve tools. Secrets use masked fields and the existing secret store; snapshots omit
saved credential values and scrub connection errors/tool metadata. Hub documents remain inert until
a person explicitly chooses setup and completes the normal validated connection form.
