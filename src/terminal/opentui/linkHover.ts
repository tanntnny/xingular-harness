import { displayPath, formatLinkLocation, type LinkLocation, type LinkTarget } from '../../core/linkTarget'

export { displayPath }

/** A link's cells in one row: columns `start` up to, not including, `end`. */
export interface LinkRow {
  y: number
  start: number
  end: number
}

// OpenTUI keeps a cell's hyperlink id in the attribute bits above the eight style bits.
const LINK_ID_SHIFT = 8
const LINK_ID_MASK = 0xffffff
const INVERSE = 1 << 5
/** A wrapped link rarely spans more rows than this; the limit keeps a repeated address from merging blocks. */
const MAX_ROWS = 8

export function linkIdOf(attributes: number): number {
  return (attributes >>> LINK_ID_SHIFT) & LINK_ID_MASK
}

function runsInRow(width: number, y: number, id: number, idAt: (x: number, y: number) => number): LinkRow[] {
  const runs: LinkRow[] = []
  let start = -1
  for (let x = 0; x <= width; x++) {
    const inside = x < width && idAt(x, y) === id
    if (inside && start < 0) start = x
    if (!inside && start >= 0) {
      runs.push({ y, start, end: x })
      start = -1
    }
  }
  return runs
}

/**
 * The cells of the link under (x, y): its run in that row, and where the link wrapped, the last run
 * of the row above and the first run of the row below. Returns nothing when no link is there.
 */
export function linkRun(width: number, height: number, idAt: (x: number, y: number) => number, x: number, y: number): LinkRow[] {
  if (x < 0 || y < 0 || x >= width || y >= height) return []
  const id = idAt(x, y)
  if (!id) return []
  const own = runsInRow(width, y, id, idAt)
  const index = own.findIndex(run => x >= run.start && x < run.end)
  if (index < 0) return []
  const rows: LinkRow[] = [own[index]!]
  // A link continues into the row above only from that row's last run, and only when this is the
  // first run of its own row; the same holds downward.
  let first = index === 0
  for (let row = y - 1; first && row >= 0 && rows.length < MAX_ROWS; row--) {
    const runs = runsInRow(width, row, id, idAt)
    if (!runs.length) break
    rows.unshift(runs.at(-1)!)
    first = runs.length === 1
  }
  let last = index === own.length - 1
  for (let row = y + 1; last && row < height && rows.length < MAX_ROWS; row++) {
    const runs = runsInRow(width, row, id, idAt)
    if (!runs.length) break
    rows.push(runs[0]!)
    last = runs.length === 1
  }
  return rows
}

/**
 * Draws the hovered link as one solid block by inverting its cells in a finished frame. Returns
 * false when the cell no longer holds that link (the transcript moved under the pointer).
 */
export function paintLinkHover(cells: { width: number; height: number; attributes: Uint32Array }, x: number, y: number, id: number): boolean {
  const idAt = (column: number, row: number) => linkIdOf(cells.attributes[row * cells.width + column] ?? 0)
  if (x < 0 || y < 0 || x >= cells.width || y >= cells.height || idAt(x, y) !== id) return false
  for (const row of linkRun(cells.width, cells.height, idAt, x, y)) {
    for (let column = row.start; column < row.end; column++) cells.attributes[row.y * cells.width + column]! |= INVERSE
  }
  return true
}

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`
}

/** The status-line hint for a hovered link: where it goes and what a click does. */
export function linkHint(target: LinkTarget | null, options: { cwd?: string | null; location?: LinkLocation | null; max?: number } = {}): string {
  const max = options.max ?? 72
  if (!target) return 'This link cannot be opened here'
  if (target.kind === 'web') {
    let shown = target.url
    try {
      const url = new URL(target.url)
      shown = `${url.host}${url.pathname === '/' ? '' : url.pathname}${url.search}`
    } catch { /* Shown as written. */ }
    return `↗ ${shorten(shown, max)} · click to open`
  }
  if (target.kind === 'mail') return `✉ ${shorten(target.address, max)} · click to write`
  const where = formatLinkLocation(options.location)
  const shown = `${displayPath(target.path, options.cwd)}${where}`
  return `↗ ${shorten(shown, max)} · click to open`
}

export const IMAGE_HINT = '↗ Image · click to open full size'
