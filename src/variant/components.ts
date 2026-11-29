// The component library: skills, rules and prompts kept as files under `<data>/registry/`, and
// any built-in ones an application ships in folders laid out the same way. Skills are also a
// plugin source (a person's own, `yours`), so they load on demand from the next reply; rules and
// prompts still reach a run only when added to a variant. The Hub installs into this library.
import { createHash } from 'node:crypto'
import { constants, closeSync, cpSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { invalid, notFound } from '../core/errors'
import * as frontmatter from '../core/frontmatter'
import { isDir, now, safeRelative } from '../core/fs'
import { compareText, lines, takeChars } from '../core/text'
import { GUARDRAILS, PI_SURFACE, type Variant } from './surface'
import { autotrigger } from './variant'

export const KINDS = ['skills', 'prompts', 'rules'] as const
export type ComponentKind = (typeof KINDS)[number]

export interface ComponentItem {
  /** `<kind>/<name>`, stable across edits. */
  id: string
  kind: string
  name: string
  description: string
  path: string
  /** Set on an item that ships with the application. */
  builtin?: true
}

export interface SkillBundleInput {
  name: string
  files: { path: string; content: string; encoding: 'utf8' | 'base64' }[]
}

const MAX_SKILL_BUNDLES = 20
const MAX_SKILL_FILES = 100
const MAX_SKILL_IMPORT_BYTES = 10 * 1024 * 1024

let builtinDirs: string[] = []

/** The folders built-in items are read from, each laid out like `registry/`. Later folders win. */
export function configureBuiltins(directories: readonly string[]): void {
  builtinDirs = [...directories]
}

function itemFrom(kind: string, stem: string, file: string): ComponentItem | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const parsed = frontmatter.parse(text)
  const name = parsed?.front.name
  const description = parsed?.front.description
  // A frontmatter block whose name or description is not text is treated as no frontmatter.
  const usable = parsed !== null && (name === undefined || name === null || typeof name === 'string') && (description === undefined || description === null || typeof description === 'string')
  const body = usable ? parsed.body : text
  return {
    id: `${kind}/${stem}`,
    kind,
    name: usable && typeof name === 'string' ? name : stem.replace(/[-_]/g, ' '),
    description: usable && typeof description === 'string' ? description : takeChars(lines(body).find((line) => line.trim() && !line.startsWith('#')) ?? '', 160),
    path: file
  }
}

const stemOf = (name: string): string => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name)

/** The name and description of a skill or prompt file anywhere on disk, read the way a registry item is. */
export function describeFile(file: string): { name: string; description: string } | null {
  const stem = basename(file) === 'SKILL.md' ? basename(dirname(file)) : stemOf(basename(file))
  const item = itemFrom('', stem, file)
  return item && { name: item.name, description: item.description }
}

function itemsIn(directory: string): ComponentItem[] {
  const items: ComponentItem[] = []
  for (const kind of KINDS) {
    let names: string[]
    try {
      names = readdirSync(join(directory, kind))
    } catch {
      continue
    }
    for (const name of names) {
      const path = join(directory, kind, name)
      const stem = stemOf(name)
      if (stem.startsWith('.')) continue
      const file = isDir(path) ? join(path, 'SKILL.md') : name.endsWith('.md') ? path : null
      const item = file && itemFrom(kind, stem, file)
      if (item) items.push(item)
    }
  }
  return items
}

export function list(root: string): ComponentItem[] {
  const items = new Map<string, ComponentItem>()
  for (const directory of builtinDirs) for (const item of itemsIn(directory)) items.set(item.id, { ...item, builtin: true })
  for (const item of itemsIn(join(root, 'registry'))) items.set(item.id, item)
  return [...items.values()].sort((left, right) => compareText(left.id, right.id))
}

/** A library document as a person edits it: the file, its hash, and the other files beside it. */
export interface ComponentDocument {
  content: string
  hash: string
  /** Files in the item's folder, relative to it; a single-file item lists just itself. */
  files: string[]
}

