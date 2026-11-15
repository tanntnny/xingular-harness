---
id: ADR-0114
title: A person can browse a project's files through the Harness
status: accepted
created: 2026-11-15
related: [ADR-0036, ADR-0032, FEAT-0008]
---
# ADR-0114 — A person can browse a project's files through the Harness

## Context and decision drivers

The App's code preset needs a file tree of the project, with breadcrumbs, search and file actions. A
person's file browsing is a capability: the terminal and the App must offer it through the same
methods (INV-PAR-1). Model tools already read and edit files, but they are gated per run and carry
approvals. A person clicking in a tree is not a run and needs no approval, yet it must not reach
outside the project.

## Decision

- The Harness owns a `files.*` capability for a registered project: `files.projects`, `files.list`,
  `files.read`, `files.write`, `files.create`, `files.rename`, `files.delete` and `files.search`. The
  terminal reaches the same table through `terminal.files.*`, and its `/files` page browses and reads.
- Requests name a **project id**, never a folder. The Harness resolves that project's folder from the
  registry and canonicalizes it. Every other path is relative to that folder.
- Containment: a target must stay inside the canonical folder after `..` and symlinks are resolved.
  Writes use `resolveWorkspaceWritePath`; reads and listings resolve the real path before checking it.
  A symlink is listed as a link and never followed by listing or search. Deleting a link removes the
  link, not its target.
- Limits: text reads are capped at 2 MiB; a larger file or a file with NUL bytes in its first 8 KiB is
  reported by size and never returned as text. Name search stops at 200 results or 20,000 visited
  entries and skips `.git` and `node_modules`.
- These are person actions. They are not model tools and do not appear in any run's tool set. No run,
  approval or per-call gate applies.
- Session folders are not browsed in this decision. A session without a project has no file tree yet.

## Consequences

- The terminal's `/files` page is read-only in this slice: it browses projects and folders and reads
  text. Writing, renaming, deleting and search are available to the App through the methods, and the
  terminal gap is recorded as PAR-026.
- A host cannot narrow which projects a person may browse beyond the registry. A host restriction would
  be a new extension point (INV-EXT-1) and needs its own decision.
- Writes to a project that lives under the data root (chat workspaces) are allowed, because the person
  owns that folder. Model writes stay gated by the run's workspace boundary.
