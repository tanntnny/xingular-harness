import { expect, test, vi } from 'vitest'

import type { LiveSessionStatus } from './live'
import { endSession, pauseSession, type SessionControlDeps } from './sessionControl'

const live = (sessionId: string, activeRunId: string | null): LiveSessionStatus => ({
  sessionId, nativeSessionId: `native-${sessionId}`, sessionFile: null, activeRunId, lastRunId: 'r', runs: 1,
  openedAt: '2026-01-01T00:00:00.000Z', idleSince: null, followUps: []
})

function deps(sessions: LiveSessionStatus[], detached: string[] = []) {
  const interrupt = vi.fn(async () => undefined)
  const closeLive = vi.fn(() => ({ closed: true, afterRun: null }))
  const dispose = vi.fn(async () => undefined)
  const value: SessionControlDeps = {
    runs: { interrupt },
    sessions: { liveSessions: () => sessions, closeLive },
    terminals: { detached: () => detached.map((sessionId) => ({ sessionId })), dispose }
  }
  return { value, interrupt, closeLive, dispose }
}

test('pausing interrupts the run a live session is working on', async () => {
  const { value, interrupt } = deps([live('s1', 'run-1')])
  await expect(pauseSession(value, 's1')).resolves.toEqual({ sessionId: 's1', runId: 'run-1' })
  expect(interrupt).toHaveBeenCalledWith('run-1')
})

test('pausing refuses a session that is closed or idle', async () => {
  await expect(pauseSession(deps([]).value, 's1')).rejects.toMatchObject({ code: 'not_found' })
  const idle = deps([live('s1', null)])
  await expect(pauseSession(idle.value, 's1')).rejects.toMatchObject({ code: 'run_not_active' })
  expect(idle.interrupt).not.toHaveBeenCalled()
})

test('ending a busy session interrupts it before closing', async () => {
  const { value, interrupt, closeLive, dispose } = deps([live('s1', 'run-1')])
  await expect(endSession(value, 's1')).resolves.toEqual({ sessionId: 's1', ended: true, interruptedRunId: 'run-1' })
  expect(interrupt).toHaveBeenCalledWith('run-1')
  expect(closeLive).toHaveBeenCalledWith('s1')
  expect(interrupt.mock.invocationCallOrder[0]).toBeLessThan(closeLive.mock.invocationCallOrder[0])
  expect(dispose).not.toHaveBeenCalled()
})

test('ending an idle session only closes it, and a detached terminal is disposed too', async () => {
  const idle = deps([live('s1', null)])
  await expect(endSession(idle.value, 's1')).resolves.toMatchObject({ ended: true, interruptedRunId: null })
  expect(idle.interrupt).not.toHaveBeenCalled()
  const detached = deps([live('s2', 'run-2')], ['s2'])
  await endSession(detached.value, 's2')
  expect(detached.dispose).toHaveBeenCalledWith('s2')
})

test('ending a session that is not open reports it ended nothing', async () => {
  const none = deps([])
  await expect(endSession(none.value, 'gone')).resolves.toEqual({ sessionId: 'gone', ended: false, interruptedRunId: null })
  expect(none.closeLive).not.toHaveBeenCalled()
})
