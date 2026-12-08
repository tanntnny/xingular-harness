// Captures and hydrates Git workspace deltas (unpushed commits via `git bundle`, staged/unstaged
// binary patches, and non-ignored untracked files) for zero-clobber cross-device Session Handoff.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { HarnessError } from '../core/errors'

export const DEFAULT_MAX_UNTRACKED_BYTES = 50 * 1024 * 1024

export interface UntrackedFileEntry {
  relPath: string
  bytesB64: string
  size: number
}

export interface GitWorkspaceDelta {
  remoteUrl: string | null
  branch: string | null
  headSha: string
  baseSha: string | null
  bundleB64: string | null
  stagedPatchB64: string | null
  unstagedPatchB64: string | null
  untracked: UntrackedFileEntry[]
  totalBytes: number
}

function git(cwd: string, args: string[], options: { encoding?: 'utf8' | 'buffer'; allowFail?: boolean } = {}): string | Buffer | null {
  try {
    if (options.encoding === 'buffer') {
      return execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    }
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  } catch (error) {
    if (options.allowFail) return null
    const stderr = (error as { stderr?: Buffer | string }).stderr
    const detail = Buffer.isBuffer(stderr) ? stderr.toString('utf8').trim() : typeof stderr === 'string' ? stderr.trim() : ''
    throw new HarnessError('git_delta_failed', detail || `git ${args.join(' ')} failed`)
  }
}

export function isGitWorkingTree(cwd: string): boolean {
  const out = git(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFail: true })
  return typeof out === 'string' && out.trim() === 'true'
}

