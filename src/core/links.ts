// What a link points at, and the one door that hands it to the operating system. Both front ends
// classify with `linkTarget` and open through `openLink`, so a destination one surface accepts is
// the destination the other accepts.
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync, type Dirent, type Stats } from 'node:fs'
import { join } from 'node:path'

import { HarnessError } from './errors'
import { extractFilePath, isAbsolutePath, joinPath, linkTarget, normalizePath, type LinkTarget } from './linkTarget'

export { displayPath, extractFilePath, formatLinkLocation, formatPathLabel, isPathLikeLabel, linkLocation, linkTarget, type LinkLocation, type LinkTarget } from './linkTarget'

/** What the operating system is asked to open, after the file it names was checked. */
export type OpenedTarget =
  | { kind: 'web'; url: string }
  | { kind: 'mail'; address: string }
  | { kind: 'file'; path: string }
  | { kind: 'directory'; path: string }

/** Hands an opened target to the operating system. Replaced in tests, and by a host that has its own opener. */
export type LinkOpener = (target: OpenedTarget) => Promise<void>

export interface LinkOpenCommand {
  command: string
  args: string[]
}

/** A folder the system would launch or install rather than show. */
const BUNDLE = /\.(?:app|appex|bundle|framework|kext|plugin|prefpane|workflow|xpc)$/iu
/** A document whose default application runs it, so a click would execute rather than open. */
const LAUNCHABLE = /\.(?:action|appimage|bat|cmd|command|desktop|dmg|exe|jar|lnk|mpkg|osax|pkg|ps1|scpt|sh|terminal|tool|url|vb|vbs|webloc|workflow)$/iu

const unopenable = (message: string): HarnessError =>
  new HarnessError('link_not_openable', message, 'Open the file from the project instead.')

/** The target with its path checked, or the reason the operating system must not be asked. */
export function openableTarget(target: LinkTarget): OpenedTarget {
  if (target.kind !== 'path') return target
  let stats = statsOf(target.path)
  let path = target.path
  if (stats.isSymbolicLink()) {
    try {
      path = realpathSync(target.path)
    } catch {
      throw unopenable('That link points at a file that is not there.')
    }
    stats = statsOf(path)
  }
  if (stats.isDirectory()) {
    if (BUNDLE.test(path)) throw unopenable('That link points at an application, not a document.')
    return { kind: 'directory', path }
  }
  if (!stats.isFile()) throw unopenable('That link does not point at a file or a folder.')
  if (LAUNCHABLE.test(path)) throw unopenable('That kind of file runs when it is opened, so a link cannot open it.')
  if ((stats.mode & 0o111) !== 0) throw unopenable('That file is executable, so a link cannot open it.')
  return { kind: 'file', path }
}

function statsOf(path: string): Stats {
  try {
    return lstatSync(path)
  } catch {
    throw unopenable('That link points at a file that is not there.')
  }
}

/** The address the operating system is given, and the argv that carries it without a shell. */
export function linkOpenCommand(target: OpenedTarget, platform: NodeJS.Platform = process.platform): LinkOpenCommand {
  const address = target.kind === 'web' ? target.url : target.kind === 'mail' ? `mailto:${target.address}` : target.path
  if (platform === 'darwin') return { command: 'open', args: [address] }
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', address] }
  if (platform === 'linux' || platform === 'freebsd' || platform === 'openbsd') return { command: 'xdg-open', args: [address] }
  throw unopenable(`Opening links is not supported on ${platform}.`)
}

/** The default opener: the operating system's own handler for this kind of target. */
export async function openWithSystem(target: OpenedTarget): Promise<void> {
  const { command, args } = linkOpenCommand(target)
  await new Promise<void>((done, fail) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: true })
    } catch (error) {
      fail(error)
      return
    }
    child.once('error', fail)
    child.once('spawn', () => {
      child.unref()
      done()
    })
  })
}

/** Checks the target and opens it. Returns what was opened, for a caller that reports it. */
export async function openLink(target: LinkTarget, opener: LinkOpener = openWithSystem): Promise<OpenedTarget> {
  const opened = openableTarget(target)
  await opener(opened)
  return opened
}

const SKIPPED_SUBDIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  'coverage',
  '.venv',
  'venv',
  '__pycache__'
])