const MAX_COMPONENT_BYTES = 256 * 1024
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Every regular file inside a library item's folder, bounded, for the editor's read-only list. */
function itemFiles(item: ComponentItem): string[] {
  const folder = basename(item.path) === 'SKILL.md' ? dirname(item.path) : null
  if (!folder) return [basename(item.path)]
  const files: string[] = []
  const visit = (directory: string, depth: number): void => {
    if (depth > 4 || files.length >= 100) return
    let names: string[]
    try {
      names = readdirSync(directory).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.') || files.length >= 100) continue
      const path = join(directory, name)
      try {
        if (lstatSync(path).isSymbolicLink()) continue
        if (lstatSync(path).isDirectory()) visit(path, depth + 1)
        else if (lstatSync(path).isFile()) files.push(relative(folder, path))
      } catch {
        continue
      }
    }
  }
  visit(folder, 0)
  return files
}

/** Read only an enumerated library document, bounded like the terminal resource browser. */
export function read(root: string, id: string): ComponentDocument {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) throw notFound('That library item')
  const boundary = realpathSync(item.builtin ? dirname(item.path) : join(root, 'registry'))
  const resolved = realpathSync(item.path)
  const within = relative(boundary, resolved)
  if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) throw invalid('Resource is outside its owner folder.')
  const content = readSkillText(item.path)
  return { content, hash: hashOf(content), files: itemFiles(item) }
}

/** A known skill file (never a path a caller supplies directly), read with the library's bounds. */
export function readSkillText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_COMPONENT_BYTES) throw invalid('Preview requires a regular text file smaller than 256 KiB.')
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

/** The problem with a skill's text, or `null` when it can be saved. */
function skillProblem(content: string, folder: string): string | null {
  const parsed = frontmatter.parse(content)
  if (!parsed) return 'A skill needs frontmatter with its name and description.'
  const name = parsed.front.name
  const description = parsed.front.description
  if (name !== folder) return `The frontmatter name must be “${folder}”, the skill's folder.`
  if (typeof description !== 'string' || !description.trim()) return 'The skill needs a one-line description.'
  if (/[\r\n]/.test(description)) return 'The description must stay on one line.'
  if (description.length > 1024) return 'The description must be at most 1024 characters.'
  return null
}

/** The editor's checks, without writing: what is wrong with an item as it now sits on disk. */
export function validate(root: string, id: string): { ok: boolean; problem: string | null } {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) throw notFound('That library item')
  if (item.kind !== 'skills') return { ok: true, problem: null }
  let content: string
  try { content = readFileSync(item.path, 'utf8') } catch { return { ok: false, problem: 'The skill file could not be read.' } }
  const problem = skillProblem(content, basename(dirname(item.path)))
  return { ok: problem === null, problem }
}

/**
 * Saves an edited library document. The hash is the one the editor loaded, so a file changed by
 * another writer is refused rather than overwritten. A skill's frontmatter name must keep matching
 * its folder, which is what keeps its contribution id and switches stable.
 */
