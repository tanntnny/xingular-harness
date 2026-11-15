// The one list every screen uses: an optional search box, rows under group headings, a `❯` gutter
// that marks the selected row, an optional status glyph, and aligned columns. The selected row is
// shown by the marker and an accent label, not by a filled bar.
import type { Theme } from '@earendil-works/pi-coding-agent'
import { fuzzyFilter, matchesKey, parseColor, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEventResult } from '@earendil-works/pi-tui'

import { safeText } from './chrome'
import { GLYPH } from './glyphs'
import { SEARCH_FIELD_ROWS, SearchField, searchFieldRowsFor } from './search'
import { isPrimaryClick, type TerminalMouseInput } from './mouse'

export type RowTone = 'success' | 'warning' | 'error' | 'muted' | 'dim' | 'accent'

export interface ListLabelPart {
  text: string
  color?: string
  tone?: RowTone
}

/** A column after the label, such as a row's type or source. Columns line up across the visible rows. */
export interface ListCell {
  text: string
  /** Plain text when unset. */
  tone?: RowTone
  /** When a narrow terminal must drop a column, the lowest priority goes first. */
  priority?: number
}

export interface ListRow<T = unknown> {
  id: string
  label: string
  /** Optional colored spans for the label; the selected label keeps the accent. */
  labelParts?: readonly ListLabelPart[]
  /** Shown at the right edge, in `tone`. A row with `cells` shows those instead. */
  detail?: string
  /** An optional muted second line beneath the label. */
  subtitle?: string
  tone?: RowTone
  /** Rows with the same consecutive group share a heading (not shown while searching). */
  group?: string
  /** The heading's tone, read from the first row of its group: `warning` draws an attention heading. */
  groupTone?: RowTone
  /** A status mark in the glyph column, before the label. */
  glyph?: { char: string; tone: RowTone }
  /** Columns after the label, aligned across the visible rows. */
  cells?: readonly ListCell[]
  searchText?: string
  /** Shown dim, skipped by the arrow keys, never activated. */
  disabled?: boolean
  data?: T
}

export interface FilterListOptions<T> {
  theme: () => Theme
  rows?: readonly ListRow<T>[]
  /** Search is visible by default; use `never` only for a fixed, non-searchable choice list. */
  search?: 'always' | 'never'
  /** Rows the list may use; the search field is part of it. Defaults to what `render` is given. */
  limit?: () => number
  /** Blank lines between visible rows. */
  rowGap?: number
  empty?: string
  /** Short context included in the search row while a query is active. */
  searchContext?: (query: string) => string | undefined
  /** One already-styled row directly under the search box, such as a count line. */
  searchNote?: (width: number) => string | undefined
  onActivate?: (row: ListRow<T>) => void
  /** Space, while the search is empty. */
  onToggle?: (row: ListRow<T>) => void
  onCancel?: () => void
  /** A key the page owns, offered with the selected row before the search field sees it. */
  onKey?: (data: string, row: ListRow<T> | undefined) => boolean
  /** Whether the search box shows active. By default it is while the list is focused or has a query. */
  searchActive?: () => boolean
}

interface Entry<T> { row?: ListRow<T>; heading?: string; tone?: RowTone; spacer?: true }

/** Columns: the gutter, the label, then cells. A cell shrinks before the label gives up its share. */
const GUTTER = 2
const MIN_NAME = 12
const NAME_SHARE = 0.4
const CELL_CAP = 14
const MIN_LAST_CELL = 8

interface Layout {
  /** Width of the glyph column: 0 when no visible row has a glyph, else 2. */
  glyph: number
  /** Width of the label column, when cells are shown. */
  name: number
  cells: { index: number; width: number }[]
}

export class FilterList<T = unknown> implements Component, Focusable {
  private rows: ListRow<T>[]
  private visible: ListRow<T>[]
  private selectedId: string | undefined
  private focusedValue = false
  private renderedSearchRows = SEARCH_FIELD_ROWS
  private renderedRows: (ListRow<T> | undefined)[] = []
  private readonly search: SearchField

