import { realpathSync } from 'node:fs'
import type { Harness } from '../harness'
import { invalid } from '../core/errors'
import { projectFolder } from '../files/projectFiles'
import { optional, text, type Params } from '../server/params'
import type { Handler } from '../server/rpc'
import { checkoutContext, repository, runGit } from './git'
import { visualSpec } from './service'

export function visualSpecMethods(harness: { env: { root: string } }): Record<string, Handler> {
  const project = (params: Params) => repository(projectFolder(harness.env.root, text(params, 'projectId')))
  const checkouts = async (root: string) => {
    const { stdout } = await runGit(root, ['worktree', 'list', '--porcelain', '-z'])
    const paths = [root, ...stdout.split('\0\0').flatMap(record => {
      if (record.split('\0').some(row => row === 'bare' || row.startsWith('prunable'))) return []
      const item = record.split('\0').find(row => row.startsWith('worktree '))
      if (!item) return []
      try {
        const path = realpathSync(item.slice(9))
        return path === root ? [] : [path]
      } catch { return [] }
    })]
    const source = await checkoutContext(root)
    const linked = await Promise.all([...new Set(paths.slice(1))].map(async path => {
      try {
        if (await repository(path) !== path) return null
        const entry = await checkoutContext(path)
        return entry.common === source.common ? { id: entry.id, path } : null
      } catch { return null }
    }))
    return [{ id: source.id, path: root }, ...linked.filter(entry => entry !== null)]
  }
  const service = async (params: Params) => {
    const root = await project(params)
    const id = optional(params, 'checkoutId')
    if (!id) return visualSpec(root)
    const checkout = (await checkouts(root)).find(entry => entry.id === id)
    if (!checkout) throw invalid('That checkout does not belong to this project or is unavailable.')
    return visualSpec(checkout.path)
  }
  const base = (p: Params) => optional(p, 'base') ?? undefined
  const target = (p: Params) => optional(p, 'target') ?? undefined
  return {
    'visualSpec.checkouts': async p => checkouts(await project(p)),
    'visualSpec.history': async p => (await service(p)).history(),
    'visualSpec.compare': async p => (await service(p)).compare(base(p), target(p)),
    'visualSpec.file': async p => (await service(p)).file(text(p, 'path'), text(p, 'token'), base(p), target(p)),
    'visualSpec.approve': async p => (await service(p)).approve(text(p, 'token')),
    'visualSpec.previewRestore': async p => (await service(p)).previewRestore(text(p, 'target')),
    'visualSpec.restore': async p => (await service(p)).restore(text(p, 'target'), text(p, 'token'))
  }
}

export const visualSpecServerMethods = (harness: Harness): Record<string, Handler> => visualSpecMethods(harness)
