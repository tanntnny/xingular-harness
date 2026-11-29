import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from '@earendil-works/pi-coding-agent'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const transport = vi.hoisted(() => ({
  socket: vi.fn(async (_connection: unknown, call: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> =>
    call === 'control.claim' ? { key: 'lexical-key' } : call === 'terminal.workSlice.settings.get' ? { maxCompactions: 4 } : { tools: [] }),
  telemetry: vi.fn(async (event: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> => event === 'poll' ? { command: null } : event === 'begin' ? { runId: 'run-1', workspaceRoot: process.cwd() } : {})
}))
vi.mock('./client', () => ({
  connectionFromEnv: () => ({ socket: '/extension-test', token: 'lifecycle' }),
  socketCall: transport.socket,
  terminalCall: transport.telemetry
}))

import terminalExtension, { type TerminalPlanRunState } from './piExtension'
import { resolveWritePath } from '../core/workspace'
import { PLAN_INSTRUCTIONS } from '../sessions/planMode'
import { GoalController } from '../sessions/goal'

function extension() {
  let active = ['read', 'session_name', 'todo_write']
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const commands = new Map<string, unknown>()
  const api = {
    on: (event: string, handler: (...args: unknown[]) => unknown) => {
      const previous = handlers.get(event)
      handlers.set(event, async (...args) => {
        const priorResult = previous ? await previous(...args) : undefined
        const effectiveArgs = event === 'context' && priorResult && typeof priorResult === 'object' && 'messages' in priorResult
          ? [{ ...(args[0] as object), ...(priorResult as object) }, ...args.slice(1)]
          : args
        const result = await handler(...effectiveArgs)
        return result ?? priorResult
      })
    },
    registerCommand: (name: string, command: unknown) => commands.set(name, command),
    registerTool: vi.fn(),
    appendEntry: vi.fn(),
    getActiveTools: () => active,
    setActiveTools: vi.fn((names: string[]) => { active = names }),
    getThinkingLevel: () => 'medium'
  } as unknown as ExtensionAPI
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'native-conversation', getSessionFile: () => '/history/session.jsonl', getBranch: () => [] }, ui: { getEditorText: () => '' }, abort: vi.fn() } as unknown as ExtensionContext
  return { api, ctx, handlers, commands }
}

beforeEach(() => {
  transport.socket.mockImplementation(async (_connection: unknown, call: string): Promise<Record<string, unknown>> =>
    call === 'control.claim' ? { key: 'lexical-key' } : call === 'terminal.workSlice.settings.get' ? { maxCompactions: 4 } : { tools: [] })
  transport.telemetry.mockClear()
})
afterEach(() => vi.useRealTimers())

