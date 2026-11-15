// A reply's work slice (PROP-0041): a bounded amount of work, then a handoff checkpoint, then a
// continuation. The guard here refuses the call that would run past the budget, once with a
// request for the checkpoint, and ends the reply if the model keeps calling tools. All decisions
// are deterministic; no model is consulted.
import type { Checkpoint } from './contracts'
import { findRun } from './runStore'

export const WORK_SLICE_EXTENSION = 'work-slice'

export interface WorkSliceInput {
  /** False turns the guard off for this run: no budget, no handoff request, no continuation. */
  enabled?: boolean
  /** Tool calls in one reply; 0 disables this limit. */
  maxToolCalls?: number
  /** Minutes in one reply; 0 disables this limit. */
  maxMinutes?: number
  /** New tokens in one reply (new input + cache writes + output); 0 disables this limit, and no limit is the default. */
  maxNewTokens?: number
  /** Context-compaction events in one reply; failed attempts count and 0 disables only this guard. */
  maxCompactions?: number
  /** Slices one task may use before it is handed back to the person; 0 disables the cap. */
  maxSlices?: number
  /** Start the next slice from the checkpoint without asking. */
  continue?: boolean
}

export interface SlicePolicy {
  enabled: boolean
  maxToolCalls: number
  maxMinutes: number
  maxNewTokens: number
  maxCompactions: number
  maxSlices: number
  continue: boolean
}

/**
 * The foundation defaults: no work-slice budget (ADR-0081). Replies have no tool-call, time or
 * token cap by default; the separate compaction guard allows four context-compaction events.
 */
export const DEFAULT_MAX_COMPACTIONS = 4

export const DEFAULT_SLICE_POLICY: SlicePolicy = {
  enabled: true,
  maxToolCalls: 0,
  maxMinutes: 0,
  maxNewTokens: 0,
  maxCompactions: DEFAULT_MAX_COMPACTIONS,
  // Inert while no limit ends a slice; a caller that sets one gets the same continuation as before.
  maxSlices: 8,
  continue: true
}

const LIMITS: Record<Exclude<keyof SlicePolicy, 'enabled' | 'continue'>, { min: number; max: number }> = {
  maxToolCalls: { min: 1, max: 2_000 },
  maxMinutes: { min: 1, max: 480 },
  maxNewTokens: { min: 1_000, max: 5_000_000 },
  maxCompactions: { min: 1, max: Number.MAX_SAFE_INTEGER },
  maxSlices: { min: 1, max: 100 }
}

export class WorkSliceError extends Error {}

/** `XINGULAR_WORK_SLICE=maxToolCalls=15,maxSlices=3` at launch: the same fields as a run's policy. */
function launchPolicy(text: string): Record<string, unknown> {
  const record: Record<string, unknown> = {}
  for (const part of text.split(',')) {
    const [key, raw] = part.split('=').map((value) => value.trim())
    if (!key || raw === undefined) throw new WorkSliceError(`XINGULAR_WORK_SLICE must be off or key=value pairs, not ${JSON.stringify(text)}.`)
    record[key] = raw === 'true' ? true : raw === 'false' ? false : Number(raw)
  }
  return record
}

/**
 * The policy a run asked for, or the defaults. `XINGULAR_WORK_SLICE=off` at launch turns the guard
 * off for every run in this process; nothing is persisted, so restarting without it restores the
 * defaults.
 */
export function parseWorkSlice(input: unknown, defaults: Pick<SlicePolicy, 'maxCompactions'> = { maxCompactions: DEFAULT_MAX_COMPACTIONS }): SlicePolicy {
  const base = { ...DEFAULT_SLICE_POLICY, ...defaults }
  if (input === undefined || input === null) {
    const launch = process.env.XINGULAR_WORK_SLICE?.trim()
    if (launch === undefined || launch === '') return { ...base }
    if (['off', '0', 'false'].includes(launch.toLowerCase())) return { ...base, enabled: false }
    return parseWorkSlice(launchPolicy(launch), defaults)
  }
  if (typeof input !== 'object' || Array.isArray(input)) throw new WorkSliceError('workSlice must be an object.')
  const record = input as Record<string, unknown>
  const policy: SlicePolicy = { ...base }
  for (const key of Object.keys(record)) {
    if (key === 'enabled') {
      if (typeof record.enabled !== 'boolean') throw new WorkSliceError('workSlice.enabled must be true or false.')
      policy.enabled = record.enabled
      continue
    }
    if (key === 'continue') {
      if (typeof record.continue !== 'boolean') throw new WorkSliceError('workSlice.continue must be true or false.')
      policy.continue = record.continue
      continue
    }
    const limits = LIMITS[key as keyof typeof LIMITS]
    if (!limits) throw new WorkSliceError(`workSlice has no field ${key}.`)
    const value = record[key]
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new WorkSliceError(`workSlice.${key} must be a safe whole number.`)
    // 0 switches one limit off, as the settings page says.
    if (value === 0) {
      policy[key as keyof typeof LIMITS] = 0
      continue
    }
    if (value < limits.min || value > limits.max) throw new WorkSliceError(`workSlice.${key} must be between ${limits.min} and ${limits.max}, or 0 for no limit.`)
    policy[key as keyof typeof LIMITS] = value
  }
  return policy
}

