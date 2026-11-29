// Where a saved or live conversation stands, in one vocabulary for every front end's session list.
// "Paused" is not a run state (INV-RUN lifecycle is unchanged): it is a run a person interrupted,
// which `continueFrom` can pick up again.
import { isActiveStatus, type RunRecord } from './contracts'
import type { LiveSessionStatus } from './live'
import { continuationOf } from './continuation'
import { latestRunsByNative } from './runIndex'
import { findRun } from './runStore'

export type SessionStatusName =
  | 'working'
  | 'waiting_for_approval'
  | 'waiting_for_input'
  | 'paused'
  | 'interrupted'
  | 'failed'
  | 'idle'

export interface SessionStatusEntry {
  /** The native (Pi) history id the entry describes. */
  nativeSessionId: string
  /** The harness session that owns the latest run; null when no run is recorded. */
  sessionId: string | null
  status: SessionStatusName
  /** The latest run, or null for a history that has none. */
  lastRunId: string | null
  /** The run working now, or null. */
  activeRunId: string | null
  /** A live session holds this history open, here or in another window. */
  live: boolean
  /** A new run can pick the latest one up with `continueFrom`. */
  resumable: boolean
  /** Todo items the latest reply left open when it settled `completed` (PROP-0053). */
  openTodos?: number
  updatedAt: string | null
}

/** The status a run record reads as. A run that never settled while its process died is `interrupted`. */
export function statusOfRun(record: Pick<RunRecord, 'status' | 'terminalCode'> | null): SessionStatusName {
  if (!record) return 'idle'
  switch (record.status) {
    case 'queued':
    case 'running':
      return 'working'
    case 'waiting_for_approval':
    case 'waiting_for_input':
      return record.status
    case 'interrupted':
      // A record written before stop codes existed reads as an interrupt the person made.
      return record.terminalCode === undefined || record.terminalCode === null || record.terminalCode === 'user_abort' ? 'paused' : 'interrupted'
    case 'failed':
      return 'failed'
    default:
      return 'idle'
  }
}

export interface SessionStatusInput {
  root: string
  /** The native history ids to describe, from the folder the list shows. */
  nativeSessionIds: readonly string[]
  /** The live sessions open now (`sessions.live`). */
  live: readonly LiveSessionStatus[]
  /** The history folder, so `resumable` can check the file still exists. */
  sessionDir?: string | null
}

/** One entry per requested history, in the order given. */
export function sessionStatuses(input: SessionStatusInput): SessionStatusEntry[] {
  const latest = latestRunsByNative(input.root, input.nativeSessionIds)
  const liveByNative = new Map(input.live.map((session) => [session.nativeSessionId, session]))
  return input.nativeSessionIds.map((nativeSessionId) => {
    const runId = latest.get(nativeSessionId) ?? null
    const record = runId ? findRun(input.root, runId) : null
    const live = liveByNative.get(nativeSessionId) ?? null
    // A run record can say "running" after its process died; a live session is the authority on whether one is.
    const activeRunId = live ? live.activeRunId : record && isActiveStatus(record.status) ? record.id : null
    const status = live && !live.activeRunId && record && isActiveStatus(record.status) ? 'idle' : statusOfRun(record)
    const resumable = record && !isActiveStatus(record.status) && (status === 'paused' || status === 'interrupted')
      ? continuationOf(input.root, record.id, input.sessionDir ?? null).resumable
      : false
    return {
      nativeSessionId,
      sessionId: record?.sessionId ?? live?.sessionId ?? null,
      status,
      lastRunId: record?.id ?? null,
      activeRunId,
      live: live !== null,
      resumable,
      ...(status === 'idle' && record?.openTodos ? { openTodos: record.openTodos } : {}),
      updatedAt: record?.endedAt ?? record?.startedAt ?? null
    }
  })
}
