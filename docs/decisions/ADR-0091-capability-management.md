# ADR-0091: Capability management and Variant inspection

## Decision

Present Prompt, Plugins, Skills and MCPs as capability destinations. Plugin discovery, installed plugins and marketplace sources are views of one manager; receipt ownership stays in Hub. Imported marketplace metadata is inert. Installing never grants attachment or code trust, and plugin actions remain behind the existing Harness gate.

Variant management is a switchable built-in capability. Its page inspects all eight components and manages versions, refinements and an experience library; it does not edit component files. Disabling it hides its routes and refuses refinement mutations and experience-library writes, recovery and deletion. Experiences are recorded on adoption. Older entries remain in a separate archive for review and are not supplied to improvers; recovering an archived variant creates a new version and leaves the archive unchanged.

Claude Code marketplace and plugin formats are compatibility inputs to the Harness loader, not an alternate execution runtime. Supported forms and inactive features must be reported accurately; unrecognized code, hooks and command-based installation are not executed. Source and component support can grow only with bounded review, receipt ownership, and the existing attachment, trust and approval boundaries.

## Consequences

The terminal and hosts use Harness methods and shared records; hosts present those methods rather than writing records. A scope's latest saved version is distinct from each open conversation's pinned version. Adoption or restoring a head does not silently move an existing conversation. Marketplace removal does not uninstall its receipts. Compatibility is partial until each source and component is implemented and verified.

This decision supersedes earlier route examples in PROP-0036, PROP-0047 and PROP-0052: `/mcp` is the only MCP slash command, with no `/connections` alias; `/variant:` opens version management and `/variant:refine` runs refinement. Their prior route examples are historical.
