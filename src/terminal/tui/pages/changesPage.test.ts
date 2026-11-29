import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import { createHarnessTheme } from '../theme'
import { ChangesPage, changesArguments } from './changesPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

const status = (scope: unknown, files: Array<{ path: string; status: string; additions: number; deletions: number }>) => ({ scope, base: 'abc', files: files.map(file => ({ ...file, binary: false })) })
const diff = {
  path: 'src/a.ts', binary: false, truncated: false,
  hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [
    { kind: 'context', oldLine: 1, newLine: 1, text: 'const a = 1' },
    { kind: 'remove', oldLine: 2, text: 'const b = 2' },
    { kind: 'add', newLine: 2, text: 'const b = 3' }
  ] }]
}

function page(scope?: 'uncommitted' | 'turn' | 'branch') {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = []
  const send = vi.fn(async () => undefined)
  const input = vi.fn(async () => 'Why three?')
  const changesPage = new ChangesPage({
    theme: () => theme,
    call: async <T,>(method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'terminal.changes.diff') return diff as T
      return (params?.scope === 'turn'
        ? status({ turn: 'run-1' }, [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 }])
        : status('uncommitted', [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 }, { path: 'README.md', status: 'added', additions: 3, deletions: 0 }])) as T
    },
    ui: { notify: vi.fn(), input },
    send, changed: () => {}, close: vi.fn(), ...(scope ? { scope } : {})
  })
  return { changesPage, calls, send, input }
}
const text = (lines: string[]) => lines.map(line => stripTerminalSequences(line)).join('\n')

describe('changes-07 Changes in the terminal', () => {
  it('lists two changed files, opens one, comments on a line and sends one message with the comment block', async () => {
    const { changesPage, calls, send } = page()
    changesPage.activate()
    await tick()
    expect(text(changesPage.render(100, 20))).toContain('2 files changed (+4 −1)')
    expect(text(changesPage.render(100, 20))).toContain('README.md')
    expect(changesPage.handleInput('\r')).toBe(true)
    await tick()
    expect(calls.at(-1)).toEqual({ method: 'terminal.changes.diff', params: { scope: 'uncommitted', path: 'src/a.ts' } })
    expect(text(changesPage.render(100, 20))).toContain('const b = 3')
    changesPage.handleInput('\x1b[B')
    changesPage.handleInput('\x1b[B')
    changesPage.handleInput('c')
    await tick()
    expect(changesPage.pending()).toEqual([{ path: 'src/a.ts', scope: 'uncommitted', side: 'new', line: 2, quote: 'const b = 3', text: 'Why three?' }])
    changesPage.handleInput('s')
    await tick()
    expect(send).toHaveBeenCalledOnce()
    expect((send.mock.calls[0] as unknown as [string])[0]).toBe('Please address these review comments.\n\nReview comments:\n\n`src/a.ts:2`\n> const b = 3\nWhy three?')
    expect(changesPage.pending()).toEqual([])
  })

  it('/changes turn shows only the last turn\'s files, and t, b and u switch scope', async () => {
    expect(changesArguments('turn')).toEqual({ scope: 'turn', paths: [] })
    expect(changesArguments('specs/')).toEqual({ scope: 'uncommitted', paths: ['specs/'] })
    expect(changesArguments('branch specs/ docs/')).toEqual({ scope: 'branch', paths: ['specs/', 'docs/'] })
    const { changesPage, calls } = page('turn')
    changesPage.activate()
    await tick()
    expect(calls[0]).toEqual({ method: 'terminal.changes.status', params: { scope: 'turn' } })
    expect(text(changesPage.render(100, 20))).not.toContain('README.md')
    changesPage.handleInput('b')
    await tick()
    expect(calls.at(-1)).toEqual({ method: 'terminal.changes.status', params: { scope: 'branch' } })
  })
})
