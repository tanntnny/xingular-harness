// The planning folder: the one place Plan mode may write. `<cwd>/.xagent/plan/` holds one folder per
// plan: `plan.md` (the Plan draft), `sketches/*.html` (Sketch drafts), `designs/*.fig` (Design
// drafts) and the agent's scratch files. The folder must be real: a symlinked `.xagent` or
// `.xagent/plan`, or a folder inside the Harness profile or data root, refuses every plan write.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { PlanningFile, PlanningFileKind } from './contracts'
import { git } from '../worktrees/git'

export const PLANNING_DIR = '.xagent/plan'
export const PLANNING_FOLDER_LABEL = '.xagent/plan/'

const inside = (base: string, target: string): boolean => {
  const rel = relative(base, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
const strictlyInside = (base: string, target: string): boolean => {
  const rel = relative(base, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}
const real = (path: string): string => { try { return realpathSync(path) } catch { return resolve(path) } }

/** Folders a planning folder may never be inside: the Harness profile folder, its data root and state. */
export function forbiddenPlanningRoots(extra: readonly (string | null | undefined)[] = []): string[] {
  return [join(homedir(), '.xagent'), ...extra].filter((path): path is string => Boolean(path)).map(real)
}

/** The kind of a file, from its path inside the planning folder. */
export function planningKind(relativePath: string): PlanningFileKind {
  const parts = relativePath.split('/')
  if (parts.length === 2 && parts[1] === 'plan.md') return 'plan'
  if (parts.length === 3 && parts[1] === 'sketches' && /\.html?$/i.test(parts[2])) return 'sketch'
  if (parts.length === 3 && parts[1] === 'designs' && /\.fig$/i.test(parts[2])) return 'design'
  return 'other'
}

export interface PlanningContext {
  cwd: string
  forbidden: readonly string[]
}

/**
 * The real planning folder, created when missing, or why plan writes are refused. `.xagent` and
 * `.xagent/plan` must be real directories, and the folder must not be inside a forbidden root.
 */
export function planningFolder(context: PlanningContext, create = true): { folder: string } | { refusal: string } {
  const cwd = real(context.cwd)
  const dot = join(cwd, '.xagent')
  const plan = join(dot, 'plan')
  for (const root of context.forbidden) {
    if (inside(root, plan) || inside(root, dot)) return { refusal: `Plan mode cannot write here: ${PLANNING_FOLDER_LABEL} in this folder would be inside the Harness profile or data folder.` }
  }
  for (const path of [dot, plan]) {
    if (!existsSync(path)) {
      if (!create) return { folder: plan }
      try { mkdirSync(path) } catch (error) { return { refusal: `Plan mode could not create ${PLANNING_FOLDER_LABEL}: ${error instanceof Error ? error.message : String(error)}` } }
    }
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return { refusal: `Plan mode writes are refused: ${relative(cwd, path)} is a symlink, and the planning folder must be a real folder.` }
    if (!stat.isDirectory()) return { refusal: `Plan mode writes are refused: ${relative(cwd, path)} is not a folder.` }
  }
  return { folder: realpathSync(plan) }
}

/** The path a write names, resolved through any symlinks that exist on the way. */
function resolvedTarget(cwd: string, path: string): string {
  const target = resolve(cwd, path)
  let probe = target
  const rest: string[] = []
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest.unshift(basename(probe))
    probe = dirname(probe)
  }
  // An existing final path that is a symlink resolves through it, even when it dangles.
  let base: string
  try { base = realpathSync(probe) } catch { base = probe }
  return rest.length ? join(base, ...rest) : base
}

/** What a plan write means for the planning folder, or why it is refused. */
export function planningTarget(context: PlanningContext, path: unknown): { target: string; relativePath: string; folder: string } | { refusal: string } {
  if (typeof path !== 'string' || !path.trim()) return { refusal: `Plan mode writes only in the planning folder ${PLANNING_FOLDER_LABEL}: name a path there.` }
  const outside = { refusal: `Plan mode is read-only except for the planning folder ${PLANNING_FOLDER_LABEL}: write plans, sketches and designs under ${PLANNING_FOLDER_LABEL}<slug>/.` }
  const cwd = real(context.cwd)
  const lexical = resolve(cwd, path)
  if (!strictlyInside(join(cwd, PLANNING_DIR), lexical)) return outside
  const prepared = planningFolder(context)
  if ('refusal' in prepared) return prepared
  // A symlink inside the folder that points out of it is refused, dangling or not.
  for (let link = lexical; strictlyInside(join(cwd, PLANNING_DIR), link); link = dirname(link)) {
    let isLink = false
    try { isLink = lstatSync(link).isSymbolicLink() } catch { /* missing: fine */ }
    if (!isLink) continue
    let to: string | null = null
    try { to = realpathSync(link) } catch { to = null }
    if (!to || !strictlyInside(prepared.folder, to)) return { refusal: `Plan mode writes are refused: ${relative(cwd, link)} is a symlink out of the planning folder.` }
  }
  const target = resolvedTarget(cwd, path)
  if (!strictlyInside(prepared.folder, target)) return outside
  return { target, relativePath: relative(prepared.folder, target).split(sep).join('/'), folder: prepared.folder }
}

/** The files a run has read, by real path, with the state the file had then. */
export class PlanReads {
  private readonly seen = new Map<string, { mtimeMs: number; size: number }>()
  note(path: string): void {
    try {
      const stat = statSync(path)
      this.seen.set(real(path), { mtimeMs: stat.mtimeMs, size: stat.size })
    } catch { /* missing: nothing to note */ }
  }
  fresh(path: string): boolean {
    const known = this.seen.get(real(path))
    if (!known) return false
    try {
      const stat = statSync(path)
      return stat.mtimeMs === known.mtimeMs && stat.size === known.size
    } catch { return false }
  }
}

/**
 * Why a plan-mode `write` or `edit` is refused, or null when it is admitted. A `write` that replaces an
 * existing planning file needs a read of it since it last changed.
 */
export function planWriteRefusal(context: PlanningContext, tool: string, args: unknown, reads: PlanReads): string | null {
  const input = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
  const resolved = planningTarget(context, input.path)
  if ('refusal' in resolved) return resolved.refusal
  if (tool === 'write' && existsSync(resolved.target) && !reads.fresh(resolved.target)) {
    return `${relative(real(context.cwd), resolved.target)} changed since you read it, or you have not read it in this turn. Read it again before replacing it.`
  }
  return null
}

/** The planning file a run wrote, as `planning.file.saved` reports it. */
export function planningFileOf(context: PlanningContext, path: string): PlanningFile | null {
  const resolved = planningTarget(context, path)
  if ('refusal' in resolved) return null
  return { path: relative(real(context.cwd), resolved.target).split(sep).join('/'), relativePath: resolved.relativePath, kind: planningKind(resolved.relativePath) }
}

/**
 * Keeps the planning folder out of git, locally: appends its anchored path from the repository top to
 * the common directory's `info/exclude`, once, unless git already ignores it. Never edits `.gitignore`.
 */
export async function excludePlanningFolder(cwd: string): Promise<boolean> {
  const opts = { isolated: true, allowFail: true, timeoutMs: 5_000 }
  const top = await git(cwd, ['rev-parse', '--show-toplevel'], opts).catch(() => null)
  if (!top || top.code !== 0) return false
  const repo = real(top.stdout.trim())
  const folder = join(real(cwd), PLANNING_DIR)
  const anchored = `/${relative(repo, folder).split(sep).join('/')}/`
  const ignored = await git(repo, ['check-ignore', '-q', '--', `${relative(repo, folder).split(sep).join('/')}/`], opts).catch(() => null)
  if (ignored?.code === 0) return false
  const common = await git(repo, ['rev-parse', '--git-common-dir'], opts).catch(() => null)
  if (!common || common.code !== 0) return false
  const dir = resolve(repo, common.stdout.trim())
  const exclude = join(dir, 'info', 'exclude')
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  if (text.split('\n').some(line => line.trim() === anchored)) return false
  mkdirSync(dirname(exclude), { recursive: true })
  appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}${anchored}\n`)
  return true
}
