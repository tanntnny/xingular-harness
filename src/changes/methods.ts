import { realpathSync } from 'node:fs'

import type { Harness } from '../harness'
import { invalid } from '../core/errors'
import { projectSummaries } from '../files/projectFiles'
import type { Params } from '../server/params'
import type { Handler } from '../server/rpc'
import { findRun, listRuns } from '../sessions/runStore'
import { folderBytesMethods } from '../files/folderBytes'
import { changesDiff, changesStatus, insideAny, parseScope, repoPath, type ChangesContext } from './service'

export interface ChangesDeps {
  root: () => string
  /** Managed worktrees: their folders and base refs. */
  worktrees?: () => Promise<Array<{ path: string; baseRef: string }>>
}

/** `changes.status` and `changes.diff`: read-only, for a known conversation folder, project or worktree. */
export function changesMethods(deps: ChangesDeps): Record<string, Handler> {
  const worktrees = async () => (await deps.worktrees?.().catch(() => [])) ?? []
  const context = (): ChangesContext => ({
    root: deps.root(),
    baseRefOf: async repo => {
      let real = repo
      try { real = realpathSync(repo) } catch { /* keep */ }
      return (await worktrees()).find(entry => { try { return realpathSync(entry.path) === real } catch { return false } })?.baseRef ?? null
    }
  })
  const folder = async (params: Params): Promise<string> => {
    const cwd = typeof params.cwd === 'string' && params.cwd ? params.cwd : null
    if (!cwd) throw invalid('cwd is required.')
    const scope = parseScope(params.scope)
    const root = deps.root()
    const known: string[] = [
      ...projectSummaries(root).map(project => project.rootPath),
      ...(await worktrees()).map(entry => entry.path)
    ]
    if (typeof scope === 'object') {
      const record = findRun(root, scope.turn)
      if (record?.workingDirectory) known.push(record.workingDirectory)
    }
    if (insideAny(cwd, known)) return cwd
    const runs = listRuns(root, {}).flatMap(record => record.workingDirectory ? [record.workingDirectory] : [])
    if (insideAny(cwd, runs)) return cwd
    throw invalid('That folder is not a known conversation folder, project or worktree.')
  }
  const paths = (params: Params): string[] | undefined => {
    if (params.paths === undefined || params.paths === null) return undefined
    if (!Array.isArray(params.paths) || params.paths.length > 50) throw invalid('paths is a list of up to 50 repository paths.')
    return params.paths.map((path: unknown) => repoPath(path, 'paths'))
  }
  return {
    ...folderBytesMethods(async cwd => { try { await folder({ cwd, scope: 'uncommitted' }); return true } catch { return false } }),
    'changes.status': async params => changesStatus(context(), await folder(params), parseScope(params.scope), paths(params)),
    'changes.diff': async params => changesDiff(context(), await folder(params), parseScope(params.scope), repoPath(params.path))
  }
}

export const changesServerMethods = (harness: Harness): Record<string, Handler> => changesMethods({
  root: () => harness.env.root,
  worktrees: async () => (await harness.worktrees.list()).map(record => ({ path: record.path, baseRef: record.baseRef }))
})
