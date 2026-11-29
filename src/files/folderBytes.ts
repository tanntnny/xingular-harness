// Reading and replacing a binary file in a known working folder: a project, a managed worktree, or a
// conversation's own folder. Hosts use it to open a Design draft (`.fig`) and save the person's edits
// (Harness specs/planning, App planning-files). A write names the hash it replaces.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

import { invalid } from '../core/errors'
import type { Handler } from '../server/rpc'

export const MAX_FOLDER_BYTES = 32 * 1024 * 1024
const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16)

/** The file's real path, which must stay inside `cwd`, and the `cwd` must be a known folder. */
function target(cwd: string, path: string, known: (cwd: string) => Promise<boolean>): Promise<string> {
  return (async () => {
    if (typeof cwd !== 'string' || !cwd || !isAbsolute(cwd)) throw invalid('cwd is required.')
    if (typeof path !== 'string' || !path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) throw invalid('path must be inside the folder.')
    if (!(await known(cwd))) throw invalid('That folder is not a known conversation folder, project or worktree.')
    const base = realpathSync(cwd)
    const full = resolve(base, path)
    let probe = full
    while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
    const rel = relative(base, realpathSync(probe))
    if (rel.startsWith('..') || isAbsolute(rel)) throw invalid('path must be inside the folder.')
    if (existsSync(full) && lstatSync(full).isSymbolicLink()) throw invalid('That file is a symlink.')
    return full
  })()
}

export function folderBytesMethods(known: (cwd: string) => Promise<boolean>): Record<string, Handler> {
  return {
    'files.readBytes': async params => {
      const full = await target(params.cwd, params.path, known)
      if (!existsSync(full) || !statSync(full).isFile()) throw invalid('That file does not exist.')
      if (statSync(full).size > MAX_FOLDER_BYTES) throw invalid('That file is too large to open.')
      const bytes = readFileSync(full)
      return { path: params.path, data: bytes.toString('base64'), hash: hashOf(bytes), size: bytes.length }
    },
    'files.writeBytes': async params => {
      const full = await target(params.cwd, params.path, known)
      if (typeof params.data !== 'string') throw invalid('data is required, as base64.')
      const bytes = Buffer.from(params.data, 'base64')
      if (bytes.length > MAX_FOLDER_BYTES) throw invalid('That file is too large to save.')
      if (existsSync(full)) {
        const current = hashOf(readFileSync(full))
        if (params.expectedHash !== current) throw invalid('The file changed since you opened it. Open it again.')
      }
      mkdirSync(dirname(full), { recursive: true })
      const temporary = join(dirname(full), `.xagent-bytes-${randomUUID()}.tmp`)
      writeFileSync(temporary, bytes)
      renameSync(temporary, full)
      return { path: params.path, hash: hashOf(bytes), size: bytes.length }
    }
  }
}
