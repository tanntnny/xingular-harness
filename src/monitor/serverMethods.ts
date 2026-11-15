import { invalid } from '../core/errors'
import type { Harness } from '../harness'
import type { Handler } from '../server/rpc'

function text(params: unknown, key: string): string {
  const value = (params as Record<string, unknown> | undefined)?.[key]
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${key} is required.`)
  return value
}

/**
 * What a host or the terminal reads about a run's background commands (ADR-0097). A monitor belongs to
 * the model that started it, so there is no start method here: a person can only see and stop one.
 * `monitors.changed { runId }` says to read the list again.
 */
export function monitorServerMethods(harness: Harness): Record<string, Handler> {
  return {
    'monitors.list': (params) => harness.monitors.list(text(params, 'runId')),
    'monitors.stop': (params) => harness.monitors.stop(text(params, 'runId'), text(params, 'monitorId'))
  }
}
