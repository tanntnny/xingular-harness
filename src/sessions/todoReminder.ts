// Advisory in-loop todo reminders (adapted from DeepSeek Harness `dsh-tool-todo/src/reminder.ts`,
// MIT; see NOTICE.md). Persisted as hidden turn-boundary entries (`display: false`) only while the
// model is still looping after tool calls — never as a stop gate when a reply finishes, and never
// mutating earlier messages or the system prompt (prompt-cache safe).
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { SESSION_NAME } from '../tools/sessionName'
import { TODO_WRITE, describeTodo } from '../tools/todo'
import { validatedTodo } from './compactionCheckpoint'
import type { TodoItem } from './contracts'

export const TODO_REMINDER_EXTENSION = 'todo-reminder'
export const TODO_REMINDER_MESSAGE_TYPE = 'xingular-todo-reminder'

/** Minimum non-todo tool calls before a one-shot nudge when no todo list has been created yet. */
export const DEFAULT_MISSING_TODO_TOOL_CALLS = 6
/** Minimum tool-bearing assistant turns before a one-shot missing-todo nudge. */
export const DEFAULT_MISSING_TODO_TURNS = 3
/** Tool-bearing assistant turns with an unchanged open todo before reminding. */
export const DEFAULT_STALE_TODO_TURNS = 5
/** Non-todo tool calls with an unchanged open todo before reminding. */
export const DEFAULT_STALE_TODO_TOOL_CALLS = 10

export interface TodoReminderOptions {
  /** A stopped run's persisted todo, when the active run is a continuation. */
  initialTodo?: readonly TodoItem[]
  /** Override thresholds for tests or custom policies. */
  missingTodoToolCalls?: number
  missingTodoTurns?: number
  staleTodoTurns?: number
  staleTodoToolCalls?: number
}

const MISSING_TODO_CONTENT =
  '[Harness context update — not a user message]\n' +
  'You have completed several tool steps without a todo list. If multiple distinct steps remain, call `todo_write` now to track the steps and show progress to the user (keep one step `in_progress`). Ignore this if you are ready to give your final answer, and never mention this note to the user.'

function staleTodoContent(items: readonly TodoItem[]): string {
  return [
    '[Harness context update — not a user message]',
    'Your todo list still has open items and has not been updated for several steps. Call `todo_write` now to reconcile it with actual progress: mark finished steps `completed`, keep only the active step `in_progress`, or send `[]` if tracking no longer fits. Never mention this note to the user.',
    '',
    'Current todo list:',
    describeTodo(items)
  ].join('\n')
}

export function todoReminder(options: TodoReminderOptions = {}) {
  const missingToolCalls = options.missingTodoToolCalls ?? DEFAULT_MISSING_TODO_TOOL_CALLS
  const missingTurns = options.missingTodoTurns ?? DEFAULT_MISSING_TODO_TURNS
  const staleTurns = options.staleTodoTurns ?? DEFAULT_STALE_TODO_TURNS
  const staleToolCalls = options.staleTodoToolCalls ?? DEFAULT_STALE_TODO_TOOL_CALLS

  return (pi: ExtensionAPI): void => {
    const initial = () => validatedTodo(options.initialTodo ?? []) ?? []
    let todoItems: TodoItem[] = initial()
    let todoCalled = todoItems.length > 0
    let nonTodoToolCalls = 0
    let turnsSinceTodo = 0
    let toolsSinceTodo = 0
    let missingTodoNudged = false

    const reset = (): void => {
      todoItems = initial()
      todoCalled = todoItems.length > 0
      nonTodoToolCalls = 0
      turnsSinceTodo = 0
      toolsSinceTodo = 0
      missingTodoNudged = false
    }

    pi.on('before_agent_start', (event) => {
      if (event.messageType !== 'user') return
      reset()
    })

    pi.on('tool_result', (event) => {
      if (event.toolName === TODO_WRITE) {
        if (!event.isError) {
          const parsed = validatedTodo((event.input as { items?: unknown } | undefined)?.items)
          if (parsed) {
            todoItems = parsed
            todoCalled = true
            turnsSinceTodo = 0
            toolsSinceTodo = 0
          }
        }
        return
      }
      if (event.toolName === SESSION_NAME) return
      nonTodoToolCalls += 1
      toolsSinceTodo += 1
    })

    pi.on('turn_end', (event, ctx) => {
      if (ctx?.signal?.aborted) return undefined
      const active = typeof pi.getActiveTools === 'function' ? pi.getActiveTools() : null
      if (active && !active.includes(TODO_WRITE)) return undefined

      const results = Array.isArray(event.toolResults) ? event.toolResults : []
      // Only remind while the loop is continuing after tool calls; never act as a stop gate.
      if (results.length === 0) return undefined

      if (results.some((result) => (result as { toolName?: string }).toolName === TODO_WRITE)) {
        turnsSinceTodo = 0
        toolsSinceTodo = 0
        return undefined
      }
      if (!results.some((result) => (result as { toolName?: string }).toolName !== SESSION_NAME)) {
        return undefined
      }

      turnsSinceTodo += 1

      if (!todoCalled && !missingTodoNudged && nonTodoToolCalls >= missingToolCalls && turnsSinceTodo >= missingTurns) {
        missingTodoNudged = true
        return {
          entries: [
            ...event.entries,
            {
              type: 'custom_message' as const,
              customType: TODO_REMINDER_MESSAGE_TYPE,
              content: MISSING_TODO_CONTENT,
              display: false,
              details: {}
            }
          ]
        }
      }

      const hasOpen = todoItems.some((item) => item.status !== 'completed')
      if (hasOpen && (turnsSinceTodo >= staleTurns || toolsSinceTodo >= staleToolCalls)) {
        turnsSinceTodo = 0
        toolsSinceTodo = 0
        return {
          entries: [
            ...event.entries,
            {
              type: 'custom_message' as const,
              customType: TODO_REMINDER_MESSAGE_TYPE,
              content: staleTodoContent(todoItems),
              display: false,
              details: {}
            }
          ]
        }
      }
      return undefined
    })

    pi.on('agent_settled', () => reset())
    pi.on('session_tree', () => reset())
  }
}
