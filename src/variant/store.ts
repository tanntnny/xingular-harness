// Versioned variants. Each scope (an opaque id the application chooses, such as one per
// agent) has content-addressed versions, a head, and a lineage that says where each version came
// from. A run uses the head it started with; a change makes a new version and never edits one.
//
//   <data>/variants/<scope>/versions/<fingerprint>/variant/<rel>
//   <data>/variants/<scope>/versions/<fingerprint>/version.json
//   <data>/variants/<scope>/head.json
//   <data>/variants/<scope>/lineage.jsonl
//   <data>/variants/<scope>/tags.json        name → fingerprint; labels, never versions
//   <data>/variants/<scope>/scope.json       a fork's space and source (a space's own scope has none)
//   <data>/variants/<scope>/drafts.json      fingerprint → draft state (open, adopted, rejected)
//
// A space's scope stores each version as an overlay over the space's Foundation (`format: 2`):
//
//   versions/<fp>/overlay/<rel>      the pinned and injected files only
//   versions/<fp>/bases/<rel>        the Foundation default each pinned file was edited from
//   builds/<defaults>-<fp>/variant/  the resolved tree for one Foundation, written once and read by runs
//
// Every other scope stores a full copy in versions/<fp>/variant/ (format 1), read exactly as before.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { HarnessError, invalid, notFound } from '../core/errors'
import { appendLine, now, readJson, readText, safeId, writeJson } from '../core/fs'
import { foundationDefaults, foundationId, foundationRelease, foundationVariant, isSpaceId, textHash, type SpaceId } from '../spaces/foundation'
import { GUARDRAILS, PI_SURFACE, componentOf, type ComponentId, type SurfaceSpec, type Variant } from './surface'
import { autotrigger, diffSummary, normalizeRel, readVariant, validate, VariantError, writeVariant, type VariantCensus, type VariantDiff, type ValidateOptions } from './variant'

/** A stable digest of a variant: the same files with the same text give the same value. */
export function fingerprint(variant: Variant): string {
  const hash = createHash('sha1')
  for (const rel of Object.keys(variant).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(variant[rel]!)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 16)
}

export type VersionSource =
  | { kind: 'seed'; note?: string }
  | { kind: 'edit'; note?: string; components?: string[] }
  | { kind: 'refinement'; refineId: string; label: string; note?: string }
  | { kind: 'import'; note?: string }
  | { kind: 'restore'; from: string; note?: string }
  /** A full-copy version of a space's scope turned into an overlay, once. */
  | { kind: 'migrate'; from: string; note?: string }
  /** A change an agent proposed; it is saved as a draft and adopted only by a person. */
  | { kind: 'proposal'; runId?: string | null; note?: string; components?: string[]; evidence?: string[] }

export interface VersionRecord {
  fingerprint: string
  parent: string | null
  source: VersionSource
  createdAt: string
  census: VariantCensus
  /** The model the executions ran on when a refinement produced this version. */
  tunedFor?: { model: string } | null
  /** 2 when the version is an overlay over its space's Foundation; absent for a full copy. */
  format?: 2
  space?: SpaceId
  /** Foundation files the overlay removes. */
  removed?: string[]
  /** Each pinned Foundation file → a hash of the default it was edited from. */
  bases?: Record<string, string>
}

/** A version as lineage reports it: its record and the tags that name it now. */
export type LineageEntry = VersionRecord & { tags: string[] }

export interface Head {
  fingerprint: string
  updatedAt: string
}

export function variantsDir(root: string): string {
  return join(root, 'variants')
}

function scopeDir(root: string, scope: string): string {
  return join(variantsDir(root), safeId(scope))
}

function versionDir(root: string, scope: string, fp: string): string {
  if (!/^[0-9a-f]{16}$/.test(fp)) throw invalid('Invalid harness version.')
  return join(scopeDir(root, scope), 'versions', fp)
}

