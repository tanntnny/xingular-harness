// A person's own file browsing inside a project folder. These are person actions, not model tools:
// no run, approval or gate applies, and a request can name only a path relative to the project root.
// Every target is checked against the canonical root, so `..` and symlinks cannot leave it.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { invalid } from '../core/errors'
import { findProject, listProjects } from '../core/projects'
import { atomicWrite } from '../core/fs'
import { isWithinWorkspace, resolveWorkspaceWritePath } from '../core/workspace'

/** Text larger than this is shown as its size only; the reader never loads it. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024
export const SEARCH_LIMIT = 200
const SEARCH_VISITS = 20_000
/** Folders a name search never enters: version control and installed dependencies. */
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules'])

export type FileEntryKind = 'file' | 'directory' | 'symlink'
export interface FileEntry {
  name: string
  /** Relative to the project root, with `/` separators. */
  path: string
  kind: FileEntryKind
  size: number
  modified: string
}
export type FileContent =
  | { kind: 'text'; path: string; text: string; size: number }
  | { kind: 'binary'; path: string; size: number }
  | { kind: 'too-large'; path: string; size: number }

/** The canonical folder of a project a person browses. The path is never taken from the client. */
export function projectFolder(dataRoot: string, projectId: string): string {
  const project = findProject(dataRoot, projectId)
  if (!existsSync(project.rootPath)) throw invalid(`The folder for ${project.name} is unavailable.`)
  const canonical = realpathSync(project.rootPath)
  if (!statSync(canonical).isDirectory()) throw invalid(`The folder for ${project.name} is not a folder.`)
  if (dirname(canonical) === canonical) throw invalid('The filesystem root cannot be browsed as a project.')
  return canonical
}

export function projectSummaries(dataRoot: string): Array<{ id: string; name: string; rootPath: string }> {
  return listProjects(dataRoot).map(project => ({ id: project.id, name: project.name, rootPath: project.rootPath }))
}

const toPath = (root: string, absolute: string): string => relative(root, absolute).split(sep).join('/')

/** A relative path that stays lexically inside the root. It may name nothing yet. */
function lexicalTarget(root: string, path: string): string {
  if (isAbsolute(path)) throw invalid('Use a path inside the project.')
  const target = resolve(root, path)
  if (!isWithinWorkspace(root, target)) throw invalid('That path is outside the project.')
  return target
}

/** The canonical folder that holds `path`, which must itself stay inside the root. */
function canonicalParent(root: string, path: string): string {
  lexicalTarget(root, path)
  return resolveWorkspaceWritePath(root, dirname(path))
}

/** An existing path with every symlink followed; the result must still be inside the root. */
function existingTarget(root: string, path: string): string {
  const target = lexicalTarget(root, path)
  let real: string
  try {
    real = realpathSync(target)
  } catch {
    throw invalid('That file or folder does not exist.')
  }
  if (!isWithinWorkspace(root, real)) throw invalid('That path leads outside the project.')
  return real
}

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function entryFor(root: string, absolute: string): FileEntry {
  const stat = lstatSync(absolute)
  const kind: FileEntryKind = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'file'
  return { name: basename(absolute), path: toPath(root, absolute), kind, size: stat.size, modified: stat.mtime.toISOString() }
}

/** The entries of a folder: folders first, then by name. `.git` is not listed. Symlinks are listed, never followed. */
export function listDirectory(root: string, path = ''): FileEntry[] {
  const folder = path ? existingTarget(root, path) : root
  if (!statSync(folder).isDirectory()) throw invalid('That path is not a folder.')
  return readdirSync(folder)
    .filter(name => name !== '.git')
    .map(name => entryFor(root, join(folder, name)))
    .sort((left, right) => {
      if ((left.kind === 'directory') !== (right.kind === 'directory')) return left.kind === 'directory' ? -1 : 1
      return left.name.localeCompare(right.name)
    })
}

