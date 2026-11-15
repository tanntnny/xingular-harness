# ADR-0105: Bundled tldraw connector

## Decision

The optional, default-off `tldraw` built-in plugin owns a skill and a virtual stdio MCP connection. Both surfaces use the existing plugin attachment store and connected-apps broker. The run freezes the connection and skill contributions; attachment and policy are rechecked before a call. Every MCP operation requires approval. The broker exposes only `tldraw_read`, `tldraw_list`, `tldraw_search` and `tldraw_get_shapes`; the upstream mutation tools are excluded because they can create invalid shapes and indexes.

The Harness pins the community `@talhaorak/tldraw-mcp` runtime and `@kitschpatrol/tldraw-cli` exporter as optional npm dependencies. Normal installation supplies them without a separate global installation. No discovery, attachment or tool call downloads software. Missing optional packages and an absent Puppeteer browser are reported rather than silently installed. The existing Hub-owned skill is not deleted or modified; the built-in skill takes precedence over discovered skills when selected.

## Consequences

The local MCP process runs with the operating-system user's permissions and accepts absolute paths outside its default folder. Its validation checks basic file structure rather than the full tldraw schema, and its search and page filtering can omit nested shapes. The exporter's Node requirements are stricter than the Harness's minimum, and installations with lifecycle scripts disabled may lack the browser. The optional packages and bundled transitive code add maintenance, supply-chain and licensing obligations; versions are pinned and require review when updated.