export type SliceEnd = 'budget' | 'compaction-thrash'

/** What a live reply tracks for its slice; the runner reads it after the reply. */
export interface SliceState {
  slice: number
  steps: number
  tokens: number
  startedAt: number
  lastTool: string | null
  compactions: number
  /** Set when the guard ended the reply instead of the model finishing it. */
  endedBy: SliceEnd | null
  /** The limit that ended it, for the record. */
  endedByLimit: string | null
  /** Steps past which every non-exempt tool call is refused, once one was refused. */
  refusedAt: number | null
  /** Whether this slice did work: a successful command or file change. A fruitless slice is not continued. */
  progressed: boolean
}

export function createSliceState(_policy: SlicePolicy, slice = 1, now = Date.now()): SliceState {
  return { slice, steps: 0, tokens: 0, startedAt: now, lastTool: null, compactions: 0, endedBy: null, endedByLimit: null, refusedAt: null, progressed: false }
}

/** Counters start again for each reply; a terminal session keeps one guard across replies. */
export function resetSliceState(state: SliceState, now = Date.now()): void {
  state.steps = 0
  state.tokens = 0
  state.startedAt = now
  state.lastTool = null
  state.compactions = 0
  state.endedBy = null
  state.endedByLimit = null
  state.refusedAt = null
  state.progressed = false
}

/**
 * The next slice of the same reply: fresh counters and clock, one more slice. Compactions carry
 * over, so a reply that keeps compacting still ends.
 */
export function beginNextSlice(state: SliceState, now = Date.now()): void {
  const compactions = state.compactions
  resetSliceState(state, now)
  state.compactions = compactions
  state.slice += 1
}

/** The first limit this reply has passed, named as a person would say it. */
export function sliceLimitReached(policy: SlicePolicy, state: SliceState, now = Date.now()): string | null {
  if (policy.maxToolCalls > 0 && state.steps >= policy.maxToolCalls) return `${policy.maxToolCalls} tool calls`
  if (policy.maxMinutes > 0 && now - state.startedAt >= policy.maxMinutes * 60_000) return `${policy.maxMinutes} minutes`
  if (policy.maxNewTokens > 0 && state.tokens >= policy.maxNewTokens) return `${Math.round(policy.maxNewTokens / 1000)}k new tokens`
  return null
}

/** Tools a reply may still call after its slice ended. A plan update waits for the next slice. */
const HANDOFF_TOOLS = new Set(['session_name'])
const clip = (value: string, limit: number): string => (value.length <= limit ? value : `${value.slice(0, limit - 1)}…`)

// The harness writes the handoff itself from the reply's files, checks and todo list (ADR-0069), so
// the model is only asked to stop and say where it is.
function handoffRequest(limit: string, state: SliceState, kind: 'work-slice' | 'compaction' = 'work-slice'): string {
  const boundary = kind === 'compaction'
    ? `This reply reached its compaction guard (${limit}; step ${state.steps}). `
    : `This reply reached its work-slice limit (${limit}; step ${state.steps}). `
  const continuation = kind === 'compaction'
    ? 'The Harness records a checkpoint from this reply\'s evidence; the person decides whether to continue later.'
    : 'The Harness records a checkpoint from this reply\'s evidence. If the work-slice policy continues automatically, the next slice starts from it; otherwise the person can choose what to do.'
  return clip(
    `${boundary}Stop using tools and write a short report: what is done or found, what is left, and the single next step. ` +
    `${continuation} Do not call other tools.`,
    600
  )
}

interface ToolCall {
  toolCallId: string
  toolName: string
}