describe('terminal bridge lifecycle', () => {
  it('settles a terminal reply with open todo items as completed, and records and shows what it left (ADR-0075, PROP-0053)', async () => {
    const { api, ctx: base, handlers } = extension()
    const notify = vi.fn()
    const ctx = { ...base, hasUI: true, ui: { ...(base as unknown as { ui: object }).ui, notify } } as unknown as ExtensionContext
    await terminalExtension(api)
    const tools = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool)
    expect(tools.some(tool => tool.name === 'checkpoint_write')).toBe(false)
    expect(tools.some(tool => tool.name === 'finish')).toBe(false)
    const todo = tools.find(tool => tool.name === 'todo_write')!
    const execute = todo.execute as unknown as (id: string, input: unknown, ctx: unknown) => Promise<unknown>
    await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Complete the handoff', systemPromptOptions: { sections: {} } }, ctx)
    await execute('t1', { items: [{ text: 'Port the auth module', status: 'in_progress' }, { text: 'Port the courses module', status: 'pending' }] }, {})
    await handlers.get('tool_call')!({ toolName: 'edit', toolCallId: 'e1', input: { path: 'api/src/auth.ts' } }, ctx)
    // Nothing sends a settled reply back, and the todo list is not read at the boundary.
    expect(await handlers.get('agent_before_settle')!({ outcome: 'completed', continue: false, entries: [], context: { canContinue: true } }, ctx)).toBeUndefined()
    await handlers.get('agent_settled')!({ aborted: false }, ctx)
    const calls = transport.telemetry.mock.calls as unknown as [string, Record<string, unknown>][]
    const settled = calls.filter(([event]) => event === 'settled').at(-1)
    expect(settled?.[1]).toMatchObject({ aborted: false })
    expect(settled?.[1]).not.toHaveProperty('reason')
    expect(settled?.[1]).not.toHaveProperty('code')
    // The record learns what is left, before the reply settles, and the person sees it once.
    const checkpoint = calls.findIndex(([event]) => event === 'checkpoint')
    expect(calls[checkpoint]?.[1]).toMatchObject({ reason: 'open_todos', open: 2, next: 'Port the auth module' })
    expect(checkpoint).toBeLessThan(calls.findIndex(([event]) => event === 'settled'))
    expect(notify).toHaveBeenCalledWith('2 todo items left open · next: Port the auth module. Send "continue" to resume.', 'info')
  })

  it('never asks a model whether an ordinary terminal reply is done, even one that did work (ADR-0072)', async () => {
    vi.stubEnv('XINGULAR_COMPLETION_CHECK', 'on')
    try {
      const { api, ctx, handlers } = extension()
      await terminalExtension(api)
      const streamSimple = vi.fn()
      const checkCtx = { ...ctx, model: { id: 'gpt-6-luna', provider: 'openai-codex', reasoning: true }, modelRegistry: { streamSimple } } as never
      const boundary = { outcome: 'completed', continue: false, entries: [], context: { canContinue: true, llmMessages: [] } }
      await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Work for the handoff', systemPromptOptions: { sections: {} } }, checkCtx)
      await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'b1', input: { command: 'git status' } }, checkCtx)
      expect(await handlers.get('agent_before_settle')!(boundary, checkCtx)).toBeUndefined()
      expect(streamSimple).not.toHaveBeenCalled()
      // No goal, so no goal tools.
      expect(vi.mocked(api.registerTool).mock.calls.some(([tool]) => tool.name === 'update_goal')).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('continues a terminal goal in place, checks the model\'s completion claim, and ends the goal (ADR-0072)', async () => {
    vi.stubEnv('XINGULAR_COMPLETION_CHECK', 'on')
    try {
      const { api, ctx, handlers } = extension()
      const goal = new GoalController()
      await terminalExtension(api, undefined, undefined, goal)
      const tools = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool)
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['get_goal', 'update_goal']))
      goal.set('Finish the handoff', { rounds: 5 })
      // The goal is saved on the branch, and the model is offered its tools.
      expect(api.appendEntry).toHaveBeenLastCalledWith('xingular-goal-state', expect.objectContaining({ goal: expect.objectContaining({ status: 'active' }) }))
      expect(api.setActiveTools).toHaveBeenLastCalledWith(expect.arrayContaining(['get_goal', 'update_goal']))

      const verdicts = ['{"verdict":"done","reason":"The handoff steps all have test output.","next":""}']
      const streamSimple = vi.fn(() => ({ result: async () => ({ content: [{ type: 'text', text: verdicts.shift() }], stopReason: 'stop', model: 'gpt-6-luna', provider: 'openai-codex', usage: { input: 30, output: 10, cost: { total: 0.001 } } }) }))
      const goalCtx = { ...ctx, model: { id: 'gpt-6-luna', provider: 'openai-codex', reasoning: true }, modelRegistry: { streamSimple } } as never
      const boundary = { outcome: 'completed', continue: false, entries: [], context: { canContinue: true, pendingMessages: [], llmMessages: [{ role: 'user', content: 'Continue working toward the active thread goal.' }, { role: 'assistant', content: [{ type: 'text', text: 'B0 and B1 done.' }] }] } }
      await handlers.get('before_agent_start')!({ messageType: 'custom', message: {}, systemPromptOptions: { sections: {} } }, goalCtx)
      await handlers.get('agent_start')!({}, goalCtx)
      await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'b1', input: { command: 'npm test' } }, goalCtx)
      const continued = await handlers.get('agent_before_settle')!(boundary, goalCtx) as { continue: boolean; entries: { customType: string; content: string; display: boolean }[] }
      expect(continued).toMatchObject({ continue: true, entries: [{ customType: 'xingular-goal', display: false }] })
      expect(continued.entries[0].content).toContain('Continue working toward the active thread goal.')
      expect(continued.entries[0].content).toContain('Rounds used: 1 of 5')
      expect(transport.telemetry).toHaveBeenCalledWith('notice', expect.objectContaining({ extension: 'goal', text: 'Goal round 1 of 5 starts.' }))
      expect(streamSimple).not.toHaveBeenCalled()

      // The model claims completion through its tool; the check judges the claim.
      await handlers.get('agent_start')!({}, goalCtx)
      await handlers.get('tool_call')!({ toolName: 'update_goal', toolCallId: 'u1', input: { status: 'complete' } }, goalCtx)
      const update = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool).find((tool) => tool.name === 'update_goal')!
      await update.execute('u1', { status: 'complete' }, undefined as never, undefined as never, goalCtx as never)
      expect(await handlers.get('agent_before_settle')!(boundary, goalCtx)).toBeUndefined()
      expect(streamSimple).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ systemPrompt: expect.stringContaining('You verify whether an AI coding agent has achieved a goal') }), expect.objectContaining({ reasoning: 'low' }))
      expect(goal.get()).toMatchObject({ status: 'complete', rounds: 1 })
      // The check's request is counted with the reply's usage.
      expect(transport.telemetry).toHaveBeenCalledWith('usage', expect.objectContaining({ requests: 1, request: expect.objectContaining({ index: 1, inputTokens: 30 }) }))
      expect(api.setActiveTools).toHaveBeenLastCalledWith(expect.not.arrayContaining(['update_goal']))
      await handlers.get('agent_settled')!({ aborted: false }, goalCtx)
      expect(transport.telemetry).toHaveBeenLastCalledWith('settled', expect.not.objectContaining({ code: expect.anything() }))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('settles a blocked terminal goal as needing the person, and restores a saved goal paused (ADR-0072)', async () => {
    const { api, ctx, handlers } = extension()
    const goal = new GoalController()
    await terminalExtension(api, undefined, undefined, goal)
    goal.set('Deploy the site')
    goal.update('blocked')
    goal.limit('blocked', 'The deploy token is missing.')
    await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'x', systemPromptOptions: { sections: {} } }, ctx)
    await handlers.get('agent_settled')!({ aborted: false }, ctx)
    expect(transport.telemetry).toHaveBeenCalledWith('checkpoint', expect.objectContaining({ blocked: 'The deploy token is missing.', reason: 'requested' }))
    expect(transport.telemetry).toHaveBeenLastCalledWith('settled', expect.objectContaining({ reason: 'needs_person', code: 'needs_person' }))

    // A reopened conversation shows its goal and waits for the person: nothing resumes by itself.
    const saved = { goalId: 'g1', objective: 'Port the API', status: 'active', limits: { rounds: 30, hours: 8 }, rounds: 4, timeUsedSeconds: 90, createdAt: 1, updatedAt: 2, claimed: false, lastReason: '' }
    const reopened = new GoalController()
    const second = extension()
    await terminalExtension(second.api, undefined, undefined, reopened)
    const restoring = { ...second.ctx, sessionManager: { getSessionFile: () => '/history/session.jsonl', getBranch: () => [{ type: 'custom', customType: 'xingular-goal-state', data: { goal: saved } }] } } as never
    await second.handlers.get('session_start')!({}, restoring)
    expect(reopened.get()).toMatchObject({ objective: 'Port the API', status: 'paused', rounds: 4 })
    await second.handlers.get('session_shutdown')!({ type: 'session_shutdown', reason: 'quit' }, restoring)
  })

  it('registers one question tool with fixed-column sketch guidance, and no terminal-only alias', async () => {
    const { api } = extension()
    await terminalExtension(api)
    const tools = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool)
    expect(tools.some(tool => tool.name === 'ask_user_question')).toBe(false)
    const question = tools.find(tool => tool.name === 'ask_user')!
    expect(question.description).toContain('outer `+` corners in fixed columns')
    expect(question.description).toContain('same columns on every content row')
  })

  it('discovers the native active tool set outside plan mode and respects the plan allowlist', async () => {
    const state: TerminalPlanRunState = { active: false, allowedTools: new Set(), connectors: ['connector-1'] }
    const { api } = extension()
    api.getActiveTools = () => ['read', 'get_capabilities']
    api.getAllTools = () => [
      { name: 'read', description: 'Read a file', parameters: { type: 'object' } },
      { name: 'get_capabilities', description: 'Inspect tools', parameters: { type: 'object' } },
      { name: 'bash', description: 'Run a command', parameters: { type: 'object' } }
    ] as never
    await terminalExtension(api, state)
    const discovery = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool).find(tool => tool.name === 'get_capabilities')!
    const ordinary = await discovery.execute('caps-1', {}, undefined, undefined, {} as ExtensionToolContext)
    const ordinaryText = ordinary.content[0].type === 'text' ? ordinary.content[0].text : ''
    const ordinaryInventory = JSON.parse(ordinaryText)
    expect(ordinaryInventory.tools.map((tool: { name: string }) => tool.name)).toEqual(['read', 'get_capabilities'])
    expect(ordinaryInventory.connectors).toEqual(['connector-1'])

    state.active = true
    state.allowedTools = new Set(['read'])
    const planned = await discovery.execute('caps-2', {}, undefined, undefined, {} as ExtensionToolContext)
    const plannedText = planned.content[0].type === 'text' ? planned.content[0].text : ''
    expect(JSON.parse(plannedText).tools).toEqual([{ name: 'read', description: 'Read a file', state: 'callable' }])
  })

  it('registers the shared naming tool against Pi metadata', async () => {
    const { api } = extension()
    let name: string | undefined
    api.getSessionName = () => name
    api.setSessionName = vi.fn(value => { name = value })
    await terminalExtension(api)
    const naming = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool).find(tool => tool.name === 'session_name')!
    await naming.execute('name-1', { name: 'Add web browser integrations' }, undefined, undefined, {} as ExtensionToolContext)
    await naming.execute('name-2', { name: 'Add web browser integrations' }, undefined, undefined, {} as ExtensionToolContext)
    expect(name).toBe('Add web browser integrations')
    expect(api.setSessionName).toHaveBeenCalledOnce()
    await expect(naming.execute('name-3', { name: 'Add web browser integrations for all agents' }, undefined, undefined, {} as ExtensionToolContext)).rejects.toThrow('six words')
  })

  it('registers the shared todo tool and records each list on the harness run', async () => {
    const { api } = extension()
    await terminalExtension(api)
    const todo = vi.mocked(api.registerTool).mock.calls.map(([tool]) => tool).find(tool => tool.name === 'todo_write')!
    expect(todo.description).toContain('The list shows the person your progress')
    const result = await todo.execute('c-1', { items: [{ text: 'Fix it', status: 'in_progress' }] }, undefined, undefined, {} as ExtensionToolContext)
    expect(result.content).toEqual([{ type: 'text', text: '[~] Fix it' }])
    expect(transport.telemetry).toHaveBeenCalledWith('todo', { items: [{ text: 'Fix it', status: 'in_progress' }] })
    transport.telemetry.mockClear()
    await todo.execute('c-2', { items: [{ text: '', status: 'pending' }] }, undefined, undefined, {} as ExtensionToolContext)
    expect(transport.telemetry).not.toHaveBeenCalledWith('todo', expect.anything())
  })

  it('sends reply text on as batched deltas under the id of the completed message', async () => {
    const { api, handlers } = extension()
    await terminalExtension(api)
    transport.telemetry.mockClear()
    const message = { role: 'assistant', content: [{ type: 'text', text: 'Hello there.' }], stopReason: 'stop' }
    await handlers.get('message_update')!({ type: 'message_update', message, assistantMessageEvent: { type: 'text_delta', delta: 'Hel' } })
    await handlers.get('message_update')!({ type: 'message_update', message, assistantMessageEvent: { type: 'text_delta', delta: 'lo' } })
    await handlers.get('message_update')!({ type: 'message_update', message, assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } })
    await vi.waitFor(() => expect(transport.telemetry).toHaveBeenCalledWith('delta', { id: expect.any(String), text: 'Hello' }))
    const [, delta] = transport.telemetry.mock.calls.find(([event]) => event === 'delta')! as unknown as [string, { id: string }]
    await handlers.get('message_end')!({ type: 'message_end', message })
    expect(transport.telemetry).toHaveBeenCalledWith('message', { id: delta.id, text: 'Hello there.' })
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'delta')).toHaveLength(1)
  })

  it('rehydrates the current plan and todo in context after compaction', async () => {
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['read', 'todo_write']) }
    const { api, ctx, handlers } = extension()
    await terminalExtension(api, state)
    await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Plan the migration', systemPromptOptions: { sections: {} } }, ctx)
    await handlers.get('context')!({ messages: [{ role: 'user', content: 'Plan the migration', timestamp: 1 }] }, ctx)
    await handlers.get('tool_result')!({
      toolName: 'todo_write', isError: false,
      input: { items: [{ text: 'Inspect compatibility', status: 'completed' }, { text: 'Resolve the API question', status: 'in_progress' }] },
      content: []
    }, ctx)

    const summary = { role: 'compactionSummary', summary: 'Earlier research.', tokensBefore: 50_000, timestamp: 2 }
    const compacted = { messages: [summary, { role: 'user', content: 'Kept message', timestamp: 3 }] }
    const first = await handlers.get('context')!(compacted, ctx) as { messages: { content?: string }[] }
    expect(first.messages[1]?.content).toContain('Plan the migration')
    expect(first.messages[1]?.content).toContain('Resolve the API question')
    expect(first.messages[1]?.content).toContain('Plan mode is on for this request')
    expect(first.messages.at(-1)?.content).toBe('Kept message')
    const next = await handlers.get('context')!(compacted, ctx) as { messages: { content?: string }[] }
    expect(next.messages[1]).toEqual(first.messages[1])

    state.active = false
    await handlers.get('agent_settled')!({}, ctx)
    const after = await handlers.get('context')!(compacted, ctx) as { messages: { content?: string }[] } | undefined
    expect(after?.messages.some(message => message.content?.includes('Plan mode is on')) ?? false).toBe(false)
  })

  it('derives a provisional name and adds the session state to the request', async () => {
    const { api, ctx, handlers } = extension()
    let name: string | undefined
    api.getSessionName = () => name
    api.setSessionName = vi.fn((value: string) => { name = value })
    const original = transport.socket.getMockImplementation()
    transport.socket.mockImplementation(async (_connection, call) => {
      if (call === 'terminal.policy') return { allowed: true }
      return call === 'control.claim' ? { key: 'lexical-key' } : { tools: [] }
    })
    try {
      await terminalExtension(api)
      await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Please fix the login redirect before release', systemPromptOptions: { sections: {} } }, ctx)
      expect(name).toBe('Fix the login redirect before release')
      const result = await handlers.get('context')!({ messages: [{ role: 'user', content: 'Please fix the login redirect before release', timestamp: 1 }] }, ctx) as { messages: { content?: string }[] }
      expect(result.messages.at(-1)?.content).toContain('Name: "Fix the login redirect before release".')
      expect(result.messages.at(-1)?.content).toContain('Todo for this run: The todo list is empty.')
      expect(result.messages.at(-1)?.content).toContain('This is the first turn')
    } finally {
      transport.socket.mockImplementation(original!)
    }
  })

  it('adds plan instructions and eligible profiles for one request, then restores the normal profile list', async () => {
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['read']), subagentProfiles: { normal: 'All profiles', plan: 'Eligible research profiles only' } }
    const { api, ctx, handlers } = extension()
    await terminalExtension(api, state)
    const planned = { messageType: 'user', prompt: 'inspect this', systemPrompt: 'stable prefix', systemPromptOptions: { sections: { identity: 'identity' } } }
    await handlers.get('before_agent_start')!(planned, ctx)
    expect(planned.systemPromptOptions.sections).toEqual({ identity: 'identity', plan: PLAN_INSTRUCTIONS, subagents: 'Eligible research profiles only' })
    expect(planned.systemPrompt).toBe('stable prefix')

    state.active = false
    const ordinary = { messageType: 'user', prompt: 'now implement', systemPrompt: 'stable prefix', systemPromptOptions: { sections: { identity: 'identity', plan: PLAN_INSTRUCTIONS } } }
    await handlers.get('before_agent_start')!(ordinary, ctx)
    expect(ordinary.systemPromptOptions.sections).toEqual({ identity: 'identity', subagents: 'All profiles' })
    expect(ordinary.systemPrompt).toBe('stable prefix')
  })

  it('blocks tools outside the active plan allowlist before consulting terminal policy', async () => {
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['read']) }
    const { api, ctx, handlers } = extension()
    await terminalExtension(api, state)
    const policyCalls = transport.socket.mock.calls.filter(([, call]) => call === 'terminal.policy').length
    const result = await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'call-1', input: { command: 'touch unsafe' } }, ctx)
    expect(result).toMatchObject({ block: true, reason: expect.stringContaining('Plan mode is research-only') })
    expect(transport.socket.mock.calls.filter(([, call]) => call === 'terminal.policy')).toHaveLength(policyCalls)
  })

  it('checks plan-mode profile eligibility before consulting terminal policy', async () => {
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['spawn_subagent']) }
    const { api, ctx, handlers } = extension()
    await terminalExtension(api, state)
    transport.socket.mockImplementation(async (_connection: unknown, call: string, params?: Record<string, unknown>) => {
      const input = params?.input as Record<string, unknown> | undefined
      if (call === 'terminal.subagents.planSafe') return { allowed: input?.agent === 'explorer', reason: 'Unsafe plan profile.' }
      if (call === 'terminal.policy') return { allowed: true }
      return call === 'control.claim' ? { key: 'lexical-key' } : { tools: [] }
    })
    const policyCalls = transport.socket.mock.calls.filter(([, call]) => call === 'terminal.policy').length

    const denied = await handlers.get('tool_call')!({ toolName: 'spawn_subagent', toolCallId: 'call-unsafe', input: { agent: 'worker' } }, ctx)
    expect(denied).toEqual({ block: true, reason: 'Unsafe plan profile.' })
    expect(transport.socket.mock.calls.filter(([, call]) => call === 'terminal.policy')).toHaveLength(policyCalls)

    const allowed = await handlers.get('tool_call')!({ toolName: 'spawn_subagent', toolCallId: 'call-safe', input: { agent: 'explorer' } }, ctx)
    expect(allowed).toBeUndefined()
    const calls = transport.socket.mock.calls.map(([, call]) => call)
    expect(calls.lastIndexOf('terminal.subagents.planSafe')).toBeLessThan(calls.lastIndexOf('terminal.policy'))
  })

  it('passes plan-mode Bash to policy only when it stays read-only', async () => {
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['read', 'bash']) }
    const { api, ctx, handlers } = extension()
    await terminalExtension(api, state)
    transport.socket.mockImplementation(async (_connection: unknown, call: string) => {
      if (call === 'terminal.policy') return { allowed: true }
      return call === 'control.claim' ? { key: 'lexical-key' } : { tools: [] }
    })

    const policyCalls = () => transport.socket.mock.calls.filter(([, call]) => call === 'terminal.policy').length
    const before = policyCalls()
    const outside = await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'call-outside', input: { command: 'ls', workspaceWriteScope: 'outside' } }, ctx)
    expect(outside).toMatchObject({ block: true, reason: expect.stringContaining('Plan mode Bash is read-only') })
    const denied = await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'call-denied', input: { command: 'ls && osascript -e 1' } }, ctx)
    expect(denied).toMatchObject({ block: true, reason: expect.stringContaining('osascript') })
    expect(policyCalls()).toBe(before)

    const allowed = await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'call-read', input: { command: 'git log --oneline -3' } }, ctx)
    expect(allowed).toBeUndefined()
    expect(policyCalls()).toBe(before + 1)
  })

  it('names the cause when the harness cannot answer a tool call', async () => {
    const { api, ctx, handlers } = extension()
    await terminalExtension(api)
    const original = transport.socket.getMockImplementation()
    transport.socket.mockImplementation(async (_connection, call: string) => {
      if (call === 'terminal.policy') throw new Error('The run is no longer active (its status is interrupted).')
      return call === 'control.claim' ? { key: 'lexical-key' } : { tools: [] }
    })
    try {
      const result = await handlers.get('tool_call')!({ toolName: 'read', toolCallId: 'call-2', input: { path: 'README.md' } }, ctx)
      expect(result).toEqual({ block: true, reason: 'The terminal controller is unavailable: The run is no longer active (its status is interrupted).' })
    } finally {
      transport.socket.mockImplementation(original!)
    }
  })

  it('keeps one private control claim while replacing native session pollers and restoring readiness', async () => {
    vi.useFakeTimers()
    const first = extension()
    await terminalExtension(first.api)
    await first.handlers.get('session_start')!({ type: 'session_start', reason: 'startup' }, first.ctx)
    await vi.advanceTimersByTimeAsync(100)
    const polls = transport.telemetry.mock.calls.filter(([event]) => event === 'poll').length
    expect(polls).toBe(1)
    expect(transport.telemetry.mock.calls.find(([event]) => event === 'poll')?.[1]).toEqual({ waitMs: 20_000 })
    await first.handlers.get('session_shutdown')!({ type: 'session_shutdown', reason: 'resume' }, first.ctx)
    await vi.advanceTimersByTimeAsync(300)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'poll')).toHaveLength(polls)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'shutdown')).toHaveLength(1)
    const next = extension()
    await terminalExtension(next.api)
    await next.handlers.get('session_start')!({ type: 'session_start', reason: 'resume' }, next.ctx)
    await vi.advanceTimersByTimeAsync(100)
    expect(transport.socket.mock.calls.filter(([, call]) => call === 'control.claim')).toHaveLength(1)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'ready')).toHaveLength(2)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'poll')).toHaveLength(polls + 1)
    expect([...next.commands.keys()]).toEqual([])
    await next.handlers.get('session_shutdown')!({ type: 'session_shutdown', reason: 'quit' }, next.ctx)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'shutdown')).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports a heartbeat while a reply is live and stops once it settles', async () => {
    vi.useFakeTimers()
    const { api, ctx, handlers } = extension()
    await terminalExtension(api)
    await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Finish the page', systemPromptOptions: { sections: {} } }, ctx)
    transport.telemetry.mockClear()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'heartbeat')).toHaveLength(1)
    expect(transport.telemetry).toHaveBeenCalledWith('heartbeat', expect.objectContaining({ steps: 0, lastTool: null, compactions: 0, slice: 1 }), 10_000)
    await handlers.get('agent_settled')!({ aborted: false }, ctx)
    transport.telemetry.mockClear()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(transport.telemetry.mock.calls.filter(([event]) => event === 'heartbeat')).toHaveLength(0)
  })

  it('distinguishes aborted messages from provider errors at settlement', async () => {
    const { api, ctx, handlers } = extension()
    await terminalExtension(api)
    const start = () => handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Work', systemPromptOptions: { sections: {} } }, ctx)
    await start()
    await handlers.get('message_end')!({ message: { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Request aborted' } })
    await handlers.get('agent_settled')!({ aborted: true }, ctx)
    expect(transport.telemetry).toHaveBeenLastCalledWith('settled', { error: undefined, aborted: true })
    await start()
    await handlers.get('message_end')!({ message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Provider failed' } })
    await handlers.get('agent_settled')!({ aborted: false }, ctx)
    expect(transport.telemetry).toHaveBeenLastCalledWith('settled', { error: 'Provider failed', errorCode: 'provider_error', aborted: false })
  })

  it('records compaction outcomes and applies the per-reply thrash guard', async () => {
    vi.useFakeTimers()
    const { api, ctx, handlers } = extension()
    await terminalExtension(api)
    await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Work', systemPromptOptions: { sections: {} } }, ctx)
    await handlers.get('agent_start')?.({}, ctx)
    for (let i = 0; i < 2; i++) {
      await handlers.get('session_before_compact')!({ reason: 'threshold' }, ctx)
      await handlers.get('session_compact')!({ reason: 'threshold', willRetry: false, compactionEntry: { summary: 'Summary', tokensBefore: 123 } }, ctx)
    }
    await handlers.get('session_before_compact')!({ reason: 'overflow' }, ctx)
    await handlers.get('session_compact_failed')!({ reason: 'overflow', aborted: false, willRetry: true, errorMessage: 'failed' }, ctx)
    await handlers.get('session_before_compact')!({ reason: 'threshold' }, ctx)
    await handlers.get('session_compact')!({ reason: 'threshold', willRetry: false, compactionEntry: { summary: 'Summary', tokensBefore: 123 } }, ctx)
    expect(transport.telemetry).toHaveBeenCalledWith('compaction.ended', { reason: 'threshold', aborted: false, tokensBefore: 123, willRetry: false, summary: 'Summary' })
    expect(transport.telemetry).toHaveBeenCalledWith('compaction.ended', { reason: 'overflow', aborted: false, willRetry: true, error: 'failed' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(transport.telemetry).toHaveBeenCalledWith('heartbeat', expect.objectContaining({ compactions: 4 }), 10_000)
    await handlers.get('tool_call')!({ toolName: 'read', toolCallId: 'thrash', input: {} }, ctx)
    await handlers.get('agent_settled')!({ aborted: false }, ctx)
    expect(transport.telemetry).toHaveBeenCalledWith('checkpoint', expect.objectContaining({ reason: 'compaction-thrash', slice: 1 }))
    expect(transport.telemetry).toHaveBeenLastCalledWith('settled', expect.objectContaining({ reason: 'slice_complete', code: 'compaction_thrash' }))
  })

  it('continues a reply in place at its work-slice budget, then hands it back at the slice cap', async () => {
    vi.stubEnv('XINGULAR_WORK_SLICE', 'maxToolCalls=2,maxMinutes=0,maxSlices=2')
    transport.telemetry.mockClear()
    const original = transport.socket.getMockImplementation()!
    transport.socket.mockImplementation(async (connection, call, params) => call === 'terminal.policy' ? { allowed: true } : original(connection, call, params))
    try {
      const { api, ctx, handlers } = extension()
      await terminalExtension(api)
      await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Long task', systemPromptOptions: { sections: {} } }, ctx)
      await handlers.get('agent_start')?.({}, ctx)
      const slice = async (id: string) => {
        expect(await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: `${id}-1`, input: { command: 'true' } }, ctx)).toBeUndefined()
        await handlers.get('tool_result')!({ toolName: 'bash', toolCallId: `${id}-1`, input: { command: 'true' }, isError: false, content: [] }, ctx)
        expect(await handlers.get('tool_call')!({ toolName: 'bash', toolCallId: `${id}-2`, input: { command: 'true' } }, ctx)).toMatchObject({ block: true })
        return handlers.get('agent_before_settle')!({ outcome: 'completed', entries: [] }, ctx) as Promise<{ continue?: boolean; entries?: Array<{ customType?: string }> } | undefined>
      }
      const first = await slice('a')
      expect(first?.continue).toBe(true)
      expect(first?.entries?.at(-1)?.customType).toBe('xingular-slice-continue')
      expect(transport.telemetry).toHaveBeenCalledWith('checkpoint', expect.objectContaining({ reason: 'budget', slice: 1 }))
      expect(transport.telemetry).not.toHaveBeenCalledWith('settled', expect.anything())

      await handlers.get('before_agent_start')!({ messageType: 'custom', systemPromptOptions: { sections: {} } }, ctx)
      const second = await slice('b')
      expect(second?.continue).not.toBe(true)
      await handlers.get('agent_settled')!({ aborted: false }, ctx)
      expect(transport.telemetry).toHaveBeenCalledWith('checkpoint', expect.objectContaining({ reason: 'budget', slice: 2 }))
      expect(transport.telemetry).toHaveBeenLastCalledWith('settled', expect.objectContaining({ reason: 'slice_complete', code: 'slice_budget' }))
    } finally {
      transport.socket.mockImplementation(original)
      vi.unstubAllEnvs()
    }
  })

  it('records an initial Bash policy refusal without executing the command', async () => {
    const { api, ctx, handlers } = extension()
    const executeBash = vi.fn()
    await terminalExtension(api, undefined, () => ({ executeBash } as never))
    const original = transport.telemetry.getMockImplementation()!
    transport.telemetry.mockImplementation(async (event: string) => event === 'policy' ? { allowed: false, reason: 'Denied by policy' } : original(event))
    try {
      await handlers.get('before_agent_start')!({ messageType: 'user', prompt: '! echo hello', systemPromptOptions: { sections: {} } }, ctx)
      expect(transport.telemetry).toHaveBeenCalledWith('refusal', { toolCallId: 'initial-bash:run-1', name: 'bash', code: 'policy', reason: 'Denied by policy' })
      expect(executeBash).not.toHaveBeenCalled()
      await handlers.get('agent_settled')!({ aborted: false }, ctx)
    } finally { transport.telemetry.mockImplementation(original) }
  })

  it('makes a $skill anywhere in the message required for that request', async () => {
    const { api, ctx, handlers } = extension()
    const folder = mkdtempSync(join(tmpdir(), 'harness-required-skill-'))
    const path = join(folder, 'SKILL.md')
    writeFileSync(path, '---\nname: review\ndescription: Review a change.\n---\n\nInspect the diff.\n')
    Object.assign(api, {
      getSettings: () => ({ enableSkillCommands: true }),
      getCommands: () => [{ name: 'skill:review', description: 'Review a change.', source: 'skill', sourceInfo: { path, baseDir: folder, source: 'user', scope: 'user', origin: 'top-level' } }]
    })
    await terminalExtension(api)
    const result = await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Please $review this', systemPromptOptions: { sections: {} } }, ctx) as { message?: { customType?: string; content?: string; display?: boolean } } | undefined
    expect(result?.message).toMatchObject({ customType: 'xingular-required-skills', display: false })
    expect(result?.message?.content).toContain('The person required these skills for this request.')
    expect(result?.message?.content).toContain('Inspect the diff.')
    expect(result?.message?.content).toContain(folder)
  })

  it('does not make an unknown or disabled skill required', async () => {
    const { api, ctx, handlers } = extension()
    Object.assign(api, {
      getSettings: () => ({ enableSkillCommands: false }),
      getCommands: () => []
    })
    await terminalExtension(api)
    const result = await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Please $review this', systemPromptOptions: { sections: {} } }, ctx) as { message?: { customType?: string } } | undefined
    expect(result?.message?.customType).not.toBe('xingular-required-skills')
  })

  it('canonicalizes native terminal write paths before policy and execution', async () => {
    const original = transport.socket.getMockImplementation()
    const callStart = transport.socket.mock.calls.length
    transport.socket.mockImplementation(async (_connection: unknown, call: string) => {
      if (call === 'terminal.policy') return { allowed: true }
      return call === 'control.claim' ? { key: 'lexical-key' } : { tools: [] }
    })
    try {
      const { api, ctx, handlers } = extension()
      ctx.cwd = resolve(process.cwd(), 'src')
      await terminalExtension(api)
      await handlers.get('before_agent_start')!({ messageType: 'user', prompt: 'Write a file', systemPromptOptions: { sections: {} } }, ctx)
      const input = { path: 'README.md', content: 'draft' }
      expect(await handlers.get('tool_call')!({ toolName: 'write', toolCallId: 'call-write', input }, ctx)).toBeUndefined()
      const canonicalPath = resolveWritePath('README.md', ctx.cwd)
      expect(input.path).toBe(canonicalPath)
      const policyCall = transport.socket.mock.calls.slice(callStart).find(([, call]) => call === 'terminal.policy')
      expect(policyCall?.[2]).toMatchObject({ tool: 'write', args: { path: canonicalPath, content: 'draft' } })
    } finally {
      transport.socket.mockImplementation(original!)
    }
  })
})

describe('changes-06 the terminal runner reports written files', () => {
  it('reports a new file as added and an edited one as modified', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'terminal-files-'))
    const previous = process.cwd()
    process.chdir(folder)
    try {
      writeFileSync(join(folder, 'old.ts'), 'old\n')
      const { api, handlers } = extension()
      await terminalExtension(api)
      await handlers.get('tool_execution_start')!({ toolCallId: 'w', toolName: 'write', args: { path: 'new.ts' } })
      writeFileSync(join(folder, 'new.ts'), 'new\n')
      await handlers.get('tool_execution_end')!({ toolCallId: 'w', toolName: 'write', isError: false })
      await handlers.get('tool_execution_start')!({ toolCallId: 'e', toolName: 'edit', args: { path: 'old.ts' } })
      await handlers.get('tool_execution_end')!({ toolCallId: 'e', toolName: 'edit', isError: false, result: { details: { patch: '@@ -1 +1,2 @@\n-old\n+next\n+extra\n' } } })
      const completion = transport.telemetry.mock.calls.find(([event, params]) => event === 'tool' && (params as { phase?: string; id?: string }).phase === 'end' && (params as { id?: string }).id === 'e')
      expect(completion?.[1]).toMatchObject({ lineChanges: { additions: 2, deletions: 1 } })
      const files = transport.telemetry.mock.calls.filter(([event]) => event === 'file').map(([, params]) => params)
      expect(files).toEqual([{ path: 'new.ts', change: 'added' }, { path: 'old.ts', change: 'modified' }])
    } finally {
      process.chdir(previous)
    }
  })
})