export function scopes(root: string): string[] {
  try {
    return readdirSync(variantsDir(root), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  } catch {
    return []
  }
}

export function head(root: string, scope: string): Head | null {
  return readJson<Head>(join(scopeDir(root, scope), 'head.json'))
}

export function exists(root: string, scope: string, fp: string): boolean {
  return existsSync(join(versionDir(root, scope, fp), 'version.json'))
}

/** A version's files as a run gets them: an overlay resolved over its space's Foundation, or the stored copy. */
export function readVersion(root: string, scope: string, fp: string, surface: SurfaceSpec = PI_SURFACE): Variant {
  const record = versionRecord(root, scope, fp)
  if (record?.format === 2 && record.space) {
    const { files } = readOverlay(root, scope, fp)
    return resolveOverlay(record.space, files, record.removed ?? [])
  }
  const dir = join(versionDir(root, scope, fp), 'variant')
  if (!existsSync(dir)) throw notFound('That harness version')
  return readVariant(surface, dir)
}

export function versionRecord(root: string, scope: string, fp: string): VersionRecord | null {
  return readJson<VersionRecord>(join(versionDir(root, scope, fp), 'version.json'))
}

/**
 * Where a version's files are on disk, for a run that loads them. An overlay version is resolved
 * into a build folder for the current Foundation (or the one `defaults` names, when it was built
 * before), written once. A resolved build that does not validate throws `variant_needs_rebase`.
 */
export function versionPath(root: string, scope: string, fp: string, defaults?: string | null): string {
  const record = versionRecord(root, scope, fp)
  if (record?.format === 2 && record.space) return buildPath(root, scope, record, defaults)
  return join(versionDir(root, scope, fp), 'variant')
}

/** The head variant, or null when the scope has none yet. */
export function headVariant(root: string, scope: string, surface: SurfaceSpec = PI_SURFACE): { fingerprint: string; variant: Variant } | null {
  const current = head(root, scope)
  return current ? { fingerprint: current.fingerprint, variant: readVersion(root, scope, current.fingerprint, surface) } : null
}

/** Every version recorded for a scope, newest first. */
export function lineage(root: string, scope: string): LineageEntry[] {
  const text = readText(join(scopeDir(root, scope), 'lineage.jsonl')) ?? ''
  const named = tagsByVersion(root, scope)
  const out: LineageEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const record = JSON.parse(line) as VersionRecord
      out.push({ ...record, tags: named.get(record.fingerprint) ?? [] })
    } catch {
      // A torn final line is skipped; the version files are the record.
    }
  }
  return out.reverse()
}

export interface CommitOptions {
  /** Move the head to the new version (the default). */
  moveHead?: boolean
  /** Pinned files whose base becomes today's Foundation default ("keep mine" after a base change). */
  rebase?: string[]
  /** Pinned file → the base text it was edited from, when the caller knows better (migration). */
  bases?: Record<string, string>
  surface?: SurfaceSpec
  validate?: ValidateOptions
  /** Recorded on a new version only; an existing version is never edited. */
  tunedFor?: { model: string } | null
}

/**
 * Saves `variant` as a version of `scope`. An invalid variant is refused with every problem listed.
 * Saving a variant that already exists records nothing new but can still move the head.
 */
export function commit(root: string, scope: string, variant: Variant, source: VersionSource, options: CommitOptions = {}): VersionRecord {
  const surface = options.surface ?? PI_SURFACE
  const space = surface === PI_SURFACE ? spaceOf(root, scope) : null
  if (space) return commitOverlay(root, scope, space, variant, source, options)
  let census: VariantCensus
  try {
    census = validate(surface, variant, options.validate)
  } catch (error) {
    throw new HarnessError('variant_invalid', error instanceof Error ? error.message : String(error), 'Fix the listed problems and save again.')
  }
  const fp = fingerprint(variant)
  const parent = head(root, scope)?.fingerprint ?? null
  let record = versionRecord(root, scope, fp)
  if (!record) {
    writeVariant(surface, variant, join(versionDir(root, scope, fp), 'variant'), { stubs: false })
    record = { fingerprint: fp, parent, source, createdAt: now(), census, ...(options.tunedFor?.model ? { tunedFor: { model: options.tunedFor.model } } : {}) }
    writeJson(join(versionDir(root, scope, fp), 'version.json'), record)
    appendLine(join(scopeDir(root, scope), 'lineage.jsonl'), JSON.stringify(record))
  }
  if (options.moveHead !== false) writeJson(join(scopeDir(root, scope), 'head.json'), { fingerprint: fp, updatedAt: now() } satisfies Head)
  return record
}

// ---- Overlays over a space's Foundation (specs/foundation-variation) -----------------------