/** The part of Pi's extension API this guard uses. Structural, so the module needs no Pi import. */
interface GuardApi {
  on(event: 'before_agent_start', handler: (event: { messageType?: string }) => unknown): void
  on(event: 'tool_call', handler: (event: ToolCall) => unknown): void
  on(event: 'message_end', handler: (event: { message: { role: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } } }) => unknown): void
}

export interface WorkSliceGuardOptions {
  policy: SlicePolicy
  state: SliceState
  /** Called when a triggering call terminates the reply; the runner ends it. */
  onEnd?: (end: SliceEnd, limit: string) => void
  /** Reloads shared defaults before the next user reply in a long-lived terminal process. */
  refreshPolicy?: () => Promise<void> | void
  /** Keeps inherited compaction events on the first user message of an automatic continuation. */
  preserveCompactionsOnStart?: boolean
  onRefuse?: (event: ToolCall, reason: string) => void
}

/**
 * Bounds one reply. A call past the budget is refused with one wrap-up request, and an ended reply
 * lets only a handoff call through. The configurable compaction limit also ends a reply on its next
 * tool call. Every other call is allowed, however often it is made.
 */
export function workSliceGuard(options: WorkSliceGuardOptions): (pi: GuardApi) => void {
  const { policy, state } = options

  const end = (kind: SliceEnd, limit: string): { block: true; terminate: true; reason: string } => {
    state.endedBy = kind
    state.endedByLimit = limit
    options.onEnd?.(kind, limit)
    const reason = kind === 'compaction-thrash'
      ? handoffRequest(`${limit} in one reply`, state, 'compaction')
      : handoffRequest(limit, state)
    return { block: true, terminate: true, reason }
  }

  return (pi) => {
    // Pi emits agent_start again for every continuation (a slice continuation, delivered subagent
    // results, a plan repair), and those belong to the same reply and the same budget. Only a
    // person's message starts a new slice.
    let firstUserStart = true
    pi.on('before_agent_start', (event) => {
      if (event.messageType !== undefined && event.messageType !== 'user') return
      const inheritedCompactions = firstUserStart && options.preserveCompactionsOnStart ? state.compactions : undefined
      firstUserStart = false
      const reset = (): void => {
        resetSliceState(state)
        if (inheritedCompactions !== undefined) state.compactions = inheritedCompactions
      }
      if (options.refreshPolicy) return Promise.resolve(options.refreshPolicy()).then(reset)
      reset()
    })
    pi.on('message_end', (event) => {
      const usage = event.message.usage
      if (event.message.role !== 'assistant' || !usage) return
      // New tokens only: the cached prefix was sent before and is not new context or new cost.
      state.tokens += (usage.input ?? 0) + (usage.cacheWrite ?? 0) + (usage.output ?? 0)
    })
    pi.on('tool_call', (event) => {
      const name = event.toolName
      const refuse = <T extends { reason: string }>(result: T): T => { options.onRefuse?.(event, result.reason); return result }
      state.steps += 1
      state.lastTool = name
      const handoff = HANDOFF_TOOLS.has(name)
      // After the slice ended, a handoff call is the only one that runs.
      if (state.endedBy) {
        const reason = 'This reply is over. The Harness will record an evidence-derived checkpoint; nothing else runs.'
        return handoff ? undefined : refuse({ block: true, terminate: true, reason })
      }
      if (policy.maxCompactions > 0 && state.compactions >= policy.maxCompactions) {
        const limit = `${policy.maxCompactions} context compactions`
        if (handoff) {
          state.endedBy = 'compaction-thrash'
          state.endedByLimit = limit
          return undefined
        }
        return refuse(end('compaction-thrash', limit))
      }
      const limit = sliceLimitReached(policy, state)
      if (limit) {
        // The slice ends here; the model gets one wrap-up request to report where it is. A handoff
        // call is never refused, including when it is the very first call past the budget.
        state.endedBy = 'budget'
        state.endedByLimit = limit
        state.refusedAt ??= state.steps
        return handoff ? undefined : refuse({ block: true, reason: handoffRequest(limit, state) })
      }
    })
  }
}

export const SLICE_CONTINUE_CUSTOM_TYPE = 'xingular-slice-continue'

