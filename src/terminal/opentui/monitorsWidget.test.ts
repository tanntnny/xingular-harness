import { describe, expect, it } from 'vitest'

import type { MonitorSnapshot } from '../../monitor/monitors'
import { monitorBadge, monitorRowText, monitorsRoster } from './monitorsWidget'

function item(index: number, extra: Partial<MonitorSnapshot> = {}): MonitorSnapshot {
  return {
    monitorId: `m-${index}`,
    runId: 'run-1',
    title: `Dev server ${index}`,
    command: `npm run dev -- --port ${5000 + index}`,
    status: 'running',
    reason: null,
    exitCode: null,
    message: null,
    startedAt: `2026-10-23T00:00:0${index}.000Z`,
    deadline: '2026-10-23T00:15:00.000Z',
    timeoutSeconds: 900,
    match: null,
    parked: false,
    lastLine: null,
    ...extra
  }
}

describe('monitorsRoster', () => {
  it('returns null when there are no monitors or width is non-positive', () => {
    expect(monitorsRoster([], 80)).toBeNull()
    expect(monitorsRoster([item(1)], 0)).toBeNull()
  })

  it('orders parked monitors first, showing the pause glyph without a token rate', () => {
    const running = item(1, { title: 'Vite', status: 'running' })
    const parked = item(2, { title: 'Build wait', parked: true, match: 'ready' })
    const ended = item(3, { title: 'Test run', status: 'ended', exitCode: 0 })

    const roster = monitorsRoster([running, ended, parked], 100, '●')!
    expect(roster.rows.map(row => row.id)).toEqual(['m-2', 'm-1', 'm-3'])
    expect(roster.rows[0]).toMatchObject({
      mark: '⏸',
      tone: 'accent',
      tag: 'paused',
      title: 'Build wait',
      parked: true
    })
    expect(roster.rows[0].detail).toContain('waiting for match: ready')
    expect(roster.rows[1]).toMatchObject({
      mark: '●',
      tone: 'warning',
      tag: 'monitor',
      title: 'Vite'
    })
    expect(roster.rows[2]).toMatchObject({
      mark: '✓',
      tone: 'success',
      tag: 'ended',
      title: 'Test run'
    })
  })

  it('shows live lastLine in detail when present', () => {
    const live = item(1, { title: 'Dev Server', lastLine: 'Local: http://localhost:5173/' })
    const roster = monitorsRoster([live], 100, '●')!
    expect(roster.rows[0].detail).toBe('Local: http://localhost:5173/')
    expect(monitorRowText(roster.rows[0])).toBe('● monitor  Dev Server  Local: http://localhost:5173/')
  })

  it('formats failed and stopped statuses properly', () => {
    const failed = item(1, { status: 'ended', exitCode: 1, reason: 'error' })
    const stopped = item(2, { status: 'ended', exitCode: null, reason: 'stopped' })
    const timedOut = item(3, { status: 'ended', exitCode: null, reason: 'timeout' })
    const roster = monitorsRoster([failed, stopped, timedOut], 120)!

    expect(roster.rows[0].tag).toBe('failed')
    expect(roster.rows[0].tone).toBe('error')
    expect(roster.rows[1].tag).toBe('stopped')
    expect(roster.rows[1].tone).toBe('muted')
    expect(roster.rows[2].tag).toBe('timed out')
    expect(roster.rows[2].tone).toBe('muted')
  })

  it('cuts long lines and handles overflow', () => {
    const items = [item(1), item(2), item(3), item(4)]
    const roster = monitorsRoster(items, 40)!
    expect(roster.rows.length).toBe(3)
    expect(roster.overflow).toBe('+1 more monitors')
  })

  it('projects a running monitor count badge and paused state for the working verb row', () => {
    expect(monitorBadge([])).toBeNull()
    expect(monitorBadge([item(1, { status: 'ended', exitCode: 0 })])).toBeNull()
    expect(monitorBadge([item(1, { status: 'running', parked: false })])).toEqual({
      count: 1,
      label: '1 Monitor',
      paused: false
    })
    expect(monitorBadge([
      item(1, { status: 'running', parked: false }),
      item(2, { status: 'running', parked: true }),
      item(3, { status: 'ended', exitCode: 0 })
    ])).toEqual({
      count: 2,
      label: '2 Monitors',
      paused: true
    })
  })
})