export function captureGitDelta(cwd: string, options: { maxUntrackedBytes?: number } = {}): GitWorkspaceDelta {
  if (!isGitWorkingTree(cwd)) {
    throw new HarnessError('invalid_request', 'Workspace is not a Git repository.')
  }
  const topLevel = String(git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  const headSha = String(git(cwd, ['rev-parse', 'HEAD'])).trim()
  const branchRaw = git(cwd, ['symbolic-ref', '--short', 'HEAD'], { allowFail: true })
  const branch = typeof branchRaw === 'string' && branchRaw.trim() ? branchRaw.trim() : null
  const remoteRaw = git(cwd, ['remote', 'get-url', 'origin'], { allowFail: true })
  const remoteUrl = typeof remoteRaw === 'string' && remoteRaw.trim() ? remoteRaw.trim() : null

  // Determine unpushed commits ahead of upstream (if an upstream tracking branch exists).
  const upstreamRaw = git(cwd, ['rev-parse', '--abbrev-ref', '@{u}'], { allowFail: true })
  let baseSha: string | null = null
  let bundleRange: string | null = null
  if (typeof upstreamRaw === 'string' && upstreamRaw.trim()) {
    const mergeBase = git(cwd, ['merge-base', 'HEAD', upstreamRaw.trim()], { allowFail: true })
    if (typeof mergeBase === 'string' && mergeBase.trim()) {
      baseSha = mergeBase.trim()
      if (baseSha !== headSha) bundleRange = `${baseSha}..HEAD`
    }
  } else {
    // No upstream tracking branch: bundle HEAD so the target repo always has all reachable commits.
    bundleRange = 'HEAD'
  }

  let bundleB64: string | null = null
  let totalBytes = 0
  if (bundleRange) {
    const tmpBundle = join(tmpdir(), `xagent-bundle-${process.pid}-${randomBytes(4).toString('hex')}.bundle`)
    try {
      git(topLevel, ['bundle', 'create', tmpBundle, bundleRange])
      const bytes = readFileSync(tmpBundle)
      bundleB64 = bytes.toString('base64')
      totalBytes += bytes.byteLength
    } finally {
      rmSync(tmpBundle, { force: true })
    }
  }

  const stagedBuf = git(topLevel, ['diff', '--cached', '--binary'], { encoding: 'buffer' }) as Buffer
  const stagedPatchB64 = stagedBuf.byteLength > 0 ? stagedBuf.toString('base64') : null
  totalBytes += stagedBuf.byteLength

  const unstagedBuf = git(topLevel, ['diff', '--binary'], { encoding: 'buffer' }) as Buffer
  const unstagedPatchB64 = unstagedBuf.byteLength > 0 ? unstagedBuf.toString('base64') : null
  totalBytes += unstagedBuf.byteLength

  const maxUntracked = options.maxUntrackedBytes ?? DEFAULT_MAX_UNTRACKED_BYTES
  const untrackedOut = String(git(topLevel, ['ls-files', '--others', '--exclude-standard', '-z']))
  const untracked: UntrackedFileEntry[] = []
  let untrackedBytes = 0
  for (const rel of untrackedOut.split('\0').filter(Boolean)) {
    const normalized = rel.replace(/\\/g, '/')
    if (normalized.includes('..') || normalized.startsWith('/')) continue
    const full = join(topLevel, ...normalized.split('/'))
    if (!existsSync(full)) continue
    const st = statSync(full)
    if (!st.isFile()) continue
    untrackedBytes += st.size
    if (untrackedBytes > maxUntracked) {
      throw new HarnessError('too_large', `Untracked files exceed the handoff limit (${Math.round(maxUntracked / (1024 * 1024))} MB).`)
    }
    const bytes = readFileSync(full)
    untracked.push({ relPath: normalized, bytesB64: bytes.toString('base64'), size: bytes.byteLength })
    totalBytes += bytes.byteLength
  }

  return { remoteUrl, branch, headSha, baseSha, bundleB64, stagedPatchB64, unstagedPatchB64, untracked, totalBytes }
}

export interface HydratedWorktree {
  worktreePath: string
  branch: string
  headSha: string
  appliedUntracked: number
}

/**
 * Hydrates a `GitWorkspaceDelta` into a fresh managed worktree (`xagent/handoff-<shortId>`)
 * inside `<repoRoot>/.worktrees/` without modifying the target repository's current checkout.
 */
export function hydrateGitDelta(
  repoRoot: string,
  delta: GitWorkspaceDelta,
  handoffId: string,
  options: { worktreeBaseDir?: string } = {}
): HydratedWorktree {
  if (!isGitWorkingTree(repoRoot)) {
    throw new HarnessError('invalid_request', 'Target folder is not a Git repository.')
  }
  const topLevel = String(git(repoRoot, ['rev-parse', '--show-toplevel'])).trim()
  const shortId = handoffId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || randomBytes(4).toString('hex')
  const branch = `xagent/handoff-${shortId}`
  const baseDir = options.worktreeBaseDir ?? join(topLevel, '.xagent', 'worktrees')
  mkdirSync(baseDir, { recursive: true })
  const worktreePath = join(baseDir, `handoff-${shortId}`)

  // Ensure headSha exists in the target repo's object store by unbundling if needed.
  const hasHead = git(topLevel, ['cat-file', '-e', `${delta.headSha}^{commit}`], { allowFail: true }) !== null
  if (!hasHead && delta.bundleB64) {
    const tmpBundle = join(tmpdir(), `xagent-unbundle-${process.pid}-${randomBytes(4).toString('hex')}.bundle`)
    try {
      writeFileSync(tmpBundle, Buffer.from(delta.bundleB64, 'base64'))
      git(topLevel, ['fetch', tmpBundle, 'HEAD:refs/xagent/handoff-tmp-' + shortId])
    } finally {
      rmSync(tmpBundle, { force: true })
    }
  }

  git(topLevel, ['worktree', 'add', '-b', branch, worktreePath, delta.headSha])
  // Clean temporary ref if created.
  git(topLevel, ['update-ref', '-d', `refs/xagent/handoff-tmp-${shortId}`], { allowFail: true })

  if (delta.stagedPatchB64) {
    const patchFile = join(tmpdir(), `xagent-staged-${process.pid}-${randomBytes(4).toString('hex')}.patch`)
    try {
      writeFileSync(patchFile, Buffer.from(delta.stagedPatchB64, 'base64'))
      git(worktreePath, ['apply', '--index', '--whitespace=nowarn', patchFile])
    } finally {
      rmSync(patchFile, { force: true })
    }
  }

  if (delta.unstagedPatchB64) {
    const patchFile = join(tmpdir(), `xagent-unstaged-${process.pid}-${randomBytes(4).toString('hex')}.patch`)
    try {
      writeFileSync(patchFile, Buffer.from(delta.unstagedPatchB64, 'base64'))
      git(worktreePath, ['apply', '--whitespace=nowarn', patchFile])
    } finally {
      rmSync(patchFile, { force: true })
    }
  }

  let appliedUntracked = 0
  const resolvedWt = resolve(worktreePath)
  for (const entry of delta.untracked) {
    if (entry.relPath.includes('..') || entry.relPath.startsWith('/')) continue
    const dest = resolve(worktreePath, ...entry.relPath.split('/'))
    const rel = relative(resolvedWt, dest)
    if (rel.startsWith('..')) continue
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, Buffer.from(entry.bytesB64, 'base64'))
    appliedUntracked += 1
  }

  return { worktreePath, branch, headSha: delta.headSha, appliedUntracked }
}