const ALWAYS_ON: ReadonlySet<string> = new Set(PI_SURFACE.alwaysOn)

/** The scope's own record: set for a fork; a space's own scope has none. */
export interface ScopeInfo {
  space: SpaceId
  /** What a fork was made from. */
  basedOn?: { scope: string; version: string } | null
  name?: string | null
  createdAt?: string
}

export function scopeInfo(root: string, scope: string): ScopeInfo | null {
  const info = readJson<ScopeInfo>(join(scopeDir(root, scope), 'scope.json'))
  return info && isSpaceId(info.space) ? info : null
}

export function writeScopeInfo(root: string, scope: string, info: ScopeInfo): void {
  writeJson(join(scopeDir(root, scope), 'scope.json'), { ...info, createdAt: info.createdAt ?? now() })
}

/** The space a scope belongs to: a space's own scope, or a fork's recorded space. Others have none. */
export function spaceOf(root: string, scope: string | null | undefined): SpaceId | null {
  if (!scope) return null
  return scopeInfo(root, scope)?.space ?? (isSpaceId(scope) ? scope : null)
}

/** A tree as its space's agent gets it: the Foundation's defaults with the overlay applied. */
export function resolveOverlay(space: SpaceId, overlay: Variant, removed: readonly string[]): Variant {
  const out = foundationVariant(space)
  for (const rel of removed) {
    if (ALWAYS_ON.has(rel)) out[rel] = ''
    else delete out[rel]
  }
  Object.assign(out, overlay)
  // An inherited c2 still names every skill the Variation adds, so a release never strands one.
  if (!(GUARDRAILS in overlay) && !removed.includes(GUARDRAILS)) autotrigger(PI_SURFACE, out)
  return out
}

/** The overlay that resolves to `tree`: what differs from the Foundation, and what it removes. */
export function toOverlay(space: SpaceId, tree: Variant): { overlay: Variant; removed: string[] } {
  const defaults = foundationVariant(space)
  const overlay: Variant = {}
  const removed: string[] = []
  for (const [rel, body] of Object.entries(tree)) {
    const fallback = defaults[rel]
    if (fallback === undefined) {
      if (!(ALWAYS_ON.has(rel) && !body.trim())) overlay[rel] = body
      continue
    }
    if (body === fallback) continue
    if (ALWAYS_ON.has(rel) && !body.trim() && fallback.trim()) removed.push(rel)
    else overlay[rel] = body
  }
  for (const [rel, fallback] of Object.entries(defaults)) if (!(rel in tree) && fallback.trim()) removed.push(rel)
  if (GUARDRAILS in overlay) {
    const without = { ...overlay }
    delete without[GUARDRAILS]
    if (resolveOverlay(space, without, removed)[GUARDRAILS] === tree[GUARDRAILS]) delete overlay[GUARDRAILS]
  }
  return { overlay, removed: [...new Set(removed)].sort() }
}

function overlayFingerprint(space: SpaceId, overlay: Variant, removed: readonly string[], bases: Record<string, string>): string {
  const hash = createHash('sha1')
  hash.update(`overlay:2\0${space}\0`)
  for (const rel of Object.keys(overlay).sort()) hash.update(`${rel}\0${overlay[rel]!}\0`)
  hash.update(`removed\0${[...removed].sort().join('\0')}\0bases\0`)
  for (const rel of Object.keys(bases).sort()) hash.update(`${rel}\0${bases[rel]!}\0`)
  return hash.digest('hex').slice(0, 16)
}

function readFiles(dir: string): Variant {
  const out: Variant = {}
  const walk = (folder: string, prefix: string) => {
    let entries: string[]
    try {
      entries = readdirSync(folder)
    } catch {
      return
    }
    for (const name of entries.sort()) {
      const path = join(folder, name)
      const rel = prefix ? `${prefix}/${name}` : name
      try {
        out[rel] = readFileSync(path, 'utf8')
      } catch {
        walk(path, rel)
      }
    }
  }
  walk(dir, '')
  return out
}

