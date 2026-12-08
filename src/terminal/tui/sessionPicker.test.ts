import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInfo, Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHarnessTheme } from './theme'
import type { TerminalMouseInput } from './mouse'
import type { SessionStatusEntry } from '../../sessions/sessionStatus'
import { formatSessionRelativeTime, formatSessionSize, ResumeSessionsPage, sessionStatusBadge } from './sessionPicker'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const directories: string[] = []

function pointerMove(y: number): TerminalMouseInput {
  return { type: 'move', button: 'none', x: 0, y, screenX: 0, screenY: y, width: 100, height: 20, shift: false, alt: false, ctrl: false }
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'resume-session-picker-'))
  directories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('resume session picker', () => {
  it('formats relative time and binary file sizes semantically', () => {
    expect(formatSessionRelativeTime(new Date(1_000_000 - 180_000), 1_000_000)).toBe('3 minutes ago')
    expect(formatSessionRelativeTime(new Date(1_000_000), 1_000_000)).toBe('now')
    expect(formatSessionSize(5.1 * 1024 * 1024)).toBe('5.1MB')
    expect(formatSessionSize(undefined)).toBe('—')
  })

  it('shows unnumbered titles above muted relative time, project:branch and file size', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'session.jsonl')
    await writeFile(path, 'x'.repeat(8192))
    const modified = new Date(Date.now() - 179_000)
    const session: SessionInfo = {
      path,
      id: 'session-id',
      cwd: '/workspace/fixture-project',
      name: 'Fixture conversation',
      created: new Date(0),
      modified,
      messageCount: 1,
      firstMessage: 'A first message for searching',
      allMessagesText: 'A first message for searching'
    }
    const otherPath = join(directory, 'other-session.jsonl')
    await writeFile(otherPath, 'y'.repeat(4096))
    const otherSession: SessionInfo = {
      ...session,
      path: otherPath,
      id: 'other-session-id',
      name: 'Other conversation',
      modified: new Date(Date.now() - 300_000),
      firstMessage: 'Another message',
      allMessagesText: 'Another message'
    }
    const select = vi.fn()
    const changed = vi.fn()
    const page = new ResumeSessionsPage({
      theme: () => theme,
      cwd: () => '/workspace/fixture-project',
      branch: () => 'feature/resume',
      listSessions: async () => [session, otherSession],
      select,
      cancel: vi.fn(),
      changed
    })

    expect(page.presentation).toBe('fullscreen')
    page.activate()
    await vi.waitFor(() => expect(page.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('Fixture conversation'))
    let lines = page.render(100, 20).map(stripTerminalSequences)
    const titleAt = lines.findIndex(line => line.includes('Fixture conversation'))
    expect(lines[titleAt]).toContain('❯ Fixture conversation')
    expect(lines[titleAt]).not.toMatch(/^\s*1\./)
    expect(lines[titleAt + 1]).toContain('3 minutes ago · fixture-project:feature/resume · 8.0KB')
    expect(lines[titleAt + 2]).toBe('')
    expect(lines[titleAt + 3]).toContain('Other conversation')
    const changedBeforeMove = changed.mock.calls.length
    expect(page.handleMouse(pointerMove(titleAt + 3))).toBeUndefined()
    expect(changed).toHaveBeenCalledTimes(changedBeforeMove)
    expect(page.render(100, 20).map(stripTerminalSequences)).toEqual(lines)
    expect(page.handleInput('feature')).toBe(true)
    lines = page.render(100, 20).map(stripTerminalSequences)
    expect(lines.join('\n')).toContain('feature/resume')
    expect(lines.filter(line => line.includes('Fixture conversation'))).toHaveLength(1)
    expect(page.handleInput('\r')).toBe(true)
    expect(select).toHaveBeenCalledWith(path)
    expect(changed).toHaveBeenCalled()
    page.dispose()
  })

  const entry = (nativeSessionId: string, patch: Partial<SessionStatusEntry>): SessionStatusEntry => ({
    nativeSessionId, sessionId: `live-${nativeSessionId}`, status: 'idle', lastRunId: 'run-1', activeRunId: null, live: false, resumable: false, updatedAt: null, ...patch
  })

  it('names each status and shows nothing for a saved idle session', () => {
    expect(sessionStatusBadge(undefined)).toBeUndefined()
    expect(sessionStatusBadge(entry('a', {}))).toBeUndefined()
    expect(sessionStatusBadge(entry('a', { live: true }))).toEqual({ text: '○ open', tone: 'dim' })
    expect(sessionStatusBadge(entry('a', { status: 'working' }))?.text).toBe('● working')
    expect(sessionStatusBadge(entry('a', { status: 'waiting_for_approval' }))?.text).toBe('● needs approval')
    expect(sessionStatusBadge(entry('a', { status: 'waiting_for_input' }))?.text).toBe('● needs answer')
    expect(sessionStatusBadge(entry('a', { status: 'paused' }))?.text).toBe('‖ paused')
    expect(sessionStatusBadge(entry('a', { status: 'interrupted' }))?.text).toBe('! interrupted')
    expect(sessionStatusBadge(entry('a', { status: 'failed' }))).toEqual({ text: '✗ failed', tone: 'error' })
    // A finished reply that left todo items open says so, even while its session is open (PROP-0053).
    expect(sessionStatusBadge(entry('a', { openTodos: 3 }))).toEqual({ text: '○ 3 todos open', tone: 'accent' })
    expect(sessionStatusBadge(entry('a', { openTodos: 1, live: true }))?.text).toBe('○ 1 todo open')
  })

  async function pickerWith(statuses: SessionStatusEntry[], extra: Partial<ConstructorParameters<typeof ResumeSessionsPage>[0]> = {}) {
    const directory = await temporaryDirectory()
    const path = join(directory, 'session.jsonl')
    await writeFile(path, 'x'.repeat(100))
    const info: SessionInfo = { path, id: 'native-1', cwd: '/workspace/fixture-project', name: 'Busy conversation', created: new Date(0), modified: new Date(), messageCount: 1, firstMessage: 'hi', allMessagesText: 'hi' }
    const select = vi.fn()
    const page = new ResumeSessionsPage({
      theme: () => theme, cwd: () => '/workspace/fixture-project', branch: () => 'main',
      listSessions: async () => [info], statuses: async () => statuses, select, cancel: vi.fn(), changed: vi.fn(), ...extra
    })
    page.activate()
    await vi.waitFor(() => expect(page.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('Busy conversation'))
    return { page, select, path }
  }

  it('shows the status at the row edge and hands it to select', async () => {
    const status = entry('native-1', { status: 'paused', resumable: true })
    const { page, select, path } = await pickerWith([status])
    expect(page.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('‖ paused')
    expect(page.handleInput('\r')).toBe(true)
    expect(select).toHaveBeenCalledWith(path, status)
    page.dispose()
  })

  it('pauses the selected running session with Ctrl+P and reads the list again', async () => {
    const running = entry('native-1', { status: 'working', live: true, activeRunId: 'run-9' })
    let current = [running]
    const pause = vi.fn(async () => { current = [entry('native-1', { status: 'paused', live: true, resumable: true })] })
    const { page } = await pickerWith([running], { statuses: async () => current, pause })
    expect(page.hint()).toContain('Ctrl+P pause')
    expect(page.handleInput('\x10')).toBe(true)
    await vi.waitFor(() => expect(pause).toHaveBeenCalledWith(running))
    await vi.waitFor(() => expect(page.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('‖ paused'))
    expect(page.hint()).toContain('Paused')
    page.dispose()
  })

  it('refuses to pause or end a session that is not running or not open', async () => {
    const pause = vi.fn(async () => undefined)
    const end = vi.fn(async () => undefined)
    const { page } = await pickerWith([entry('native-1', {})], { pause, end })
    page.handleInput('\x10')
    expect(page.hint()).toBe('Nothing is running in this session.')
    page.handleInput('\x05')
    expect(page.hint()).toBe('This session is not open.')
    expect(pause).not.toHaveBeenCalled()
    expect(end).not.toHaveBeenCalled()
    page.dispose()
  })

  it('ends a session only on a second Ctrl+E, and any other key withdraws the first', async () => {
    const open = entry('native-1', { live: true })
    const end = vi.fn(async () => undefined)
    const { page } = await pickerWith([open], { end })
    page.handleInput('\x05')
    expect(page.hint()).toContain('Press Ctrl+E again')
    expect(end).not.toHaveBeenCalled()
    page.handleInput('b')
    expect(page.hint()).not.toContain('Press Ctrl+E again')
    page.handleInput('\x05')
    page.handleInput('\x05')
    await vi.waitFor(() => expect(end).toHaveBeenCalledTimes(1))
    expect(end).toHaveBeenCalledWith(open)
    page.dispose()
  })

  async function pinPicker() {
    const directory = await temporaryDirectory()
    const sessions: SessionInfo[] = []
    for (const [id, name, ago] of [['native-a', 'Oldest conversation', 600], ['native-b', 'Middle conversation', 300], ['native-c', 'Newest conversation', 0]] as const) {
      const sessionPath = join(directory, `${id}.jsonl`)
      await writeFile(sessionPath, 'x'.repeat(100))
      sessions.push({ path: sessionPath, id, cwd: '/workspace/fixture-project', name, created: new Date(0), modified: new Date(Date.now() - ago * 1000), messageCount: 1, firstMessage: name, allMessagesText: name })
    }
    const pins = new Map<string, string>()
    const setPin = vi.fn(async (sessionId: string, pinned: boolean) => {
      if (pinned) pins.set(sessionId, new Date(Date.UTC(2026, 0, 1) + pins.size * 1000).toISOString())
      else pins.delete(sessionId)
    })
    const page = new ResumeSessionsPage({
      theme: () => theme, cwd: () => '/workspace/fixture-project', branch: () => 'main',
      listSessions: async () => sessions,
      pins: async () => [...pins].map(([sessionId, pinnedAt]) => ({ sessionId, pinnedAt })),
      setPin, select: vi.fn(), cancel: vi.fn(), changed: vi.fn()
    })
    page.activate()
    await vi.waitFor(() => expect(page.render(100, 24).map(stripTerminalSequences).join('\n')).toContain('Newest conversation'))
    return { page, pins, setPin }
  }

  it('pins the selected session with one key, without resuming, pausing or ending it', async () => {
    const { page, pins, setPin } = await pinPicker()
    expect(page.hint()).toContain('Ctrl+B pin')
    expect(page.handleInput('\x02')).toBe(true)
    await vi.waitFor(() => expect(pins.has('native-a')).toBe(true))
    expect(setPin).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(page.render(100, 24).map(stripTerminalSequences).some(line => line.trim() === 'Pinned')).toBe(true))
    const lines = page.render(100, 24).map(stripTerminalSequences)
    // The pinned row reads as pinned and is still the selected one.
    expect(lines.find(line => line.includes('Oldest conversation'))).toContain('pinned')
    expect(lines.find(line => line.includes('Oldest conversation'))).toContain('❯')
    expect(page.hint()).toContain('Pinned “Oldest conversation”.')
    // A second press unpins it, and the heading goes with the last pin.
    expect(page.handleInput('\x02')).toBe(true)
    await vi.waitFor(() => expect(pins.has('native-a')).toBe(false))
    await vi.waitFor(() => expect(page.render(100, 24).map(stripTerminalSequences)).not.toContain('Pinned'))
    page.dispose()
  })

  it('lists the newest pin first and keeps the rest in catalog order', async () => {
    const { page, pins } = await pinPicker()
    page.handleInput('\x02')
    await vi.waitFor(() => expect(pins.size).toBe(1))
    await vi.waitFor(() => expect(page.render(100, 24).map(stripTerminalSequences).some(line => line.trim() === 'Pinned')).toBe(true))
    // The pin moved the first row into the group; the selection stayed on it, so move down to the next row.
    page.handleInput('\x1b[B')
    page.handleInput('\x02')
    // The list reads again after a write, so wait for the second pinned row rather than for the write.
    await vi.waitFor(() => expect(page.render(100, 24).map(stripTerminalSequences).filter(line => line.includes(' pinned')).length).toBe(2))
    const lines = page.render(100, 24).map(stripTerminalSequences)
    const heading = lines.findIndex(line => line.trim() === 'Pinned')
    const middle = lines.findIndex(line => line.includes('Middle conversation'))
    const oldest = lines.findIndex(line => line.includes('Oldest conversation'))
    const newest = lines.findIndex(line => line.includes('Newest conversation'))
    expect(heading).toBeGreaterThanOrEqual(0)
    expect(middle).toBeGreaterThan(heading)
    expect(oldest).toBeGreaterThan(middle)
    expect(newest).toBeGreaterThan(oldest)
    page.dispose()
  })

  it('keeps the list usable when pins cannot be read, and names a failed write', async () => {
    const directory = await temporaryDirectory()
    const sessionPath = join(directory, 'session.jsonl')
    await writeFile(sessionPath, 'x'.repeat(100))
    const info: SessionInfo = { path: sessionPath, id: 'native-1', cwd: '/workspace/fixture-project', name: 'One conversation', created: new Date(0), modified: new Date(), messageCount: 1, firstMessage: 'hi', allMessagesText: 'hi' }
    const page = new ResumeSessionsPage({
      theme: () => theme, cwd: () => '/workspace/fixture-project', branch: () => 'main',
      listSessions: async () => [info],
      pins: async () => { throw new Error('The pins of this catalog could not be read.') },
      setPin: vi.fn(async () => undefined),
      select: vi.fn(), cancel: vi.fn(), changed: vi.fn()
    })
    page.activate()
    await vi.waitFor(() => expect(page.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('One conversation'))
    // No pin action while the store cannot be read, and the row still resumes.
    expect(page.hint()).not.toContain('Ctrl+B')
    expect(page.handleInput('\x02')).toBe(false)
    page.dispose()

    const failing = new ResumeSessionsPage({
      theme: () => theme, cwd: () => '/workspace/fixture-project', branch: () => 'main',
      listSessions: async () => [info], pins: async () => [],
      setPin: async () => { throw new Error('The pin was not saved.') },
      select: vi.fn(), cancel: vi.fn(), changed: vi.fn()
    })
    failing.activate()
    await vi.waitFor(() => expect(failing.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('One conversation'))
    failing.handleInput('\x02')
    await vi.waitFor(() => expect(failing.hint()).toBe('The pin was not saved.'))
    expect(failing.render(100, 20).map(stripTerminalSequences).join('\n')).toContain('One conversation')
    failing.dispose()
  })

  it('offers no pause or end keys without handlers, and still lists when statuses fail', async () => {
    const { page } = await pickerWith([], { statuses: async () => { throw new Error('offline') } })
    expect(page.hint()).toBe('↑/↓ select · type to search · Enter resume')
    expect(page.handleInput('\x10')).toBe(false)
    page.dispose()
  })
})
