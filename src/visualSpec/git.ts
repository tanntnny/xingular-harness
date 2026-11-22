import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { invalid } from '../core/errors'
import { git } from '../worktrees/git'
import { APPROVED_SPEC_REF, SPEC_GLOSSARIES, type SpecRevision } from './contracts'

export type Snapshot = Map<string, string>
export const isSpec = (path: string): boolean => /^specs\/[a-z0-9]+(?:-[a-z0-9]+)*\/spec\.md$/.test(path)
export const isPlanningPath = (path: string): boolean => isSpec(path) || /^specs\/(user|data)-flow\.excalidraw$/.test(path) || (SPEC_GLOSSARIES as readonly string[]).includes(path)
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const FILE_LIMIT = 2 * 1024 * 1024
const TOTAL_LIMIT = 12 * 1024 * 1024
const FILE_COUNT = 500
export const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const snapshotHash = (files: Snapshot): string => hash([...files].sort(([a], [b]) => a.localeCompare(b)))
export const runGit = (cwd: string, args: string[], input?: string) => git(cwd, args, { isolated: true, timeoutMs: 8_000, input, env: { GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' } })

export async function repository(cwd: string): Promise<string> {
  const result = await git(cwd, ['rev-parse', '--show-toplevel'], { isolated: true, allowFail: true, timeoutMs: 8_000 })
  if (result.code) throw invalid('Spec Review needs a Git checkout.')
  if (realpathSync(result.stdout.trim()) !== realpathSync(cwd)) throw invalid('Use the Git checkout root for Spec Review.')
  return realpathSync(cwd)
}

function stat(path: string): Stats | null {
  try { return lstatSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Where a checkout keeps its planning files: `specs/` at the checkout root, or else the one top-level
 * folder that has a `specs/` directory (a project kept in `v1/` beside the repository's README). Approved
 * snapshots store paths relative to this folder, so `specs/<capability>/spec.md` names the same file either way. */
export interface SpecRoot { dir: string; prefix: string }
const SPEC_ROOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
export function specRoot(checkout: string): SpecRoot {
  if (stat(join(checkout, 'specs'))) return { dir: checkout, prefix: '' }
  const found = readdirSync(checkout, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && SPEC_ROOT_NAME.test(entry.name) && entry.name !== 'node_modules')
    .filter(entry => { const info = stat(join(checkout, entry.name, 'specs')); return !!info && info.isDirectory() && !info.isSymbolicLink() })
    .map(entry => entry.name).sort()
  if (found.length > 1) throw invalid(`Several folders have planning specs (${found.map(name => `${name}/specs`).join(', ')}). Keep one, or move it to specs/ at the checkout root.`)
  return found.length ? { dir: join(checkout, found[0]!), prefix: found[0]! } : { dir: checkout, prefix: '' }
}
/** A repository-relative path as a spec-root-relative one, or null when it lies outside the spec root. */
export const fromRepo = (root: SpecRoot, path: string): string | null => !root.prefix ? path : path.startsWith(`${root.prefix}/`) ? path.slice(root.prefix.length + 1) : null
export const toRepo = (root: SpecRoot, path: string): string => root.prefix ? `${root.prefix}/${path}` : path

export function safePlanningPath(root: string, path: string): string {
  if (!isPlanningPath(path)) throw invalid('Choose a Visual Spec file.')
  const parts = path.split('/')
  let target = root
  for (const [i, part] of parts.entries()) {
    const parent = target
    target = join(parent, part)
    const info = stat(target)
    if (info && (info.isSymbolicLink() || !(i === parts.length - 1 ? info.isFile() : info.isDirectory()))) {
      throw invalid(`${path} is blocked by a symlink or an unexpected file type.`)
    }
    if (info && !readdirSync(parent).includes(part)) throw invalid(`${path} differs in capitalization from an existing path.`)
  }
  return target
}

export async function checkoutContext(cwd: string): Promise<{ common: string; id: string; position: string }> {
  const result = await runGit(cwd, ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir'])
  const [directory, common] = result.stdout.trimEnd().split('\n')
  if (!directory || !common) throw invalid('The checkout’s Git directory is unavailable.')
  const state = lstatSync(directory)
  const id = hash([cwd, directory, state.dev, state.ino, state.birthtimeMs])
  const head = await lookup(cwd, 'HEAD')
  const position = hash([id, readFileSync(join(directory, 'HEAD'), 'utf8'), head])
  return { common: realpathSync(common), id, position }
}

export function planningText(root: string, path: string): string | undefined {
  const target = safePlanningPath(root, path)
  const entry = stat(target)
  if (!entry) return undefined
  if (entry.size > FILE_LIMIT) throw invalid(`${path} exceeds the review size limit.`)
  const bytes = readFileSync(target)
  const text = bytes.toString('utf8')
  if (!Buffer.from(text).equals(bytes) || text.includes('\0')) throw invalid(`${path} is not a UTF-8 text file.`)
  return text
}

export function workingSnapshot(root: string): Snapshot {
  const specDir = join(root, 'specs')
  const info = stat(specDir)
  if (info && (info.isSymbolicLink() || !info.isDirectory())) throw invalid('The specs folder must be a directory inside the checkout.')
  const files = new Map<string, string>()
  const paths = [...SPEC_GLOSSARIES, 'specs/user-flow.excalidraw', 'specs/data-flow.excalidraw']
  if (info) for (const entry of readdirSync(specDir, { withFileTypes: true })) {
    const path = `specs/${entry.name}/spec.md`
    if ((entry.isDirectory() || entry.isSymbolicLink()) && isSpec(path)) paths.push(path)
  }
  let total = 0
  for (const path of paths) {
    const target = safePlanningPath(root, path)
    const entry = stat(target)
    if (!entry) continue
    total += entry.size
    if (entry.size > FILE_LIMIT || total > TOTAL_LIMIT || files.size >= FILE_COUNT) throw invalid('Visual Spec files exceed the review size limit.')
    const bytes = readFileSync(target)
    const text = bytes.toString('utf8')
    if (!Buffer.from(text).equals(bytes) || text.includes('\0')) throw invalid(`${path} is not a UTF-8 text file.`)
    files.set(path, text)
  }
  return files
}

async function lookup(cwd: string, ref: string): Promise<string | null> {
  const result = await git(cwd, ['rev-parse', '--quiet', '--verify', ref], { isolated: true, allowFail: true, timeoutMs: 8_000, env: { GIT_NO_REPLACE_OBJECTS: '1' } })
  if (result.code === 1 && !result.stdout.trim()) return null
  const oid = result.stdout.trim()
  if (result.code || !OID.test(oid)) throw invalid('Could not read the Git revision.')
  return oid
}

export const latestApproval = (cwd: string): Promise<string | null> => lookup(cwd, APPROVED_SPEC_REF)

export async function approvedHistory(cwd: string): Promise<SpecRevision[]> {
  const oid = await latestApproval(cwd)
  if (!oid) return []
  const result = await runGit(cwd, ['log', '--first-parent', '--format=%H%x09%P%x09%cI', oid, '--'])
  return result.stdout.trim().split('\n').map(line => {
    const [id, parent, approvedAt] = line.split('\t')
    if (!id || !OID.test(id) || (parent && !OID.test(parent)) || !approvedAt) throw invalid('Invalid approved spec history.')
    return { id, baseline: parent || null, approvedAt }
  })
}

export async function commitSnapshot(cwd: string, revision: string | null): Promise<Snapshot> {
  if (revision === null) return new Map()
  if (!OID.test(revision)) throw invalid('Choose an approved spec revision.')
  const { stdout } = await runGit(cwd, ['ls-tree', '-rlz', revision])
  const rows = stdout.split('\0').filter(Boolean)
  let size = 0
  const blobs: { path: string; oid: string }[] = []
  for (const row of rows) {
    const match = /^(100644) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/.exec(row)
    if (!match || !isPlanningPath(match[4]!) || !OID.test(match[2]!)) throw invalid('This revision contains an invalid planning file.')
    const bytes = Number(match[3])
    size += bytes
    if (bytes > FILE_LIMIT || size > TOTAL_LIMIT || blobs.length >= FILE_COUNT) throw invalid('This spec revision exceeds the review size limit.')
    blobs.push({ path: match[4]!, oid: match[2]! })
  }
  const files: Snapshot = new Map()
  for (const { path, oid } of blobs) files.set(path, (await runGit(cwd, ['cat-file', 'blob', oid])).stdout)
  return files
}

type Tree = Map<string, string | Tree>
export async function writeCheckpoint(cwd: string, files: Snapshot, baseline: string | null, recheck: () => Promise<void>, prefix = ''): Promise<string> {
  const root: Tree = new Map()
  for (const [path, content] of files) {
    const parts = path.split('/')
    const leaf = parts.pop()!
    let folder = root
    for (const part of parts) {
      if (!folder.has(part)) folder.set(part, new Map())
      folder = folder.get(part) as Tree
    }
    folder.set(leaf, (await runGit(cwd, ['hash-object', '-w', '--stdin'], content)).stdout.trim())
  }
  const tree = async (folder: Tree): Promise<string> => {
    const entries: string[] = []
    for (const [name, value] of folder) entries.push(typeof value === 'string'
      ? `100644 blob ${value}\t${name}\0` : `040000 tree ${await tree(value)}\t${name}\0`)
    return (await runGit(cwd, ['mktree', '-z'], entries.join(''))).stdout.trim()
  }
  const oid = (await git(cwd, ['commit-tree', await tree(root), ...(baseline ? ['-p', baseline] : []), '--no-gpg-sign', '-m', 'Approve Visual Spec', ...(prefix ? ['-m', `Spec-Root: ${prefix}`] : [])], {
    isolated: true, env: { GIT_AUTHOR_NAME: 'Visual Spec', GIT_AUTHOR_EMAIL: 'visual-spec@localhost', GIT_COMMITTER_NAME: 'Visual Spec', GIT_COMMITTER_EMAIL: 'visual-spec@localhost' }, timeoutMs: 8_000
  })).stdout.trim()
  await recheck()
  await runGit(cwd, ['update-ref', '--no-deref', APPROVED_SPEC_REF, oid, baseline ?? '0'.repeat(oid.length)])
  return oid
}
