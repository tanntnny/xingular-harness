// Moving the working tree between two snapshots of one annotation batch (Before, After) without
// ever overwriting an edit the person or another tool made in between. Every path is checked first and
// nothing is written unless all of them still hold the content the move expects. Each write then
// re-checks its own file immediately before an atomic rename, so a change that lands between the first
// check and the write stops the move instead of being overwritten. A rename cannot be made
// conditional in the file system, so the remaining window is one hash and one rename wide; a change
// inside it is reported as a conflict afterwards, never silently kept as success.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'

import { git, nulList } from '../../worktrees/git'
import type { WorkspaceSnapshot } from '../../worktrees/snapshot'

export type RestoreResult =
  | { ok: true; changed: string[] }
  | { ok: false; files: string[]; message: string; written: string[] }

interface Entry {
  path: string
  oldMode: string
  newMode: string
  oldOid: string
  newOid: string
  status: string
}

const ZERO = /^0+$/

/** The git object id of a regular file's content. */
export function blobId(content: Buffer): string {
  return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
}

function parseRaw(output: string): Entry[] {
  const tokens = nulList(output)
  const entries: Entry[] = []
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const header = tokens[index].replace(/^:/, '').split(' ')
    if (header.length < 5) continue
    entries.push({ oldMode: header[0], newMode: header[1], oldOid: header[2], newOid: header[3], status: header[4][0], path: tokens[index + 1] })
  }
  return entries
}

function unsafePath(path: string): boolean {
  const clean = normalize(path)
  return !path || isAbsolute(path) || clean.startsWith('..') || clean.split('/').includes('..')
}

/** The id of the file now on disk, `null` when absent, `'other'` for anything but a regular file. */
function currentId(repo: string, path: string): string | null {
  const full = join(repo, path)
  let stat
  try {
    stat = lstatSync(full)
  } catch {
    return null
  }
  if (!stat.isFile()) return 'other'
  try {
    return blobId(readFileSync(full))
  } catch {
    return 'other'
  }
}

const expected = (oid: string): string | null => (ZERO.test(oid) ? null : oid)

function blob(repo: string, oid: string): Buffer | null {
  const result = spawnSync('git', ['cat-file', 'blob', oid], { cwd: repo, maxBuffer: 256 * 1024 * 1024 })
  return result.status === 0 ? result.stdout : null
}

/** How many files differ between two snapshots of one repository. */
export async function changedFileCount(before: WorkspaceSnapshot | null, after: WorkspaceSnapshot | null): Promise<number> {
  if (!before || !after || before.repo !== after.repo || before.commit === after.commit) return 0
  const out = await git(before.repo, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', before.commit, after.commit], { allowFail: true, timeoutMs: 5_000 })
  return out.code === 0 ? nulList(out.stdout).length : 0
}

/**
 * Makes the working tree match `to`, which must currently match `from` on every path that differs
 * between them. Fails without writing when any such path was edited, is a link or a submodule, or when
 * the repository cannot be read.
 */
export async function restoreSnapshot(from: WorkspaceSnapshot, to: WorkspaceSnapshot): Promise<RestoreResult> {
  if (from.repo !== to.repo) return { ok: false, files: [], written: [], message: 'The two snapshots belong to different repositories.' }
  if (from.commit === to.commit) return { ok: true, changed: [] }
  if (from.omitted || to.omitted) return { ok: false, files: [], written: [], message: 'Some files were too large or too many to snapshot, so they cannot be restored safely.' }
  const repo = to.repo
  const diff = await git(repo, ['diff-tree', '-r', '--no-renames', '--raw', '-z', from.commit, to.commit], { allowFail: true, timeoutMs: 10_000 })
  if (diff.code !== 0) return { ok: false, files: [], written: [], message: 'The changes of this batch could not be read from the repository.' }
  const entries = parseRaw(diff.stdout)
  const blocked = entries.filter(entry => unsafePath(entry.path) || [entry.oldMode, entry.newMode].some(mode => mode === '120000' || mode === '160000')).map(entry => entry.path)
  if (blocked.length) return { ok: false, files: blocked, written: [], message: 'Links, submodules and paths outside the repository cannot be restored.' }
  const stale = entries.filter(entry => currentId(repo, entry.path) !== expected(entry.oldOid)).map(entry => entry.path)
  if (stale.length) return { ok: false, files: stale, written: [], message: `Files changed outside this review: ${stale.join(', ')}. Nothing was changed.` }
  const written: string[] = []
  for (const entry of entries) {
    const full = join(repo, entry.path)
    if (ZERO.test(entry.newOid)) {
      if (currentId(repo, entry.path) !== expected(entry.oldOid)) return { ok: false, files: [entry.path], written, message: `${entry.path} changed while it was being restored.` }
      rmSync(full, { force: true })
      written.push(entry.path)
      continue
    }
    const content = blob(repo, entry.newOid)
    if (!content) return { ok: false, files: [entry.path], written, message: `The saved content of ${entry.path} could not be read.` }
    mkdirSync(dirname(full), { recursive: true })
    const temp = join(dirname(full), `.${randomBytes(6).toString('hex')}.annotate-restore`)
    try {
      writeFileSync(temp, content, { mode: 0o600 })
      chmodSync(temp, entry.newMode === '100755' ? 0o755 : 0o644)
      if (currentId(repo, entry.path) !== expected(entry.oldOid)) return { ok: false, files: [entry.path], written, message: `${entry.path} changed while it was being restored.` }
      renameSync(temp, full)
      written.push(entry.path)
    } finally {
      if (existsSync(temp)) rmSync(temp, { force: true })
    }
  }
  return { ok: true, changed: written }
}