/** A file's text, or only its size when it is binary or larger than the text limit. */
export function readFile(root: string, path: string): FileContent {
  const target = existingTarget(root, path)
  const stat = statSync(target)
  if (!stat.isFile()) throw invalid('That path is not a file.')
  const shown = toPath(root, lexicalTarget(root, path))
  if (stat.size > MAX_TEXT_BYTES) return { kind: 'too-large', path: shown, size: stat.size }
  const bytes = readFileSync(target)
  if (bytes.subarray(0, 8192).includes(0)) return { kind: 'binary', path: shown, size: stat.size }
  return { kind: 'text', path: shown, text: bytes.toString('utf8'), size: stat.size }
}

/** Creates or replaces a text file. Its folder must already exist. */
export function writeFile(root: string, path: string, text: string): FileEntry {
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw invalid('The file is larger than the 2 MiB text limit.')
  lexicalTarget(root, path)
  const target = resolveWorkspaceWritePath(root, path)
  if (exists(target) && statSync(target).isDirectory()) throw invalid('That path is a folder.')
  const parent = dirname(target)
  if (!existsSync(parent) || !statSync(parent).isDirectory()) throw invalid('The folder for that file does not exist.')
  atomicWrite(target, text)
  return entryFor(root, target)
}

/** Creates an empty file or a folder. An existing name is never replaced. */
export function createEntry(root: string, path: string, kind: 'file' | 'directory'): FileEntry {
  const target = join(canonicalParent(root, path), basename(path))
  if (!isWithinWorkspace(root, target) || target === root) throw invalid('Choose a name inside the project.')
  if (exists(target)) throw invalid('A file or folder with that name already exists.')
  if (kind === 'directory') mkdirSync(target)
  else writeFileSync(target, '', { flag: 'wx' })
  return entryFor(root, target)
}

/** Renames or moves an item inside the project. Neither end may leave the root. */
export function renameEntry(root: string, from: string, to: string): FileEntry {
  const source = join(canonicalParent(root, from), basename(from))
  if (!isWithinWorkspace(root, source) || source === root) throw invalid('That item cannot be renamed.')
  if (!exists(source)) throw invalid('That file or folder does not exist.')
  const destination = join(canonicalParent(root, to), basename(to))
  if (!isWithinWorkspace(root, destination) || destination === root) throw invalid('Choose a name inside the project.')
  if (exists(destination)) throw invalid('A file or folder with that name already exists.')
  renameSync(source, destination)
  return entryFor(root, destination)
}

/** Deletes a file, a symlink (the link, never its target), or a folder with its contents. */
export function deleteEntry(root: string, path: string): void {
  const target = join(canonicalParent(root, path), basename(path))
  if (!isWithinWorkspace(root, target) || target === root) throw invalid('That item cannot be deleted.')
  if (!exists(target)) throw invalid('That file or folder does not exist.')
  const stat = lstatSync(target)
  if (stat.isDirectory() && !stat.isSymbolicLink()) rmSync(target, { recursive: true })
  else unlinkSync(target)
}

export interface SearchResult { results: FileEntry[]; truncated: boolean }

/** Names (not contents) that contain the query, breadth first. Symlinks and `.git` / `node_modules` are not entered. */
export function searchNames(root: string, query: string): SearchResult {
  const needle = query.trim().toLowerCase()
  if (!needle) throw invalid('A search needs some text.')
  const results: FileEntry[] = []
  const queue = [root]
  let visits = 0
  let truncated = false
  for (let index = 0; index < queue.length && !truncated; index++) {
    let names: string[]
    try {
      names = readdirSync(queue[index]!)
    } catch {
      continue
    }
    for (const name of names) {
      if (++visits > SEARCH_VISITS) { truncated = true; break }
      const absolute = join(queue[index]!, name)
      const stat = lstatSync(absolute)
      if (name !== '.git' && name.toLowerCase().includes(needle)) {
        if (results.length >= SEARCH_LIMIT) { truncated = true; break }
        results.push(entryFor(root, absolute))
      }
      if (stat.isDirectory() && !stat.isSymbolicLink() && !SKIPPED_DIRECTORIES.has(name)) queue.push(absolute)
    }
  }
  return { results, truncated }
}