function writeFiles(dir: string, files: Variant): void {
  mkdirSync(dir, { recursive: true })
  for (const [rel, text] of Object.entries(files)) {
    const path = join(dir, normalizeRel(rel))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
}

/** An overlay version's own files and the Foundation text each pinned file was edited from. */
export function readOverlay(root: string, scope: string, fp: string): { files: Variant; baseTexts: Variant } {
  const dir = versionDir(root, scope, fp)
  if (!existsSync(join(dir, 'version.json'))) throw notFound('That harness version')
  return { files: readFiles(join(dir, 'overlay')), baseTexts: readFiles(join(dir, 'bases')) }
}

export interface BuildRecord {
  scope: string
  fingerprint: string
  space: SpaceId
  foundationRelease: string
  foundationDefaults: string
  builtAt: string
}

function buildPath(root: string, scope: string, record: VersionRecord, defaults?: string | null): string {
  const space = record.space!
  const current = foundationDefaults(space)
  if (defaults && defaults !== current) {
    const earlier = join(scopeDir(root, scope), 'builds', `${defaults}-${record.fingerprint}`, 'variant')
    if (existsSync(earlier)) return earlier
  }
  const folder = join(scopeDir(root, scope), 'builds', `${current}-${record.fingerprint}`)
  const dir = join(folder, 'variant')
  if (existsSync(join(folder, 'build.json'))) return dir
  const resolved = readVersion(root, scope, record.fingerprint)
  try {
    validate(PI_SURFACE, resolved, { compileScripts: false })
  } catch (error) {
    const message = error instanceof VariantError ? error.problems.join(' ') : error instanceof Error ? error.message : String(error)
    throw new HarnessError('variant_needs_rebase', `This version no longer works with the current Foundation: ${message}`, 'Edit the pinned files in Bench → Map, or take the new defaults.')
  }
  mkdirSync(dirname(folder), { recursive: true })
  const staging = mkdtempSync(join(dirname(folder), '.build-'))
  writeVariant(PI_SURFACE, resolved, join(staging, 'variant'), { stubs: false })
  const build: BuildRecord = { scope, fingerprint: record.fingerprint, space, foundationRelease: foundationRelease(), foundationDefaults: current, builtAt: now() }
  writeJson(join(staging, 'build.json'), build)
  try {
    renameSync(staging, folder)
  } catch {
    rmSync(staging, { recursive: true, force: true })
  }
  return dir
}

/** The build a resolved folder records, when it is one. */
export function buildOf(dir: string): BuildRecord | null {
  return readJson<BuildRecord>(join(dirname(dir), 'build.json'))
}

/** The state of one file of a version, as Bench shows it. */
export type FileState = 'inherited' | 'pinned' | 'removed' | 'injected' | 'baseChanged'

export interface FileStateEntry {
  path: string
  state: FileState
  component: ComponentId | null
}

/** Every file of a version with its state. A full-copy version reports every file pinned. */
export function fileStates(root: string, scope: string, fp: string): FileStateEntry[] {
  const record = versionRecord(root, scope, fp)
  if (!record) throw notFound('That harness version')
  const entry = (path: string, state: FileState): FileStateEntry => ({ path, state, component: componentOf(PI_SURFACE, path) })
  if (record.format !== 2 || !record.space) return Object.keys(readVersion(root, scope, fp)).sort().map((path) => entry(path, 'pinned'))
  const defaults = foundationVariant(record.space)
  const { files } = readOverlay(root, scope, fp)
  const removed = new Set(record.removed ?? [])
  const out: FileStateEntry[] = []
  for (const path of [...new Set([...Object.keys(defaults), ...Object.keys(files), ...removed])].sort()) {
    if (removed.has(path)) out.push(entry(path, 'removed'))
    else if (path in files) {
      if (!(path in defaults)) out.push(entry(path, 'injected'))
      else out.push(entry(path, record.bases?.[path] && record.bases[path] !== textHash(defaults[path]!) ? 'baseChanged' : 'pinned'))
    } else out.push(entry(path, 'inherited'))
  }
  return out
}

/** The three texts Bench compares for a pinned file: the base it was edited from, today's default, and its own. */
export function baseComparison(root: string, scope: string, fp: string, rel: string): { base: string | null; current: string | null; pinned: string | null } {
  const record = versionRecord(root, scope, fp)
  if (record?.format !== 2 || !record.space) return { base: null, current: null, pinned: readVersion(root, scope, fp)[rel] ?? null }
  const { files, baseTexts } = readOverlay(root, scope, fp)
  return { base: baseTexts[rel] ?? null, current: foundationVariant(record.space)[rel] ?? null, pinned: files[rel] ?? null }
}

/**
 * Whether the head no longer resolves into a valid build for the current Foundation, and why.
 * Turns then run on the last valid build until a version resolves cleanly.
 */
export function rebaseStatus(root: string, scope: string): { needsRebase: boolean; message: string | null } {
  const current = head(root, scope)
  if (!current) return { needsRebase: false, message: null }
  try {
    versionPath(root, scope, current.fingerprint)
    return { needsRebase: false, message: null }
  } catch (error) {
    if (error instanceof HarnessError && error.code === 'variant_needs_rebase') return { needsRebase: true, message: error.message }
    throw error
  }
}

/** The last build that resolved cleanly for a scope, kept so turns keep running when a release breaks the head. */
export function lastValidBuild(root: string, scope: string): { fingerprint: string; dir: string } | null {
  const known = readJson<{ fingerprint: string; dir: string }>(join(scopeDir(root, scope), 'last-valid.json'))
  return known && existsSync(known.dir) ? known : null
}

export function rememberValidBuild(root: string, scope: string, fingerprint: string, dir: string): void {
  const known = readJson<{ fingerprint: string; dir: string }>(join(scopeDir(root, scope), 'last-valid.json'))
  if (known?.dir === dir) return
  writeJson(join(scopeDir(root, scope), 'last-valid.json'), { fingerprint, dir })
}

function commitOverlay(root: string, scope: string, space: SpaceId, tree: Variant, source: VersionSource, options: CommitOptions): VersionRecord {
  const { overlay, removed } = toOverlay(space, tree)
  const resolved = resolveOverlay(space, overlay, removed)
  let census: VariantCensus
  try {
    census = validate(PI_SURFACE, resolved, options.validate)
  } catch (error) {
    throw new HarnessError('variant_invalid', error instanceof Error ? error.message : String(error), 'Fix the listed problems and save again.')
  }
  const defaults = foundationVariant(space)
  const parent = head(root, scope)?.fingerprint ?? null
  const parentRecord = parent ? versionRecord(root, scope, parent) : null
  const before = parentRecord?.format === 2 ? readOverlay(root, scope, parent!) : null
  const baseTexts: Variant = {}
  for (const rel of Object.keys(overlay)) {
    const fallback = defaults[rel]
    if (fallback === undefined) continue
    const known = options.bases?.[rel]
    if (known !== undefined) baseTexts[rel] = known
    else if (!options.rebase?.includes(rel) && before && before.files[rel] === overlay[rel] && before.baseTexts[rel] !== undefined) baseTexts[rel] = before.baseTexts[rel]!
    else baseTexts[rel] = fallback
  }
  const bases = Object.fromEntries(Object.entries(baseTexts).map(([rel, text]) => [rel, textHash(text)]))
  const fp = overlayFingerprint(space, overlay, removed, bases)
  let record = versionRecord(root, scope, fp)
  if (!record) {
    const dir = versionDir(root, scope, fp)
    writeFiles(join(dir, 'overlay'), overlay)
    writeFiles(join(dir, 'bases'), baseTexts)
    record = {
      fingerprint: fp, parent, source, createdAt: now(), census, format: 2, space, removed, bases,
      ...(options.tunedFor?.model ? { tunedFor: { model: options.tunedFor.model } } : {})
    }
    writeJson(join(dir, 'version.json'), record)
    appendLine(join(scopeDir(root, scope), 'lineage.jsonl'), JSON.stringify(record))
  }
  if (options.moveHead !== false) writeJson(join(scopeDir(root, scope), 'head.json'), { fingerprint: fp, updatedAt: now() } satisfies Head)
  return record
}

/** The Foundation a scope's head builds on: its space, release and defaults. Null for a scope with no space. */
export function foundationOf(root: string, scope: string): ReturnType<typeof foundationId> | null {
  const space = spaceOf(root, scope)
  return space ? foundationId(space) : null
}

/** Gives a scope its first version, unless it already has a head. */
export function seed(root: string, scope: string, variant: Variant, note?: string, surface: SurfaceSpec = PI_SURFACE): Head {
  const current = head(root, scope)
  if (current) return current
  commit(root, scope, variant, { kind: 'seed', note }, { surface })
  return head(root, scope)!
}

/** Points the head at an earlier version. The version must exist. */
export function restore(root: string, scope: string, fp: string, note?: string): Head {
  if (!exists(root, scope, fp)) throw notFound('That harness version')
  const from = head(root, scope)?.fingerprint ?? fp
  writeJson(join(scopeDir(root, scope), 'head.json'), { fingerprint: fp, updatedAt: now() } satisfies Head)
  appendLine(join(scopeDir(root, scope), 'restores.jsonl'), JSON.stringify({ to: fp, from, note: note ?? null, at: now() }))
  return head(root, scope)!
}

export interface FileDiff {
  path: string
  before: string | null
  after: string | null
}

/** What changed between two versions, file by file. */
export function compare(root: string, scope: string, from: string, to: string, surface: SurfaceSpec = PI_SURFACE): { summary: VariantDiff; files: FileDiff[] } {
  const a = readVersion(root, scope, from, surface)
  const b = readVersion(root, scope, to, surface)
  const summary = diffSummary(surface, a, b)
  const files = [...summary.added, ...summary.removed, ...summary.modified].sort().map((path) => ({ path, before: a[path] ?? null, after: b[path] ?? null }))
  return { summary, files }
}

/** Reads a variant folder made outside the harness, such as an export or a hand-written one. */
export function importFolder(dir: string, surface: SurfaceSpec = PI_SURFACE): { variant: Variant; rejected: string[] } {
  const rejected: string[] = []
  const variant = readVariant(surface, dir, rejected)
  return { variant, rejected }
}

/** Reads one file of a variant on disk; used by callers that only need one component. */
export function readComponentFile(root: string, scope: string, fp: string, rel: string): string | null {
  try {
    return readFileSync(join(versionPath(root, scope, fp), rel), 'utf8')
  } catch {
    return null
  }
}

// ---- Tags: names a person gives versions. A tag is a label that can move; a version never changes.

const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function tagsFile(root: string, scope: string): string {
  return join(scopeDir(root, scope), 'tags.json')
}

/** Every tag of a scope, name → fingerprint. */
export function tags(root: string, scope: string): Record<string, string> {
  return readJson<Record<string, string>>(tagsFile(root, scope)) ?? {}
}

function tagsByVersion(root: string, scope: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [name, fp] of Object.entries(tags(root, scope)).sort(([a], [b]) => a.localeCompare(b))) out.set(fp, [...(out.get(fp) ?? []), name])
  return out
}

