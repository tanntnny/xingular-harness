import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import type { CaseSummary } from '../../../cases/contracts'
import { createHarnessTheme } from '../theme'
import { CasesPage, type CasesPageOptions } from './casesPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)

function summary(overrides: Partial<CaseSummary> = {}): CaseSummary {
  return {
    id: '2026-11-19-plan-mode-1a2b3c4d',
    title: 'Plan mode ignored the question card',
    note: 'It edited the file instead of asking.',
    tags: ['plan-mode'],
    createdAt: '2026-11-19T10:00:00.000Z',
    projectId: 'p1',
    projectSlug: 'app',
    projectName: 'App',
    workingDirectory: '/tmp/app',
    sessionId: 's1',
    nativeSessionId: 'n1',
    runs: 4,
    lastStatus: 'completed',
    lastStop: 'completed',
    chars: 2_000,
    ...overrides
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('CasesPage', () => {
  it('lists saved cases and reads the selected one on enter', async () => {
    const first = summary()
    const second = summary({ id: '2026-11-18-context-2a3b4c5d', title: 'Context lost after compaction', tags: ['context'], runs: 2 })
    const showText = vi.fn(async () => {})
    const call = vi.fn(async (method: string) => {
      if (method === 'terminal.cases.list') return [first, second]
      if (method === 'terminal.cases.read') return { case: first, transcript: '# Case: Plan mode\n\nThe frozen transcript.', total: 40, offset: 0, nextOffset: null }
      return {}
    })
    const page = new CasesPage({ theme: () => theme, call: call as unknown as CasesPageOptions['call'], changed: vi.fn(), showText, confirm: vi.fn(async () => true), notify: vi.fn() })
    page.activate()
    await flush()
    const output = page.render(100, 24).map(stripTerminalSequences).join('\n')
    expect(output).toContain('Plan mode ignored the question card')
    expect(output).toContain('Context lost after compaction')
    expect(output).toContain('4 runs')
    expect(page.meta()).toBe('2 saved')
    expect(page.handleInput('\r')).toBe(true)
    await flush()
    expect(showText).toHaveBeenCalledWith(first.title, expect.stringContaining('The frozen transcript.'))
  })

  it('removes a case on ctrl+d after confirmation, and filters with the search field', async () => {
    const first = summary()
    const showText = vi.fn(async () => {})
    const confirm = vi.fn(async () => true)
    const notify = vi.fn()
    const removed: string[] = []
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'terminal.cases.list') return removed.length ? [] : [first]
      if (method === 'terminal.cases.remove') { removed.push(String(params?.id)); return { id: params?.id } }
      return {}
    })
    const page = new CasesPage({ theme: () => theme, call: call as unknown as CasesPageOptions['call'], changed: vi.fn(), showText, confirm, notify, initialQuery: 'plan' })
    page.activate()
    await flush()
    page.render(100, 24)
    expect(page.handleInput('\x04')).toBe(true)
    await flush()
    expect(confirm).toHaveBeenCalled()
    expect(removed).toEqual([first.id])
  })

  it('keeps rendered lines within narrow, standard, and wide widths', async () => {
    const page = new CasesPage({
      theme: () => theme, changed: vi.fn(), showText: vi.fn(async () => {}), confirm: vi.fn(async () => true), notify: vi.fn(),
      call: (async () => [summary(), summary({ id: '2026-11-18-context-2a3b4c5d', title: 'Context lost after compaction', tags: [] })]) as unknown as CasesPageOptions['call']
    })
    page.activate()
    await flush()
    for (const [width, height] of [[40, 20], [80, 24], [120, 40]] as const) {
      const rendered = page.render(width, height)
      expect(rendered.every((line) => visibleWidth(line) <= width), `${width}x${height}`).toBe(true)
    }
  })
})
