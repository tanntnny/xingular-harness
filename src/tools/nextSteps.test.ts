import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import type { RunEvent, RunRecord } from '../sessions/contracts'
import { PLAN_READ_ONLY_TOOLS } from '../sessions/planMode'
import type { PiEvent, PiSessionLike, SessionFactoryInput } from '../sessions/runner'
import { loadRun } from '../sessions/runStore'
import type { SessionRunInput } from '../sessions/sessions'
import { NEXT_STEPS, NEXT_STEPS_RESULT, nextStepsTool } from './nextSteps'

const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
const open: Harness[] = []
afterEach(async () => { for (const harness of open.splice(0)) await harness.close() })

function setup(script: (input: SessionFactoryInput) => Promise<void> = async () => undefined) {
  const inputs: SessionFactoryInput[] = []
  const harness = createHarness({
    dataRoot: mkdtempSync(join(tmpdir(), 'next-data-')), stateDir: mkdtempSync(join(tmpdir(), 'next-state-')), secrets: memorySecretStore(),
    sessionFactory: async input => {
      inputs.push(input)
      let listener: (event: PiEvent) => void = () => undefined
      const session: PiSessionLike = {
        sessionId: `native-${inputs.length}`,
        subscribe: fn => { listener = fn; return () => undefined },
        prompt: async () => {
          await script(input)
          listener({ type: 'message_start', message: { role: 'assistant' } })
          listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } })
        },
        sendCustomMessage: async () => undefined,
        abort: async () => undefined,
        dispose: () => undefined
      }
      return session
    }
  })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const events: RunEvent[] = []
  harness.runs.listen(event => void events.push(event))
  const cwd = realpathSync(harness.env.root)
  const run = async (id: string, extra: Partial<SessionRunInput> = {}) => {
    await harness.sessions.run({ run: { id, sessionId: 's-1' }, cwd, sessionDir: join(harness.env.root, 'sessions', 's-1'), text: 'hello', caller: { agentId: 'a', agentName: 'A', actor: 'Chat' }, tools: { allow: ['read'] }, ...extra })
    for (let i = 0; i < 100 && !['completed', 'failed', 'interrupted'].includes(loadRun(harness.env.root, id).status); i++) await tick()
  }
  return { harness, events, run, inputs, cwd }
}

const call = (input: SessionFactoryInput, steps: unknown) => input.tools.find(tool => tool.name === NEXT_STEPS)!.execute({ steps })

describe('next-01 offer next steps', () => {
  it('emits one next_steps.offered event and saves the last offer on the run record', async () => {
    const results: unknown[] = []
    const { harness, events, run, cwd } = setup(async input => {
      results.push(await call(input, [{ kind: 'reply', label: 'Start', message: 'Start implementing' }]))
      results.push(await call(input, [
        { kind: 'reply', label: 'Start implementing', message: 'Start implementing the plan', mode: 'normal' },
        { kind: 'open', label: 'Review the spec changes', target: { changes: { scope: 'uncommitted', paths: ['specs/'] } } }
      ]))
    })
    writeFileSync(join(cwd, 'x.md'), 'x')
    await run('r1')
    expect(results).toEqual([NEXT_STEPS_RESULT, NEXT_STEPS_RESULT])
    const offers = events.filter(event => event.type === 'next_steps.offered')
    expect(offers).toHaveLength(2)
    expect((offers[1].payload as { runId: string }).runId).toBe('r1')
    const record = loadRun(harness.env.root, 'r1')
    expect(record.nextSteps).toEqual([
      { kind: 'reply', label: 'Start implementing', message: 'Start implementing the plan', mode: 'normal' },
      { kind: 'open', label: 'Review the spec changes', target: { changes: { scope: 'uncommitted', paths: ['specs/'] } } }
    ])
  })
})

describe('next-02 invalid steps are refused', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'next-cwd-')))
  mkdirSync(join(cwd, 'docs'))
  writeFileSync(join(cwd, 'docs', 'a.md'), 'a')
  const emitted: unknown[] = []
  const tool = nextStepsTool({ runId: 'r', cwd, emit: (_type, payload) => void emitted.push(payload) })
  const reply = { kind: 'reply', label: 'Go', message: 'Go' }
  it.each([
    ['zero steps', [], /1 to 4/],
    ['five steps', [reply, reply, reply, reply, reply], /1 to 4/],
    ['a long label', [{ ...reply, label: 'x'.repeat(41) }], /steps\[0\]\.label/],
    ['a missing file', [{ kind: 'open', label: 'Open', target: { file: 'docs/missing.md' } }], /steps\[0\]\.target\.file/],
    ['a file outside the cwd', [{ kind: 'open', label: 'Open', target: { file: '../etc/hosts' } }], /steps\[0\]\.target\.file/],
    ['an unknown scope', [{ kind: 'open', label: 'Open', target: { changes: { scope: 'staged' } } }], /steps\[0\]\.target\.changes\.scope/]
  ])('refuses %s', async (_name, steps, error) => {
    expect(await tool.execute({ steps })).toMatch(error)
    expect(emitted).toEqual([])
  })
  it('accepts an existing file under the cwd', async () => {
    expect(await tool.execute({ steps: [{ kind: 'open', label: 'Open', target: { file: 'docs/a.md' } }] })).toBe(NEXT_STEPS_RESULT)
  })
})

describe('next-03 a reply step runs like a typed message', () => {
  it('gives the same run record as a typed message, and a plan turn with mode plan', async () => {
    const { harness, run } = setup()
    await run('typed', { text: 'Start implementing' })
    await run('chip', { text: 'Start implementing' })
    await run('planned', { text: 'Revise the plan together', plan: true })
    const strip = (record: RunRecord) => {
      const { id: _id, startedAt: _s, endedAt: _e, nativeSessionId: _n, workspaceSnapshot: _w, workspaceSnapshotEnd: _we, ...rest } = record
      return rest
    }
    expect(strip(loadRun(harness.env.root, 'chip'))).toEqual(strip(loadRun(harness.env.root, 'typed')))
    expect(loadRun(harness.env.root, 'planned').effectiveMode).toBe('plan')
  })
})

describe('next-04 available in every space and in Plan mode', () => {
  it('is listed in Chat, Code and Bench, and kept in plan turns', async () => {
    const { run, inputs } = setup()
    await run('chat', { run: { id: 'chat', sessionId: 's-1', preset: 'chat' } })
    await run('code', { run: { id: 'code', sessionId: 's-2', preset: 'code' } })
    await run('bench', { run: { id: 'bench', sessionId: 's-3', preset: 'workbench' } })
    await run('plan', { run: { id: 'plan', sessionId: 's-4' }, plan: true })
    expect(inputs.map(input => input.tools.some(tool => tool.name === NEXT_STEPS))).toEqual([true, true, true, true])
    expect(PLAN_READ_ONLY_TOOLS.has(NEXT_STEPS)).toBe(true)
  })

  it('is not given to a subagent', async () => {
    const { run, inputs } = setup()
    await run('child', { run: { id: 'child', sessionId: 's-5', relation: 'subagent', parentRunId: 'p' }, depth: 1 })
    expect(inputs[0].tools.some(tool => tool.name === NEXT_STEPS)).toBe(false)
  })
})