export function write(root: string, id: string, content: string, expectedHash: string): ComponentDocument {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) throw notFound('That library item')
  if (item.builtin) throw invalid('Built-in library items cannot be edited here.')
  if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content, 'utf8') > MAX_COMPONENT_BYTES) throw invalid('The document must be valid text under 256 KiB.')
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw invalid('Reload the document before saving.')
  const current = read(root, id)
  if (current.hash !== expectedHash) throw invalid('This file changed on disk. Reload it before saving.')
  if (item.kind === 'skills') {
    const problem = skillProblem(content, basename(dirname(item.path)))
    if (problem) throw invalid(problem)
  }
  const temporary = join(dirname(item.path), `.${basename(item.path)}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o644 })
    renameSync(temporary, item.path)
  } finally {
    rmSync(temporary, { force: true })
  }
  return read(root, id)
}

const staleSkillEdit = () => invalid('This Yours skill changed or is missing. Nothing was written; request a fresh edit proposal.')

/** A bounded snapshot includes unedited files and directory identity, so rebasing is explicit. */
export function skillEditBase(root: string, name: string): { folder: string; hash: string; files: Map<string, Buffer>; paths: Map<string, string> } {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw invalid('Invalid Yours skill name.')
  let folder = realpathSync(root)
  for (const part of ['registry', 'skills', name]) {
    if (!readdirSync(folder).includes(part)) throw staleSkillEdit()
    folder = join(folder, part)
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw staleSkillEdit()
  }
  const stat = lstatSync(folder, { bigint: true })
  const hash = createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}\n`)
  const files = new Map<string, Buffer>()
  const portablePaths = new Map<string, string>()
  let entries = 0
  let bytes = 0
  const visit = (directory: string, depth = 0): void => {
    if (depth > 16) throw invalid('Skill folder exceeds the edit depth limit.')
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry)
      const key = relative(folder, path).split(sep).join('/')
      const portable = key.normalize('NFC').toLowerCase()
      if (portablePaths.has(portable) || ++entries > 200) throw invalid('Skill folder exceeds edit limits or contains conflicting paths.')
      portablePaths.set(portable, key)
      const info = lstatSync(path)
      if (info.isDirectory()) {
        hash.update(JSON.stringify(['directory', key, info.mode]))
        visit(path, depth + 1)
        continue
      }
      if (!info.isFile()) throw invalid('Skill edits require a folder containing only regular files and directories.')
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const open = fstatSync(fd)
        if (!open.isFile() || open.size > MAX_SKILL_IMPORT_BYTES - bytes) throw invalid('Skill folder exceeds the edit size limit.')
        const content = Buffer.alloc(open.size + 1)
        const size = readSync(fd, content, 0, content.length, 0)
        if (size !== open.size) throw staleSkillEdit()
        const data = content.subarray(0, size)
        bytes += size
        files.set(key, data)
        hash.update(JSON.stringify(['file', key, open.mode, createHash('sha256').update(data).digest('hex')]))
      } finally { closeSync(fd) }
    }
  }
  visit(folder)
  if (!files.has('SKILL.md')) throw staleSkillEdit()
  return { folder, hash: hash.digest('hex'), files, paths: portablePaths }
}

export function validateSkillEditPaths(base: ReturnType<typeof skillEditBase>, changes: Record<string, string>): void {
  const paths = new Map(base.paths)
  let bytes = [...base.files.values()].reduce((total, file) => total + file.length, 0)
  for (const [path, text] of Object.entries(changes)) {
    if (safeRelative(path) !== path) throw invalid('Invalid skill edit path.')
    const parts = path.split('/')
    if (parts.length > 17) throw invalid('Skill folder exceeds the edit depth limit.')
    for (let i = 1; i <= parts.length; i++) {
      const segment = parts.slice(0, i).join('/')
      const portable = segment.normalize('NFC').toLowerCase()
      const found = paths.get(portable)
      if (found && (found !== segment || (i < parts.length && base.files.has(segment)) ||
        (i === parts.length && !base.files.has(segment)))) throw invalid('Skill edit path conflicts with an existing path.')
      paths.set(portable, segment)
    }
    bytes += Buffer.byteLength(text) - (base.files.get(path)?.length ?? 0)
  }
  if (paths.size > 200 || bytes > MAX_SKILL_IMPORT_BYTES) throw invalid('Skill folder exceeds the edit limit.')
}