/**
 * Resolves a local file path against one or more base directories (e.g. session cwd, project root).
 *
 * Resolution order:
 * 1. Absolute path as written.
 * 2. Direct relative join against each base in order.
 * 3. Stripping a redundant leading folder prefix that repeats the tail of a base
 *    (e.g. base is `/repo/Y` and the agent wrote `Y/src/a.ts` or `repo/Y/src/a.ts`).
 * 4. Unambiguous shallow subfolder match inside a base (e.g. base is `/repo` (`X`), `Y` is a
 *    folder inside `X`, and the agent wrote `src/a.ts` relative to `Y` instead of `Y/src/a.ts`).
 *    Returns null if multiple subfolders match so an ambiguous path is never guessed.
 */
export function resolvePathInBases(
  raw: string | null | undefined,
  bases: readonly string[],
  options: {
    exists?: (path: string) => boolean
    maxSubdirDepth?: number
    maxSubdirVisits?: number
    searchSubdirs?: boolean
  } = {}
): string | null {
  const decoded = extractFilePath(raw)
  if (!decoded) return null
  const check = options.exists ?? existsSync
  if (isAbsolutePath(decoded)) {
    const normalized = normalizePath(decoded)
    return check(normalized) ? normalized : null
  }
  const validBases = bases.filter(base => Boolean(base) && isAbsolutePath(base)).map(normalizePath)
  if (!validBases.length) return null

  // 1. Direct join against each base.
  for (const base of validBases) {
    const candidate = joinPath(base, decoded)
    if (check(candidate)) return candidate
  }

  // 2. Strip a redundant leading folder prefix that overlaps the tail of a base.
  const segments = decoded.replace(/\\/gu, '/').replace(/^\.\//u, '').split('/').filter(Boolean)
  if (segments.length > 1 && segments[0] !== '..') {
    for (const base of validBases) {
      const baseParts = base.replace(/\\/gu, '/').split('/').filter(Boolean)
      const maxOverlap = Math.min(segments.length - 1, baseParts.length, 3)
      for (let overlap = maxOverlap; overlap >= 1; overlap--) {
        const tail = baseParts.slice(-overlap)
        if (tail.every((part, index) => part === segments[index])) {
          const stripped = segments.slice(overlap).join('/')
          const candidate = joinPath(base, stripped)
          if (check(candidate)) return candidate
        }
      }
    }
  }

  // 3. Unambiguous subfolder match when working repo is X and agent output path relative to folder Y inside X.
  const searchSubdirs = options.searchSubdirs ?? !options.exists
  if (!searchSubdirs || segments.length === 0 || segments[0] === '..') return null
  const maxDepth = options.maxSubdirDepth ?? 3
  const maxVisits = options.maxSubdirVisits ?? 400
  const relativeTarget = segments.join('/')

  for (const base of validBases) {
    const matches = new Set<string>()
    const queue: Array<{ dir: string; depth: number }> = [{ dir: base, depth: 0 }]
    let visits = 0
    for (let cursor = 0; cursor < queue.length && visits < maxVisits && matches.size < 2; cursor++) {
      const { dir, depth } = queue[cursor]!
      if (depth >= maxDepth) continue
      let entries: Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const name = String(entry.name)
        if (SKIPPED_SUBDIRS.has(name) || (name.startsWith('.') && name !== '.github' && name !== '.agents')) continue
        if (++visits > maxVisits) break
        const subdir = join(dir, name)
        const candidate = joinPath(subdir, relativeTarget)
        if (check(candidate)) {
          let canonical = candidate
          try { canonical = realpathSync(candidate) } catch { /* keep normalized candidate */ }
          matches.add(canonical)
          if (matches.size >= 2) break
        }
        if (depth + 1 < maxDepth) queue.push({ dir: subdir, depth: depth + 1 })
      }
    }
    if (matches.size === 1) return [...matches][0]!
  }
  return null
}

/** Classifies and opens in one step: the door a host calls for a link a person clicked. */
export async function openLinkTarget(raw: string, options: { base?: string | null; bases?: readonly string[]; opener?: LinkOpener } = {}): Promise<OpenedTarget> {
  const target = linkTarget(raw, { base: options.base })
  if (!target) throw unopenable('This link cannot be opened here.')
  if (target.kind === 'path' && !existsSync(target.path)) {
    const bases = options.bases?.length ? options.bases : options.base ? [options.base] : []
    const resolved = bases.length ? resolvePathInBases(raw, bases) : null
    if (resolved) return openLink({ kind: 'path', path: resolved }, options.opener)
  }
  return openLink(target, options.opener)
}