describe('plan-01 the terminal guard', () => {
  it('admits planning-folder writes in a plan turn and refuses others with the folder named', async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'terminal-plan-')))
    mkdirSync(join(folder, 'src'))
    writeFileSync(join(folder, 'src', 'a.ts'), 'a\n')
    const state: TerminalPlanRunState = { active: true, allowedTools: new Set(['read', 'write', 'edit']) }
    const { api, ctx: base, handlers } = extension()
    const ctx = { ...base, cwd: folder } as unknown as ExtensionContext
    await terminalExtension(api, state)
    const call = (toolName: string, path: string) => handlers.get('tool_call')!({ toolCallId: `${toolName}-${path}`, toolName, input: { path } }, ctx)
    const refusals = () => transport.telemetry.mock.calls.filter(([event]) => event === 'refusal').map(([, params]) => params as { code: string; reason: string })
    const outside = await call('write', 'src/a.ts') as { block?: boolean; reason?: string }
    expect(outside).toMatchObject({ block: true })
    expect(outside.reason).toMatch(/\.xagent\/plan\//)
    expect(await call('edit', '.xagent/plan/../a.ts')).toMatchObject({ block: true })
    const before = refusals().length
    await call('write', '.xagent/plan/share/plan.md')
    expect(refusals().slice(before).filter(refusal => refusal.code === 'plan_mode')).toEqual([])
    expect(readFileSync(join(folder, 'src', 'a.ts'), 'utf8')).toBe('a\n')
  })
})