/** Stage the whole result before swapping it in; restore the original if installation fails. */
export function applySkillEdit(root: string, name: string, expectedHash: string, changes: Record<string, string>, commit: () => void): void {
  const base = skillEditBase(root, name)
  if (base.hash !== expectedHash) throw staleSkillEdit()
  validateSkillEditPaths(base, changes)
  const stage = mkdtempSync(join(dirname(base.folder), '.skill-edit-'))
  const next = join(stage, 'next')
  const previous = join(stage, 'previous')
  let preserveBackup = false
  try {
    cpSync(base.folder, next, { recursive: true, errorOnExist: true, force: false })
    for (const [path, text] of Object.entries(changes)) {
      const target = join(next, path)
      mkdirSync(dirname(target), { recursive: true })
      const fd = openSync(target, base.files.has(path) ? constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW : 'wx')
      try { writeFileSync(fd, text) } finally { closeSync(fd) }
    }
    const skill = readSkillText(join(next, 'SKILL.md'))
    const problem = skillProblem(skill, name)
    if (problem) throw invalid(problem)
    if (skillEditBase(root, name).hash !== expectedHash) throw staleSkillEdit()
    renameSync(base.folder, previous)
    preserveBackup = true
    try {
      renameSync(next, base.folder)
    } catch (error) {
      renameSync(previous, base.folder)
      preserveBackup = false
      throw error
    }
    try {
      commit()
    } catch (error) {
      renameSync(base.folder, next)
      renameSync(previous, base.folder)
      preserveBackup = false
      throw error
    }
    preserveBackup = false
  } finally {
    if (!preserveBackup) {
      try { rmSync(stage, { recursive: true, force: true }) } catch { /* The hidden stage is outside the skill. */ }
    }
  }
}

/** Moves a library item to the trash. Built-in items are not a person's to remove. */
export function remove(root: string, id: string, expectedHash?: string | null): { id: string } {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) throw notFound('That library item')
  if (item.builtin) throw invalid('Built-in library items cannot be removed.')
  if (expectedHash) {
    const current = read(root, id)
    if (current.hash !== expectedHash) throw invalid('This file changed on disk. Reload it before removing it.')
  }
  const trash = join(root, 'trash', 'registry', item.kind)
  mkdirSync(trash, { recursive: true })
  const folder = basename(item.path) === 'SKILL.md' ? dirname(item.path) : item.path
  renameSync(folder, join(trash, `${basename(folder)}-${now().replace(/[:.]/g, '-')}`))
  return { id }
}

/** The folder name a library item is saved under: lowercase letters, digits and hyphens. */
export function componentSlug(name: string): string {
  return Array.from(name.trim().toLowerCase(), (character) => (/^[a-z0-9]$/.test(character) ? character : '-')).join('').split('-').filter(Boolean).join('-')
}

/** The folder and library name a skill import would use, without reading its files. */
export function skillFolderOf(input: string): { folder: string; name: string } {
  if (!isAbsolute(input)) throw invalid('Choose an absolute skill folder path.')
  const start = resolve(input)
  const folder = lstatSync(start).isDirectory() ? start : dirname(start)
  if (start !== folder && basename(start) !== 'SKILL.md') throw invalid('Choose a skill folder or its SKILL.md.')
  if (lstatSync(folder).isSymbolicLink()) throw invalid('Choose a regular skill folder.')
  const name = componentSlug(basename(folder))
  if (!name || name.length > 64) throw invalid('Use a skill name with at most 64 letters or numbers.')
  return { folder, name }
}

/** A skill folder, or a SKILL.md, copied into the library. Text only; nothing is executed. */
export function importSkillFolder(root: string, input: string): ComponentItem[] {
  const { folder, name } = skillFolderOf(input)
  const files: SkillBundleInput['files'] = []
  let bytes = 0
  let directories = 0
  const visit = (directory: string, depth = 0): void => {
    if (++directories > 100 || depth > 16) throw invalid('Skill import exceeds its directory limit.')
    for (const entry of readdirSync(directory)) {
      if (entry.startsWith('.')) continue
      const path = join(directory, entry)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) throw invalid('Skill imports cannot contain symbolic links.')
      if (stat.isDirectory()) { visit(path, depth + 1); continue }
      if (!stat.isFile() || files.length >= 100 || stat.size > 10 * 1024 * 1024) throw invalid('Skill import exceeds its file limit.')
      bytes += stat.size
      if (bytes > 10 * 1024 * 1024) throw invalid('Skill import exceeds 10 MiB.')
      files.push({ path: relative(folder, path), content: readFileSync(path).toString('base64'), encoding: 'base64' })
    }
  }
  visit(folder)
  const skillFile = files.find((file) => file.path === 'SKILL.md')
  if (!skillFile) throw invalid(`The skill “${name}” must include SKILL.md at its root.`)
  const problem = skillProblem(Buffer.from(skillFile.content, 'base64').toString('utf8'), name)
  if (problem) throw invalid(problem)
  return importItems(root, 'skills', [{ name, files }])
}

