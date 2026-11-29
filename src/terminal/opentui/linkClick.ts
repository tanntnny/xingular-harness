export interface ClickPoint {
  x: number
  y: number
}

/**
 * Whether a release may open a link rather than end a drag selection.
 *
 * OpenTUI starts a text selection on every press over selectable Markdown and reports the release
 * as dragging, so the release's own `isDragging` cannot tell a click from a drag. The first drag
 * report after the press can: a click produces none, and a drag moves within or beyond the cell.
 */
export function opensLinkOnRelease(dragStart: ClickPoint | null, release: ClickPoint): boolean {
  if (!dragStart) return true
  return Math.abs(dragStart.x - release.x) <= 1 && Math.abs(dragStart.y - release.y) <= 1
}
