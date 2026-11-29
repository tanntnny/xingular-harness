import { visibleWidth } from '@earendil-works/pi-tui'

import { displayProjectName, formatTokenCount, singleLine } from '../tui/status'

export interface StatusBarState {
  cwd: string
  branch: string | null
  account?: string
  model?: { name: string }
  thinking: string
  /** Session totals; input includes cache reads. */
  inputTokens: number
  outputTokens: number
  /** The cache over the most recent model requests, which the hit rate is judged on. */
  cache: CacheUsage
  /** `/remote-control`: on and waiting for a phone, or a phone connected. */
  remoteControl?: 'waiting' | 'connected' | null
  /** `/goal` (ADR-0072): the footer text of the session's goal. */
  goal?: string | null
}

/** Cache figures over a run of model requests; input includes cache reads. */
export interface CacheUsage {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  requests: number
}

/**
 * The hit rate covers this many recent requests. A session-wide rate hides a collapse: a long healthy
 * start keeps it high while every new request misses.
 */
export const CACHE_HIT_WINDOW = 10

interface UsageLike { input?: number; cacheRead?: number; cacheWrite?: number }

/**
 * Sums the cache usage of the last `limit` model responses in `messages`. Responses without prompt
 * tokens (aborted or failed before the provider answered) are not requests the cache could serve.
 */
export function recentCacheUsage(messages: readonly unknown[], limit = CACHE_HIT_WINDOW): CacheUsage {
  const totals: CacheUsage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }
  const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
  for (let index = messages.length - 1; index >= 0 && totals.requests < limit; index--) {
    const message = messages[index] as { role?: unknown; usage?: UsageLike } | null
    if (message?.role !== 'assistant' || !message.usage) continue
    const input = count(message.usage.input)
    const cacheRead = count(message.usage.cacheRead)
    if (input + cacheRead <= 0) continue
    totals.inputTokens += input + cacheRead
    totals.cacheReadTokens += cacheRead
    totals.cacheWriteTokens += count(message.usage.cacheWrite)
    totals.requests++
  }
  return totals
}

/** A cache hit rate under these percentages is flagged in the status bar. */
export const CACHE_HIT_WARNING_PERCENT = 70
export const CACHE_HIT_CRITICAL_PERCENT = 40
const CACHE_HIT_GLYPH = '⚠'

export type CacheHitLevel = 'ok' | 'warning' | 'critical'

export function cacheHitPercent(cacheReadTokens: number, inputTokens: number): number {
  const total = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0
  const reads = Number.isFinite(cacheReadTokens) ? Math.max(0, cacheReadTokens) : 0
  return total ? Math.round(Math.min(reads, total) / total * 100) : 0
}

/**
 * The level of a cache hit rate, judged on the rounded percentage the bar shows. A first response only
 * writes the cache, so a single request is not judged. Usage with neither reads nor writes is not
 * judged either: its provider may not report the cache at all.
 */
export function cacheHitLevel(cache: CacheUsage): CacheHitLevel {
  if (cache.requests < 2 || cache.inputTokens <= 0 || cache.cacheReadTokens + cache.cacheWriteTokens <= 0) return 'ok'
  const percent = cacheHitPercent(cache.cacheReadTokens, cache.inputTokens)
  if (percent < CACHE_HIT_CRITICAL_PERCENT) return 'critical'
  return percent < CACHE_HIT_WARNING_PERCENT ? 'warning' : 'ok'
}

export interface StatusBarPiece {
  text: string
  /** Set on a flagged cache hit rate; the bar draws that piece in the colour of its level. */
  cacheHit?: Exclude<CacheHitLevel, 'ok'>
}

/**
 * The composer status bar groups the working folder and branch as `project:branch`, followed by
 * account/model/effort and input/cache-rate/output tokens. Groups are joined with `|` and may wrap;
 * account, model, and effort are separated by spaces. `rc` follows while remote control is on, `rc ●`
 * once a phone is connected. Context use is not a band group; `/context` reads the share of the window.
 * The cache hit rate covers the last `CACHE_HIT_WINDOW` requests; below a threshold it gets a glyph after
 * its percentage and is marked for colour.
 */