/** A variant with one library item added: a skill as `skills/<name>/` with its files, a rule as guardrail text. */
function skillName(item: ComponentItem): string {
  const slug = basename(item.path) === 'SKILL.md' ? basename(dirname(item.path)) : basename(item.path).replace(/\.md$/, '')
  return slug.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '') || 'skill'
}

/** Whether a library skill or rule already has a corresponding entry in a variant. */
export function isInVariant(root: string, variant: Variant, id: string): boolean {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) return false
  if (item.kind === 'skills') return variant['skills/' + skillName(item) + '/SKILL.md'] !== undefined
  if (item.kind === 'rules') {
    const text = readFileSync(item.path, 'utf8')
    const body = (frontmatter.parse(text)?.body ?? text).trim()
    return Boolean(body) && (variant[GUARDRAILS] ?? '').includes(body)
  }
  return false
}

export function addToVariant(root: string, variant: Variant, id: string): Variant {
  const item = list(root).find((candidate) => candidate.id === id)
  if (!item) throw notFound('That library item')
  const next: Variant = { ...variant }
  const text = readFileSync(item.path, 'utf8')
  const body = (frontmatter.parse(text)?.body ?? text).trim()
  if (item.kind === 'rules') {
    const current = (next[GUARDRAILS] ?? '').trimEnd()
    next[GUARDRAILS] = `${current ? `${current}\n\n` : ''}${body}\n`
    return next
  }
  if (item.kind !== 'skills') throw invalid('Only skills and rules can be added to a harness; prompts stay in the library.')
  const name = skillName(item)
  next[`skills/${name}/SKILL.md`] = `---\nname: ${name}\ndescription: ${(item.description || `the ${name} workflow applies`).replace(/\n/g, ' ')}\n---\n${body}\n`
  // A folder skill's helpers travel with it.
  const folder = dirname(item.path)
  if (basename(item.path) === 'SKILL.md' && isDir(join(folder, 'scripts'))) {
    for (const file of readdirSync(join(folder, 'scripts'))) next[`skills/${name}/scripts/${file}`] = readFileSync(join(folder, 'scripts', file), 'utf8')
  }
  autotrigger(PI_SURFACE, next)
  return next
}

/** Creates an inert starter item through the same bounded import path. */
export function create(root: string, kind: ComponentKind, name: string): ComponentItem[] {
  if (!(KINDS as readonly string[]).includes(kind) || typeof name !== 'string') throw invalid('Choose skills, prompts, or rules and provide a name.')
  const slug = componentSlug(name)
  if (!slug || slug.length > 64) throw invalid('Use a name with at most 64 letters or numbers.')
  const content = kind === 'skills' ? `---\nname: ${slug}\ndescription: Describe when this skill applies.\n---\n\n# ${slug}\n` : `# ${slug}\n`
  return importItems(root, kind, [{ name, files: [{ path: kind === 'skills' ? 'SKILL.md' : 'CONTENT.md', content, encoding: 'utf8' }] }])
}