  constructor(private readonly options: FilterListOptions<T>) {
    this.search = new SearchField(options.theme)
    this.rows = [...(options.rows ?? [])]
    this.visible = this.rows
    this.selectedId = this.firstSelectable()?.id
  }

  get focused(): boolean { return this.focusedValue }
  set focused(value: boolean) { this.focusedValue = value }
  get query(): string { return this.search.value }
  get selected(): ListRow<T> | undefined { return this.visible.find(row => row.id === this.selectedId) }
  get total(): number { return this.rows.length }
  get shown(): number { return this.visible.length }
  /** Rows the list would use if nothing cut it: the search field, its note, headings and rows. */
  get height(): number {
    return (this.searchVisible() ? this.renderedSearchRows + this.noteRows() : 0)
      + this.entries().reduce((height, entry) => height + (entry.row?.subtitle === undefined ? 1 : 2), 0)
  }
  /** Rows at the top of `render` that a frame must keep when it has to cut the list. */
  get pinnedRows(): number { return this.searchVisible() ? this.renderedSearchRows + this.noteRows() : 0 }

  setRows(rows: readonly ListRow<T>[]): void {
    this.rows = [...rows]
    this.refilter()
  }

  /** Searches for `text` as if it had been typed. */
  setQuery(text: string): void {
    this.search.setValue(text)
    this.refilter()
  }

  select(id: string): void {
    if (this.visible.some(row => row.id === id)) this.selectedId = id
  }

  /** A primary click selects and activates its rendered row; pointer movement never changes selection. */
  handleMouse(event: TerminalMouseInput): TuiMouseEventResult | undefined {
    if (!isPrimaryClick(event) || !Number.isInteger(event.y) || event.y < 0) return undefined
    const row = this.renderedRows[event.y]
    if (!row || row.disabled) return undefined
    this.selectedId = row.id
    if (this.options.onActivate) this.options.onActivate(row)
    else this.options.onToggle?.(row)
    return { handled: true, render: true }
  }

  invalidate(): void { this.search.invalidate() }

  private limit(): number { return Math.max(1, Math.floor(this.options.limit?.() ?? Number.POSITIVE_INFINITY)) }
  private rowGap(): number {
    const gap = this.options.rowGap ?? 0
    return Number.isFinite(gap) ? Math.max(0, Math.floor(gap)) : 0
  }
  private mode(): 'always' | 'never' { return this.options.search ?? 'always' }
  private noteRows(): number { return this.options.searchNote && this.searchVisible() ? 1 : 0 }
  private canSearch(): boolean { return this.mode() === 'always' }
  private searchVisible(): boolean { return this.canSearch() || this.query.length > 0 }
  private searchActive(): boolean { return this.options.searchActive?.() ?? (this.focusedValue || this.query.length > 0) }
  private firstSelectable(): ListRow<T> | undefined { return this.visible.find(row => !row.disabled) }

  private refilter(): void {
    const query = this.query.trim()
    this.visible = query
      ? fuzzyFilter(this.rows, query, row => row.searchText ?? `${row.label} ${row.subtitle ?? ''} ${row.detail ?? ''} ${row.group ?? ''}`)
      : this.rows
    if (!this.visible.some(row => row.id === this.selectedId && !row.disabled)) this.selectedId = this.firstSelectable()?.id
  }

