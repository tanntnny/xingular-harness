import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import type { MonitorSnapshot } from '../../../monitor/monitors'
import { createHarnessTheme } from '../theme'
import { MonitorsPage } from './monitorsPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)

function fixture(overrides: Partial<MonitorSnapshot> = {}): MonitorSnapshot {
  return {
    monitorId: 'mon_1',
    runId: 'run-1',
    title: 'Model training',
    command: 'python train.py --epochs 50',
    status: 'running',
    reason: null,
    exitCode: null,
    message: null,
    startedAt: '2026-10-23T00:00:00.000Z',
    deadline: '2026-10-23T02:00:00.000Z',
    timeoutSeconds: 7200,
    match: 'epoch|loss|error',
    parked: false,
    lastLine: 'epoch 12/50 loss=0.142',
    lines: ['epoch 11/50 loss=0.155', 'epoch 12/50 loss=0.142'],
    ...overrides
  }
}

function plain(page: MonitorsPage, rows = 24): string {
  return page.render(100, rows).map(stripTerminalSequences).join('\n')
}

describe('MonitorsPage', () => {
  it('orders parked monitors first, then running, then ended, and shows command and output tail', () => {
    const page = new MonitorsPage({
      theme: () => theme,
      changed: vi.fn(),
      now: () => Date.parse('2026-10-23T00:02:00.000Z'),
      snapshot: () => [
        fixture({ monitorId: 'mon_done', title: 'Data prep', status: 'ended', exitCode: 0, reason: 'exit' }),
        fixture({ monitorId: 'mon_parked', title: 'Model training', parked: true })
      ]
    })
    const output = plain(page)
    const lines = output.split('\n')
    expect(lines.findIndex((line) => line.includes('paused  Model training'))).toBeLessThan(
      lines.findIndex((line) => line.includes('completed  Data prep'))
    )
    expect(page.meta()).toBe('1 active · 2 total')
    expect(output).toContain('Command')
    expect(output).toContain('python train.py --epochs 50')
    expect(output).toContain('Status: paused (0 tok/s) · waiting for match /epoch|loss|error/ · 2m')
    expect(output).toContain('Recent output')
    expect(output).toContain('epoch 12/50 loss=0.142')
  })

  it('stops a running monitor on ctrl+x', async () => {
    const stop = vi.fn(async () => ({}))
    const changed = vi.fn()
    const page = new MonitorsPage({
      theme: () => theme,
      changed,
      stop,
      snapshot: () => [fixture({ monitorId: 'mon_live', status: 'running' })]
    })
    page.render(100, 24)
    expect(page.handleInput('\x18')).toBe(true)
    expect(stop).toHaveBeenCalledWith('mon_live')
  })

  it('keeps rendered lines within narrow, standard, and wide terminal widths', () => {
    const page = new MonitorsPage({
      theme: () => theme,
      changed: vi.fn(),
      snapshot: () => [fixture()]
    })
    for (const [width, height] of [[40, 20], [80, 24], [120, 40]]) {
      const rendered = page.render(width, height)
      expect(rendered.every((line) => visibleWidth(line) <= width), `${width}x${height}`).toBe(true)
    }
  })
})
