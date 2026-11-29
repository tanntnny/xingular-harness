// A design tool's `file` target: a `.fig` file under the working folder instead of a Design
// artifact. Each call returns the file's hash, and a later call on an existing file must pass it as
// `expected_hash`. In Plan mode the file must be inside the planning folder (specs/planning, plan-05).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'

import { forbiddenPlanningRoots, planningTarget } from '../../sessions/planningFolder'

export const DESIGN_FILE_TOOLS: readonly string[] = ['design_run', 'design_import_html', 'design_render']

export interface DesignFileContext {
  cwd: string
  planMode: boolean
  /** A design file was written: its path and whether it was new. */
  onSaved?: (path: string, created: boolean) => void | Promise<void>
}

/** A design tool call that names a `file` rather than an artifact id. */
export function designFileTarget(name: string, args: unknown): boolean {
  return DESIGN_FILE_TOOLS.includes(name) && Boolean(args && typeof args === 'object' && typeof (args as { file?: unknown }).file === 'string' && (args as { file: string }).file.trim())
}

export const designHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16)

/** The absolute path of a `.fig` target, or why it is refused. */
export function resolveDesignFile(context: DesignFileContext, file: string): string {
  const path = file.trim()
  if (!/\.fig$/i.test(path)) throw new Error('A design file must be a .fig file.')
  if (isAbsolute(path)) throw new Error('Name the design file by its path under the working folder.')
  if (context.planMode) {
    const target = planningTarget({ cwd: context.cwd, forbidden: forbiddenPlanningRoots() }, path)
    if ('refusal' in target) throw new Error(target.refusal)
    return target.target
  }
  const cwd = realpathSync(context.cwd)
  const target = resolve(cwd, path)
  let probe = target
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  const rel = relative(cwd, realpathSync(probe))
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('The design file must be under the working folder.')
  return target
}

/** The file's bytes and hash, checked against `expected_hash` when it exists. */
export function readDesignFile(path: string, expected: string): { bytes: Buffer; hash: string } | null {
  if (!existsSync(path)) return null
  const bytes = readFileSync(path)
  const hash = designHash(bytes)
  if (!expected) throw new Error(`Give expected_hash: ${basename(path)} exists, so pass the hash a design tool last returned for it.`)
  if (expected !== hash) throw new Error(`${basename(path)} changed since you read it (its hash is now ${hash}). Render it again and reapply the change.`)
  return { bytes, hash }
}

export async function writeDesignFile(context: DesignFileContext, path: string, bytes: Buffer, created: boolean): Promise<string> {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  await context.onSaved?.(path, created)
  return designHash(bytes)
}
