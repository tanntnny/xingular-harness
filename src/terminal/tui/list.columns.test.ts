import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'

import { FilterList, type ListRow } from './list'
import { createHarnessTheme } from './theme'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const plain = (list: FilterList<unknown>, width: number, height?: number) => list.render(width, height).map(stripTerminalSequences)
const make = (rows: ListRow[], options: Partial<ConstructorParameters<typeof FilterList>[0]> = {}) =>
  new FilterList({ theme: () => theme, search: 'never', rows, ...options })

describe('the list glyph column and headings', () => {
  it('puts the glyph after the gutter and lines headings up with it', () => {
    const list = make([
      { id: 'a', label: 'context7', group: 'Needs attention', groupTone: 'warning', glyph: { char: '⚠', tone: 'warning' } },
      { id: 'b', label: 'linear', group: 'User', glyph: { char: '✓', tone: 'success' } }
    ])
    expect(plain(list, 40)).toEqual(['  Needs attention', '❯ ⚠ context7', '', '  User', '  ✓ linear'])
  })

  it('draws a group tone in its own colour, bold', () => {
    const list = make([{ id: 'a', label: 'context7', group: 'Needs attention', groupTone: 'warning' }])
    expect(list.render(40).join('\n')).toContain(theme.bold(theme.fg('warning', 'Needs attention')))
  })
})

describe('the list columns', () => {
  const plugins = (): ListRow[] => [
    { id: 'a', label: 'frontend-design', cells: [{ text: 'Plugin', tone: 'muted' }, { text: 'anthropic-agent-skills' }] },
    { id: 'b', label: 'linear', cells: [{ text: 'MCP', tone: 'muted' }, { text: 'frontend-team' }] }
  ]

  it('lines the cells up across rows', () => {
    const lines = plain(make(plugins()), 80)
    expect(lines[0]!.indexOf('Plugin')).toBe(lines[1]!.indexOf('MCP'))
    expect(lines[0]!.indexOf('anthropic')).toBe(lines[1]!.indexOf('frontend'))
  })

  it('keeps every row within the width at 24, 40, 80 and 120 columns', () => {
    for (const width of [24, 40, 80, 120]) {
      for (const line of plain(make(plugins()), width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
    }
  })

  it('drops the lowest-priority column first when the width is narrow', () => {
    const list = make([
      { id: 'a', label: 'frontend-design-plugin', cells: [{ text: 'Plugin', priority: 2 }, { text: 'anthropic-agent-skills', priority: 1 }] }
    ])
    const narrow = plain(list, 30)[0]!
    expect(narrow).toContain('Plugin')
    expect(narrow).not.toContain('anthropic')
    expect(narrow).toContain('frontend')
  })

  it('shows every column when there is room for all of them', () => {
    const wide = plain(make(plugins()), 120)[0]!
    expect(wide).toContain('Plugin')
    expect(wide).toContain('anthropic-agent-skills')
  })
})

describe('the list window indicators', () => {
  const many = (): ListRow<string>[] => Array.from({ length: 30 }, (_, index) => ({ id: `r${index}`, label: `Row ${index}` }))

  it('counts the hidden rows below, and stays within the budget', () => {
    const lines = plain(make(many()), 40, 6)
    expect(lines.length).toBeLessThanOrEqual(6)
    expect(lines.at(-1)).toContain('↓ ')
    expect(lines.at(-1)).toMatch(/↓ \d+ more/)
    expect(lines.some(line => /↑ \d+ more/.test(line))).toBe(false)
  })

  it('counts the hidden rows above when the selection is at the end, and still stays within the budget', () => {
    const list = make(many())
    list.select('r29')
    const lines = plain(list, 40, 6)
    expect(lines.length).toBeLessThanOrEqual(6)
    expect(lines.some(line => /↑ \d+ more/.test(line))).toBe(true)
    expect(lines.some(line => line.startsWith('↓ '))).toBe(false)
    expect(lines.some(line => line.startsWith('❯ Row 29'))).toBe(true)
  })

  it('draws a search note under the box, outside the selectable rows', () => {
    const seen: unknown[] = []
    const list = new FilterList<string>({
      theme: () => theme,
      rows: many(),
      searchNote: () => 'All 30 · Example 30',
      onActivate: row => { seen.push(row.id) }
    })
    list.focused = true
    const lines = list.render(40, 10).map(stripTerminalSequences)
    const note = lines.findIndex(line => line.startsWith('All 30'))
    expect(note).toBeGreaterThan(0)
    expect(lines.some(line => line.includes('Search…'))).toBe(true)
    expect(list.pinnedRows).toBeGreaterThanOrEqual(4)
    list.handleMouse({ type: 'click', button: 'left', x: 2, y: list.pinnedRows, screenX: 2, screenY: list.pinnedRows, width: 40, height: 10, shift: false, alt: false, ctrl: false })
    expect(seen).toEqual(['r0'])
  })
})
