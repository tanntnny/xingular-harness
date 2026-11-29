import { runStatusSchema, usagePayloadSchema, type RunEvent, type RunRecord, type RunStatus, type UsagePayload } from './contracts'
import type { Effort } from './runner'
import { toolDisplayName } from '../tools/knownTools'
import { findRun, readEvents, recordedSubagents } from './runStore'
import { briefTitle } from './subagents'

/** The agent profile a child started from, as the roster shows it (PROP-0029). */
export interface TerminalSubagentProfile {
  name: string
  color: string
}

/** The main agent's row: the parent run itself, shown by name rather than by a profile. */
export const MAIN_PROFILE: TerminalSubagentProfile = { name: 'main', color: 'main' }

export interface TerminalSubagentRun {
  id: string
  parentRunId: string | null
  /** `main` is the parent run itself; every other row is a child or nested child. */
  relation: 'main' | 'subagent'
  /** The short name the parent gave the child (PROP-0030). */
  title: string
  goal: string | null
  status: RunStatus
  startedAt: string
  endedAt: string | null
  profile?: TerminalSubagentProfile | null
  /** The pinned account's display label; subagents never switch accounts. */
  accountLabel?: string | null
  /** Effective launch selection, superseded by provider-reported usage when available. */
  model?: string | null
  effort?: Effort | null
}

export type TerminalSubagentUsage = Partial<Pick<UsagePayload,
  'provider' | 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' |
  'reasoningTokens' | 'costUsd' | 'costSource' | 'requests' | 'contextTokens' | 'contextWindow'
>>

export interface TerminalSubagentActivity extends TerminalSubagentRun {
  activity: string
  /** When the run last did anything but heartbeat; how long it has been quiet is what a stall is. */
  lastEventAt?: string
  /** Cumulative run usage only; provider reasoning summaries and request details stay private. */
  usage: TerminalSubagentUsage | null
  /** How far the child's own todo is: counts only, never the items. */
  todo: { done: number; total: number } | null
}

export const ACTIVE_SUBAGENT_STATUSES = new Set<RunStatus>(['queued', 'running', 'waiting_for_approval', 'waiting_for_input'])

