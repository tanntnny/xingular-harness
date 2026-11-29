---
name: excalidraw-authoring
description: Draw and edit whiteboards (Excalidraw scenes) with labelled shapes and arrows that are bound to their shapes.
---

# Whiteboard authoring

A whiteboard is one `scene.excalidraw` file: plain JSON with an `elements` array. Read it with `artifact_read` (path `scene.excalidraw`) before editing, and save with `artifact_update` passing the revision you read as `expected_revision`. Keep every `id` unique, and keep the ids of elements you are not changing.

1. Plan before writing JSON. List the boxes and the connections between them, then give each box an `x`, `y`, `width` and `height` on a simple grid (for example 200 × 100 boxes with 120 px gaps).
2. Draw each box as a `rectangle`, `ellipse` or `diamond`. Put its label in a separate `text` element whose `containerId` is the box's `id`, and list that text in the box's `boundElements` as `{ "id": "<text id>", "type": "text" }`. Keep the text's `x`, `y` inside the box.
3. Draw every connection as an `arrow` element. Never write an arrow character (`→ ← ↑ ↓ ⇒ ⟶`) as text in place of an arrow. The artifact tools refuse a write whose text element holds only arrow characters, and an arrow with no points, so fix the element and write again.
4. Bind each arrow to its two shapes. Use the arrow recipe below. An unbound arrow still draws, but it stops following its shapes when they move, so do not leave bindings out.
5. Check the scene before you finish. Every `startBinding` and `endBinding` names an element that exists. Every bound shape lists the arrow in its `boundElements`. Every `text` with a `containerId` names a container that exists. Arrows have at least two points.
6. Save with `expected_revision`. If the save conflicts, the person changed the board: read it again and apply your change to their version. Do not overwrite their edits.
7. Report what you drew in terms the person can check (for example, "three boxes, two arrows from Intake to Review"). You cannot see the rendered board, so say that you checked the structure rather than the picture.

## Arrow recipe

An arrow runs from a start point to an end point. Put both endpoints on the edges of the shapes it joins: the right middle of the source to the left middle of the target. Then the arrow looks right even if Excalidraw re-computes the bindings.

- `x`, `y`: the start point in scene coordinates.
- `points`: `[[0, 0], [dx, dy]]`, relative to `x`, `y`, where `dx` and `dy` are the end point minus the start point.
- `width` and `height`: the absolute values of `dx` and `dy`.
- `startBinding` / `endBinding`: `{ "elementId": "<shape id>", "focus": 0, "gap": 4 }`, or `null` for a free end.
- `endArrowhead`: `"arrow"`. `startArrowhead`: `null`. `elbowed`: `false`. `lastCommittedPoint`: `null`.
- Add `{ "id": "<arrow id>", "type": "arrow" }` to the `boundElements` of each shape it binds to.

Example: box `box-a` at (100, 100) sized 200 × 100, and box `box-b` at (420, 100) sized 200 × 100. The arrow starts at box-a's right middle (300, 150) and ends at box-b's left middle (420, 150):

```json
{
  "id": "arrow-1", "type": "arrow",
  "x": 300, "y": 150, "width": 120, "height": 0,
  "points": [[0, 0], [120, 0]],
  "startBinding": { "elementId": "box-a", "focus": 0, "gap": 4 },
  "endBinding": { "elementId": "box-b", "focus": 0, "gap": 4 },
  "startArrowhead": null, "endArrowhead": "arrow", "elbowed": false, "lastCommittedPoint": null,
  "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid",
  "strokeWidth": 2, "strokeStyle": "solid", "roughness": 1, "opacity": 100,
  "groupIds": [], "frameId": null, "roundness": null,
  "seed": 1234567, "version": 1, "versionNonce": 7654321, "index": null,
  "isDeleted": false, "boundElements": null, "updated": 1760000000000, "link": null, "locked": false
}
```

The shapes it binds to list the arrow in `boundElements`, for example `box-a` has `{ "id": "arrow-1", "type": "arrow" }`.

## Examples

`examples/INDEX.md` lists 23 real diagrams in `examples/patterns/` and six deliberately broken scenes in `examples/anti-patterns/`. Read them from this skill's folder, the path the skill loader reports, not from the working folder.

- Before you draw, read the index, choose the pattern closest to the request (architecture, flow, sequence, schema, loop) and open that file. Copy its structure: how boxes hold labels, how arrows bind to both ends, how elbows turn. Do not copy its content.
- Before you save, compare your scene with the anti-patterns. `01` and `02` are refused by the artifact tools. `03` to `06` pass the tools but break the picture: unbound arrows that do not follow their shapes, bindings to missing ids, labels that are not inside their shapes, and shared ids. Avoid each one.

## Every element

Each element needs `id`, `type`, `x`, `y`, `width`, `height`, `angle` (0), `strokeColor`, `backgroundColor`, `fillStyle`, `strokeWidth`, `strokeStyle`, `roughness` (1), `opacity` (100), `groupIds` (`[]`), `frameId` (`null`), `roundness`, `seed`, `version` (1), `versionNonce`, `index` (`null`), `isDeleted` (`false`), `boundElements`, `updated` (a millisecond timestamp), `link` (`null`) and `locked` (`false`). Use random integers for `seed` and `versionNonce`.

A `text` element also needs `text`, `originalText` (the same string), `fontSize` (20), `fontFamily` (`5` for the hand-drawn Excalifont, `2` for Helvetica), `textAlign` (`"center"`), `verticalAlign` (`"middle"`), `containerId`, `autoResize` (`true`) and `lineHeight` (`1.25`).

## Layout and content

- Keep labels short. Long text goes in a box that is wide enough, or in a separate note, not in a line that runs off the edge.
- Use a few colours with a purpose, such as one colour for a category. Do not colour every element.
- Do not add images unless the person gave them to you as artifact assets. Do not put scripts, HTML or links in text.
- Use the shared element types only. Do not invent element types.
