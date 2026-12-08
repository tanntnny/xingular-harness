import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { runEventSchema, runRecordSchema, type RunEvent, type RunRecord } from '../sessions/contracts'
import { PLAN_READ_ONLY_TOOLS } from '../sessions/planMode'
import type { PiEvent, PiSessionLike, SessionFactoryInput } from '../sessions/runner'
import { loadRun, runDir, saveRun, updateRun } from '../sessions/runStore'
import { methods } from '../server/methods'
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

const call = (input: SessionFactoryInput, steps: unknown, context: Record<string, unknown> = {}) => input.tools.find(tool => tool.name === NEXT_STEPS)!.execute({ steps, ...context })

describe('next-01 offer next steps', () => {
  it('round-trips context, a distinct identity per offer, and the last offer on the run record', async () => {
    const results: unknown[] = []
    const { harness, events, run, cwd } = setup(async input => {
      results.push(await call(input, [{ kind: 'open', label: 'View changes', target: { changes: {} } }]))
      results.push(await call(input, [
        { kind: 'reply', label: 'Start implementing', message: 'Start implementing the plan', mode: 'normal', primary: true },
        { kind: 'open', label: 'Review the spec changes', target: { changes: { scope: 'uncommitted', paths: ['specs/'] } } }
      ], { title: 'Plan ready', description: 'Review it or begin the work.' }))
    })
    writeFileSync(join(cwd, 'x.md'), 'x')
    await run('r1')
    expect(results).toEqual([NEXT_STEPS_RESULT, NEXT_STEPS_RESULT])
    const offers = events.filter(event => event.type === 'next_steps.offered')
    expect(offers).toHaveLength(2)
    const [first, last] = offers.map(event => event.payload as { runId: string; offerId: string })
    expect(first.offerId).toEqual(expect.any(String))
    expect(last).toMatchObject({ runId: 'r1', offerId: expect.any(String), title: 'Plan ready', description: 'Review it or begin the work.' })
    expect(last.offerId).not.toBe(first.offerId)
    const { run: record } = await methods(harness)['runs.load']({ runId: 'r1' }) as { run: RunRecord }
    expect(record.nextStepsOffer).toEqual({ offerId: last.offerId, title: 'Plan ready', description: 'Review it or begin the work.' })
    expect(record.nextSteps).toEqual([
      { kind: 'reply', label: 'Start implementing', message: 'Start implementing the plan', mode: 'normal', primary: true },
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
    ['zero steps', [], /1 to 2/],
    ['three steps', [reply, reply, reply], /1 to 2/],
    ['four steps', [reply, reply, reply, reply], /1 to 2/],
    ['two primary steps', [{ ...reply, primary: true }, { kind: 'dismiss', label: 'Not now', primary: true }], /primary/],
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


describe('next-06 scoped durable dismissal', () => {
  const dismiss = { kind: 'dismiss', label: 'Leave this for later', primary: false }

  it('rejects ineligible targets and closes exactly once, without a message, run, mode change or draft deletion', async () => {
    const { harness, events, run, cwd } = setup(async input => {
      await call(input, [dismiss])
      await call(input, [dismiss], { title: 'Ready for review' })
    })
    const draft = join(cwd, 'draft.md')
    writeFileSync(draft, 'reviewable draft')
    await run('target', { plan: true })
    const root = harness.env.root
    const offerEvents = events.filter(event => event.type === 'next_steps.offered')
    const [replaced, current] = offerEvents.map(event => (event.payload as { offerId: string }).offerId)
    const latestOffer = current
    expect(latestOffer).toEqual(expect.any(String))
    const rpc = methods(harness)
    const target = { sessionId: 's-1', runId: 'target', offerId: latestOffer }
    const resolve = (params = target) => Promise.resolve().then(() => rpc['nextSteps.dismiss'](params))
    await expect(resolve({ ...target, offerId: replaced })).rejects.toMatchObject({ code: 'not_found' })
    await expect(resolve({ ...target, sessionId: 'other' })).rejects.toMatchObject({ code: 'not_found' })

    const original = loadRun(root, 'target')
    const following = { ...original, id: 'following', goal: null, status: 'queued' as const, endedAt: null, startedAt: new Date(Date.parse(original.startedAt) + 10).toISOString(), nextSteps: undefined, nextStepsOffer: undefined }
    saveRun(root, following)
    await expect(resolve()).rejects.toMatchObject({ code: 'session_busy' })
    const background = harness.runs.start(target.sessionId, following.id)
    await expect(resolve()).rejects.toMatchObject({ code: 'session_busy' })
    background.finish('completed')
    const before = events.length
    await expect(Promise.all([resolve(), resolve()])).resolves.toEqual([{ runId: 'target', offerId: latestOffer }, { runId: 'target', offerId: latestOffer }])
    expect(events.slice(before).map(event => event.type)).toEqual(['next_steps.dismissed'])
    expect(readFileSync(draft, 'utf8')).toBe('reviewable draft')
    expect((await rpc['runs.list']({ filter: { sessionId: target.sessionId } }) as RunRecord[]).map(record => record.id)).toEqual(['following', 'target'])
    const replay = await methods(harness)['runs.load']({ runId: 'target' }) as { run: RunRecord; events: RunEvent[]; lastSequence: number }
    expect(replay.run).toEqual({ ...original, nextStepsOffer: { offerId: latestOffer, title: 'Ready for review', dismissed: true } })
    expect(replay.events.at(-1)).toMatchObject({ sequence: replay.lastSequence, type: 'next_steps.dismissed', payload: { runId: 'target', offerId: latestOffer } })
    // Recover the durable receipt if the host stopped after the event append but before the record write.
    updateRun(root, 'target', record => { record.nextStepsOffer = original.nextStepsOffer })
    const raw = JSON.parse(readFileSync(join(runDir(root, 'target'), 'run.json'), 'utf8'))
    expect(raw.nextStepsOffer.dismissed).toBeUndefined()
    expect(loadRun(root, 'target').nextStepsOffer?.dismissed).toBe(true)
    await expect(resolve()).resolves.toEqual({ runId: 'target', offerId: latestOffer })
    expect(events.filter(event => event.type === 'next_steps.dismissed')).toHaveLength(1)
  })

  it.each(['user message', 'replacement offer', 'user steer'])('rejects an unresolved offer after a newer %s', async reason => {
    let count = 0
    const { harness, run } = setup(async input => {
      if (++count === 1 || reason === 'replacement offer') await call(input, [dismiss])
    })
    await run('target')
    const root = harness.env.root
    const target = loadRun(root, 'target')
    const offerId = target.nextStepsOffer?.offerId
    expect(offerId).toEqual(expect.any(String))
    if (reason === 'user steer') {
      saveRun(root, { ...target, id: 'steer', goal: null, status: 'queued', startedAt: new Date(Date.parse(target.startedAt) + 10).toISOString(), endedAt: null, nextSteps: undefined, nextStepsOffer: undefined })
      const later = harness.runs.start(target.sessionId, 'steer')
      later.emit('message.steered', { text: 'Take another direction' })
      later.finish('completed')
    } else await run('later', { text: reason === 'user message' ? 'New request' : '' })
    expect(() => methods(harness)['nextSteps.dismiss']({ sessionId: target.sessionId, runId: target.id, offerId })).toThrow(/current/i)
    expect(loadRun(root, 'target').nextStepsOffer?.dismissed).toBeUndefined()
  })

  it('still parses and replays a four-action legacy offer without changing its saved event', async () => {
    const { harness, run } = setup()
    await run('seed')
    const root = harness.env.root
    const original = loadRun(root, 'seed')
    const steps = ['A', 'B', 'C', 'D'].map(label => ({ kind: 'reply' as const, label, message: label }))
    expect(runRecordSchema.parse({ ...original, nextSteps: steps }).nextSteps).toEqual(steps)
    saveRun(root, { ...original, id: 'legacy', status: 'queued', endedAt: null })
    const live = harness.runs.start(original.sessionId, 'legacy')
    live.emit('next_steps.offered', { runId: 'legacy', steps })
    live.finish('completed')
    const path = join(runDir(root, 'legacy'), 'events.jsonl')
    const before = readFileSync(path, 'utf8')
    const saved = loadRun(root, 'legacy')
    expect(saved.nextSteps).toEqual(steps)
    expect(saved.nextStepsOffer).toBeUndefined()
    const replay = await methods(harness)['runs.load']({ runId: 'legacy' }) as { events: RunEvent[] }
    expect(runEventSchema.parse(replay.events.find(event => event.type === 'next_steps.offered')).payload).toEqual({ runId: 'legacy', steps })
    expect(readFileSync(path, 'utf8')).toBe(before)
  })
})
