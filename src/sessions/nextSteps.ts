import { HarnessError } from '../core/errors'
import { transaction, withIndex } from '../core/index'
import { isActiveStatus, type RunEvent, type RunRecord } from './contracts'
import { readAllRuns, runsForSession } from './runIndex'
import { appendNextStepsDismissal, executionEvents, findRun, readEvents } from './runStore'

export interface NextStepsTarget { sessionId: string; runId: string; offerId: string }

function sessionRuns(root: string, sessionId: string): RunRecord[] {
  try {
    return runsForSession(root, sessionId, -1).flatMap(id => findRun(root, id) ?? [])
  } catch {
    return readAllRuns(root).filter(run => run.sessionId === sessionId).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }
}

/** The same freshness rules apply to terminal controls and to the person-owned operation. */
export function currentNextSteps(root: string, sessionId: string, runs = sessionRuns(root, sessionId)): RunRecord | null {
  if (runs.some(run => isActiveStatus(run.status))) return null
  for (const run of runs) {
    if (run.relation) continue
    const events = executionEvents(readEvents(root, run.id))
    const offer = events.findLast(event => event.type === 'next_steps.offered')
    const userMessage = (event: RunEvent) => event.type === 'message.steered'
      || (event.type === 'message.completed' && (event.payload as { role?: string } | null)?.role === 'user')
    if (run.nextSteps?.length) {
      if (offer && events.some(event => event.sequence > offer.sequence && userMessage(event))) return null
      return run
    }
    const origin = events.find(event => event.type === 'started')?.native as { userInput?: boolean } | undefined
    // Old structured runs kept the initiating request in goal, but didn't emit the initial user message.
    const userInput = origin?.userInput ?? ((run.trigger == null || run.trigger === 'user') && Boolean(run.goal?.trim() || run.attachmentCount))
    if (userInput || events.some(userMessage)) return null
  }
  return null
}

export function dismissNextSteps(root: string, target: NextStepsTarget, active: boolean): RunEvent | null {
  const { sessionId, runId, offerId } = target
  // Separate hosts may share the same data root. Serialize the check and receipt append there.
  return withIndex(root, database => transaction(database, () => {
    const record = findRun(root, runId)
    if (!record || record.sessionId !== sessionId || record.nextStepsOffer?.offerId !== offerId || !record.nextSteps?.some(step => step.kind === 'dismiss')) {
      throw new HarnessError('not_found', 'This Next steps offer was not found in the session.')
    }
    if (record.nextStepsOffer.dismissed) return null
    const runs = sessionRuns(root, sessionId)
    if (active || isActiveStatus(record.status) || runs.some(run => isActiveStatus(run.status))) {
      throw new HarnessError('session_busy', 'Wait for the current reply to finish before declining Next steps.')
    }
    if (currentNextSteps(root, sessionId, runs)?.id !== runId) {
      throw new HarnessError('invalid_request', 'This Next steps offer is no longer current.')
    }
    return appendNextStepsDismissal(root, record, offerId)
  }, 'immediate'))
}