/** Imports inert registry resources. Prompts and rules are single UTF-8 Markdown documents. */
export function importItems(root: string, kind: ComponentKind, bundles: SkillBundleInput[]): ComponentItem[] {
  if (!KINDS.includes(kind)) throw invalid('Unknown component kind.')
  if (!Array.isArray(bundles) || bundles.length === 0 || bundles.length > MAX_SKILL_BUNDLES) {
    throw invalid(`Import between 1 and ${MAX_SKILL_BUNDLES} skills at a time.`)
  }

  mkdirSync(root, { recursive: true })
  let directory = realpathSync(root)
  for (const segment of ['registry', kind]) {
    directory = join(directory, segment)
    try { mkdirSync(directory) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    if (!lstatSync(directory).isDirectory()) throw invalid('The registry path must contain only directories, not symbolic links.')
  }
  const existing = new Set(list(root).map((item) => item.id))
  const seen = new Set<string>()
  let totalBytes = 0
  const prepared = bundles.map((bundle) => {
    if (!bundle || typeof bundle.name !== 'string' || !Array.isArray(bundle.files) || bundle.files.length === 0 || bundle.files.length > MAX_SKILL_FILES) {
      throw invalid('Each skill needs a name and a bounded list of files.')
    }
    const name = bundle.name.trim()
    if (name.length > 64) throw invalid('Use a skill name with at most 64 letters or numbers.')
    const slug = componentSlug(name)
    if (!slug || slug.length > 64) throw invalid('Use a skill name with at most 64 letters or numbers.')
    const id = `${kind}/${slug}`
    if (existing.has(id) || seen.has(id)) throw invalid(`The skill “${name}” already exists.`)
    try {
      lstatSync(join(directory, kind === 'skills' ? slug : `${slug}.md`))
      throw invalid(`The skill “${name}” already exists.`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    seen.add(id)

    const files = new Map<string, Uint8Array>()
    for (const file of bundle.files) {
      if (!file || typeof file.path !== 'string' || file.path.length > 240 || typeof file.content !== 'string' || !['utf8', 'base64'].includes(file.encoding)) {
        throw invalid(`The skill “${name}” contains an invalid file.`)
      }
      let relative: string
      try {
        relative = safeRelative(file.path)
      } catch {
        throw invalid(`The skill “${name}” contains a path outside its folder.`)
      }
      if (relative.includes('\0') || relative.split('/').some((part) => part.startsWith('.') || part.includes(':'))) {
        throw invalid(`The skill “${name}” contains an unsupported file path.`)
      }
      const portablePath = relative.normalize('NFC').toLowerCase()
      if ([...files.keys()].some((path) => path.normalize('NFC').toLowerCase() === portablePath)) throw invalid(`The skill “${name}” contains a duplicate file path.`)
      let byteLength: number
      if (file.encoding === 'base64') {
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.content)) {
          throw invalid(`The file “${relative}” is not valid base64.`)
        }
        if (file.content.length > Math.ceil(MAX_SKILL_IMPORT_BYTES / 3) * 4) throw invalid('The skill import is larger than 10 MiB.')
        byteLength = Math.floor(file.content.length * 3 / 4) - (file.content.endsWith('==') ? 2 : file.content.endsWith('=') ? 1 : 0)
      } else {
        byteLength = Buffer.byteLength(file.content, 'utf8')
      }
      totalBytes += byteLength
      if (totalBytes > MAX_SKILL_IMPORT_BYTES) throw invalid('The skill import is larger than 10 MiB.')
      const bytes = file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : Buffer.from(file.content, 'utf8')
      if (file.encoding === 'base64' && bytes.toString('base64') !== file.content) throw invalid(`The file “${relative}” is not valid base64.`)
      files.set(relative, bytes)
    }
    if (kind === 'skills' && !files.has('SKILL.md')) throw invalid(`The skill “${name}” must include SKILL.md at its root.`)
    if (kind !== 'skills' && (bundle.files.length !== 1 || bundle.files[0].encoding !== 'utf8' || bundle.files[0].path !== 'CONTENT.md')) throw invalid('A prompt or rule must contain one UTF-8 CONTENT.md file.')
    return { name, slug, files }
  })

  const staging = mkdtempSync(join(directory, '.agent-template-import-'))
  const installed: string[] = []
  try {
    for (const bundle of prepared) {
      const target = join(staging, bundle.slug)
      for (const [relative, bytes] of bundle.files) {
        const path = join(target, ...relative.split('/'))
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, bytes, { flag: 'wx' })
      }
    }
    for (const bundle of prepared) {
      const target = join(directory, kind === 'skills' ? bundle.slug : `${bundle.slug}.md`)
      renameSync(kind === 'skills' ? join(staging, bundle.slug) : join(staging, bundle.slug, 'CONTENT.md'), target)
      installed.push(target)
    }
  } catch (error) {
    for (const target of installed) rmSync(target, { recursive: true, force: true })
    throw error
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return list(root)
}

