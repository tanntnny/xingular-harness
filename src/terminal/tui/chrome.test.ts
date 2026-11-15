import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'

import { CENTER_DIALOG_PAD, CHROME_ROWS, blockFrame, centerDialogFrame, pageBodyRows, pageColors, pageFrame, pageHeader, selectedRow, selectionText, tabAt } from './chrome'
import { SELECTION_COLORS } from './selection'
import { createHarnessTheme } from './theme'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const plain = (lines: string[]) => lines.map(stripTerminalSequences)
const BOX = /[╭╮╰╯│├┤┌┐└┘]/
const tabs = [
  { id: 'discover', title: 'Discover' },
  { id: 'installed', title: 'Installed' },
  { id: 'marketplaces', title: 'Marketplaces' }
]

describe('terminal surface chrome', () => {
  it('fills selected rows to their width with the shared high-contrast foreground', () => {
    const line = selectedRow(selectionText(theme, '❯ Active'), 30, theme)
    expect(plain([line])).toEqual(['❯ Active'.padEnd(30)])
    expect(line).toContain(theme.getBgAnsi('selectedBg'))
    expect(line).toContain('\x1b[38;2;29;34;82m')
    expect(line).not.toContain(theme.getFgAnsi('accent'))
    expect(SELECTION_COLORS.dark.background).toBe('#b3b9f4')
  })

  it('puts the title in accent, then the tabs, with the active tab as a filled pill', () => {
    const header = pageHeader({ title: 'Plugins', tabs, activeId: 'installed', width: 60, theme })
    expect(header.rows).toBe(1)
    expect(plain(header.lines)).toEqual(['Plugins  Discover   Installed   Marketplaces'])
    expect(header.lines[0]).toContain(theme.bold(theme.fg('accent', 'Plugins')))
    expect(header.lines[0]).toContain(`48;2;${pageColors(theme).pillBg.slice(1).match(/../g)!.map(hex => parseInt(hex, 16)).join(';')}`)
  })

  it('finds the tab under a pointer and takes the nearer tab across a gap', () => {
    const header = pageHeader({ title: 'Plugins', tabs, activeId: 'installed', width: 60, theme })
    expect(tabAt(header, 10, 0)).toBe(0)
    expect(tabAt(header, 20, 0)).toBe(1)
    expect(tabAt(header, 40, 0)).toBe(2)
    expect(tabAt(header, 17, 0)).toBe(0)
    expect(tabAt(header, 3, 0)).toBeUndefined()
    expect(tabAt(header, 10, 1)).toBeUndefined()
  })

  it('wraps tabs onto a second row under the first tab, and collapses to the active tab when two rows are not enough', () => {
    const wrapped = pageHeader({ title: 'Plugins', tabs, activeId: 'marketplaces', width: 32, theme })
    expect(wrapped.rows).toBe(2)
    expect(plain(wrapped.lines).every(line => visibleWidth(line) <= 32)).toBe(true)
    expect(wrapped.hits.some(hit => hit.row === 1 && hit.index === 2)).toBe(true)
    const many = Array.from({ length: 8 }, (_, index) => ({ id: `t${index}`, title: `Tab number ${index}` }))
    const collapsed = pageHeader({ title: 'Browser', tabs: many, activeId: 't1', width: 40, theme })
    expect(collapsed.rows).toBe(1)
    expect(plain(collapsed.lines)[0]).toContain('‹')
    expect(plain(collapsed.lines)[0]).toContain('2/8')
  })

  it('shows a single tab as the title alone, with an optional dim note at the right', () => {
    const header = pageHeader({ title: 'Doctor', meta: '12s', tabs: [{ id: 'doctor', title: 'Doctor' }], activeId: 'doctor', width: 30, theme })
    expect(header.hits).toEqual([])
    expect(plain(header.lines)[0]).toMatch(/^Doctor +12s$/)
    expect(plain(header.lines)[0]).toHaveLength(30)
  })

  it('frames a block with an accent rule, the header, a blank row, the body and an italic hint, and no closing rule', () => {
    const header = pageHeader({ title: 'Approve bash?', meta: '12s', tabs: [], activeId: '', width: 58, theme })
    const lines = blockFrame({ header, body: ['❯ Allow once', '  Deny'], footer: 'Enter choose · Esc deny', width: 60, theme })
    const rows = plain(lines)
    expect(rows).toHaveLength(2 + CHROME_ROWS)
    expect(rows[0]).toBe('─'.repeat(60))
    expect(rows[1]).toMatch(/^ {2}Approve bash\? +12s$/)
    expect(rows[2]).toBe('')
    expect(rows[3]).toBe('  ❯ Allow once')
    expect(rows.at(-1)).toBe('  Enter choose · Esc deny')
    expect(lines[0]).toContain(theme.getFgAnsi('accent'))
    expect(lines.at(-1)).toContain('\x1b[3m')
    expect(rows.join('\n')).not.toMatch(BOX)
  })

  it('fills a page to the terminal height with the accent rule on top, the header, a blank row, and the hint at the foot', () => {
    const header = pageHeader({ title: 'Settings', tabs: [], activeId: '', width: 36, theme })
    const rows = plain(pageFrame({ header, body: ['one', 'two'], footer: 'Esc close', width: 40, rows: 12, theme }))
    expect(rows).toHaveLength(12)
    expect(rows[0]).toBe('─'.repeat(40))
    expect(rows[1]).toBe('  Settings')
    expect(rows[2]).toBe('')
    expect(rows[3]).toBe('  one')
    expect(rows[4]).toBe('  two')
    expect(rows.at(-2)).toBe('')
    expect(rows.at(-1)).toBe('  Esc close')
    expect(rows.slice(1).join('\n')).not.toMatch(BOX)
    expect(pageBodyRows(12)).toBe(8)
  })

  it('frames a centered dialog with the page vocabulary and no vertical padding', () => {
    const header = pageHeader({ title: 'Settings', tabs: [], activeId: '', width: 36, theme })
    const lines = plain(centerDialogFrame({ header, body: ['Search', 'Choice'], footer: 'Esc close', width: 40, rows: 16, theme }))
    // ADR-0101: the accent rule, the title, a blank row, the body, and the hint at the foot.
    expect(lines[0]).toMatch(/^─+$/)
    expect(lines.slice(1, 4)).toEqual(['  Settings', '', '  Search'])
    expect(lines).toEqual(['─'.repeat(40), '  Settings', '', '  Search', '  Choice', '  Esc close'])
    expect(lines.at(-1)).toBe('  Esc close')
    expect(CENTER_DIALOG_PAD).toBe(2)
    expect(lines.join('\n')).not.toMatch(BOX)
    const constrained = plain(centerDialogFrame({ header, body: Array.from({ length: 20 }, (_, i) => `row ${i}`), footer: 'Esc close', width: 40, rows: 12, theme }))
    expect(constrained).toHaveLength(12)
    expect(constrained.slice(-2)).toEqual(['  row 7', '  Esc close'])
  })

  it('drops body rows that do not fit instead of growing past the terminal', () => {
    const header = pageHeader({ title: 'Logs', tabs: [], activeId: '', width: 26, theme })
    const rows = plain(pageFrame({ header, body: Array.from({ length: 50 }, (_, index) => `line ${index}`), footer: 'Esc', width: 30, rows: 10, theme }))
    expect(rows).toHaveLength(10)
    expect(rows[3]).toBe('  line 0')
    expect(rows[8]).toBe('  line 5')
    expect(rows.at(-1)).toBe('  Esc')
  })

  it('never writes past the width, including wide glyphs, and returns nothing when there is no room', () => {
    for (let width = 0; width <= 120; width++) {
      const header = pageHeader({ title: '中文のタイトル 🧠', meta: '99s', tabs: [], activeId: '', width, theme })
      const block = blockFrame({ header, body: ['日本語 🧠 row'], footer: '↑/↓ select · Enter confirm', width, theme })
      const page = pageFrame({ header, body: ['日本語 🧠 row'], footer: '↑/↓ select · Enter confirm', width, rows: 9, theme })
      for (const row of [...block, ...page]) expect(visibleWidth(row), `width ${width}`).toBeLessThanOrEqual(width)
      if (width < 1) { expect(block).toEqual([]); expect(page).toEqual([]) }
    }
    const header = pageHeader({ title: 'x', tabs: [], activeId: '', width: 20, theme })
    expect(pageFrame({ header, body: [], footer: 'x', width: 20, rows: 0, theme })).toEqual([])
  })

  it('strips terminal control sequences from titles and hints', () => {
    const header = pageHeader({ title: 'Title\x1b[31m\x07red', tabs: [], activeId: '', width: 40, theme })
    const rows = plain(blockFrame({ header, body: [], footer: 'hint\x1b]0;owned\x07', width: 40, theme }))
    expect(rows.join('\n')).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/)
    expect(rows[1]).toContain('Title')
  })
})
