import type { Harness } from '../harness'
import { list as listPlugins, type PluginScope } from '../plugins/api'
import { invalid } from '../core/errors'
import type { Handler } from '../server/rpc'
import { optional, text } from '../server/params'
import { readSummary } from './runner'

export function refinementServerMethods(harness: Harness): Record<string, Handler> {
  const root = (): string => harness.env.root
  const scopeOf = (params: Record<string, unknown>): PluginScope => ({
    ...(optional(params, 'cwd') ? { cwd: optional(params, 'cwd') } : {}),
    ...(optional(params, 'accountId') ? { accountId: optional(params, 'accountId') } : {}),
    ...(optional(params, 'agentId') ? { agentId: optional(params, 'agentId') } : {}),
    ...(optional(params, 'projectId') ? { projectId: optional(params, 'projectId') } : {})
  })
  const requireVariantManagement = async (params: Record<string, unknown>): Promise<void> => {
    const plugin = (await listPlugins(harness, scopeOf(params))).find(item => item.id === 'variant-management')
    if (!plugin?.contributions.some(item => item.kind === 'command' && item.name === 'manage' && item.state === 'on')) {
      throw invalid('Variant management is disabled; enable its plugin before changing refinements or experiences.')
    }
  }
  return {
    'refine.start': async (params) => { await requireVariantManagement(params); return harness.refine.start({ task: params.task, k: typeof params.k === 'number' ? params.k : 1, mode: params.mode === 'sequential' ? 'sequential' : 'parallel', improver: params.improver ?? {}, executor: params.executor ?? undefined, baseVersion: optional(params, 'baseVersion'), retainWorkspaces: params.retainWorkspaces === true, id: optional(params, 'id') ?? undefined }) },
    'refine.fromRun': async (params) => { await requireVariantManagement(params); return harness.refine.taskFromRun({ runId: optional(params, 'runId'), sessionId: optional(params, 'sessionId'), guidance: optional(params, 'guidance') }) },
    'refine.get': (params) => harness.refine.get(text(params, 'id')),
    'refine.list': (params) => harness.refine.list({ scope: optional(params, 'scope'), limit: typeof params.limit === 'number' ? params.limit : undefined }),
    'refine.running': () => harness.refine.running(),
    'refine.cancel': async (params) => {
      await harness.refine.cancel(text(params, 'id'))
      return readSummary(root(), text(params, 'id'))
    },
    'refine.candidates': (params) => harness.refine.candidates(text(params, 'id')),
    'refine.candidateDiff': (params) => harness.refine.candidateDiff(text(params, 'id'), text(params, 'label')),
    'refine.candidateOutput': (params) => harness.refine.candidateOutput(text(params, 'id'), text(params, 'label')),
    'refine.adopt': async (params) => { await requireVariantManagement(params); return harness.refine.adopt(text(params, 'id'), { label: optional(params, 'label'), tag: optional(params, 'tag') }) },
    'library.list': (params) => harness.refine.library(text(params, 'scope')),
    'library.read': (params) => harness.refine.libraryEntry(text(params, 'scope'), text(params, 'area'), text(params, 'task'), params.archive === true),
    'library.recover': async (params) => { await requireVariantManagement(params); return harness.refine.recoverLegacy(text(params, 'scope'), text(params, 'area'), text(params, 'task')) },
    'library.forget': async (params) => { await requireVariantManagement(params); return harness.refine.forget(text(params, 'scope'), text(params, 'area'), Array.isArray(params.tasks) ? params.tasks : []) }
  }
}
