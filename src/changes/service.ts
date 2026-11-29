// Changes: what changed in a git folder, read-only. Three scopes (the uncommitted work, one turn,
// the branch against its base), each compared as two git trees. The live tree is read through a
// throwaway snapshot commit, so untracked files are included, ignored files never are, and the
// person's index and working tree are never touched.
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import { invalid } from '../core/errors'
import { findRun } from '../sessions/runStore'
import { git, gitText, nulList } from '../worktrees/git'
import { snapshotWorkingTree } from '../worktrees/snapshot'
import { compareFrames, type BoardFrameChange } from './boards'

export type ChangeScope = 'uncommitted' | 'branch' | { turn: string }
export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
export type UnavailableReason = 'not-git' | 'no-base' | 'no-snapshot'

export interface ChangedFile {
  path: string
  oldPath?: string
  status: ChangeStatus
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangesStatus {
  scope: ChangeScope
  /** What the scope compares against: a commit, or null for an empty repository. */
  base: string | null
  /** `since-start`: a turn whose end snapshot is missing, compared with the live tree. */
  since?: 'since-start'
  files: ChangedFile[]
  /** More files changed than the list holds. */
  more?: boolean
}

export interface DiffLine { kind: 'context' | 'add' | 'remove'; oldLine?: number; newLine?: number; text: string }
export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
export interface ChangesDiff {
  path: string
  binary: boolean
  truncated: boolean
  hunks: DiffHunk[]
  board?: { frames: BoardFrameChange[] }
}

export interface Unavailable { unavailable: UnavailableReason }

export const MAX_FILES = 2_000
export const MAX_FILE_BYTES = 1024 * 1024
export const MAX_DIFF_LINES = 5_000
const SNAPSHOT_MS = 10_000
const opts = { isolated: true, timeoutMs: 15_000, env: { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1' } }

interface Endpoints { repo: string; from: string; to: string; base: string | null; since?: 'since-start'; untracked: Set<string> }

export function parseScope(value: unknown): ChangeScope {
  if (value === undefined || value === null || value === 'uncommitted') return 'uncommitted'
  if (value === 'branch') return 'branch'
  if (value && typeof value === 'object' && typeof (value as { turn?: unknown }).turn === 'string' && (value as { turn: string }).turn) return { turn: (value as { turn: string }).turn }
  throw invalid('scope is uncommitted, branch or {turn: runId}.')
}

/** A path relative to the repository top: no absolute path, no `..` segment. */
export function repoPath(value: unknown, name = 'path'): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${name} is required.`)
  const path = value.replace(/\\/g, '/')
  if (isAbsolute(path) || path.startsWith('/') || path.split('/').some(part => part === '..')) throw invalid(`${name} must be inside the repository.`)
  return path.replace(/^\.\//, '')
}

export async function repositoryTop(cwd: string): Promise<string | null> {
  const top = await git(cwd, ['rev-parse', '--show-toplevel'], { ...opts, allowFail: true }).catch(() => null)
  return top && top.code === 0 ? realpathSync(top.stdout.trim()) : null
}

async function emptyTree(repo: string): Promise<string> {
  return gitText(repo, ['hash-object', '-t', 'tree', '--stdin'], { ...opts, input: '' }).catch(() => '4b825dc642cb6eb9a060e54bf8d69288fbee4904')
}

async function head(repo: string): Promise<string | null> {
  const result = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { ...opts, allowFail: true })
  return result.code === 0 ? result.stdout.trim() : null
}

async function live(repo: string): Promise<string> {
  const snapshot = await snapshotWorkingTree(repo, { timeoutMs: SNAPSHOT_MS })
  if (!snapshot) throw invalid('The working tree could not be read in time.')
  return snapshot.commit
}

async function untrackedFiles(repo: string): Promise<Set<string>> {
  return new Set(nulList((await git(repo, ['ls-files', '--others', '--exclude-standard', '-z'], opts)).stdout))
}

async function branchBase(repo: string, baseRef?: string | null): Promise<string | null> {
  const candidates = [baseRef, 'origin/HEAD', 'main', 'master'].filter((ref): ref is string => Boolean(ref))
  const current = await head(repo)
  if (!current) return null
  for (const ref of candidates) {
    const resolved = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { ...opts, allowFail: true })
    if (resolved.code !== 0) continue
    const base = await git(repo, ['merge-base', current, resolved.stdout.trim()], { ...opts, allowFail: true })
    if (base.code === 0 && base.stdout.trim()) return base.stdout.trim()
  }
  return null
}

export interface ChangesContext {
  /** The Harness data root, to read a turn's run record. */
  root: string
  /** A managed worktree's base ref, when `cwd` is one. */
  baseRefOf?: (repo: string) => Promise<string | null> | string | null
}

async function endpoints(context: ChangesContext, cwd: string, scope: ChangeScope): Promise<Endpoints | Unavailable> {
  if (typeof scope === 'object') {
    const record = findRun(context.root, scope.turn)
    if (!record) throw invalid('That turn is not known.')
    const start = record.workspaceSnapshot
    if (!start) return (await repositoryTop(record.workingDirectory ?? cwd)) ? { unavailable: 'no-snapshot' } : { unavailable: 'not-git' }
    const end = record.workspaceSnapshotEnd
    if (end && end.repo === start.repo) return { repo: start.repo, from: start.commit, to: end.commit, base: start.commit, untracked: new Set() }
    const repo = await repositoryTop(start.repo)
    if (!repo) return { unavailable: 'not-git' }
    return { repo, from: start.commit, to: await live(repo), base: start.commit, since: 'since-start', untracked: new Set() }
  }
  const repo = await repositoryTop(cwd)
  if (!repo) return { unavailable: 'not-git' }
  if (scope === 'uncommitted') {
    const current = await head(repo)
    return { repo, from: current ?? await emptyTree(repo), to: await live(repo), base: current, untracked: await untrackedFiles(repo) }
  }
  const base = await branchBase(repo, await context.baseRefOf?.(repo))
  if (!base) return { unavailable: 'no-base' }
  return { repo, from: base, to: await live(repo), base, untracked: await untrackedFiles(repo) }
}

function filterArgs(paths: readonly string[] | undefined): string[] {
  return paths?.length ? ['--', ...paths.map(path => repoPath(path, 'paths'))] : []
}

async function listChanges(e: Endpoints, paths?: readonly string[]): Promise<{ files: ChangedFile[]; more: boolean }> {
  const filter = filterArgs(paths)
  const names = nulList((await git(e.repo, ['diff', '--no-ext-diff', '--no-color', '-M', '--name-status', '-z', e.from, e.to, ...filter], opts)).stdout)
  const numbers = nulList((await git(e.repo, ['diff', '--no-ext-diff', '--no-color', '-M', '--numstat', '-z', e.from, e.to, ...filter], opts)).stdout)
  const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>()
  for (let i = 0; i < numbers.length; i++) {
    const [add, del, path] = numbers[i].split('\t')
    let target = path
    if (path === '' || path === undefined) { target = numbers[i + 2]; i += 2 } // a rename: old and new path follow
    const binary = add === '-' && del === '-'
    counts.set(target, { additions: binary ? 0 : Number(add) || 0, deletions: binary ? 0 : Number(del) || 0, binary })
  }
  const files: ChangedFile[] = []
  let more = false
  for (let i = 0; i < names.length; i++) {
    const code = names[i]
    const letter = code[0]
    let path = names[++i]
    let oldPath: string | undefined
    if (letter === 'R' || letter === 'C') { oldPath = path; path = names[++i] }
    if (files.length >= MAX_FILES) { more = true; break }
    const status: ChangeStatus = letter === 'A' ? (e.untracked.has(path) ? 'untracked' : 'added')
      : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : letter === 'C' ? 'added' : 'modified'
    const count = counts.get(path) ?? { additions: 0, deletions: 0, binary: false }
    files.push({ path, ...(oldPath && letter === 'R' ? { oldPath } : {}), status, ...count })
  }
  return { files, more }
}

/** The changed files of a scope, relative to the repository top, optionally filtered by path prefix. */
export async function changesStatus(context: ChangesContext, cwd: string, scope: ChangeScope, paths?: readonly string[]): Promise<ChangesStatus | Unavailable> {
  const e = await endpoints(context, cwd, scope)
  if ('unavailable' in e) return e
  const { files, more } = await listChanges(e, paths)
  return { scope, base: e.base, ...(e.since ? { since: e.since } : {}), files, ...(more ? { more } : {}) }
}

async function blob(repo: string, rev: string, path: string): Promise<{ size: number } | null> {
  const result = await git(repo, ['cat-file', '-s', `${rev}:${path}`], { ...opts, allowFail: true })
  return result.code === 0 ? { size: Number(result.stdout.trim()) || 0 } : null
}

async function show(repo: string, rev: string, path: string): Promise<string | null> {
  const result = await git(repo, ['show', `${rev}:${path}`], { ...opts, allowFail: true })
  return result.code === 0 ? result.stdout : null
}

export function parseUnifiedDiff(text: string, maxLines = MAX_DIFF_LINES): { hunks: DiffHunk[]; binary: boolean; truncated: boolean } {
  const hunks: DiffHunk[] = []
  let binary = false
  let truncated = false
  let count = 0
  let current: DiffHunk | null = null
  let oldLine = 0
  let newLine = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') { binary = true; continue }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      current = { oldStart: Number(header[1]), oldLines: header[2] === undefined ? 1 : Number(header[2]), newStart: Number(header[3]), newLines: header[4] === undefined ? 1 : Number(header[4]), lines: [] }
      hunks.push(current)
      oldLine = current.oldStart
      newLine = current.newStart
      continue
    }
    if (!current) continue
    if (count >= maxLines) { truncated = true; break }
    if (line.startsWith('+')) { current.lines.push({ kind: 'add', newLine: newLine++, text: line.slice(1) }); count++ }
    else if (line.startsWith('-')) { current.lines.push({ kind: 'remove', oldLine: oldLine++, text: line.slice(1) }); count++ }
    else if (line.startsWith(' ')) { current.lines.push({ kind: 'context', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) }); count++ }
  }
  return { hunks, binary, truncated }
}

/** One file's unified diff in a scope, with a frame summary for a board. */
export async function changesDiff(context: ChangesContext, cwd: string, scope: ChangeScope, path: string): Promise<ChangesDiff | Unavailable> {
  const target = repoPath(path)
  const e = await endpoints(context, cwd, scope)
  if ('unavailable' in e) return e
  const { files } = await listChanges(e, [target])
  const file = files.find(entry => entry.path === target)
  if (!file) return { path: target, binary: false, truncated: false, hunks: [] }
  const oldPath = file.oldPath ?? target
  const after = file.status === 'deleted' ? null : await blob(e.repo, e.to, target)
  const before = file.status === 'added' || file.status === 'untracked' ? null : await blob(e.repo, e.from, oldPath)
  if (file.binary) return { path: target, binary: true, truncated: false, hunks: [] }
  if ((after?.size ?? 0) > MAX_FILE_BYTES || (before?.size ?? 0) > MAX_FILE_BYTES) return { path: target, binary: false, truncated: true, hunks: [] }
  const raw = (await git(e.repo, ['diff', '--no-ext-diff', '--no-color', '-M', '-U3', e.from, e.to, '--', ...(oldPath !== target ? [oldPath] : []), target], opts)).stdout
  const parsed = parseUnifiedDiff(raw)
  const board = /\.excalidraw$/i.test(target)
    ? { frames: compareFrames(before ? await show(e.repo, e.from, oldPath) : null, after ? await show(e.repo, e.to, target) : null, target) }
    : undefined
  return { path: target, binary: parsed.binary, truncated: parsed.truncated, hunks: parsed.binary ? [] : parsed.hunks, ...(board ? { board } : {}) }
}

/** True when `cwd` is, or is inside, one of the folders. */
export function insideAny(cwd: string, folders: readonly string[]): boolean {
  let real: string
  try { real = realpathSync(cwd) } catch { return false }
  try { if (!lstatSync(real).isDirectory()) return false } catch { return false }
  return folders.some(folder => {
    let base: string
    try { base = realpathSync(folder) } catch { return false }
    return real === base || real.startsWith(base.endsWith('/') ? base : `${base}/`)
  })
}
