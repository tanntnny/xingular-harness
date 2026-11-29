// Turning a variant into what a Pi session receives: always-on prompt sections (c1–c4),
// the skills folder Pi advertises natively (c6), the scripts folder named in the prompt (c7),
// subagent definitions (c5), and plugin extensions that are trusted (c8).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { HarnessError, invalid } from '../core/errors'
import { foundationDefaults, foundationRelease, type SpaceId } from '../spaces/foundation'
import { normalizePresetScope, seedVariant } from './seed'
import * as store from './store'
import { GUARDRAILS, MEMORY, PI_SURFACE, SYSTEM_PROMPT, TOOL_GUIDANCE, patterns, type Variant } from './surface'
import { readVariant } from './variant'
import type { VariantTrust } from './trust'

/** Where the variant's own sections sit among the application's (identity 10, role 20). */
export const VARIANT_SECTION_ORDER = { system: 25, guardrails: 40, memory: 45, subagents: 64, scripts: 66 } as const

/** Which variant a session runs. */
export type VariantChoice =
  /** A scope's head, or one of its versions; `defaults` keeps the Foundation a run first built on. */
  | { scope: string; version?: string | null; defaults?: string | null }
  /** A variant on disk, such as a refinement candidate. It is read, never written. */
  | { dir: string; scope?: string | null }

export interface SubagentDefinition {
  name: string
  description: string
  instructions: string
}

/** The exact harness a run used (specs/GLOSSARY.md, Build). */
export interface Build {
  space: SpaceId
  foundationRelease: string
  foundationDefaults: string
  variantVersion: string
}

export interface Materialised {
  scope: string | null
  /** The space whose Foundation the variant builds on; null for a scope outside every space. */
  space: SpaceId | null
  /** The full build, for a space's scope. */
  build: Build | null
  /** Set when the head no longer builds with this Foundation and the run fell back to the last valid build. */
  needsRebase: string | null
  /** The fingerprint of the variant that ran. */
  fingerprint: string
  /** The variant's folder; scripts and skills are read from it in place. */
  dir: string
  /** The variant's files, path → text. */
  files: Variant
  sections: { id: string; title: string; body: string; order: number }[]
  /** The tool guidance, added after the tool groups. */
  toolGuidance: string
  skillPaths: string[]
  extensionPaths: string[]
  /** Plugin files that did not load because their code is not trusted. */
  untrustedPlugins: string[]
  subagents: SubagentDefinition[]
}

function frontmatter(text: string, field: string): string | null {
  const m = new RegExp(`^${field}:\\s*(.+)$`, 'm').exec(text.slice(0, 600))
  return m?.[1]?.trim() ?? null
}

function bodyAfterFrontmatter(text: string): string {
  const m = /^---\n[\s\S]*?\n---\n?/.exec(text)
  return (m ? text.slice(m[0].length) : text).trim()
}

export interface Resolved {
  scope: string | null
  dir: string
  fingerprint: string
  variant: Variant
  space: SpaceId | null
  build: Build | null
  needsRebase: string | null
}

function buildOfDir(built: store.BuildRecord | null): Build | null {
  return built ? { space: built.space, foundationRelease: built.foundationRelease, foundationDefaults: built.foundationDefaults, variantVersion: built.fingerprint } : null
}

/** Finds the variant a choice names. */
export function resolve(root: string, choice: VariantChoice): Resolved {
  if ('dir' in choice) {
    if (!existsSync(choice.dir)) throw invalid('That variant folder does not exist.')
    const variant = readVariant(PI_SURFACE, choice.dir)
    // A pinned build folder names its version and Foundation, so a continuation keeps them exactly.
    const built = store.buildOf(choice.dir)
    return { scope: choice.scope ?? built?.scope ?? null, dir: choice.dir, fingerprint: built?.fingerprint ?? store.fingerprint(variant), variant, space: built?.space ?? store.spaceOf(root, choice.scope ?? null), build: buildOfDir(built), needsRebase: null }
  }
  let fp = choice.version ?? store.head(root, choice.scope)?.fingerprint
  if (!fp && !choice.version) {
    const preset = normalizePresetScope(choice.scope)
    if (preset) {
      fp = store.seed(root, choice.scope, seedVariant(root, { agentId: preset }), `Initial ${preset} preset variant`).fingerprint
    }
  }
  if (!fp) throw invalid(`The variant '${choice.scope}' has no version yet.`)
  const space = store.spaceOf(root, choice.scope)
  let dir: string
  let needsRebase: string | null = null
  try {
    dir = store.versionPath(root, choice.scope, fp, choice.defaults ?? null)
    if (space && !choice.version) store.rememberValidBuild(root, choice.scope, fp, dir)
  } catch (error) {
    // A release broke this version's build: keep running on the last build that worked (fv-05).
    const fallback = error instanceof HarnessError && error.code === 'variant_needs_rebase' ? store.lastValidBuild(root, choice.scope) : null
    if (!fallback) throw error
    needsRebase = (error as HarnessError).message
    dir = fallback.dir
    fp = fallback.fingerprint
  }
  const built = store.buildOf(dir)
  const build: Build | null = space ? {
    space,
    foundationRelease: built?.foundationRelease ?? foundationRelease(),
    foundationDefaults: built?.foundationDefaults ?? foundationDefaults(space),
    variantVersion: fp
  } : null
  return { scope: choice.scope, dir, fingerprint: fp, variant: readVariant(PI_SURFACE, dir), space, build, needsRebase }
}