/** Refuses a name that cannot be a tag. */
export function checkTagName(name: string): string {
  if (!TAG.test(name)) throw invalid('A tag is 1-64 letters, digits, dots, dashes or underscores, starting with a letter or digit.')
  if (/^[0-9a-f]{4,16}$/.test(name) || name === 'head') throw invalid('A tag cannot look like a version fingerprint or be `head`.')
  return name
}

/** Names a version. A tag already in use moves to this version. */
export function tag(root: string, scope: string, name: string, fp: string): Record<string, string> {
  checkTagName(name)
  if (!exists(root, scope, fp)) throw notFound('That harness version')
  const next = { ...tags(root, scope), [name]: fp }
  writeJson(tagsFile(root, scope), next)
  return next
}

export function untag(root: string, scope: string, name: string): Record<string, string> {
  const next = { ...tags(root, scope) }
  delete next[name]
  writeJson(tagsFile(root, scope), next)
  return next
}

/** A fingerprint, a tag, or `head`, as the fingerprint it names. */
export function resolveRef(root: string, scope: string, ref: string): string {
  if (ref === 'head') {
    const current = head(root, scope)
    if (!current) throw invalid(`The variant '${scope}' has no version yet.`)
    return current.fingerprint
  }
  if (/^[0-9a-f]{16}$/.test(ref)) {
    if (!exists(root, scope, ref)) throw notFound('That harness version')
    return ref
  }
  const named = tags(root, scope)[ref]
  if (named) return named
  const matches = /^[0-9a-f]{4,15}$/.test(ref) ? lineage(root, scope).filter((entry) => entry.fingerprint.startsWith(ref)) : []
  if (matches.length === 1) return matches[0]!.fingerprint
  if (matches.length > 1) throw invalid(`'${ref}' matches more than one version; give more characters.`)
  throw notFound(`The version or tag '${ref}'`)
}