  private move(delta: number): void {
    const selectable = this.visible.filter(row => !row.disabled)
    if (!selectable.length) return
    const at = Math.max(0, selectable.findIndex(row => row.id === this.selectedId))
    this.selectedId = selectable[Math.max(0, Math.min(selectable.length - 1, at + delta))]!.id
  }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'escape')) {
      if (this.search.clear()) { this.refilter(); return true }
      this.options.onCancel?.()
      return Boolean(this.options.onCancel)
    }
    if (matchesKey(data, 'up')) { this.move(-1); return true }
    if (matchesKey(data, 'down')) { this.move(1); return true }
    if (matchesKey(data, 'pageUp')) { this.move(-Math.max(1, this.limit() - 1)); return true }
    if (matchesKey(data, 'pageDown')) { this.move(Math.max(1, this.limit() - 1)); return true }
    if (matchesKey(data, 'home')) { this.move(-this.visible.length); return true }
    if (matchesKey(data, 'end')) { this.move(this.visible.length); return true }
    if (matchesKey(data, 'enter')) {
      const row = this.selected
      if (row && !row.disabled) this.options.onActivate?.(row)
      return true
    }
    if (this.options.onKey?.(data, this.selected)) return true
    if (data === ' ' && !this.query && this.options.onToggle) {
      const row = this.selected
      if (row && !row.disabled) this.options.onToggle(row)
      return true
    }
    if (!this.canSearch() && !this.query) return false
    if (this.search.handleInput(data)) { this.refilter(); return true }
    return false
  }

  private entries(): Entry<T>[] {
    const entries: Entry<T>[] = []
    let last: string | undefined
    const gap = this.rowGap()
    for (const [index, row] of this.visible.entries()) {
      if (!this.query && row.group && row.group !== last) {
        // A blank row separates each group from the rows above it.
        if (entries.length && !entries[entries.length - 1]?.spacer) entries.push({ spacer: true })
        entries.push({ heading: row.group, tone: row.groupTone })
      }
      last = row.group
      entries.push({ row })
      if (index < this.visible.length - 1) {
        for (let line = 0; line < gap; line += 1) entries.push({ spacer: true })
      }
    }
    return entries
  }

  /** The widths of the glyph, label and cell columns for the visible rows at this width. */
  private layout(width: number): Layout {
    const glyph = this.visible.some(row => row.glyph) ? 2 : 0
    const avail = Math.max(0, width - GUTTER - glyph)
    const nameNatural = Math.max(0, ...this.visible.map(row => visibleWidth(safeText(row.label))))
    const count = Math.max(0, ...this.visible.map(row => row.cells?.length ?? 0))
    let columns = Array.from({ length: count }, (_, index) => ({
      index,
      natural: Math.max(0, ...this.visible.map(row => row.cells?.[index] ? visibleWidth(safeText(row.cells[index]!.text)) : 0)),
      priority: Math.max(0, ...this.visible.map(row => row.cells?.[index]?.priority ?? 0))
    }))
    for (;;) {
      if (!columns.length) return { glyph, name: Math.min(nameNatural, avail), cells: [] }
      const name = Math.min(nameNatural, Math.max(MIN_NAME, Math.floor(avail * NAME_SHARE)))
      const last = columns[columns.length - 1]!
      const widths = columns.map((column, i) => i === columns.length - 1 ? column.natural : Math.min(column.natural, CELL_CAP))
      const fixed = widths.slice(0, -1).reduce((sum, width) => sum + 2 + width, 0)
      const room = avail - name - fixed - 2
      if (room >= Math.min(last.natural, MIN_LAST_CELL)) {
        return {
          glyph,
          name,
          cells: columns.map((column, i) => ({ index: column.index, width: i === columns.length - 1 ? Math.min(last.natural, room) : widths[i]! }))
        }
      }
      const drop = [...columns].sort((a, b) => a.priority - b.priority || b.index - a.index)[0]!
      columns = columns.filter(column => column !== drop)
    }
  }

  private rowLines(row: ListRow<T>, width: number, layout: Layout): string[] {
    const theme = this.options.theme()
    const selected = row.id === this.selectedId
    const gutter = selected ? `${theme.fg('accent', GLYPH.pointer)} ` : '  '
    const mark = layout.glyph ? (row.glyph ? `${theme.fg(row.glyph.tone, row.glyph.char)} ` : '  ') : ''
    const prefix = GUTTER + layout.glyph
    const detail = !row.cells && row.detail ? safeText(row.detail) : ''
    const room = width - prefix
    const showDetail = Boolean(detail) && room >= visibleWidth(detail) + 6
    const labelRoom = layout.cells.length ? layout.name : Math.max(0, room - (showDetail ? visibleWidth(detail) + 2 : 0))
    const label = truncateToWidth(safeText(row.label), labelRoom, '…')
    const styledLabel = selected
      ? theme.fg('accent', label)
      : row.disabled ? theme.fg('dim', label)
        : row.labelParts?.length ? this.labelParts(row.labelParts, label, theme) : label
    const namePad = layout.cells.length ? ' '.repeat(Math.max(0, layout.name - visibleWidth(label))) : ''
    const cellText = layout.cells.map(cell => {
      const data = row.cells?.[cell.index]
      const value = data ? truncateToWidth(safeText(data.text), cell.width, '…') : ''
      const styled = !value ? '' : row.disabled ? theme.fg('dim', value) : data?.tone ? theme.fg(data.tone, value) : value
      return `  ${styled}${' '.repeat(Math.max(0, cell.width - visibleWidth(value)))}`
    }).join('')
    const left = gutter + mark + styledLabel + namePad
    const primary = layout.cells.length
      ? left + cellText
      : showDetail
        ? left + ' '.repeat(Math.max(0, room - visibleWidth(label) - visibleWidth(detail))) + theme.fg(row.tone ?? 'muted', detail)
        : left
    const line = truncateToWidth(primary, width, '')
    if (row.subtitle === undefined) return [line]
    const subtitle = truncateToWidth(`${' '.repeat(prefix)}${safeText(row.subtitle)}`, width, '…')
    return [line, theme.fg(row.disabled ? 'dim' : 'muted', subtitle)]
  }

  private labelParts(parts: readonly ListLabelPart[], visibleLabel: string, theme: Theme): string {
    const source = parts.map(part => safeText(part.text)).join('')
    const truncated = visibleWidth(source) > visibleWidth(visibleLabel)
    let remaining = Math.max(0, visibleWidth(visibleLabel) - (truncated ? 1 : 0))
    const output: string[] = []
    for (const part of parts) {
      if (remaining <= 0) break
      const text = safeText(part.text)
      const fitted = truncateToWidth(text, remaining, '')
      if (fitted) {
        output.push(part.color ? theme.style(fitted, { fg: parseColor(part.color) }) : part.tone ? theme.fg(part.tone, fitted) : fitted)
      }
      remaining -= visibleWidth(fitted)
      if (visibleWidth(fitted) < visibleWidth(text)) break
    }
    if (truncated) output.push('…')
    return output.join('')
  }

  /** The entries that fit `budget`, centred on the selection, with rows kept for "more above/below". */
  private windowFor(entries: Entry<T>[], budget: number): { start: number; end: number; above: boolean; below: boolean; moreAbove: number; moreBelow: number } {
    const height = (entry: Entry<T> | undefined): number => entry?.row?.subtitle === undefined ? 1 : 2
    const span = (room: number): { start: number; end: number } => {
      const at = Math.max(0, entries.findIndex(entry => entry.row?.id === this.selectedId))
      let start = at
      let end = at + 1
      let used = height(entries[at])
      let preferBefore = true
      while (start > 0 || end < entries.length) {
        const before = entries[start - 1]
        const after = entries[end]
        const beforeHeight = before ? height(before) : Number.POSITIVE_INFINITY
        const afterHeight = after ? height(after) : Number.POSITIVE_INFINITY
        if (preferBefore && before && used + beforeHeight <= room) {
          start -= 1
          used += beforeHeight
        } else if (after && used + afterHeight <= room) {
          end += 1
          used += afterHeight
        } else if (before && used + beforeHeight <= room) {
          start -= 1
          used += beforeHeight
        } else break
        preferBefore = !preferBefore
      }
      if (entries[start]?.spacer) start += 1
      if (entries[end - 1]?.spacer) end -= 1
      return { start, end }
    }
    // Each indicator row takes one row of the budget. Two tries always settle, since at most two
    // indicators can show.
    const canIndicate = budget >= 4
    const count = (from: number, to: number): number => entries.slice(from, to).filter(entry => entry.row).length
    for (let reserve = 0; reserve <= 2; reserve += 1) {
      if (reserve > 0 && !canIndicate) break
      const window = span(budget - reserve)
      const above = window.start > 0
      const below = window.end < entries.length
      const needed = (above ? 1 : 0) + (below ? 1 : 0)
      if (!canIndicate || needed <= reserve) return { ...window, above: canIndicate && above, below: canIndicate && below, moreAbove: count(0, window.start), moreBelow: count(window.end, entries.length) }
    }
    const window = span(budget)
    return { ...window, above: false, below: false, moreAbove: count(0, window.start), moreBelow: count(window.end, entries.length) }
  }

  /** `rows` is the most the list may use, the search row included. */
  render(width: number, rows?: number): string[] {
    this.renderedRows = []
    if (width < 1) return []
    const theme = this.options.theme()
    const searching = this.searchVisible()
    const rowBudget = Math.floor(rows ?? this.limit())
    this.renderedSearchRows = searching ? searchFieldRowsFor(rowBudget) : 0
    this.search.focused = this.focusedValue && searching
    const lines: string[] = []
    if (searching) {
      // The count appears only while a query narrows the list; an idle box stays quiet.
      const context = this.query ? this.options.searchContext?.(this.query.trim()) : undefined
      const count = this.query ? `${this.shown} of ${this.total}` : ''
      const note = [count, context].filter(Boolean).join(' · ')
      const searchLines = this.search.renderLines(width, note, this.renderedSearchRows, this.searchActive())
      lines.push(...searchLines)
      this.renderedRows.push(...searchLines.map(() => undefined))
      const underSearch = this.options.searchNote?.(width)
      if (underSearch) {
        lines.push(truncateToWidth(underSearch, width, '…'))
        this.renderedRows.push(undefined)
      }
    }
    const budget = Math.max(1, rowBudget - lines.length)
    const entries = this.entries()
    if (!entries.length) {
      lines.push(theme.fg('dim', this.query ? 'No matches' : this.options.empty ?? 'Nothing to show'))
      this.renderedRows.push(undefined)
      return lines.map(line => truncateToWidth(line, width, ''))
    }
    const layout = this.layout(width)
    const window = this.windowFor(entries, budget)
    if (window.above) {
      lines.push(theme.fg('muted', `${GLYPH.up} ${window.moreAbove} more`))
      this.renderedRows.push(undefined)
    }
    for (const entry of entries.slice(window.start, window.end)) {
      if (entry.row) {
        const rendered = this.rowLines(entry.row, width, layout)
        lines.push(...rendered)
        this.renderedRows.push(...rendered.map(() => entry.row))
      } else if (entry.spacer) {
        lines.push('')
        this.renderedRows.push(undefined)
      } else {
        // A heading sits flush with the glyph column, in bold: muted, or the group's tone.
        lines.push(' '.repeat(GUTTER) + theme.bold(theme.fg(entry.tone ?? 'muted', safeText(entry.heading ?? ''))))
        this.renderedRows.push(undefined)
      }
    }
    if (window.below) {
      lines.push(theme.fg('muted', `${GLYPH.down} ${window.moreBelow} more`))
      this.renderedRows.push(undefined)
    }
    this.renderedRows = this.renderedRows.slice(0, rowBudget)
    return lines.slice(0, rowBudget).map(line => truncateToWidth(line, width, ''))
  }
}
