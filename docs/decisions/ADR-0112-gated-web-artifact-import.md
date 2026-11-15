# ADR-0112: Gated import of generated web artifacts

## Decision

A model can copy a generated single HTML file into the shared artifact store with the distinct
write-classified `artifact_import_web` tool. Its source is an absolute path to an OS-readable
regular file, read once with a 5 MiB limit and strict UTF-8 decoding. The normal per-call gate,
policy and plan-mode restrictions apply before reading or writing; the source is never modified.
The imported file becomes `index.html`, and its contents do not travel in model tool arguments or
results. This is a copy into the store, not a link to a project file.

Creating requires a title. Updating requires a web artifact id and its expected revision; the
store refuses a stale head and creates a revision that contains only the imported `index.html`.
The same artifact events and store notifications as other writes are emitted. The tool is
registered in structured and terminal sessions through the artifacts capability. A person can
ask the terminal agent to import a file; existing artifact methods and the artifacts page remain
available for reading and editing the resulting artifact.

## Consequences

A policy can identify and deny the import separately from ordinary artifact writes. Like other
native reads, the source may be outside the workspace if the operating system permits reading it;
the import itself writes only to the Harness-owned store. The limit and the regular-file check
bound the import; it does not follow references or import additional assets. The web artifact's
existing preview isolation and validation remain responsible for rendering the HTML safely.
