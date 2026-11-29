import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { invalid, notFound } from '../core/errors'
import * as frontmatter from '../core/frontmatter'
import { now, readJson, safeId, safeRelative, writeJson } from '../core/fs'
import type { Harness } from '../harness'
import { ensureAdopted, list as listPlugins } from './api'
import * as attachments from './attachments'
import { packageCode } from './trust'
import type { Found } from './discover'
import * as components from '../variant/components'

const MAX_FILES = 100
const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 1024 * 1024
const dir = (root: string) => join(root, 'plugin-proposals')
const pathOf = (root: string, id: string) => join(dir(root), `${safeId(id)}.json`)

export type ProposalTarget = 'plugin' | 'skill'

/** The conversation and run whose agent asked for the proposal; both are absent for older records. */
export interface ProposalOrigin {
  sessionId: string | null
  runId: string | null
}

export interface Proposal {
  id: string
  /** What an accepted proposal becomes: a package under `plugins/`, or a skill in the person's library. */
  target: ProposalTarget
  /** Where it was asked for, so a conversation can show the request beside the run. */
  origin?: ProposalOrigin
  name: string
  description: string
  files: Record<string, string>
  manifest: string
  edit?: { baseHash: string; before: Record<string, string | null> }
  hash: string
  createdAt: string
  status: 'pending' | 'accepted' | 'rejected'
  decidedAt?: string
}

function validate(name: unknown, description: unknown, input: unknown, target: ProposalTarget = 'plugin', editing = false): Pick<Proposal, 'name' | 'description' | 'files' | 'manifest' | 'hash'> {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw invalid('Plugin name must be lowercase letters, digits, underscores or hyphens.')
  if (typeof description !== 'string' || !description.trim() || Buffer.byteLength(description, 'utf8') > 4096 || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(description)) throw invalid('Description must be non-empty valid text of at most 4096 bytes.')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Files must be a path to text object.')
  const entries = Object.entries(input)
  if (!entries.length || entries.length > MAX_FILES) throw invalid('A proposal must contain between 1 and 100 files.')
  const files: Record<string, string> = Object.create(null)
  let total = 0
  for (const [path, content] of entries) {
    if (typeof content !== 'string' || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(content)) throw invalid('Each file must be valid UTF-8 text.')
    if (path.includes('\\') || path.length > 240 || /[\x00-\x1f\x7f]/.test(path) || safeRelative(path) !== path || path.split('/').some((part) => part === 'node_modules' || part === '.git')) throw invalid('Invalid proposal file path.')
    if (target === 'skill') {
      if (path !== `skills/${name}/SKILL.md` && !skillSupportPath(name as string, path)) throw invalid(`Skill files must be SKILL.md or under ${SKILL_FOLDERS.join('/, ')}/ in skills/${name}/.`)
    } else if (!/^(?:README\.md|extensions\/[A-Za-z0-9_./-]+\.(?:ts|js|mjs)|skills\/[A-Za-z0-9_./-]+\.md|prompts\/[A-Za-z0-9_./-]+\.md|agents\/[A-Za-z0-9_./-]+\.md|themes\/[A-Za-z0-9_./-]+\.json)$/.test(path)) throw invalid('Unsupported proposal file type or location.')
    if (path.startsWith('skills/') && path.endsWith('/SKILL.md')) {
      if (!/^skills\/[A-Za-z0-9_-]+\/SKILL\.md$/.test(path)) throw invalid('Skill files must be in skills/<name>/SKILL.md.')
      const front = frontmatter.parse(content)?.front
      if (front?.name !== path.split('/')[1] || typeof front.description !== 'string' || !front.description.trim()) throw invalid('Skill frontmatter needs a matching name and a non-empty description.')
    }
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_FILE_BYTES || (total += bytes) > MAX_TOTAL_BYTES) throw invalid('Proposal files exceed the size limit.')
    files[path] = content
  }
  for (const path of Object.keys(files)) if (Object.keys(files).some((other) => other.startsWith(`${path}/`))) throw invalid('A file cannot also be a directory.')
  if (target === 'skill') {
    if (!editing && typeof files[`skills/${name}/SKILL.md`] !== 'string') throw invalid('A skill proposal needs skills/<name>/SKILL.md.')
    const seen = new Set<string>()
    for (const path of Object.keys(files)) {
      const portable = path.normalize('NFC').toLowerCase()
      if (seen.has(portable)) throw invalid('A skill proposal has two files whose paths differ only in case.')
      seen.add(portable)
    }
  }
  const manifest = `${JSON.stringify({ name, version: '1.0.0', description }, null, 2)}\n`
  const hash = createHash('sha256').update(JSON.stringify([target, name, description, manifest, Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])).digest('hex')
  return { name, description, files, manifest, hash }
}

