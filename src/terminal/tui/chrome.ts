// Shared chrome for terminal surfaces. Every surface uses one vocabulary: an accent rule on top,
// a header (the title, then its tabs), a blank row, the body, and a dim italic hint at the foot.
// A surface is a page (full screen or a centred dialog) or a block that docks above the composer.
// Only the search field draws a box.
import type { Theme } from '@earendil-works/pi-coding-agent'
import { parseColor, stripTerminalSequences, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

import { SELECTION_COLORS } from './selection'

/** Cells kept clear on each side of a page's content. */
export const CHROME_PAD = 2
/** Cells a centred dialog keeps clear on each side. */
export const CENTER_DIALOG_PAD = 2

/** Rows a surface spends around its body: the accent rule, the header, a blank row and the hint. */
export function chromeRows(headerRows: number): number {
  return Math.max(1, Math.trunc(headerRows)) + 3
}
/** The chrome of a surface whose header is one row, which is what most of them have. */
export const CHROME_ROWS = chromeRows(1)

/** A centred dialog draws the same chrome as a page: the accent rule, header, one blank row and the hint. */
export function centerDialogChromeRows(headerRows: number): number {
  return chromeRows(headerRows)
}
export const CENTER_DIALOG_CHROME_ROWS = centerDialogChromeRows(1)

export function safeText(text: string): string {
  return stripTerminalSequences(text).replace(/[\x00-\x1f\x7f]/g, ' ')
}

/** Fills a selected row with the shared background without changing its text styling. */
export function selectedRow(line: string, width: number, theme: Theme): string {
  if (width < 1) return ''
  const bounded = truncateToWidth(line, width, '')
  return theme.bg('selectedBg', bounded + ' '.repeat(Math.max(0, width - visibleWidth(bounded))))
}

function selectionPalette(theme: Theme) {
  return theme.appearance === 'light' ? SELECTION_COLORS.light : SELECTION_COLORS.dark
}

/**
 * Page colours with no Theme token: the search box border, and the active tab's pill and the inactive
 * tab text. They follow the appearance, as the selection field does.
 */
export const PAGE_COLORS = {
  dark: { searchBorder: '#a8a8a8', searchBorderActive: '#b3b9f4', pillBg: '#ffffff', pillFg: '#0c0c0d', tabText: '#ffffff' },
  light: { searchBorder: '#a8a8a8', searchBorderActive: '#4a53b3', pillBg: '#1c1c1f', pillFg: '#ffffff', tabText: '#3a3a3a' }
} as const

export function pageColors(theme: Theme) {
  return theme.appearance === 'light' ? PAGE_COLORS.light : PAGE_COLORS.dark
}

/** Primary text on a selected row, explicit so no accent colour sits on the blue field. */
export function selectionText(theme: Theme, text: string): string {
  return theme.style(text, { fg: parseColor(selectionPalette(theme).text) })
}

/** Secondary text on a selected row: quieter than the label but still readable on the blue. */
export function selectionMuted(theme: Theme, text: string): string {
  return theme.style(text, { fg: parseColor(selectionPalette(theme).muted) })
}

/** The width a surface's content is laid out in. */
export function contentWidth(width: number): number {
  return Math.max(2, width - CHROME_PAD * 2)
}

/** Content width after the inset on each side of a centred dialog. */
export function centerDialogContentWidth(width: number): number {
  return Math.max(1, width - CENTER_DIALOG_PAD * 2)
}

/** The accent rule that opens every surface: the only divider a page draws. */
export function accentRule(width: number, theme: Theme): string {
  return width > 0 ? theme.fg('accent', '─'.repeat(width)) : ''
}

/** The neutral rule that closes a chat dock, such as the side question. */
export function neutralRule(width: number, theme: Theme): string {
  return width > 0 ? theme.fg('dim', '─'.repeat(width)) : ''
}

/** A row indented by the chrome padding and clipped to the width. */
export function padded(line: string, width: number): string {
  return truncateToWidth(' '.repeat(Math.min(CHROME_PAD, width)) + line, width, '')
}

export interface TabInfo { id: string; title: string }

export interface PageHeader {
  /** One string per header row, already at the surface's content width. */
  lines: string[]
  rows: number
  /** Where each tab label sits: `row` counts from the first header row, `x0`/`x1` from the content's left edge. */
  hits: { row: number; x0: number; x1: number; index: number }[]
}

export interface PageHeaderInput {
  title?: string
  /** A dim note at the right of the first row, such as a countdown. */
  meta?: string
  tabs: readonly TabInfo[]
  activeId: string
  width: number
  theme: Theme
}

const TAB_GAP = 2

/**
 * The header of a surface: the title in bold accent, then its tabs. The active tab is a filled pill
 * and the others are plain text. Tabs wrap onto a second row; when two rows are not enough, the
 * header collapses to the active tab with its place, `‹ Accounts 1/7 ›`.
 */
export function pageHeader({ title, meta, tabs, activeId, width, theme }: PageHeaderInput): PageHeader {
  const name = title ? safeText(title) : ''
  const titleWidth = visibleWidth(name)
  const titleText = name ? theme.bold(theme.fg('accent', name)) : ''
  if (width < 1) return { lines: [], rows: 0, hits: [] }
  if (tabs.length <= 1) {
    const left = truncateToWidth(titleText, width, '')
    const note = meta ? truncateToWidth(theme.fg('dim', safeText(meta)), Math.max(0, width - titleWidth - TAB_GAP), '') : ''
    const gap = Math.max(0, width - titleWidth - visibleWidth(note))
    return { lines: [note ? truncateToWidth(left + ' '.repeat(gap) + note, width, '') : left], rows: 1, hits: [] }
  }
  const colors = pageColors(theme)
  const items = tabs.map((tab, index) => {
    const label = safeText(tab.title)
    const active = tab.id === activeId
    const styled = active
      ? theme.style(` ${label} `, { fg: parseColor(colors.pillFg), bg: parseColor(colors.pillBg), bold: true })
      : theme.style(label, { fg: parseColor(colors.tabText) })
    return { index, styled, width: visibleWidth(label) + (active ? 2 : 0) }
  })
  const indent = name ? titleWidth + TAB_GAP : 0
  const lines: string[] = []
  const hits: PageHeader['hits'] = []
  let line = name ? `${titleText}${' '.repeat(TAB_GAP)}` : ''
  let lineWidth = indent
  let onLine = 0
  let row = 0
  for (const item of items) {
    if (onLine > 0 && lineWidth + TAB_GAP + item.width > width) {
      lines.push(line)
      row += 1
      line = ' '.repeat(indent)
      lineWidth = indent
      onLine = 0
    }
    if (onLine > 0) {
      line += ' '.repeat(TAB_GAP)
      lineWidth += TAB_GAP
    }
    hits.push({ row, x0: lineWidth, x1: lineWidth + item.width, index: item.index })
    line += item.styled
    lineWidth += item.width
    onLine += 1
  }
  lines.push(line)
  if (lines.length <= 2) return { lines: lines.map(text => truncateToWidth(text, width, '')), rows: lines.length, hits }
  // Too many rows for the tabs: show the active one with its place.
  const active = Math.max(0, tabs.findIndex(tab => tab.id === activeId))
  const place = theme.style(` ‹ ${safeText(tabs[active]!.title)} ${active + 1}/${tabs.length} › `, { fg: parseColor(colors.pillFg), bg: parseColor(colors.pillBg), bold: true })
  const collapsed = name ? `${titleText}${' '.repeat(TAB_GAP)}${place}` : place
  return { lines: [truncateToWidth(collapsed, width, '')], rows: 1, hits: [] }
}

/** Finds the tab at content column `x` on the header's `y`th row, nearest across a gap. */
export function tabAt(header: PageHeader, x: number, y: number): number | undefined {
  const row = header.hits.filter(hit => hit.row === y)
  if (!row.length) return undefined
  const inside = row.find(hit => x >= hit.x0 && x < hit.x1)
  if (inside) return inside.index
  if (x < row[0]!.x0 || x >= row[row.length - 1]!.x1) return undefined
  const before = [...row].reverse().find(hit => hit.x1 <= x)
  const after = row.find(hit => hit.x0 > x)
  if (!before || !after) return (before ?? after)?.index
  return x - before.x1 < after.x0 - x ? before.index : after.index
}

/** A sub-strip inside a body, such as a picker's scope or a tree's filters. */
export function tabStrip(tabs: readonly TabInfo[], activeId: string, width: number, theme: Theme): string {
  if (width < 1 || !tabs.length) return ''
  const active = Math.max(0, tabs.findIndex(tab => tab.id === activeId))
  const full = tabs.map((tab, index) => {
    const title = safeText(tab.title)
    if (index === active) return theme.bold(theme.fg('accent', title))
    return theme.fg('dim', title)
  }).join(theme.fg('dim', ' · '))
  if (visibleWidth(full) <= width) return full
  return truncateToWidth(theme.bold(theme.fg('accent', `‹ ${safeText(tabs[active]!.title)} ${active + 1}/${tabs.length} ›`)), width, '')
}

/** The hint at the foot of a surface: dim, italic, one row. */
export function footerRow(text: string, width: number, theme: Theme): string {
  return padded(theme.style(truncateToWidth(safeText(text), Math.max(0, width - CHROME_PAD * 2), ''), { fg: 'muted', italic: true }), width)
}

export interface PageFrameInput {
  header: PageHeader
  body: readonly string[]
  footer: string
  width: number
  rows: number
  theme: Theme
}

/** Rows a page leaves for its body at a given terminal height and header height. */
export function pageBodyRows(rows: number, headerRows = 1): number {
  return Math.max(0, Math.trunc(rows) - chromeRows(headerRows))
}

/** A full-screen page: accent rule, header, blank row, body filled to the screen, hint. */
export function pageFrame({ header, body, footer, width, rows, theme }: PageFrameInput): string[] {
  rows = Math.max(0, Math.trunc(rows))
  if (width < 1 || rows < 1) return []
  const room = pageBodyRows(rows, header.rows)
  const shown = body.slice(0, room).map(line => padded(line, width))
  while (shown.length < room) shown.push('')
  return [
    accentRule(width, theme),
    ...header.lines.map(line => padded(line, width)),
    '',
    ...shown,
    footerRow(footer, width, theme)
  ].slice(0, rows)
}

/** A centred dialog: the same vocabulary, inset on each side, as tall as its content. */
export function centerDialogFrame({ header, body, footer, width, rows, theme }: PageFrameInput): string[] {
  rows = Math.max(0, Math.trunc(rows))
  if (width < 1 || rows < 1) return []
  const pad = Math.min(CENTER_DIALOG_PAD, Math.floor(width / 2))
  const inset = (line: string): string => truncateToWidth(' '.repeat(pad) + line, width, '')
  const room = Math.max(0, rows - centerDialogChromeRows(header.rows))
  const hint = theme.style(truncateToWidth(safeText(footer), Math.max(0, width - pad * 2), ''), { fg: 'muted', italic: true })
  const shown = body.slice(0, room).map(inset)
  // The same vocabulary as a page and as tall as its content: no vertical padding (ADR-0101).
  return [
    accentRule(width, theme),
    ...header.lines.map(inset),
    '',
    ...shown,
    inset(hint)
  ].slice(0, rows)
}

/** A block that docks above the composer: the same vocabulary, as tall as its body. */
export function blockFrame({ header, body, footer, width, theme }: Omit<PageFrameInput, 'rows'>): string[] {
  if (width < 1) return []
  return [
    accentRule(width, theme),
    ...header.lines.map(line => padded(line, width)),
    '',
    ...body.map(line => padded(line, width)),
    footerRow(footer, width, theme)
  ]
}

/** A full-width two-pane list uses a 40/60 split once there is room to read both panes. */
export function inspectorListWidth(width: number): number | undefined {
  return width < 88 ? undefined : Math.max(32, Math.floor((width - 3) * 0.4))
}

/** Joins a list and passive detail pane without drawing a box around either. */
export function splitColumns(left: readonly string[], right: readonly string[], leftWidth: number, width: number, rows: number, theme: Theme): string[] {
  const rightWidth = Math.max(0, width - leftWidth - 3)
  return Array.from({ length: Math.max(0, Math.trunc(rows)) }, (_, index) => {
    const leftLine = truncateToWidth(left[index] ?? '', leftWidth, '')
    const rightLine = truncateToWidth(right[index] ?? '', rightWidth, '')
    return leftLine + ' '.repeat(Math.max(0, leftWidth - visibleWidth(leftLine))) + theme.fg('dim', ' │ ') + rightLine
  })
}
