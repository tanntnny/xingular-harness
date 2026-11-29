import { describe, expect, it } from 'vitest'

import { TODO_WRITE } from '../tools/todo'
import { TODO_REMINDER_MESSAGE_TYPE, todoReminder, type TodoReminderOptions } from './todoReminder'

function harness(options: TodoReminderOptions = {}, activeTools: string[] = ['read', 'edit', TODO_WRITE]) {
  const handlers = new Map<string, Array<(...args: any[]) => any>>()
  const pi = {
    on(event: string, handler: (...args: any[]) => any) {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
    },
    getActiveTools: () => activeTools
  }
  todoReminder(options)(pi as never)
  const emit = (event: string, payload: unknown, ctx: unknown = {}) => {
    let last: any
    for (const handler of handlers.get(event) ?? []) last = handler(payload, ctx)
    return last
  }
  return { emit }
}

function workTurn(emit: ReturnType<typeof harness>['emit'], tools: string[]) {
  for (const toolName of tools) emit('tool_result', { toolName, input: {}, isError: false })
  return emit('turn_end', {
    entries: [],
    toolResults: tools.map((toolName) => ({ toolName }))
  })
}

describe('todoReminder', () => {
  it('stays silent on short lookups and nudges once after sustained tool work without a todo', () => {
    const { emit } = harness()
    emit('before_agent_start', { messageType: 'user', prompt: 'Inspect files' })

    // 2 turns / 4 tools: still below threshold (3 turns AND 6 tools).
    expect(workTurn(emit, ['read', 'grep'])).toBeUndefined()
    expect(workTurn(emit, ['read', 'read'])).toBeUndefined()

    // 3rd turn reaches 6 non-todo tool calls -> one-shot missing-todo reminder.
    const nudged = workTurn(emit, ['edit', 'bash'])
    expect(nudged?.entries).toHaveLength(1)
    expect(nudged.entries[0]).toMatchObject({
      type: 'custom_message',
      customType: TODO_REMINDER_MESSAGE_TYPE,
      display: false
    })
    expect(nudged.entries[0].content).toContain('without a todo list')

    // Never repeats the missing-todo nudge in the same run.
    expect(workTurn(emit, ['read', 'edit', 'bash'])).toBeUndefined()
    expect(workTurn(emit, ['read', 'edit', 'bash'])).toBeUndefined()
  })

  it('never fires when a turn finishes without tool calls (no stop gate)', () => {
    const { emit } = harness()
    emit('before_agent_start', { messageType: 'user', prompt: 'Do work' })
    emit('tool_result', { toolName: TODO_WRITE, input: { items: [{ text: 'Step 1', status: 'in_progress' }] }, isError: false })
    for (let i = 0; i < 10; i++) emit('tool_result', { toolName: 'read', input: {}, isError: false })

    // Model ends turn with no toolResults -> reminder must NOT fire.
    expect(emit('turn_end', { entries: [], toolResults: [] })).toBeUndefined()
  })

  it('reminds with the current open list when an open todo goes stale across turns or tool calls', () => {
    const { emit } = harness()
    emit('before_agent_start', { messageType: 'user', prompt: 'Build feature' })
    emit('tool_result', {
      toolName: TODO_WRITE,
      input: { items: [{ text: 'Implement parser', status: 'in_progress' }, { text: 'Run tests', status: 'pending' }] },
      isError: false
    })
    expect(emit('turn_end', { entries: [], toolResults: [{ toolName: TODO_WRITE }] })).toBeUndefined()

    // 4 single-tool turns stay quiet.
    for (let i = 0; i < 4; i++) expect(workTurn(emit, ['read'])).toBeUndefined()

    // 5th turn triggers the stale-todo reminder with the open list.
    const reminder = workTurn(emit, ['edit'])
    expect(reminder?.entries).toHaveLength(1)
    expect(reminder.entries[0].content).toContain('[~] Implement parser')
    expect(reminder.entries[0].content).toContain('[ ] Run tests')

    // Updating all items to completed stops further reminders.
    emit('tool_result', {
      toolName: TODO_WRITE,
      input: { items: [{ text: 'Implement parser', status: 'completed' }, { text: 'Run tests', status: 'completed' }] },
      isError: false
    })
    emit('turn_end', { entries: [], toolResults: [{ toolName: TODO_WRITE }] })
    for (let i = 0; i < 6; i++) expect(workTurn(emit, ['read', 'bash'])).toBeUndefined()
  })

  it('triggers stale reminder on high tool count even within fewer turns', () => {
    const { emit } = harness()
    emit('before_agent_start', { messageType: 'user', prompt: 'Audit' })
    emit('tool_result', { toolName: TODO_WRITE, input: { items: [{ text: 'Inspect', status: 'in_progress' }] }, isError: false })
    emit('turn_end', { entries: [], toolResults: [{ toolName: TODO_WRITE }] })

    expect(workTurn(emit, ['read', 'read', 'read', 'read', 'read'])).toBeUndefined()
    const reminder = workTurn(emit, ['read', 'read', 'read', 'read', 'read'])
    expect(reminder?.entries).toHaveLength(1)
    expect(reminder.entries[0].content).toContain('[~] Inspect')
  })

  it('does nothing when todo_write is not an active tool', () => {
    const { emit } = harness({}, ['read', 'edit'])
    emit('before_agent_start', { messageType: 'user', prompt: 'Inspect' })
    for (let i = 0; i < 5; i++) expect(workTurn(emit, ['read', 'read', 'read'])).toBeUndefined()
  })

  it('resets cleanly on a new user turn', () => {
    const { emit } = harness()
    emit('before_agent_start', { messageType: 'user', prompt: 'First' })
    workTurn(emit, ['read', 'read'])
    workTurn(emit, ['read', 'read'])
    expect(workTurn(emit, ['read', 'read'])?.entries).toHaveLength(1)

    emit('before_agent_start', { messageType: 'user', prompt: 'Second' })
    expect(workTurn(emit, ['read', 'read'])).toBeUndefined()
  })
})