export function create(root: string, name: unknown, description: unknown, files: unknown, origin?: ProposalOrigin | null): Proposal {
  const valid = validate(name, description, files, 'plugin')
  const clean = origin ? proposalOrigin(origin) : null
  const proposal: Proposal = { id: randomUUID(), target: 'plugin', ...(clean ? { origin: clean } : {}), ...valid, createdAt: now(), status: 'pending' }
  writeJson(pathOf(root, proposal.id), proposal)
  return proposal
}

/** A stored origin, normalized: only non-empty ids are kept, and an empty one is no origin. */
export function proposalOrigin(value: unknown): ProposalOrigin | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const sessionId = typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : null
  const runId = typeof record.runId === 'string' && record.runId ? record.runId : null
  return sessionId || runId ? { sessionId, runId } : null
}

const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** The folders a requested skill may carry beside its SKILL.md. */
export const SKILL_FOLDERS = ['references', 'scripts', 'assets'] as const

/** A supporting file inside `skills/<name>/`: one of the skill folders, no hidden or empty segments. */
function skillSupportPath(name: string, path: string): boolean {
  const prefix = `skills/${name}/`
  if (!path.startsWith(prefix)) return false
  const rest = path.slice(prefix.length)
  if (!/^[A-Za-z0-9_./-]+$/.test(rest)) return false
  const parts = rest.split('/')
  return parts.length >= 2 && (SKILL_FOLDERS as readonly string[]).includes(parts[0]) && parts.every((part) => part !== '' && !part.startsWith('.'))
}

/**
 * The supporting files of a skill request, keyed by their path inside the skill folder
 * (`references/api.md`), moved under `skills/<name>/`. SKILL.md is written by the harness, so it is refused here.
 */
