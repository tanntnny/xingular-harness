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

  it('offers no pause or end keys without handlers, and still lists when statuses fail', async () => {
    const { page } = await pickerWith([], { statuses: async () => { throw new Error('offline') } })
    expect(page.hint()).toBe('↑/↓ select · type to search · Enter resume')
    expect(page.handleInput('\x10')).toBe(false)
    page.dispose()
  })
})