// ---- Reverting part of a variant

const COMPONENT_ALIASES: Record<string, ComponentId> = {
  c1: 'systemPrompt', c2: 'guardrails', c3: 'memory', c4: 'toolGuidance', c5: 'subagents', c6: 'skills', c7: 'scripts', c8: 'plugins'
}

/**
 * Whether a selector names a path. A selector is a component (`c4` or `toolGuidance`) or one item
 * by its path prefix (`skills/review`, `sub_agents/reader`, `scripts/check.py`, `plugins/guard.ts`).
 */
export function selects(surface: SurfaceSpec, selector: string, rel: string): boolean {
  const component = COMPONENT_ALIASES[selector.toLowerCase()] ?? surface.components.find((entry) => entry.id === selector)?.id
  if (component) return componentOf(surface, rel) === component
  const prefix = selector.replace(/\/+$/, '')
  return rel === prefix || rel.startsWith(`${prefix}/`)
}

/**
 * Makes a new version from the head with the selected components taken from version `from`:
 * what the head has there is dropped, what `from` has there is copied. The result is validated
 * like any other edit, and the head moves to it.
 */
export function revertComponents(root: string, scope: string, from: string, selectors: string[], note?: string, surface: SurfaceSpec = PI_SURFACE): VersionRecord {
  if (!selectors.length) throw invalid('Name at least one component to revert, such as c4 or skills/review.')
  const current = headVariant(root, scope, surface)
  if (!current) throw invalid(`The variant '${scope}' has no version yet.`)
  const source = readVersion(root, scope, from, surface)
  const matched = (selector: string) => [...Object.keys(current.variant), ...Object.keys(source)].some((rel) => selects(surface, selector, rel))
  const unknown = selectors.filter((selector) => !matched(selector))
  if (unknown.length) throw invalid(`Nothing in either version matches: ${unknown.join(', ')}.`)
  const picked = (rel: string) => selectors.some((selector) => selects(surface, selector, rel))
  const next: Variant = {}
  for (const [rel, body] of Object.entries(current.variant)) if (!picked(rel)) next[rel] = body
  for (const [rel, body] of Object.entries(source)) if (picked(rel)) next[rel] = body
  return commit(root, scope, next, { kind: 'edit', components: selectors, note: note ?? `revert ${selectors.join(', ')} from ${from}` }, { surface })
}

