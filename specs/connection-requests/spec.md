# Connection requests

## Goal

A person can ask an agent for work that needs an outside service, such as "connect to the Roblox
Studio MCP", and the agent can ask them to connect that server instead of answering that it cannot
or sending them to a settings screen they were not told about. Nothing is added to the machine until
the person approves the exact command or address on a card.

See the [glossary](../GLOSSARY.md).

## Scope

- **In scope:** an attended agent asking a person to add one MCP server, the card it asks with, where
  an approved server is switched on, and the text the model gets back.
- **Out of scope:** installing the server's software, entering credentials, signing in, and changing
  an existing connection. Those stay the person's work in Capability → Connectors.

## Decisions

- **The request is a card, never prose.** It uses the Harness question card with
  `kind: 'capability'`, the same surface `request_capability` uses, so both hosts and the terminal
  show it with no new UI plumbing.
- **The model proposes; the person decides.** The model supplies a name and either an executable with
  its arguments (local) or an `https://` endpoint (remote). The card shows exactly what would run or
  be contacted, that the software is the agent's choice, and where it will be switched on.
- **No credential ever passes through the model.** A proposal carries names of environment values or
  headers at most. The tool refuses any field that would carry a value.
- **Refusals that save a card:** a name already in use, an executable that is not on `PATH`, a URL
  that is not `https://` (plain http only for this machine), and a malformed proposal are answered to
  the model, not asked of the person.
- **Scope is the narrowest one that keeps the work going:** the run's project, else its agent, else
  everywhere. The person can widen or narrow it in Capability → Connectors.
- **One real connection decides what is reported.** After the person chooses Connect, the server is
  added, switched on, and connected once; a server that will not start stays saved with its error, and
  the model is told both facts and carries on without it.
- **Attended use only.** The tool is offered to a person's own top-level reply in a run that already
  carries the connected-apps broker: not to unattended work, child runs, probes, or Plan mode (the
  plan gate refuses the call), and never for a run that could not use the connection.

## Intended behavior

### conn-request-01 — An agent asks, and the card shows what runs

A person's reply asks for a server that is not connected. The model calls `request_connection` with a
name, `kind`, and the command and arguments or the URL.

- **Check:** `src/sessions/connectionRequests.test.ts` — "is offered beside request_capability…";
  `src/tools/requestConnection.test.ts` — the card's command line, scope sentence, options
  `[Connect, Not now]`, `allowText: false`.

### conn-request-02 — Connect adds and tests the server; Not now adds nothing

Connect adds the connection, switches it on for the caller's scope, connects once, and reports the
tool count; the next reply can list and call those tools. Not now, no answer, or a refused proposal
adds nothing.

- **Check:** `src/mcp/requests.test.ts` — a real stdio MCP server: the saved record, its scope, its
  two tools, and a server that was added but did not start. `src/sessions/connectionRequests.test.ts`
  — the next reply calls `mcp_list_tools` and sees the server's tools.

### conn-request-03 — Nothing secret, nothing unrunnable, nothing twice

Credential-bearing fields are refused; a name in use, a missing executable and a plain-http remote
address are answered to the model without a card; the same server is asked about once per reply.

- **Check:** `src/tools/requestConnection.test.ts` — "never carries a credential…", "refuses a
  proposal a person could not read or run", "asks about one server only once in a reply".

## Where the seams are

| Piece | Where |
|---|---|
| The model's tool, validation and card text | `src/tools/requestConnection.ts` |
| Whether a proposal can be added, and adding it | `src/mcp/requests.ts` |
| Offered to attended replies only | `src/sessions/sessions.ts` (`canRequestConnection`, `capabilityPort`) |
| Its line in the prompt | `src/prompt/compile.ts` (`CAPABILITIES_GUIDANCE`) |
| Its name in the tool inventory | `src/tools/knownTools.ts`, `src/plugins/builtin.ts` |
| The person's side of the screen | `agent-app-electron`: the existing question card, the activity label, and the App Guide's Connectors page |