export function terminalSubagentDuration(activity: TerminalSubagentRun, now = Date.now()): string {
  const start = Date.parse(activity.startedAt)
  const end = activity.endedAt ? Date.parse(activity.endedAt) : now
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '—'
  const seconds = Math.max(0, Math.floor((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

export function terminalSubagentTone(status: RunStatus): 'success' | 'warning' | 'error' | 'muted' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'error'
  if (ACTIVE_SUBAGENT_STATUSES.has(status)) return 'warning'
  return 'muted'
}

interface ActiveTool {
  sequence: number
  text: string
}

interface MutableActivity extends TerminalSubagentActivity {
  tools: Map<string, ActiveTool>
  lastTool: ActiveTool | null
}

function statusActivity(status: RunStatus): string {
  switch (status) {
    case 'queued': return 'Queued'
    case 'waiting_for_approval': return 'Waiting for approval'
    case 'waiting_for_input': return 'Waiting for input'
    case 'completed': return 'Completed'
    case 'failed': return 'Failed'
    case 'interrupted': return 'Interrupted'
    case 'running': return 'Working'
  }
}

function payloadOf(event: RunEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {}
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function latestTool(tools: Map<string, ActiveTool>): string | undefined {
  return [...tools.values()].sort((left, right) => right.sequence - left.sequence)[0]?.text
}

/** Volatile, read-only activity projection for the latest terminal parent run. */
export class SubagentMonitor {
  private parentRunId: string | null = null
  private readonly activities = new Map<string, MutableActivity>()

  begin(parentRunId: string): void {
    this.parentRunId = parentRunId
    this.activities.clear()
  }

  /** Folds one event of the tracked parent (`main`) or one of its descendants; `null` seeds the row. */
  observe(parentRunId: string, run: TerminalSubagentRun, event: RunEvent | null): void {
    if (this.parentRunId !== parentRunId) return
    if ((run.relation === 'main') !== (run.id === parentRunId)) return

    const row = this.activities.get(run.id) ?? {
      id: run.id,
      parentRunId: run.parentRunId,
      relation: run.relation,
      title: run.title,
      goal: run.goal,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      activity: statusActivity(run.status),
      todo: null,
      profile: run.profile ?? null,
      accountLabel: run.accountLabel ?? null,
      model: run.model ?? null,
      effort: run.effort ?? null,
      usage: null,
      tools: new Map<string, ActiveTool>(),
      lastTool: null
    }
    row.parentRunId = run.parentRunId
    if (run.profile !== undefined) row.profile = run.profile
    if (run.accountLabel !== undefined) row.accountLabel = run.accountLabel
    if (run.model !== undefined && !row.usage?.model) row.model = run.model
    if (run.effort !== undefined) row.effort = run.effort
    row.title = run.title
    row.goal = run.goal
    row.status = run.status
    row.startedAt = run.startedAt
    row.endedAt = run.endedAt

    const payload = event ? payloadOf(event) : {}
    if (event && event.type !== 'heartbeat') row.lastEventAt = event.timestamp
    if (!event) {
      // A seeded row keeps what it already folded.
    } else if (event.type === 'tool.started') {
      const toolCallId = stringOf(payload.toolCallId)
      const name = toolDisplayName(stringOf(payload.name) ?? '') || 'Tool'
      if (toolCallId) row.tools.set(toolCallId, { sequence: event.sequence, text: name })
    } else if (event.type === 'tool.completed') {
      const toolCallId = stringOf(payload.toolCallId)
      const tool = toolCallId ? row.tools.get(toolCallId) : undefined
      if (tool && (!row.lastTool || tool.sequence >= row.lastTool.sequence)) row.lastTool = tool
      if (toolCallId) row.tools.delete(toolCallId)
    } else if (event.type === 'message.delta') {
      row.lastTool = null
      row.activity = 'Responding'
    } else if (event.type === 'usage.updated') {
      const parsed = usagePayloadSchema.safeParse(payload)
      if (parsed.success) {
        const usage = parsed.data
        row.usage = {
          ...(usage.provider === undefined ? {} : { provider: usage.provider }),
          ...(usage.model === undefined ? {} : { model: usage.model }),
          ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
          ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
          ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
          ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
          ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }),
          ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
          ...(usage.costSource === undefined ? {} : { costSource: usage.costSource }),
          ...(usage.requests === undefined ? {} : { requests: usage.requests }),
          ...(usage.contextTokens === undefined ? {} : { contextTokens: usage.contextTokens }),
          ...(usage.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow })
        }
      }
    } else if (event.type === 'todo.updated' || event.type === 'checklist.updated') {
      const items = Array.isArray(payload.items) ? payload.items as { status?: unknown }[] : []
      row.todo = items.length ? { done: items.filter(item => item?.status === 'completed').length, total: items.length } : null
    }

    if (run.status !== 'running') row.tools.clear()
    row.activity = run.status === 'running'
      ? latestTool(row.tools) ?? row.lastTool?.text ?? (event?.type === 'message.delta' || (!event && row.activity === 'Responding') ? 'Responding' : 'Working')
      : statusActivity(run.status)
    this.activities.set(run.id, row)
  }

  /**
   * Rebuilds the rows of a parent run that is no longer live, such as the latest one of a reopened
   * conversation, by folding each run's saved events. Rows keep their final status.
   */
  restore(parentRunId: string, runs: readonly { run: TerminalSubagentRun; events: readonly RunEvent[] }[]): void {
    this.begin(parentRunId)
    for (const { run, events } of runs) {
      this.observe(parentRunId, run, null)
      for (const event of events) this.observe(parentRunId, run, event)
    }
  }

  /** The main row first, then children in start order. */
  snapshot(parentRunId: string): TerminalSubagentActivity[] {
    if (this.parentRunId !== parentRunId) return []
    return [...this.activities.values()]
      .sort((left, right) => Number(right.relation === 'main') - Number(left.relation === 'main') || left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id))
      .map(({ tools: _tools, lastTool: _lastTool, ...activity }) => activity)
  }

  clear(parentRunId?: string): void {
    if (parentRunId && this.parentRunId !== parentRunId) return
    this.parentRunId = null
    this.activities.clear()
  }
}

/** A child's row as every surface sees it; the terminal names are kept as aliases. */
export type SubagentActivity = TerminalSubagentActivity
export type SubagentProfile = TerminalSubagentProfile

/**
 * Every descendant of a run, flat, folded from its recorded events (newest status wins). It reads only
 * saved records, so it answers for a live run, a settled run, and a run from before a restart alike.
 * Active children come first, then by start time.
 */
export function projectSubagentActivity(
  root: string,
  parentRunId: string,
  profileOf: (record: RunRecord) => SubagentProfile | null = record => record.profile ? { name: record.profile, color: 'blue' } : null
): SubagentActivity[] {
  const children: RunRecord[] = []
  const seen = new Set([parentRunId])
  const visit = (id: string): void => {
    let ids: string[]
    try { ids = recordedSubagents(root, id) } catch { return }
    for (const childId of ids) {
      if (seen.has(childId)) continue
      seen.add(childId)
      const child = findRun(root, childId)
      if (child?.relation !== 'subagent') continue
      children.push(child)
      visit(child.id)
    }
  }
  visit(parentRunId)
  if (!children.length) return []
  const monitor = new SubagentMonitor()
  monitor.restore(parentRunId, children.map(record => ({
    run: {
      id: record.id,
      parentRunId: record.parentRunId,
      relation: 'subagent' as const,
      title: record.title ?? briefTitle(record.goal),
      goal: record.goal,
      status: runStatusSchema.parse(record.status),
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      profile: profileOf(record),
      model: record.model ?? null,
      effort: (record.effort as Effort | null | undefined) ?? null
    },
    events: readEvents(root, record.id)
  })))
  return monitor.snapshot(parentRunId)
    .sort((left, right) => Number(ACTIVE_SUBAGENT_STATUSES.has(right.status)) - Number(ACTIVE_SUBAGENT_STATUSES.has(left.status)) || left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id))
}
