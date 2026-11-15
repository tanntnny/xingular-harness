# ADR-0111: A shared artifact store, separate from files

## Decision

An artifact is a typed, versioned object that a person and an agent both edit: a document, a
deck, a sheet, a design canvas, a data card, a whiteboard or a web page. Artifacts live in one
store shared by every conversation, at `<data root>/artifact-store/<id>/`, owned by
`src/artifacts/`. They are not files in a project and not entries in the host's files vault.

- **One interface.** Server methods, model tools and the terminal reach the store only through
  `ArtifactStore` (`artifacts/store.ts`). `LocalArtifactStore` is the only implementation. The
  interface is asynchronous, ids are UUIDs, revisions are content hashes, and a record carries
  `owner` and `sharedWith`, so a remote store can replace the local one without changing callers.
- **Text formats.** Each type's content is text an agent can write and a terminal can show
  (`artifacts/types.ts`): Markdown, HTML, and small JSON files. Binary assets sit beside them.
- **Revisions, not overwrites.** Every write is a new immutable revision; content is stored once
  per hash. A write names the revision it was made from, and a different head is a `conflict`.
  The last 200 revisions are kept.
- **Validated on write.** A revision that its type cannot open is refused and nothing changes.
- **Comments are data.** Threads are stored with the artifact; an agent reads the open ones through
  `artifact_read` and replies or resolves through `artifact_comment`.
- **Rendered cards are Data artifacts.** `render_ui` saves its card to the store. Cards an earlier
  version kept as `.openui` files in the vault are copied in once; the vault files are left alone.

## Consequences

`artifact-store/` is a new top-level folder in the data root (page 12), and `artifacts.*` are new
server methods (page 10). The model gains five tools (`artifact_list`, `artifact_read`,
`artifact_create`, `artifact_update`, `artifact_comment`) in every session with harness tools, which
lengthens the tool list of each request. `office_write_*` still writes `.docx`, `.xlsx` and `.pptx`
files; those remain files. The store has no derived index: a list reads each record, which is
adequate for hundreds of artifacts and should be revisited beyond that.

The name `artifacts/` was not used for the folder because a host already keeps approval
screenshots under `<data root>/artifacts/screenshots/`, and a folder has one owner (`INV-STO-3`).

A person asking an agent to change an artifact sends an ordinary message that names the artifact,
its revision and the selection. No session parameter was added for it.