function skillSupportFiles(slug: string, input: unknown): Record<string, string> {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw invalid('Skill files must be an object of path to text.')
  const files: Record<string, string> = {}
  for (const [raw, content] of Object.entries(input)) {
    const path = raw.trim().replace(/^\.\//, '')
    if (path.replace(/^skills\/[^/]+\//, '').toLowerCase() === 'skill.md') throw invalid('Do not include SKILL.md in files; give it as instructions.')
    if (!SKILL_FOLDERS.some((folder) => path.startsWith(`${folder}/`))) throw invalid(`Skill file ${JSON.stringify(raw)} must be under ${SKILL_FOLDERS.map((folder) => `${folder}/`).join(', ')}.`)
    files[`skills/${slug}/${path}`] = content as string
  }
  return files
}
const MAX_SKILL_INSTRUCTIONS = 64 * 1024

/**
 * A skill an agent asked for. It becomes a skill in the person's library only when they accept it;
 * the harness writes the frontmatter, so the reviewed file is exactly the one that is saved.
 */
export function createSkill(root: string, name: unknown, description: unknown, instructions: unknown, origin?: ProposalOrigin | null, files?: unknown): Proposal {
  const slug = typeof name === 'string' ? name.trim() : ''
  if (!SKILL_NAME.test(slug)) throw invalid('A skill name is lowercase letters, digits, _ or -, starting with a letter or digit.')
  if (typeof description !== 'string' || !description.trim() || /[\r\n]/.test(description)) throw invalid('Give the skill one line of description.')
  if (description.trim().length > 1024) throw invalid('The description must be at most 1024 characters.')
  if (typeof instructions !== 'string' || !instructions.trim()) throw invalid('The skill needs instructions.')
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(instructions)) throw invalid('The instructions must be valid UTF-8 text.')
  if (Buffer.byteLength(instructions, 'utf8') > MAX_SKILL_INSTRUCTIONS) throw invalid('The instructions must be at most 64 KiB.')
  const text = `---\nname: ${slug}\ndescription: ${description.trim().replace(/\s+/g, ' ')}\n---\n\n${instructions.trim()}\n`
  const valid = validate(slug, description.trim(), { [`skills/${slug}/SKILL.md`]: text, ...skillSupportFiles(slug, files) }, 'skill')
  const clean = origin ? proposalOrigin(origin) : null
  const proposal: Proposal = { id: randomUUID(), target: 'skill', ...(clean ? { origin: clean } : {}), ...valid, createdAt: now(), status: 'pending' }
  writeJson(pathOf(root, proposal.id), proposal)
  return proposal
}

function boundEditHash(hash: string, edit: NonNullable<Proposal['edit']>): string {
  const before = Object.keys(edit.before).sort().map((path) => [path, edit.before[path]])
  return createHash('sha256').update(JSON.stringify(['skill-edit', hash, edit.baseHash, before])).digest('hex')
}

export function editSkill(root: string, name: unknown, description: unknown, instructions: unknown, origin?: ProposalOrigin | null, files?: unknown): Proposal {
  if (typeof name !== 'string' || !SKILL_NAME.test(name)) throw invalid('Give the exact Yours skill name, without the $ prefix.')
  const base = components.skillEditBase(root, name)
  const prefix = `skills/${name}/`
  const primary = `${prefix}SKILL.md`
  const textOf = (data: Buffer): string => {
    const text = data.toString('utf8')
    if (text.includes('\0') || !Buffer.from(text).equals(data) || data.length > MAX_FILE_BYTES) throw invalid('Edited files must be bounded UTF-8 text.')
    return text
  }
  const previous = textOf(base.files.get('SKILL.md')!)
  const parsed = frontmatter.parse(previous)
  if (!parsed || parsed.front.name !== name || typeof parsed.front.description !== 'string') throw invalid('The existing skill needs matching name and description frontmatter.')
  const nextDescription = description === undefined ? parsed.front.description : description
  if (typeof nextDescription !== 'string' || !nextDescription.trim() || /[\r\n]/.test(nextDescription) || nextDescription.length > 1024) throw invalid('Give the skill one line of description of at most 1024 characters.')
  if (instructions !== undefined && (typeof instructions !== 'string' || !instructions.trim() || Buffer.byteLength(instructions, 'utf8') > MAX_SKILL_INSTRUCTIONS)) throw invalid('Skill instructions must be non-empty text of at most 64 KiB.')
  const changes = skillSupportFiles(name, files)
  if (nextDescription !== parsed.front.description || (typeof instructions === 'string' && instructions.trim() !== parsed.body.trim())) {
    changes[primary] = frontmatter.serialize({ ...parsed.front, description: nextDescription }, typeof instructions === 'string' ? instructions : parsed.body)
  }
  const before: Record<string, string | null> = Object.create(null)
  for (const [path, next] of Object.entries(changes)) {
    if (typeof next !== 'string' || next.includes('\0')) throw invalid('Skill edits can only add or replace text files.')
    const file = base.files.get(path.slice(prefix.length))
    const prior = file === undefined ? null : textOf(file)
    if (next === prior) delete changes[path]
    else before[path] = prior
  }
  if (!Object.keys(changes).length) throw invalid('The edit does not change the skill.')
  const valid = validate(name, nextDescription, changes, 'skill', true)
  components.validateSkillEditPaths(base, Object.fromEntries(Object.entries(valid.files).map(([path, text]) => [path.slice(prefix.length), text])))
  const edit = { baseHash: base.hash, before }
  const clean = origin ? proposalOrigin(origin) : null
  const proposal: Proposal = { id: randomUUID(), target: 'skill', ...(clean ? { origin: clean } : {}), ...valid, edit, hash: boundEditHash(valid.hash, edit), createdAt: now(), status: 'pending' }
  writeJson(pathOf(root, proposal.id), proposal)
  return proposal
}

export function preview(root: string, id: string): Proposal {
  const proposal = readJson<Proposal>(pathOf(root, id))
  if (!proposal) throw notFound('Proposal')
  const target: ProposalTarget = proposal.target === 'skill' ? 'skill' : 'plugin'
  const edit = proposal.edit
  const valid = validate(proposal.name, proposal.description, proposal.files, target, edit !== undefined)
  if (edit !== undefined) {
    const paths = Object.keys(valid.files)
    if (target !== 'skill' || !edit || !/^[a-f0-9]{64}$/.test(edit.baseHash) || !edit.before || Array.isArray(edit.before) ||
      Object.keys(edit.before).length !== paths.length || paths.some((path) => !Object.hasOwn(edit.before, path) ||
        (edit.before[path] !== null && typeof edit.before[path] !== 'string'))) throw invalid('Invalid stored skill edit.')
    valid.hash = boundEditHash(valid.hash, edit)
  }
  if (proposal.id !== id || !['pending', 'accepted', 'rejected'].includes(proposal.status)) throw invalid('Invalid stored proposal.')
  const origin = proposalOrigin(proposal.origin)
  return { ...proposal, target, ...(origin ? { origin } : {}), ...valid }
}

export function list(root: string): Proposal[] {
  let names: string[]
  try { names = readdirSync(dir(root)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names.filter((name) => /^[a-f0-9-]+\.json$/.test(name)).sort().map((name) => preview(root, name.slice(0, -5)))
}

function reviewed(proposal: Proposal, hash: string): void {
  if (proposal.status !== 'pending') throw invalid('Proposal is no longer pending.')
  if (!/^[a-f0-9]{64}$/.test(hash) || proposal.hash !== hash) throw invalid('Stale proposal review; preview it again.')
}

export function reject(root: string, id: string, hash: string): Proposal {
  const proposal = preview(root, id)
  reviewed(proposal, hash)
  const rejected: Proposal = { ...proposal, status: 'rejected', decidedAt: now() }
  writeJson(pathOf(root, id), rejected)
  return rejected
}

async function acceptSkill(harness: Harness, id: string, hash: string): Promise<Proposal> {
  const root = harness.env.root
  const initial = preview(root, id)
  reviewed(initial, hash)
  const proposal = preview(root, id)
  reviewed(proposal, hash)
  const listed = await listPlugins(harness, {})
  const owner = listed.find((plugin) => plugin.contributions.some((entry) => entry.kind === 'skill' && entry.name === proposal.name))
  if (owner) throw invalid(`A skill named “${proposal.name}” already comes from ${owner.title}.`)
  if (components.list(root).some((item) => item.id === `skills/${proposal.name}`)) throw invalid('A skill with this name already exists in your library.')
  const prefix = `skills/${proposal.name}/`
  if (typeof proposal.files[`${prefix}SKILL.md`] !== 'string') throw invalid('Invalid stored skill proposal.')
  const files = Object.entries(proposal.files).map(([path, content]) => ({ path: path.slice(prefix.length), content, encoding: 'utf8' as const }))
  components.importItems(root, 'skills', [{ name: proposal.name, files }])
  const accepted: Proposal = { ...proposal, status: 'accepted', decidedAt: now() }
  writeJson(pathOf(root, id), accepted)
  harness.bus.emit({ type: 'plugins.changed' })
  return accepted
}

export async function accept(harness: Harness, id: string, hash: string): Promise<Proposal> {
  const root = harness.env.root
  const initial = preview(root, id)
  reviewed(initial, hash)
  if (initial.target === 'skill' && initial.edit) {
    const prefix = `skills/${initial.name}/`
    const changes = Object.fromEntries(Object.entries(initial.files).map(([path, text]) => [path.slice(prefix.length), text]))
    const accepted: Proposal = { ...initial, status: 'accepted', decidedAt: now() }
    components.applySkillEdit(root, initial.name, initial.edit.baseHash, changes, () => writeJson(pathOf(root, id), accepted))
    harness.bus.emit({ type: 'plugins.changed' })
    return accepted
  }
  if (initial.target === 'skill') return acceptSkill(harness, id, hash)
  await ensureAdopted(harness)
  const existing = await listPlugins(harness, {})
  const proposal = preview(root, id)
  reviewed(proposal, hash)
  const pluginId = `package:${proposal.name}`
  if (existing.some((plugin) => plugin.id === pluginId)) throw invalid('A plugin with this name already exists.')
  const parent = join(root, 'plugins')
  const destination = join(parent, proposal.name)
  mkdirSync(parent, { recursive: true })
  const stage = join(parent, `.proposal-${randomUUID()}`)
  mkdirSync(stage)
  let reserved = false
  try {
    for (const [path, content] of Object.entries(proposal.files)) {
      const target = join(stage, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, { flag: 'wx' })
    }
    writeFileSync(join(stage, 'package.json'), proposal.manifest, { flag: 'wx' })
    const found: Found = { kind: 'extension', path: stage, origin: 'package', project: false, packageRoot: stage, source: stage, enabled: true }
    const code = packageCode([found]).get(stage)!
    if (harness.plugins.trust.has(code.hash)) throw invalid('Identical package code is already trusted; change it before accepting.')
    // Reserve the destination exclusively. Renaming over our empty directory publishes the whole package.
    mkdirSync(destination)
    reserved = true
    const choices = attachments.load(root)
    for (const scope of [choices.global, ...Object.values(choices.agents), ...Object.values(choices.projects)]) {
      scope.on = scope.on.filter((entry) => entry !== pluginId && !entry.startsWith(`${pluginId}/`))
      scope.off = scope.off.filter((entry) => entry !== pluginId && !entry.startsWith(`${pluginId}/`))
    }
    attachments.set(choices, [pluginId], {}, false, true)
    attachments.save(root, choices)
    renameSync(stage, destination)
    reserved = false
    const accepted: Proposal = { ...proposal, status: 'accepted', decidedAt: now() }
    writeJson(pathOf(root, id), accepted)
    harness.bus.emit({ type: 'plugins.changed' })
    return accepted
  } finally {
    rmSync(stage, { recursive: true, force: true })
    if (reserved) { try { rmdirSync(destination) } catch { /* Do not remove another writer's files. */ } }
  }
}
