import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { freezeRun } from '../capabilities/runSnapshot'
import { createEnv } from '../core/env'
import { closeIndex, deleteIndex } from '../core/index'
import { writeJson } from '../core/fs'
import { runRecordSchema, type RunEvent, type RunRecord } from '../sessions/contracts'
import { appendEvent, saveRun } from '../sessions/runStore'
import { dispatch } from '../tools/dispatch'
import * as cases from './store'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    closeIndex(root)
    rmSync(root, { recursive: true, force: true })
  }
})

function setup(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-cases-'))
  roots.push(root)
  writeJson(join(root, 'projects.json'), [{ id: 'p1', name: 'App', slug: 'app', rootPath: '/tmp/app', autoMaintenance: true, createdAt: 't' }])
  return root
}

function record(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return runRecordSchema.parse({
    id,
    projectId: 'p1',
    mode: 'code',
    harness: 'pi',
    sessionType: 'terminal',
    sessionId: 's1',
    nativeSessionId: 'n1',
    workingDirectory: '/tmp/app',
    startedAt: `2026-11-19T10:00:0${id.slice(-1)}.000Z`,
    endedAt: `2026-11-19T10:01:0${id.slice(-1)}.000Z`,
    status: 'completed',
    model: 'provider/model',
    terminalCode: 'completed',
    ...fields
  })
}

function event(runId: string, sequence: number, type: RunEvent['type'], payload: unknown): RunEvent {
  return {
    id: `${runId}-${sequence}`,
    runId,
    sessionId: 's1',
    sequence,
    timestamp: `2026-11-19T10:00:${String(sequence).padStart(2, '0')}.000Z`,
    type,
    payload
  } as RunEvent
}

function finish(root: string, run: RunRecord, events: RunEvent[] = []): void {
  saveRun(root, run)
  freezeRun(root, run.id, {}, { version: 1, tools: ['read', 'edit'], connectors: [], contributions: ['session-meta/tool/case_save'] })
  writeJson(join(root, 'runs', run.id, 'context.json'), {
    runId: run.id,
    profile: 'session',
    sections: [
      { id: 'system', title: 'System', body: 'Plan mode is research-only. Read the request before editing.', sources: [], budget: 1000, size: 48, cut: false },
      { id: 'tools', title: 'Tools', body: 'Use read to inspect and edit to change.', sources: [], budget: 1000, size: 40, cut: false }
    ],
    toolGroups: [{ group: 'Native', tools: ['read', 'edit'] }],
    compiledAt: '2026-11-19T10:00:00.000Z'
  })
  for (const entry of events) appendEvent(root, entry)
  return
}

function conversation(root: string): void {
  finish(root, record('r1'), [
    event('r1', 0, 'message.completed', { messageId: 'm1', role: 'user', text: 'Fix the plan-mode bug.' }),
    event('r1', 1, 'tool.refused', { toolCallId: 't1', name: 'edit', code: 'plan_mode', reason: 'Plan mode is research-only.' }),
    event('r1', 2, 'message.completed', { messageId: 'm2', role: 'assistant', text: 'I edited the file instead of asking.' })
  ])
  finish(root, record('r2'), [
    event('r2', 0, 'message.completed', { messageId: 'm3', role: 'user', text: 'Now run the tests.' }),
    event('r2', 1, 'message.completed', { messageId: 'm4', role: 'assistant', text: 'The tests pass.' })
  ])
  finish(root, record('r3', { status: 'running', endedAt: null }), [])
  finish(root, record('r4', { parentRunId: 'r1' }), [])
  finish(root, record('r5', { trigger: 'reflection' }), [])
}

test('saves the settled top-level runs of a session with a frozen digest and tags', () => {
  const root = setup()
  conversation(root)
  const saved = cases.save(root, { sessionId: 's1', note: 'Plan mode ignored my ask. #plan-mode #context' })
  expect(saved.runningExcluded).toBe(true)
  expect(saved.case.runs.map((run) => run.id)).toEqual(['r1', 'r2'])
  expect(saved.case.tags).toEqual(['plan-mode', 'context'])
  expect(saved.case.title).toBe('Plan mode ignored my ask. #plan-mode #context')
  expect(saved.case.runs[0]!.refusals).toEqual([expect.objectContaining({ type: 'tool.refused', code: 'plan_mode' })])
  expect(saved.case.runs[0]!.sections.map((section) => section.id)).toEqual(['system', 'tools'])
  expect(saved.case.runs[0]!.tools).toEqual(['read', 'edit'])
  const file = join(root, 'cases', saved.case.id, 'case.json')
  expect(existsSync(file)).toBe(true)
  expect(existsSync(join(root, 'cases', saved.case.id, 'transcript.md'))).toBe(true)
  const transcript = readFileSync(join(root, 'cases', saved.case.id, 'transcript.md'), 'utf8')
  expect(transcript).toContain('Plan mode is research-only.')
  expect(transcript).toContain('I edited the file instead of asking.')
  expect(transcript).toContain('edit refused (plan_mode)')
})

