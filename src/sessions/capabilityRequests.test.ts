// request_capability through the real Sessions, with a fake Pi session: an attended agent asks, a
// person answers a question card, and the plugin is switched on for the next run, not this one.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { loadRun as loadCapabilitySnapshot } from '../capabilities/runSnapshot'
import { createHarness, type Harness } from '../harness'
import * as attachments from '../plugins/attachments'
import { LESSONS_CODE } from '../plugins/firstParty'
import { REQUEST_CAPABILITY } from '../tools/requestCapability'
import type { ToolSpec } from '../tools/types'
import type { RunEvent } from './contracts'
import type { PiEvent, PiSessionLike, SessionFactory, SessionFactoryInput } from './runner'
import { loadRun } from './runStore'
import type { SessionRunInput } from './sessions'

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check: () => boolean, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await tick(10)
}
const open: Harness[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
})

const LESSONS_CONTRIBUTION = `lessons/code/${LESSONS_CODE}`

interface Script {
  /** Called inside the model's turn with the tools that run has. */
  turn?: (tools: ToolSpec[], text: string) => Promise<void>
  fail?: boolean
}

function setup(script: Script = {}) {
  const prompts: string[] = []
  const inputs: SessionFactoryInput[] = []
  const factory: SessionFactory = async (input) => {
    inputs.push(input)
    let current = input
    let listener: (event: PiEvent) => void = () => undefined
    const session: PiSessionLike = {
      sessionId: 'native-1',
      subscribe: (fn) => { listener = fn; return () => undefined },
      prompt: async (text) => {
        prompts.push(text)
        await script.turn?.(current.tools, text)
        listener({ type: 'message_start', message: { role: 'assistant' } })
        listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `reply to ${text}` }] } })
        if (script.fail) throw new Error('provider down')
      },
      sendCustomMessage: async () => undefined,
      abort: async () => undefined,
      dispose: () => undefined,
      rebind: async (next) => { current = next }
    }
    return session
  }
  const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'cap-data-')), stateDir: mkdtempSync(join(tmpdir(), 'cap-state-')), secrets: memorySecretStore(), sessionFactory: factory })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const events: RunEvent[] = []
  harness.runs.listen((event) => void events.push(event))
  const sessionDir = join(harness.env.root, 'sessions', 'agent-1')
  const run = (id: string, extra: Partial<SessionRunInput> = {}) =>
    harness.sessions.run({ run: { id, sessionId: 'agent-1' }, cwd: harness.env.root, sessionDir, text: `hello ${id}`, caller: { agentId: 'agent-1', agentName: 'Helper', actor: 'Chat' }, tools: { allow: ['read'] }, ...extra })
  /** Answers the next unanswered question card the way a person would. */
  const answered = new Set<string>()
  const pending = () => events.find((event) => event.type === 'question.requested' && !answered.has((event.payload as { questionId: string }).questionId))
  const answer = async (choice: string): Promise<void> => {
    await until(() => pending() !== undefined)
    const asked = pending()!
    const questionId = (asked.payload as { questionId: string }).questionId
    answered.add(questionId)
    harness.runs.answerQuestion(asked.runId, questionId, { selected: [choice] })
  }
  const questions = () => events.filter((event) => event.type === 'question.requested')
  return { harness, events, run, answer, questions, prompts, inputs }
}

const request = (tools: ToolSpec[], id = 'lessons') => tools.find((tool) => tool.name === REQUEST_CAPABILITY)!.execute({ id, reason: 'The person asked me to learn from this.' }) as Promise<string>

