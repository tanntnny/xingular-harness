// request_connection through the real Sessions with a fake Pi session: an attended reply asks for a
// server that is not connected, a person answers Connect on the card, and the next reply can call
// that server's tools.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { NOT_NOW, REQUEST_CAPABILITY } from '../tools/requestCapability'
import { CONNECT, REQUEST_CONNECTION } from '../tools/requestConnection'
import type { ToolSpec } from '../tools/types'
import type { RunEvent } from './contracts'
import { loadRun } from './runStore'
import type { PiEvent, PiSessionLike, SessionFactory, SessionFactoryInput } from './runner'
import type { SessionRunInput } from './sessions'

const fixture = join(dirname(fileURLToPath(import.meta.url)), '../../tests/mcp-fixture.mjs')
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check: () => boolean, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await tick(10)
}
const open: Harness[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
})

interface Script {
  /** Called inside the model's turn with the tools that run has; what it returns is kept. */
  turn?: (tools: ToolSpec[], text: string) => Promise<void>
}

function setup() {
  const inputs: SessionFactoryInput[] = []
  const factory: SessionFactory = async (input) => {
    inputs.push(input)
    let current = input
    let listener: (event: PiEvent) => void = () => undefined
    const session: PiSessionLike = {
      sessionId: 'native-1',
      subscribe: (fn) => { listener = fn; return () => undefined },
      prompt: async (text) => {
        await scripts.shift()?.turn?.(current.tools, text)
        listener({ type: 'message_start', message: { role: 'assistant' } })
        listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `reply to ${text}` }] } })
      },
      sendCustomMessage: async () => undefined,
      abort: async () => undefined,
      dispose: () => undefined,
      rebind: async (next) => { current = next }
    }
    return session
  }
  const scripts: Script[] = []
  const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'conn-data-')), stateDir: mkdtempSync(join(tmpdir(), 'conn-state-')), secrets: memorySecretStore(), sessionFactory: factory })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const events: RunEvent[] = []
  harness.runs.listen((event) => void events.push(event))
  const sessionDir = join(harness.env.root, 'sessions', 'agent-1')
  const run = (id: string, extra: Partial<SessionRunInput> = {}) =>
    harness.sessions.run({ run: { id, sessionId: 'agent-1' }, cwd: harness.env.root, sessionDir, text: `hello ${id}`, caller: { agentId: 'agent-1', agentName: 'Helper', actor: 'Chat' }, tools: { allow: ['read'] }, connections: true, ...extra })
  /** Answers the next unanswered card the way a person would. */
  const answered = new Set<string>()
  const pending = () => events.find((event) => event.type === 'question.requested' && !answered.has((event.payload as { questionId: string }).questionId))
  const answer = async (choice: string): Promise<void> => {
    await until(() => pending() !== undefined)
    const asked = pending()!
    const questionId = (asked.payload as { questionId: string }).questionId
    answered.add(questionId)
    harness.runs.answerQuestion(asked.runId, questionId, { selected: [choice] })
  }
  return { harness, run, answer, events, inputs, scripts }
}

const askForServer = (tools: ToolSpec[], result: { text?: string } = {}) => async () => {
  const tool = tools.find((candidate) => candidate.name === REQUEST_CONNECTION)!
  result.text = await tool.execute({ name: 'Fixture', kind: 'local', command: process.execPath, args: [fixture], reason: 'It reads the record I need.' }) as string
}

describe('request_connection in a session', () => {
  it('is offered beside request_capability to a reply that can reach connected apps, and the prompt says so', async () => {
    const { inputs, run } = setup()
    await run('r1')
    await tick()
    expect(inputs[0].allow).toContain(REQUEST_CONNECTION)
    expect(inputs[0].allow).toContain(REQUEST_CAPABILITY)
    expect(inputs[0].tools.map((tool) => tool.name)).toContain(REQUEST_CONNECTION)
    expect(inputs[0].params.system).toContain('call request_connection')
  })

  it('is not offered without connected apps, nor to an unattended run', async () => {
    const without = setup()
    await without.run('r1', { connections: false })
    await tick()
    expect(without.inputs[0].tools.map((tool) => tool.name)).not.toContain(REQUEST_CONNECTION)

    const unattended = setup()
    await unattended.run('r2', { automatic: true })
    await tick()
    expect(unattended.inputs[0].tools.map((tool) => tool.name)).not.toContain(REQUEST_CONNECTION)
  })

  it('adds the server on Connect, and the next reply calls its tools', async () => {
    const { harness, run, answer, inputs, scripts } = setup()
    const result: { text?: string } = {}
    scripts.push({ turn: async (tools) => { await askForServer(tools, result)() } })
    const first = run('r1')
    await answer(CONNECT)
    await first
    await until(() => loadRun(harness.env.root, 'r1').status === 'completed')
    expect(result.text).toContain('Fixture is connected and offers 2 tools')
    expect(harness.apps.connections.list().map((item) => [item.name, item.enabled, item.agentIds])).toEqual([['Fixture', true, ['agent-1']]])

    let listed: { tools?: Array<{ name: string }>; errors?: unknown[] } = {}
    scripts.push({ turn: async (tools) => { listed = JSON.parse(await tools.find((tool) => tool.name === 'mcp_list_tools')!.execute({}) as string) } })
    await run('r2')
    await until(() => Array.isArray(listed.tools))
    expect(listed.errors).toEqual([])
    expect((listed.tools ?? []).map((tool) => tool.name).filter((name) => name.endsWith('read_record'))).toEqual([expect.stringContaining('read_record')])
    expect(inputs).toHaveLength(2)
  })

  it('adds nothing when the person chooses Not now, and tells the model to carry on', async () => {
    const { harness, run, answer, scripts } = setup()
    const result: { text?: string } = {}
    scripts.push({ turn: async (tools) => { await askForServer(tools, result)() } })
    const first = run('r1')
    await answer(NOT_NOW)
    await first
    await until(() => loadRun(harness.env.root, 'r1').status === 'completed')
    expect(result.text).toContain('chose not now for Fixture')
    expect(harness.apps.connections.list()).toEqual([])
  })
})
