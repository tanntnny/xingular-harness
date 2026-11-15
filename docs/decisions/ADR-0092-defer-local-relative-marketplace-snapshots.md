---
id: ADR-0092
title: Defer arbitrary local relative marketplace plugin snapshots
status: superseded
superseded_by: ADR-0100
related: [ADR-0091]
---
> Superseded by [ADR-0100](ADR-0100-commit-snapshots-and-builtin-claude-marketplaces.md) for plugins from GitHub marketplaces. Local directory and file marketplaces still refuse relative plugin paths for the reason below.

# ADR-0092 — Defer arbitrary local relative marketplace plugin snapshots

## Decision

Claude marketplaces may be imported from a local directory or manifest, but the Harness refuses to install a plugin whose source is a relative local path unless the existing narrowly supported source is a repository-root plugin in a GitHub marketplace pinned to a full commit. The marketplace entry remains inspectable and explains the limitation; failed installation creates no package configuration or receipt.

Do not capture an arbitrary mutable local folder by walking and copying ordinary paths. A source can replace a path or symlink between validation and read, so a successful copy would not prove which bytes the person reviewed. Portable Node path operations do not provide the descriptor-relative traversal needed to close that race.

Reconsider local-path installation only with descriptor-relative traversal or an equivalent native snapshot backend. The implementation must capture bounded regular files without following links, bind review to the exact snapshot digest, install from that immutable managed snapshot, and make cleanup and crash recovery receipt-owned. Until then, exact-version npm entries and supported full-commit GitHub entries remain available.

## Consequences

Local marketplace metadata can still be cached and reviewed, and supported entries continue to install through Hub. Common relative plugin paths are reported as unsupported and must not be copied or executed. Claude compatibility remains partial.
