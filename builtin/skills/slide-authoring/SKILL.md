---
name: slide-authoring
description: Create, edit and review structured slide artifacts with reusable layouts.
---

# Slide authoring

1. Establish the audience, purpose, sources and desired length from the request. Outline a narrative before writing a deck; keep each slide focused on one idea. Do not invent facts, citations or images.
2. Read an existing artifact before editing, including its current revision and open comments. Use `artifact_create` or `artifact_update` with a structured `deck.json` as described by the artifact tool's format guidance. Use a named theme and a suitable built-in layout before reaching for custom positioned elements. Preserve slide and element IDs when editing existing material.
3. Use local artifact assets with meaningful alternative text. Cite source material in the slide's source fields and put presenter-only context in notes. For custom content use the validated element types and percentage bounds; never insert executable markup. `fit: cover` fills the frame in the editor and in PDF, but PowerPoint fits the whole image inside its box; prefer `contain` when the deck will be edited in PowerPoint.
4. Check slide ordering, data, spelling, readable density, asset references and content against the request. Save with the revision read at the start; if it conflicts, reread and reapply the edit rather than overwriting another person's changes.
5. Render and review representative slides, checking overflow, contrast, cropping and presentation. Revise any problems. If a visual review or an export cannot be performed, say so rather than claiming it succeeded. PPTX and other exports may have documented fidelity limits; check the offered format labels before promising editable results.
