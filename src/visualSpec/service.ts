import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { HarnessError, invalid } from '../core/errors'
import { atomicWrite } from '../core/fs'
import { SPEC_BOARDS, type SpecComparison, type SpecFileComparison } from './contracts'
import { approvedHistory, checkoutContext, commitSnapshot, fromRepo, hash, isPlanningPath, isSpec, latestApproval, planningText, runGit, safePlanningPath, snapshotHash, specRoot, toRepo, workingSnapshot, writeCheckpoint, type Snapshot, type SpecRoot } from './git'
import { compareFrames, validateBoard } from './scenes'

const conflict = (message: string): never => { throw new HarnessError('conflict', message) }
const busy = new Set<string>()
async function mutate<T>(checkout: string, work: () => Promise<T>): Promise<T> {
  if (busy.has(checkout)) return conflict('A spec update is already in progress. Refresh and try again.')
  busy.add(checkout)
  try { return await work() } finally { busy.delete(checkout) }
}

async function assertNoConflicts(checkout: string, root: SpecRoot): Promise<void> {
  const rows = (await runGit(checkout, ['ls-files', '--unmerged', '-z'])).stdout.split('\0')
  if (rows.some(row => { const path = fromRepo(root, row.slice(row.indexOf('\t') + 1)); return path !== null && isPlanningPath(path) })) conflict('Resolve Git conflicts in the planning files first.')
}

function changes(before: Snapshot, after: Snapshot): SpecComparison['changes'] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap(path => {
    const old = before.get(path) ?? null
    const next = after.get(path) ?? null
    return old === next ? [] : [{ path, kind: old === null ? 'added' : next === null ? 'removed' : 'modified', frames: path.endsWith('.excalidraw') ? compareFrames(old, next, path) : [] }]
  })
}

export function visualSpec(checkout: string) {
  const history = async () => ({ checkout, revisions: await approvedHistory(checkout) })
  const compared = async (base?: string, target?: string) => {
    const { revisions } = await history()
    const position = (await checkoutContext(checkout)).position
    const root = specRoot(checkout)
    const latest = revisions[0]?.id ?? null
    const baseId = base ?? latest
    for (const id of [baseId, target]) if (id && !revisions.some(revision => revision.id === id)) throw invalid('Choose a revision from approved spec history.')
    const before = await commitSnapshot(checkout, baseId)
    const after = target ? await commitSnapshot(checkout, target) : workingSnapshot(root.dir)
    const delta = changes(before, after)
    const comparison: SpecComparison = { checkout, specRoot: root.prefix, base: baseId, target: target ?? null, changes: delta,
      canApprove: !target && baseId === latest && delta.length > 0,
      token: hash(['compare', position, root.prefix, latest, baseId, target ?? null, snapshotHash(after)]) }
    return { comparison, before, after, position, root }
  }
  const restorePreview = async (target: string) => {
    const { revisions } = await history()
    const position = (await checkoutContext(checkout)).position
    const root = specRoot(checkout)
    const latest = revisions[0]?.id ?? null
    if (!revisions.some(revision => revision.id === target)) throw invalid('Choose an approved spec revision to restore.')
    const after = await commitSnapshot(checkout, target)
    const approved = target === latest ? after : await commitSnapshot(checkout, latest)
    const before = workingSnapshot(root.dir)
    const delta = changes(before, after)
    const pathspecs = ['specs', 'GLOSSARY.md', 'docs/GLOSSARY.md'].map(path => toRepo(root, path))
    const staged = new Set((await runGit(checkout, ['diff', '--cached', '--name-only', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', '--', ...pathspecs])).stdout.split('\0').map(path => fromRepo(root, path)))
    const dirty = delta.filter(({ path }) => staged.has(path) || before.get(path) !== approved.get(path)).map(({ path }) => path)
    const token = hash(['restore', position, root.prefix, latest, target, snapshotHash(before), dirty])
    return { before, after, latest, position, root, preview: { checkout, specRoot: root.prefix, target, changes: delta, dirty, token } }
  }
  return {
    history,
    compare: async (base?: string, target?: string) => (await compared(base, target)).comparison,
    file: async (path: string, token: string, base?: string, target?: string): Promise<SpecFileComparison> => {
      if (!isPlanningPath(path)) throw invalid('Choose a Visual Spec file.')
      const { comparison, before, after } = await compared(base, target)
      if (comparison.token !== token) return conflict('The spec comparison changed. Refresh the review.')
      return { before: before.get(path) ?? null, after: after.get(path) ?? null }
    },
    approve: async (token: string) => mutate((await checkoutContext(checkout)).common, async () => {
      const { comparison, after, position, root } = await compared()
      await assertNoConflicts(checkout, root)
      if (comparison.token !== token || !comparison.canApprove) return conflict('The draft or approved baseline changed. Review the latest comparison before approving.')
      if (![...after].some(([path, text]) => isSpec(path) && text.trim())) throw invalid('A planning snapshot needs at least one capability spec.')
      for (const path of SPEC_BOARDS) validateBoard(after.get(path) ?? '', path)
      const draft = snapshotHash(after)
      const id = await writeCheckpoint(checkout, after, comparison.base, async () => {
        await assertNoConflicts(checkout, root)
        if ((await checkoutContext(checkout)).position !== position || specRoot(checkout).dir !== root.dir || snapshotHash(workingSnapshot(root.dir)) !== draft) conflict('The checkout or draft changed during approval. Review it again.')
      }, root.prefix)
      return { id }
    }),
    previewRestore: async (target: string) => (await restorePreview(target)).preview,
    restore: async (target: string, token: string) => mutate((await checkoutContext(checkout)).common, async () => {
      const { before, after, latest, position, root, preview } = await restorePreview(target)
      await assertNoConflicts(checkout, root)
      if (preview.token !== token) return conflict('The restore preview is stale. Preview again before restoring.')
      if (preview.dirty.length) return conflict(`Put aside draft or staged edits before restoring: ${preview.dirty.join(', ')}.`)
      if ((await checkoutContext(checkout)).position !== position || await latestApproval(checkout) !== latest || specRoot(checkout).dir !== root.dir || snapshotHash(workingSnapshot(root.dir)) !== snapshotHash(before)) return conflict('The restore preview is stale. Preview again before restoring.')
      for (const { path } of preview.changes) safePlanningPath(root.dir, path)
      const applied: string[] = []
      const put = (path: string, expected: string | undefined, text: string | undefined): void => {
        const file = safePlanningPath(root.dir, path)
        if (planningText(root.dir, path) !== expected) conflict(`${path} changed during restore.`)
        if (text === undefined) unlinkSync(file)
        else if (expected !== undefined) atomicWrite(file, text)
        else {
          mkdirSync(dirname(file), { recursive: true })
          const temporary = join(dirname(file), `.visual-spec-${randomUUID()}.tmp`)
          try { atomicWrite(temporary, text); linkSync(temporary, file) }
          finally { rmSync(temporary, { force: true }) }
        }
      }
      try {
        for (const { path } of preview.changes) {
          put(path, before.get(path), after.get(path))
          applied.push(path)
        }
      } catch (error) {
        const unrecovered: string[] = []
        for (const path of applied.reverse()) {
          try { put(path, after.get(path), before.get(path)) } catch { unrecovered.push(path) }
        }
        if (unrecovered.length) return conflict(`Restore stopped. Check these files before retrying: ${unrecovered.join(', ')}.`)
        throw error
      }
      return { restored: applied }
    })
  }
}