export interface MaterialiseOptions {
  trust?: VariantTrust | null
  /** Load improver-written plugin code without trust (refinement probes, when the person allowed it). */
  probeCode?: boolean
  /** Whether the session can start subagents; when it cannot, c5 is not described. */
  subagents?: boolean
}

export function materialise(root: string, choice: VariantChoice, options: MaterialiseOptions = {}): Materialised {
  return materialiseResolved(resolve(root, choice), options)
}

export function materialiseResolved(resolved: Resolved, options: MaterialiseOptions = {}): Materialised {
  const { scope, dir, fingerprint, variant, space, build, needsRebase } = resolved
  const r = patterns(PI_SURFACE)
  const sections: Materialised['sections'] = []
  const add = (id: string, title: string, body: string | undefined, order: number) => {
    if (body?.trim()) sections.push({ id, title, body: body.trim(), order })
  }
  add('system', 'Instructions', variant[SYSTEM_PROMPT], VARIANT_SECTION_ORDER.system)
  add('guardrails', 'Guardrails', variant[GUARDRAILS], VARIANT_SECTION_ORDER.guardrails)
  add('memory', 'Memory', variant[MEMORY], VARIANT_SECTION_ORDER.memory)

  const subagents: SubagentDefinition[] = []
  for (const rel of Object.keys(variant).sort()) {
    const m = r.subagent.exec(rel)
    if (!m) continue
    const text = variant[rel]!
    subagents.push({ name: m[1]!, description: frontmatter(text, 'description') ?? '', instructions: bodyAfterFrontmatter(text) })
  }
  if (subagents.length && options.subagents !== false) {
    add('subagents', 'Subagents', `Start one with spawn_subagent and agent set to its name. Each works in its own context and returns text.\n${subagents.map((agent) => `- ${agent.name} — ${agent.description}`).join('\n')}`, VARIANT_SECTION_ORDER.subagents)
  }

  const scripts = Object.keys(variant).filter((rel) => r.script.test(rel)).map((rel) => rel.slice('scripts/'.length)).sort()
  if (scripts.length) {
    add('scripts', 'Scripts', `Your helper scripts are in ${join(dir, 'scripts')}: ${scripts.join(', ')}. Run a .py one with python3 and a .mjs one with node, giving its full path. When instructions say \`scripts/<name>\`, they mean this folder.`, VARIANT_SECTION_ORDER.scripts)
  }

  const skillPaths = existsSync(join(dir, 'skills')) && readdirSync(join(dir, 'skills')).length ? [join(dir, 'skills')] : []
  const extensionPaths: string[] = []
  const untrustedPlugins: string[] = []
  for (const rel of Object.keys(variant).filter((path) => r.plugin.test(path)).sort()) {
    const trusted = options.trust?.has((options.trust.review({ [rel]: variant[rel]! })[0]?.hash) ?? '') ?? false
    if (trusted || options.probeCode) extensionPaths.push(join(dir, rel))
    else untrustedPlugins.push(rel)
  }
  return { scope, space, build, needsRebase, fingerprint, dir, files: variant, sections, toolGuidance: (variant[TOOL_GUIDANCE] ?? '').trim(), skillPaths, extensionPaths, untrustedPlugins, subagents }
}

/** One subagent's definition from the variant a run used. */
export function subagentOf(dir: string, name: string): SubagentDefinition | null {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) return null
  const path = join(dir, 'sub_agents', name, 'AGENT.md')
  if (!existsSync(path)) return null
  const text = readFileSync(path, 'utf8')
  return { name, description: frontmatter(text, 'description') ?? '', instructions: bodyAfterFrontmatter(text) }
}