// ---- Drafts: versions saved without moving the head, until a person adopts or rejects them.

export type DraftState = 'open' | 'adopted' | 'rejected'

export interface DraftEntry {
  fingerprint: string
  state: DraftState
  source: VersionSource
  createdAt: string
  updatedAt: string
}

function draftsFile(root: string, scope: string): string {
  return join(scopeDir(root, scope), 'drafts.json')
}

/** Every draft of a scope, newest first. */
export function drafts(root: string, scope: string): DraftEntry[] {
  const stored = readJson<Record<string, DraftEntry>>(draftsFile(root, scope)) ?? {}
  return Object.values(stored).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.fingerprint.localeCompare(a.fingerprint))
}

function setDraft(root: string, scope: string, entry: DraftEntry): DraftEntry {
  const stored = readJson<Record<string, DraftEntry>>(draftsFile(root, scope)) ?? {}
  writeJson(draftsFile(root, scope), { ...stored, [entry.fingerprint]: entry })
  return entry
}

/** Saves `variant` as a draft of `scope`: a validated version that does not move the head. */
export function saveDraft(root: string, scope: string, variant: Variant, source: VersionSource, options: Omit<CommitOptions, 'moveHead'> = {}): { record: VersionRecord; draft: DraftEntry } {
  const record = commit(root, scope, variant, source, { ...options, moveHead: false })
  const known = drafts(root, scope).find((entry) => entry.fingerprint === record.fingerprint)
  if (head(root, scope)?.fingerprint === record.fingerprint) return { record, draft: known ?? { fingerprint: record.fingerprint, state: 'adopted', source, createdAt: record.createdAt, updatedAt: now() } }
  const draft = known?.state === 'open' ? known : setDraft(root, scope, { fingerprint: record.fingerprint, state: 'open', source, createdAt: now(), updatedAt: now() })
  return { record, draft }
}

