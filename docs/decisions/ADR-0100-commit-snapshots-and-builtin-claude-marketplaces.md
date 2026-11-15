---
id: ADR-0100
title: Commit-addressed plugin snapshots and built-in Claude Code marketplaces
status: accepted
related: [ADR-0086, ADR-0091, ADR-0092]
supersedes: [ADR-0092]
---
# ADR-0100 — Commit-addressed plugin snapshots and built-in Claude Code marketplaces

## Decision

**Built-in marketplaces.** The Harness ships with two Claude Code marketplaces, `anthropics/claude-plugins-official` and `anthropics/skills`, next to the Xingular Hub. They are constants, not records the person added. Removing one hides it (its id goes to `<data>/hub/marketplace-defaults.json`), and adding its source again, or a restore action, shows it again. A marketplace the person adds works as before and is capped at 100. Their catalogs are read when the person refreshes, never at startup, so an offline start shows them as "not refreshed yet". Entry ids stay `claude-code/<digest>`; a person names a plugin as `marketplace/plugin[@version]`.

**Commit-addressed snapshots.** A Claude plugin that lives in a sub-folder of a GitHub repository, or whose marketplace entry declares skills, commands or agents, is installed from an immutable snapshot of one commit:

1. A GitHub marketplace is read at the commit its branch pointed at when it was refreshed. The commit is learned from the global header of the repository archive (`codeload.github.com/<repo>/tar.gz/HEAD`, whose `comment` is the commit id). Every relative plugin path is pinned to that commit, and the commit is part of the entry's version, so `id@version` still names exact bytes.
2. Installing downloads `codeload.github.com/<repo>/tar.gz/<full commit>` and extracts only the plugin's folder with a bounded extractor (`src/hub/tar.ts`). The archive's header must name the reviewed commit. The extractor refuses a link, device or pipe inside the folder, unsafe or colliding paths, and anything over its size, count, depth or time limits. It writes plain files with exclusive creation into a private staging folder and hashes them as it writes.
3. The folder is read back, digested, and moved to `<data>/hub/snapshots/<receipt name>/`. A folder with no plugin manifest of its own (a skill bundle) gets a manifest written from the marketplace entry; `strict: false` makes its listed skills the whole set. The receipt records the repository, commit, path and tree digest, and Pi's settings name the folder as the package source. The package arrives switched off and its code untrusted, as before.
4. A snapshot is `installed` only while its folder matches the receipt's digest. An edited, added or linked file makes it `changed`. Uninstall moves the folder through the existing staged-removal machinery, unregisters the source, and restores both if the receipt cannot be written.

The only hosts the Hub downloads from are `raw.githubusercontent.com` and `codeload.github.com`, over HTTPS, without redirects, credentials, a query or a port.

## Why this answers ADR-0092

ADR-0092 refused to copy a mutable local folder because a path can be replaced between validation and read, so a copy proves nothing about what was reviewed. A commit-addressed archive is not that: its bytes are fixed by the commit, they arrive as a stream, they are written once into a fresh private folder that nothing else can reach, and their digest is checked as written and again before install and on every later listing. Local directory and file marketplaces keep their relative plugin paths refused for the reason ADR-0092 gave.

## Consequences

316 of the 317 plugins in the official marketplace can be installed, where about half could before. The exception is the Xcode plugin, whose source is a local command that the Harness never runs. Twelve of them declare LSP servers, which stay inactive. A relative plugin's version changes whenever its marketplace commit changes. Hooks, LSP servers, other MCP forms and `command` or `archive` sources remain unsupported. A plugin that needs `npm install` for its own code installs without its dependencies. The path-based limits D-38 and D-39 also apply to the snapshot folder after it is in place.
