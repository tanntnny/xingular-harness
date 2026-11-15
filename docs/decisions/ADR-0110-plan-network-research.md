# ADR-0110: Network research in plan-mode Bash

## Decision

Plan-mode Bash permits network access, including SSH, while retaining the OS-enforced local read-only filesystem scope and discarded per-command temporary directory. The prompt directs the agent to use network access only for research and not to change remote data. Full Permission and outside-scope requests do not widen local writes. Research subagents remain unable to run commands.

## Consequences

SSH and other network programs can change remote systems, contact local services, or disclose locally readable data. Prompt guidance is not an enforcement boundary for these effects. macOS allows the DNS lookup services needed for network research; Linux retains its isolated IPC and private `/run`. SSH authentication and host-key persistence depend on the environment and remain subject to the sandbox. Windows continues to refuse plan-mode Bash without a supported local write sandbox.

This supersedes the no-network and no-macOS-mach-services portions of ADR-0038 and PROP-0043; their remaining local write restrictions continue to apply.
