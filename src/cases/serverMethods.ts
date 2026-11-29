import type { Harness } from '../harness'
import { optional, text, type Params } from '../server/params'
import type { Handler } from '../server/rpc'
import * as cases from './store'

const count = (params: Params, name: string): number | undefined => (typeof params[name] === 'number' && Number.isFinite(params[name]) ? params[name] as number : undefined)
const tags = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined)

/** The saved-case methods a host calls; the terminal's command handlers reach the same store through dispatch. */
export function caseServerMethods(harness: Harness): Record<string, Handler> {
  return caseMethods(() => harness.env.root)
}

/** Structured case operations shared by host RPC and the trusted terminal. */
export function caseMethods(root: () => string): Record<string, Handler> {
  return {
    'cases.save': (params: Params) => cases.save(root(), {
      note: text(params, 'note'),
      ...(optional(params, 'title') ? { title: optional(params, 'title')! } : {}),
      ...(tags(params.tags) ? { tags: tags(params.tags)! } : {}),
      ...(optional(params, 'runId') ? { runId: optional(params, 'runId')! } : {}),
      ...(optional(params, 'sessionId') ? { sessionId: optional(params, 'sessionId')! } : {}),
      ...(optional(params, 'nativeSessionId') ? { nativeSessionId: optional(params, 'nativeSessionId')! } : {})
    }),
    'cases.list': (params: Params) => cases.list(root(), {
      query: optional(params, 'query'),
      tag: optional(params, 'tag'),
      project: optional(params, 'project'),
      since: optional(params, 'since'),
      limit: count(params, 'limit') ?? null
    }),
    'cases.read': (params: Params) => cases.read(root(), text(params, 'id'), {
      ...(count(params, 'offset') !== undefined ? { offset: count(params, 'offset') } : {}),
      ...(count(params, 'limit') !== undefined ? { limit: count(params, 'limit') } : {})
    }),
    'cases.revision': (params: Params) => cases.revision(root(), text(params, 'id'), count(params, 'version')),
    'cases.saveChecks': (params: Params) => cases.saveChecks(root(), text(params, 'id'), count(params, 'expectedVersion') ?? 0, params.checks),
    'cases.remove': (params: Params) => cases.remove(root(), text(params, 'id'))
  }
}