describe('request_capability in a session', () => {
  it('is offered to a person\'s own top-level reply, and the prompt says how to use it', async () => {
    const { run, inputs } = setup()
    await run('r1')
    await tick()
    expect(inputs[0].tools.map((tool) => tool.name)).toContain(REQUEST_CAPABILITY)
    expect(inputs[0].allow).toContain(REQUEST_CAPABILITY)
    expect(inputs[0].params.system).toContain('call request_capability')
    expect(inputs[0].tools.find((tool) => tool.name === REQUEST_CAPABILITY)!.description).toContain('- lessons:')
  })

  it('lists desktop control to request, unless the host supplies its own and turns it off', async () => {
    const on = setup()
    await on.run('r1')
    await tick()
    expect(on.inputs[0].tools.find((tool) => tool.name === REQUEST_CAPABILITY)!.description).toContain('- desktop:')
    expect(on.harness.descriptors.some((descriptor) => descriptor.id === 'desktop')).toBe(true)

    const prompts: SessionFactoryInput[] = []
    const factory: SessionFactory = async (input) => {
      prompts.push(input)
      return { sessionId: 'n', subscribe: () => () => undefined, prompt: async () => undefined, sendCustomMessage: async () => undefined, abort: async () => undefined, dispose: () => undefined }
    }
    const off = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'cap-off-data-')), stateDir: mkdtempSync(join(tmpdir(), 'cap-off-state-')), secrets: memorySecretStore(), sessionFactory: factory, desktop: false })
    open.push(off)
    off.accounts.create('Main', 'apiKey')
    await off.sessions.run({ run: { id: 'r1', sessionId: 'agent-1' }, cwd: off.env.root, sessionDir: join(off.env.root, 'sessions', 'agent-1'), text: 'hi', caller: { agentId: 'agent-1', agentName: 'Helper', actor: 'Chat' }, tools: { allow: ['read'] } })
    await tick()
    const description = prompts[0].tools.find((tool) => tool.name === REQUEST_CAPABILITY)!.description
    expect(description).toContain('- lessons:')
    expect(description).not.toContain('- desktop:')
    expect(off.descriptors.some((descriptor) => descriptor.id === 'desktop')).toBe(false)
    expect(off.world.plugins.some((plugin) => plugin.id === 'desktop')).toBe(false)
    expect(prompts[0].tools.some((tool) => tool.name.startsWith('desktop_'))).toBe(false)
  })

  it('is not offered to unattended, child, probe, depth or tool-less runs, even when asked for by name', async () => {
    const { run, inputs } = setup()
    const allow = { allow: ['read', REQUEST_CAPABILITY] }
    await run('automatic', { automatic: true, tools: allow })
    await run('probe', { run: { id: 'probe', sessionId: 'agent-1', trigger: 'probe' }, tools: allow })
    await run('child', { run: { id: 'child', sessionId: 'agent-1', relation: 'subagent' }, tools: allow, depth: 1 })
    await run('bare', { harnessTools: false, tools: allow })
    await tick()
    expect(inputs).toHaveLength(4)
    for (const input of inputs) {
      expect(input.tools.map((tool) => tool.name)).not.toContain(REQUEST_CAPABILITY)
      expect(input.allow).not.toContain(REQUEST_CAPABILITY)
    }
  })

  it('switches the plugin on after Enable, for the next run and not this one', async () => {
    const { harness, run, answer, inputs } = setup({ turn: async (tools) => { await request(tools) } })
    expect(attachments.attached(attachments.load(harness.env.root), ['lessons'], { agentId: 'agent-1' }, false)).toBe(false)
    const started = run('r1')
    await answer('Enable')
    await started
    await until(() => loadRun(harness.env.root, 'r1').status === 'completed')
    expect(attachments.attached(attachments.load(harness.env.root), ['lessons'], { agentId: 'agent-1' }, false)).toBe(true)
    // The first reply's set was frozen before the switch.
    expect(loadCapabilitySnapshot(harness.env.root, 'r1')!.contributions).not.toContain(LESSONS_CONTRIBUTION)
    await run('r2', { tools: { allow: ['read'] } })
    await tick()
    expect(loadCapabilitySnapshot(harness.env.root, 'r2')!.contributions).toContain(LESSONS_CONTRIBUTION)
    expect(inputs.length).toBeGreaterThan(0)
  })

  it('sends one visible follow-up when a live reply that enabled something completes', async () => {
    const results: string[] = []
    const { harness, run, answer, prompts } = setup({ turn: async (tools, text) => { if (text === 'hello r1') results.push(await request(tools)) } })
    const started = run('r1', { live: true })
    await answer('Enable')
    await started
    await until(() => prompts.length === 2)
    expect(prompts[1]).toBe('Continue my previous request; Lessons is now enabled.')
    expect(results[0]).toContain('harness sends a short follow-up')
    await until(() => harness.sessions.liveSessions()[0]?.activeRunId === null)
    // Enabling changed the pinned set, so the follow-up runs in a replacement live session on the same history.
    const status = harness.sessions.liveSessions()[0]
    expect(status.followUps).toEqual([])
    const followed = status.lastRunId!
    expect(followed).not.toBe('r1')
    expect(loadCapabilitySnapshot(harness.env.root, followed)!.contributions).toContain(LESSONS_CONTRIBUTION)
  })

  it('does not chain a second follow-up from a follow-up the harness started', async () => {
    const results: string[] = []
    let harnessRef: Harness | null = null
    const { harness, run, answer, prompts } = setup({
      turn: async (tools, text) => {
        if (text === 'hello r1') results.push(await request(tools))
        if (text.startsWith('Continue my previous request')) {
          // Put it back off so the follow-up has to ask again, as if the model wanted a second capability.
          const choices = attachments.load(harnessRef!.env.root)
          attachments.set(choices, ['lessons'], {}, false, false)
          attachments.save(harnessRef!.env.root, choices)
          results.push(await request(tools))
        }
      }
    })
    harnessRef = harness
    const started = run('r1', { live: true })
    await answer('Enable')
    await started
    await until(() => prompts.length === 2)
    await answer('Enable')
    await until(() => results.length === 2)
    expect(results[1]).toContain('send a message to continue')
    await tick(100)
    expect(prompts).toHaveLength(2)
    expect(harness.sessions.liveSessions()[0].followUps).toEqual([])
  })

  it('sends no follow-up when the reply fails', async () => {
    const { harness, run, answer, prompts } = setup({ fail: true, turn: async (tools) => { await request(tools) } })
    const started = run('r1', { live: true })
    await answer('Enable')
    await started.catch(() => undefined)
    await until(() => loadRun(harness.env.root, 'r1').status === 'failed')
    await tick(100)
    expect(prompts).toHaveLength(1)
  })

  it('does not follow up for a reply that is not live, and says so', async () => {
    const results: string[] = []
    const { run, answer } = setup({ turn: async (tools) => { results.push(await request(tools)) } })
    const started = run('r1')
    await answer('Enable')
    await started
    await until(() => results.length === 1)
    expect(results[0]).toContain('send a message to continue')
  })

  it('leaves it off on Not now, and asks again only in a later reply', async () => {
    const results: string[] = []
    const { harness, run, answer, questions } = setup({ turn: async (tools) => { results.push(await request(tools)) } })
    const first = run('r1')
    await answer('Not now')
    await first
    await until(() => results.length === 1)
    expect(results[0]).toContain('chose not now')
    expect(attachments.load(harness.env.root).global).toEqual({ on: [], off: [] })
    const second = run('r2')
    await answer('Not now')
    await second
    await until(() => results.length === 2)
    expect(questions()).toHaveLength(2)
  })

  it('remembers Don\'t ask again as an explicit off and then asks nothing', async () => {
    const results: string[] = []
    const { harness, run, answer, questions } = setup({ turn: async (tools) => { results.push(await request(tools)) } })
    const first = run('r1')
    await answer('Don\'t ask again')
    await first
    await until(() => results.length === 1)
    expect(attachments.load(harness.env.root).global.off).toEqual(['lessons'])
    await run('r2')
    await until(() => results.length === 2)
    expect(results[1]).toContain('asked not to be asked')
    expect(questions()).toHaveLength(1)
  })

  it('respects a project or agent that has it off, and never overrides it', async () => {
    const results: string[] = []
    const { harness, run, questions } = setup({ turn: async (tools) => { results.push(await request(tools)) } })
    const choices = attachments.load(harness.env.root)
    choices.agents['agent-1'] = { on: [], off: ['lessons'] }
    attachments.save(harness.env.root, choices)
    await run('r1')
    await until(() => results.length === 1)
    expect(results[0]).toContain('switched off for this agent')
    expect(questions()).toHaveLength(0)
    expect(attachments.load(harness.env.root).global).toEqual({ on: [], off: [] })
  })

  it('is not answered by the Full Permission switch', async () => {
    const results: string[] = []
    const { harness, run, events, answer } = setup({ turn: async (tools) => { results.push(await request(tools)) } })
    harness.approvals.setAuto('chat', true)
    const started = run('r1')
    await until(() => events.some((event) => event.type === 'question.requested'))
    await tick(100)
    expect(results).toEqual([])
    expect(attachments.load(harness.env.root).global).toEqual({ on: [], off: [] })
    await answer('Not now')
    await started
    await until(() => results.length === 1)
  })
})
