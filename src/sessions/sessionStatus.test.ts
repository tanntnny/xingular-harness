import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { closeIndex } from '../core/index'
import { runRecordSchema, type RunRecord } from './contracts'
import type { LiveSessionStatus } from './live'
import { latestRunsByNative } from './runIndex'
import { saveRun } from './runStore'
import { sessionStatuses, statusOfRun } from './sessionStatus'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => {
  closeIndex(root)
  rmSync(root, { recursive: true, force: true })
}))
const temp = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'harness-session-status-'))
  roots.push(root)
  return root
}

const run = (id: string, nativeSessionId: string | null, status: string, startedAt: string, extra: Partial<RunRecord> = {}): RunRecord => runRecordSchema.parse({
  id, sessionId: `session-${nativeSessionId ?? id}`, projectId: null, mode: 'chat', harness: 'pi', sessionType: 'terminal', nativeSessionId,
  workingDirectory: null, worktreeId: null, goal: null, status, startedAt, endedAt: status === 'running' ? null : startedAt, ...extra
})

const live = (nativeSessionId: string, activeRunId: string | null): LiveSessionStatus => ({
  sessionId: `session-${nativeSessionId}`, nativeSessionId, sessionFile: null, activeRunId, lastRunId: 'x', runs: 1,
  openedAt: '2026-01-01T00:00:00.000Z', idleSince: null, followUps: []
})

test('reads a run as one status', () => {
  expect(statusOfRun(null)).toBe('idle')
  expect(statusOfRun({ status: 'running', terminalCode: null })).toBe('working')
  expect(statusOfRun({ status: 'queued', terminalCode: null })).toBe('working')
  expect(statusOfRun({ status: 'waiting_for_approval', terminalCode: null })).toBe('waiting_for_approval')
  expect(statusOfRun({ status: 'waiting_for_input', terminalCode: null })).toBe('waiting_for_input')
  expect(statusOfRun({ status: 'interrupted', terminalCode: 'user_abort' })).toBe('paused')
  expect(statusOfRun({ status: 'interrupted', terminalCode: 'harness_restart' })).toBe('interrupted')
  expect(statusOfRun({ status: 'interrupted', terminalCode: null })).toBe('paused')
  expect(statusOfRun({ status: 'failed', terminalCode: null })).toBe('failed')
  expect(statusOfRun({ status: 'completed', terminalCode: null })).toBe('idle')
})

test('finds the newest run of each native history', () => {
  const root = temp()
  saveRun(root, run('a-1', 'native-a', 'completed', '2026-10-01T10:00:00.000Z'))
  saveRun(root, run('a-2', 'native-a', 'interrupted', '2026-10-02T10:00:00.000Z', { terminalCode: 'user_abort' }))
  saveRun(root, run('b-1', 'native-b', 'failed', '2026-10-01T10:00:00.000Z'))
  saveRun(root, run('no-history', null, 'completed', '2026-10-03T10:00:00.000Z'))
  expect([...latestRunsByNative(root, ['native-a', 'native-b', 'native-c'])]).toEqual([['native-a', 'a-2'], ['native-b', 'b-1']])
})

test('lists a status per history, with live and resumable', () => {
  const root = temp()
  saveRun(root, run('paused-1', 'native-paused', 'interrupted', '2026-10-02T10:00:00.000Z', { terminalCode: 'user_abort' }))
  saveRun(root, run('busy-1', 'native-busy', 'running', '2026-10-02T10:00:00.000Z'))
  saveRun(root, run('stale-1', 'native-stale', 'running', '2026-10-02T10:00:00.000Z'))
  saveRun(root, run('done-1', 'native-done', 'completed', '2026-10-02T10:00:00.000Z'))
  saveRun(root, run('open-1', 'native-open', 'completed', '2026-10-02T10:00:00.000Z', { openTodos: 2 }))
  const entries = sessionStatuses({
    root,
    nativeSessionIds: ['native-paused', 'native-busy', 'native-stale', 'native-done', 'native-new', 'native-open'],
    live: [live('native-busy', 'busy-1'), live('native-stale', null)]
  })
  const byId = Object.fromEntries(entries.map((entry) => [entry.nativeSessionId, entry]))
  expect(byId['native-paused']).toMatchObject({ status: 'paused', live: false, activeRunId: null, lastRunId: 'paused-1', resumable: true })
  expect(byId['native-busy']).toMatchObject({ status: 'working', live: true, activeRunId: 'busy-1', resumable: false })
  // A record that still says running, while the live session is idle, does not read as working.
  expect(byId['native-stale']).toMatchObject({ status: 'idle', live: true, activeRunId: null })
  expect(byId['native-done']).toMatchObject({ status: 'idle', resumable: false })
  expect(byId['native-done']).not.toHaveProperty('openTodos')
  // A completed reply that left todo items open says how many (PROP-0053).
  expect(byId['native-open']).toMatchObject({ status: 'idle', openTodos: 2 })
  expect(byId['native-new']).toMatchObject({ status: 'idle', lastRunId: null, sessionId: null })
  expect(entries.map((entry) => entry.nativeSessionId)).toEqual(['native-paused', 'native-busy', 'native-stale', 'native-done', 'native-new', 'native-open'])
})
