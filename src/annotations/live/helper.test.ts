import { spawn } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { defaultSkillPath } from '../../tools/defaultSkills'
import { Journal } from './journal'

let dir: string
let path: string
const script = () => join(defaultSkillPath('annotate-live'), '..', 'scripts', 'annotate-poll.mjs')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'annotate-helper-'))
  path = join(dir, 'journal.jsonl')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function poll(...extra: string[]): Promise<{ code: number | null; line: Record<string, unknown>; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [script(), path, '--interval=50', ...extra], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, line: stdout.trim() ? JSON.parse(stdout.trim().split('\n')[0]) : {} }))
  })
}

describe('annotate-poll helper', () => {
  it('prints the first unacknowledged event and exits, and repeats it until it is acknowledged', async () => {
    const journal = new Journal(path)
    journal.append({ type: 'session.started', cwd: '/w', runId: 'r', target: null })
    journal.append({ type: 'agent.event', eventId: 'e2', event: { type: 'accept', batchId: 'b1', variant: 2 } })
    const first = await poll('--timeout=5')
    expect(first).toMatchObject({ code: 0, line: { type: 'accept', eventId: 'e2', variant: 2 } })
    expect((await poll('--timeout=5')).line).toMatchObject({ eventId: 'e2' })
    journal.append({ type: 'agent.ack', eventId: 'e2' })
    expect((await poll('--timeout=1')).line).toEqual({ type: 'timeout' })
  })

  it('wakes when an event arrives while it waits', async () => {
    new Journal(path).append({ type: 'session.started', cwd: '/w', runId: 'r', target: null })
    const waiting = poll('--timeout=10')
    await new Promise(resolve => setTimeout(resolve, 200))
    new Journal(path).append({ type: 'agent.event', eventId: 'e9', event: { type: 'conflict', batchId: 'b1', files: ['a'], message: 'm' } })
    expect((await waiting).line).toMatchObject({ type: 'conflict', eventId: 'e9' })
  })

  it('reports exit once the session ended and nothing is waiting', async () => {
    const journal = new Journal(path)
    journal.append({ type: 'session.started', cwd: '/w', runId: 'r', target: null })
    journal.append({ type: 'session.ended', reason: 'run-ended' })
    expect((await poll('--timeout=5')).line).toEqual({ type: 'exit', reason: 'ended' })
  })

  it('a new session after an end waits again', async () => {
    const journal = new Journal(path)
    journal.append({ type: 'session.ended', reason: 'x' })
    journal.append({ type: 'session.started', cwd: '/w', runId: 'r2', target: null })
    expect((await poll('--timeout=1')).line).toEqual({ type: 'timeout' })
  })

  it('ignores a torn last line', async () => {
    const journal = new Journal(path)
    journal.append({ type: 'session.started', cwd: '/w', runId: 'r', target: null })
    appendFileSync(path, '{"type":"agent.ev')
    expect((await poll('--timeout=1')).line).toEqual({ type: 'timeout' })
  })

  it('exits 2 with an error when there is no journal', async () => {
    writeFileSync(join(dir, 'other'), '')
    const result = await poll('--timeout=1')
    expect(result.code).toBe(2)
    expect(result.line).toMatchObject({ type: 'error', error: 'journal_missing' })
  }, 15000)

  it('never prints a credential and takes none', async () => {
    new Journal(path).append({ type: 'session.started', cwd: '/w', runId: 'r', target: null })
    const result = await poll('--timeout=1')
    expect(result.stdout).not.toMatch(/token|secret|key/i)
  })
})
