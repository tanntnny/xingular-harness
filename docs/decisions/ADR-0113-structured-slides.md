# ADR-0113: Structured slide artifacts

## Status

Accepted for the in-development artifact implementation.

## Context

HTML slide fragments are flexible but do not provide agents with a validated composition contract or stable identities for custom elements. Existing decks and their revisions must remain accessible.

## Decision

New slide artifacts store one versioned `deck.json` with named layouts, themes, notes, sources, local asset references and bounded non-executable custom elements. The Harness validates the model, renders inert HTML and supplies discovery, digest and export. Legacy HTML decks remain readable and editable. Conversion is explicit and previews a text-only approximation and fidelity warnings; callers preserve a separate legacy copy before saving with the expected revision.

Structured exports offer PDF via a local Chromium browser and editable PowerPoint via PptxGenJS. PDF runs the fixed HTML renderer without network access. PowerPoint uses editable text, shapes, tables and charts, but layout and type can reflow and images use contain fitting; unsupported image formats are reported. Legacy PowerPoint remains text-only. PDF availability depends on a local browser.

## Consequences

Hosts present the canonical model without independently saving generated HTML. Artifacts retain the store's revision and conflict behavior. Conversion does not guarantee fidelity or migrate HTML-selector comment anchors. Visual overflow detection and independent viewer checks remain necessary before claiming presentation fidelity.