export function statusBarPieces(state: StatusBarState): StatusBarPiece[] {
  const model = (singleLine(state.model?.name ?? '') || 'no model').replace(/^Claude /, '')
  const project = displayProjectName(state.cwd) || '—'
  const branch = singleLine(state.branch ?? '') || '—'
  const level = cacheHitLevel(state.cache)
  const rate = `R${cacheHitPercent(state.cache.cacheReadTokens, state.cache.inputTokens)}%`
  const cacheRate: StatusBarPiece = level === 'ok' ? { text: rate } : { text: `${rate} ${CACHE_HIT_GLYPH}`, cacheHit: level }
  const groups: StatusBarPiece[][] = [
    [{ text: `${project}:${branch}` }],
    [{ text: `${singleLine(state.account ?? '') || 'account unknown'} ${model} ${singleLine(state.thinking) || 'off'}` }],
    [{ text: `↑${formatTokenCount(state.inputTokens)} ` }, cacheRate, { text: ` ↓${formatTokenCount(state.outputTokens)}` }],
    state.remoteControl === 'connected' ? [{ text: 'rc ●' }] : state.remoteControl === 'waiting' ? [{ text: 'rc' }] : [],
    state.goal ? [{ text: singleLine(state.goal) }] : []
  ]
  return groups
    .filter(group => group.length)
    .flatMap((group, index) => index ? [{ text: ' | ' }, ...group] : group)
}

export function statusBarText(state: StatusBarState): string {
  return statusBarPieces(state).map(piece => piece.text).join('')
}

/** One row of the bar, with the pieces that fit in it. */
export type StatusBarRow = readonly StatusBarPiece[]

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

interface Cell {
  index: number
  length: number
  width: number
  space: boolean
}

/** The text's graphemes with the cell count each takes, so a row breaks between whole characters. */
function cellsOf(text: string): Cell[] {
  return [...graphemes.segment(text)].map(item => ({
    index: item.index,
    length: item.segment.length,
    width: visibleWidth(item.segment),
    space: /\s/u.test(item.segment)
  }))
}

/**
 * Where the rows end in `text`: greedy, breaking after a space when the next word does not fit and
 * inside a word only when that word is wider than a whole row. Each break takes one space with it,
 * so a row never starts with the space it broke at.
 */
function rowRanges(text: string, columns: number): { start: number; end: number }[] {
  const cells = cellsOf(text)
  const ranges: { start: number; end: number }[] = []
  let start = 0
  let width = 0
  let afterSpace = -1
  for (const cell of cells) {
    if (width > 0 && width + cell.width > columns) {
      // A break after a space leaves that space on the row it closes; one at a space drops it.
      const afterWord = afterSpace > start
      const next = afterWord ? afterSpace : cell.space ? cell.index + cell.length : cell.index
      ranges.push({ start, end: afterWord ? afterSpace : cell.index })
      start = next
      // A word broken mid-way starts its row at the current cell; count what that row already holds.
      width = cells.reduce((total, other) => other.index >= start && other.index <= cell.index ? total + other.width : total, 0)
    } else {
      width += cell.width
    }
    if (cell.space) afterSpace = cell.index + cell.length
  }
  if (start < text.length) ranges.push({ start, end: text.length })
  return ranges
}

/**
 * The bar's rows at `width` columns. The row count depends only on the pieces and the width, never on
 * what is drawn over them, so a hovered link's hint takes the first row and the bar keeps its height.
 */
export function statusBarRows(pieces: readonly StatusBarPiece[], width: number): StatusBarRow[] {
  const text = pieces.map(piece => piece.text).join('')
  const columns = Math.max(1, Math.floor(width) || 0)
  const spans: { piece: StatusBarPiece; start: number; end: number }[] = []
  let offset = 0
  for (const piece of pieces) {
    spans.push({ piece, start: offset, end: offset + piece.text.length })
    offset += piece.text.length
  }
  const rows = rowRanges(text, columns).map(range => spans.flatMap(span => {
    const start = Math.max(range.start, span.start)
    const end = Math.min(range.end, span.end)
    return end > start ? [{ ...span.piece, text: text.slice(start, end) }] : []
  }))
  return rows.length ? rows : [[]]
}