test('versions checks while keeping the exact source run and snapshot', () => {
  const root = setup()
  const snapshot = { kind: 'git-snapshot' as const, repo: '/tmp/app', commit: 'a'.repeat(40) }
  finish(root, record('r1', { workspaceSnapshot: snapshot }), [event('r1', 0, 'message.completed', { messageId: 'm1', role: 'user', text: 'Write a test.' })])
  finish(root, record('r2'), [event('r2', 0, 'message.completed', { messageId: 'm2', role: 'user', text: 'An unrelated follow-up.' })])
  const { case: saved } = cases.save(root, { runId: 'r1', note: 'Regression case' })
  const initial = cases.revision(root, saved.id)
  expect(initial).toMatchObject({ version: 1, checks: [], replay: { runId: 'r1', request: 'Write a test.', snapshot } })
  const updated = cases.saveChecks(root, saved.id, 1, [{ kind: 'file', name: 'Test exists', path: 'a.test.ts' }])
  expect(updated.version).toBe(2)
  expect(cases.revision(root, saved.id, 1)).toEqual(initial)
  expect(cases.revision(root, saved.id).replay).toEqual(initial.replay)
  expect(() => cases.saveChecks(root, saved.id, 1, [])).toThrow(/changed/)
  expect(() => cases.saveChecks(root, saved.id, 2, [{ kind: 'file', name: 'Outside', path: '../secret' }])).toThrow(/inside/)
})

test('redacts credential markers from the frozen digest', () => {
  const root = setup()
  finish(root, record('r1'), [
    event('r1', 0, 'tool.completed', { toolCallId: 't1', name: 'bash', ok: true, output: 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789' })
  ])
  const saved = cases.save(root, { sessionId: 's1', note: 'The token leaked into the output.' })
  const transcript = readFileSync(join(root, 'cases', saved.case.id, 'transcript.md'), 'utf8')
  expect(transcript).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  expect(transcript).toContain('[redacted]')
})

test('lists, searches and filters cases newest first, from the index and after its deletion', () => {
  const root = setup()
  conversation(root)
  const first = cases.save(root, { sessionId: 's1', note: 'Plan mode ignored my ask. #plan-mode' }, { now: '2026-11-18T12:00:00.000Z' })
  const second = cases.save(root, { runId: 'r2', note: 'The tests report passes without running. #tests' }, { now: '2026-11-19T12:00:00.000Z' })
  expect(cases.list(root).map((entry) => entry.id)).toEqual([second.case.id, first.case.id])
  expect(cases.list(root, { query: 'plan mode' }).map((entry) => entry.id)).toEqual([first.case.id])
  expect(cases.list(root, { tag: 'tests' }).map((entry) => entry.id)).toEqual([second.case.id])
  expect(cases.list(root, { project: 'p1' })).toHaveLength(2)
  expect(cases.list(root, { since: '2026-11-19' }).map((entry) => entry.id)).toEqual([second.case.id])
  deleteIndex(root)
  expect(cases.list(root).map((entry) => entry.id)).toEqual([second.case.id, first.case.id])
})

test('reads a transcript in pages and resolves an unambiguous prefix', () => {
  const root = setup()
  conversation(root)
  const saved = cases.save(root, { sessionId: 's1', note: 'Plan mode ignored my ask.' })
  const page = cases.read(root, saved.case.id.slice(0, 12), { offset: 0, limit: 40 })
  expect(page.case.id).toBe(saved.case.id)
  expect(page.transcript).toHaveLength(40)
  expect(page.nextOffset).toBe(40)
  const rest = cases.read(root, saved.case.id, { offset: page.nextOffset!, limit: 1_000_000 })
  expect(rest.transcript.length).toBeGreaterThan(0)
  expect(rest.nextOffset).toBeNull()
})

test('matches a resumed conversation by native session id', () => {
  const root = setup()
  finish(root, record('r1', { sessionId: 'old', nativeSessionId: 'n1' }))
  finish(root, record('r2', { sessionId: 'new', nativeSessionId: 'n1' }))
  const saved = cases.save(root, { sessionId: 'new', nativeSessionId: 'n1', note: 'The resumed conversation lost the plan.' })
  expect(saved.case.runs.map((run) => run.id)).toEqual(['r1', 'r2'])
})

test('refuses an empty note, a credential note and a conversation without a settled reply', () => {
  const root = setup()
  conversation(root)
  expect(() => cases.save(root, { sessionId: 's1', note: '   ' })).toThrow(/note/)
  expect(() => cases.save(root, { sessionId: 's1', note: 'key ghp_abcdefghijklmnopqrstuvwxyz' })).toThrow(/credential/)
  expect(() => cases.save(root, { sessionId: 'missing', note: 'Nothing to save.' })).toThrow(/finished reply/)
})

test('removes a case to trash without touching its runs', () => {
  const root = setup()
  conversation(root)
  const saved = cases.save(root, { sessionId: 's1', note: 'Plan mode ignored my ask.' })
  const removed = cases.remove(root, saved.case.id)
  expect(existsSync(join(root, 'cases', saved.case.id))).toBe(false)
  expect(existsSync(removed.path)).toBe(true)
  expect(existsSync(join(root, 'runs', 'r1', 'run.json'))).toBe(true)
  expect(cases.list(root)).toEqual([])
})

test('the model tools save, list, read and remove through one dispatch entry point', () => {
  const root = setup()
  conversation(root)
  const env = createEnv(root, { productName: 'Xingular Harness' })
  const context = { runId: 'r3', sessionId: 's1', actor: 'Code' }
  const savedText = dispatch(env, context, 'case.save', { note: 'Plan mode ignored my ask.' })
  expect(savedText).toContain('Saved case')
  expect(savedText).toContain('reply in progress is not included')
  const listText = dispatch(env, context, 'cases.list', {})
  expect(listText).toContain('Plan mode ignored my ask.')
  const id = /Saved case ([^ ]+)/.exec(savedText)![1]!
  const readText = dispatch(env, context, 'cases.read', { id })
  expect(readText).toContain('Plan mode is research-only.')
  const removed = dispatch(env, context, 'cases.remove', { id })
  expect(removed).toContain('Removed case')
  expect(dispatch(env, context, 'cases.list', {})).toContain('No saved cases')
})
