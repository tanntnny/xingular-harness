// Pausing and ending a session from a list of sessions. Both are person actions on a live session:
// pausing is an interrupt (the run settles `interrupted` with `user_abort`, so it reads as `paused` and
// can be continued); ending interrupts a busy session and then closes it.
import { HarnessError, invalid } from '../core/errors'
import type { LiveSessionStatus } from './live'

export interface SessionControlDeps {
  runs: { interrupt(runId: string): Promise<void> }
  sessions: {
    liveSessions(): LiveSessionStatus[]
    closeLive(sessionId: string): { closed: boolean; afterRun: string | null }
  }
  /** A detached terminal also owns an account lease and a socket; disposing it releases them. */
  terminals?: { detached(): { sessionId: string }[]; dispose(sessionId: string): Promise<void> }
}

export interface PauseResult { sessionId: string; runId: string }
export interface EndResult { sessionId: string; ended: boolean; interruptedRunId: string | null }

function liveOf(deps: SessionControlDeps, sessionId: string): LiveSessionStatus | null {
  return deps.sessions.liveSessions().find((session) => session.sessionId === sessionId) ?? null
}

/** Interrupts the run a live session is working on. */
export async function pauseSession(deps: SessionControlDeps, sessionId: string): Promise<PauseResult> {
  if (typeof sessionId !== 'string' || !sessionId) throw invalid('A session id is required.')
  const live = liveOf(deps, sessionId)
  if (!live) throw new HarnessError('not_found', 'This session is not open, so there is nothing to pause.')
  if (!live.activeRunId) throw new HarnessError('run_not_active', 'This session has no reply running.')
  await deps.runs.interrupt(live.activeRunId)
  return { sessionId, runId: live.activeRunId }
}

/** Interrupts a busy session, closes it, and releases a detached terminal that held it. */
export async function endSession(deps: SessionControlDeps, sessionId: string): Promise<EndResult> {
  if (typeof sessionId !== 'string' || !sessionId) throw invalid('A session id is required.')
  const live = liveOf(deps, sessionId)
  const detached = deps.terminals?.detached().some((terminal) => terminal.sessionId === sessionId) ?? false
  if (!live && !detached) return { sessionId, ended: false, interruptedRunId: null }
  const interruptedRunId = live?.activeRunId ?? null
  if (interruptedRunId) await deps.runs.interrupt(interruptedRunId)
  if (live) deps.sessions.closeLive(sessionId)
  if (detached) await deps.terminals?.dispose(sessionId)
  return { sessionId, ended: true, interruptedRunId }
}