/**
 * Makes a version the head. `untrusted` lists plugin files whose code is not trusted yet; any of
 * them refuses the adoption and nothing changes.
 */
export function adopt(root: string, scope: string, fp: string, untrusted: (variant: Variant) => string[] = () => [], note?: string): Head {
  if (!exists(root, scope, fp)) throw notFound('That harness version')
  const blocked = untrusted(readVersion(root, scope, fp))
  if (blocked.length) throw new HarnessError('plugin_untrusted', `Trust the plugin code first: ${blocked.join(', ')}.`, 'Review the plugin files in Capabilities, trust them, then adopt.')
  const from = head(root, scope)?.fingerprint ?? null
  writeJson(join(scopeDir(root, scope), 'head.json'), { fingerprint: fp, updatedAt: now() } satisfies Head)
  appendLine(join(scopeDir(root, scope), 'adoptions.jsonl'), JSON.stringify({ to: fp, from, note: note ?? null, at: now() }))
  const known = drafts(root, scope).find((entry) => entry.fingerprint === fp)
  if (known) setDraft(root, scope, { ...known, state: 'adopted', updatedAt: now() })
  return head(root, scope)!
}

/** Marks a draft rejected. It stays in history. */
export function reject(root: string, scope: string, fp: string): DraftEntry {
  const known = drafts(root, scope).find((entry) => entry.fingerprint === fp)
  if (!known) throw notFound('That draft')
  if (known.state === 'adopted') throw invalid('That draft was already adopted; restore an earlier version instead.')
  return setDraft(root, scope, { ...known, state: 'rejected', updatedAt: now() })
}

// ---- Agents of a space: its own scope plus forks (specs/spaces, spaces-06).

export interface SpaceAgent {
  scope: string
  space: SpaceId
  name: string
  /** True for the space's own default agent. */
  default: boolean
  basedOn: { scope: string; version: string } | null
  head: string | null
}

/** A space's agents: its default agent first, then forks by name. */
export function agentsOf(root: string, space: SpaceId, defaultName: string): SpaceAgent[] {
  const own: SpaceAgent = { scope: space, space, name: defaultName, default: true, basedOn: null, head: head(root, space)?.fingerprint ?? null }
  const forks = scopes(root).filter((scope) => scope !== space && scopeInfo(root, scope)?.space === space).map((scope): SpaceAgent => {
    const info = scopeInfo(root, scope)!
    return { scope, space, name: info.name ?? scope, default: false, basedOn: info.basedOn ?? null, head: head(root, scope)?.fingerprint ?? null }
  })
  return [own, ...forks.sort((a, b) => a.name.localeCompare(b.name))]
}

/**
 * Makes a new agent in `space` from another agent of the same space. Its first version holds the
 * source's current files as an overlay over the same Foundation; from then on it has its own history.
 */
export function fork(root: string, space: SpaceId, from: string, name: string): SpaceAgent {
  if (spaceOf(root, from) !== space) throw invalid('A fork stays in its source\'s space.')
  const source = head(root, from)
  if (!source) throw invalid(`The agent '${from}' has no version yet.`)
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  if (!slug) throw invalid('Give the new agent a name with letters or digits.')
  const scope = `${space}-${slug}`
  if (head(root, scope) || scopeInfo(root, scope)) throw invalid(`An agent named '${name.trim()}' already exists in this space.`)
  writeScopeInfo(root, scope, { space, basedOn: { scope: from, version: source.fingerprint }, name: name.trim() })
  try {
    commit(root, scope, readVersion(root, from, source.fingerprint), { kind: 'seed', note: `Forked from ${from}@${source.fingerprint.slice(0, 8)}` }, { validate: { compileScripts: false } })
  } catch (error) {
    rmSync(scopeDir(root, scope), { recursive: true, force: true })
    throw error
  }
  return agentsOf(root, space, '').find((agent) => agent.scope === scope)!
}

/** Removes a fork and its history. A space's own agent cannot be removed, and the fork's source is untouched. */
export function removeFork(root: string, scope: string): void {
  const info = scopeInfo(root, scope)
  if (!info || isSpaceId(scope)) throw invalid('Only a forked agent can be removed.')
  rmSync(scopeDir(root, scope), { recursive: true, force: true })
}