/** The part of Pi's extension API the continuation uses. Structural, so the module needs no Pi import. */
interface ContinuationApi {
  on(event: 'before_agent_start', handler: (event: { messageType?: string }) => unknown): void
  on(event: 'tool_result', handler: (event: { toolName: string; isError?: boolean }) => unknown): void
  on(event: 'agent_before_settle', handler: (event: { outcome?: string; continue?: boolean; entries: unknown[] }, ctx?: { signal?: AbortSignal }) => unknown): void
}

export interface SliceContinuationOptions {
  policy: SlicePolicy
  state: SliceState
  /** False while a plan runs: a plan is not continued. */
  active?: () => boolean
  failed?: () => boolean
  /** True when the completion check said the reply needs the person (ADR-0071). */
  blocked?: () => boolean
  /** The todo list: when every item is done, the work is not continued. */
  todo?: () => readonly { status: string }[]
  /** The next open step, for the continue message. */
  next?: () => string
  /** True while a /goal is active: a goal's slices go on even when every todo item is done (ADR-0072). */
  goalActive?: () => boolean
  /** Called before the next slice starts, with the slice that ended. */
  onContinue?: (ended: { slice: number; steps: number; limit: string | null }) => void
}

/** Successful tools that change the workspace count as progress. */
const PROGRESS_TOOLS = new Set(['bash', 'edit', 'write'])

/**
 * Continues a reply in place when its slice ended at the budget (PROP-0041, ADR-0070): the same
 * run and the same cached prompt, with fresh counters, up to `maxSlices`. Never after a fruitless,
 * blocked, failed, aborted or plan slice, or when every todo item is done. A person's message
 * starts again at slice 1.
 */
export function sliceContinuation(options: SliceContinuationOptions): (pi: ContinuationApi) => void {
  const { policy, state } = options
  return (pi) => {
    pi.on('before_agent_start', (event) => {
      if (event.messageType !== undefined && event.messageType !== 'user') return
      state.slice = 1
    })
    pi.on('tool_result', (event) => {
      if (!event.isError && PROGRESS_TOOLS.has(event.toolName)) state.progressed = true
    })
    pi.on('agent_before_settle', (event, ctx) => {
      if (event.outcome !== 'completed' || event.continue || ctx?.signal?.aborted) return
      if (!policy.enabled || !policy.continue || state.endedBy !== 'budget') return
      if (options.active && !options.active()) return
      if (options.failed?.() || options.blocked?.() || !state.progressed) return
      if (state.slice >= policy.maxSlices) return
      const todo = options.todo?.() ?? []
      if (!options.goalActive?.() && todo.length && todo.every((item) => item.status === 'completed')) return
      const ended = { slice: state.slice, steps: state.steps, limit: state.endedByLimit }
      options.onContinue?.(ended)
      beginNextSlice(state)
      const next = options.next?.().trim()
      const content = clip(
        `Work slice ${ended.slice} reached its limit (${ended.limit ?? 'budget'}). Slice ${state.slice} of up to ${policy.maxSlices} starts now with a fresh budget. ` +
        `Continue the task from ${next ? `the next step: ${next}` : 'the next step you reported'}. Do not redo finished work.`,
        900
      )
      return {
        entries: [...event.entries, { type: 'custom_message', customType: SLICE_CONTINUE_CUSTOM_TYPE, content, display: true }],
        continue: true
      }
    })
  }
}

/**
 * Which slice of its session a run is, from 1. Counts the recorded continuation chain, so it
 * survives a restart and needs no extra field on the run record.
 */
export function sliceOf(root: string, runId: string, limit = 100): number {
  let current: string | null = runId
  let count = 0
  const seen = new Set<string>()
  while (current && count < limit && !seen.has(current)) {
    seen.add(current)
    count += 1
    current = findRun(root, current)?.resumedFromRunId ?? null
  }
  return Math.max(1, count)
}

/** The reason a checkpoint the harness derives (no model handoff) records. */
export function derivedReason(end: SliceEnd | null): Checkpoint['reason'] {
  return end ?? 'requested'
}

/** What a heartbeat reports about the tools in flight: their names once each, and the oldest one's age. */
export function activeToolBeat(tools: ReadonlyMap<string, { name: string; at: number }>, now = Date.now()): { activeTools: string[]; oldestToolMs: number } | Record<string, never> {
  if (!tools.size) return {}
  const names = [...new Set([...tools.values()].map((tool) => tool.name))].slice(0, 16)
  return { activeTools: names, oldestToolMs: Math.max(0, now - Math.min(...[...tools.values()].map((tool) => tool.at))) }
}
