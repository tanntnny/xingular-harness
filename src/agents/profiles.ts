// Agent profiles (PROP-0029): named bundles a subagent starts from, with its instructions, colour,
// tools, plugins, variant, model and effort. They come from four places, later ones winning:
// built-ins in code, `<data root>/agents/*.md`, `<project>/.xingular/agents/*.md`; a variant's own
// c5 subagents, then the profiles of switched-on packages, fill in names nobody else took.
// Profiles only narrow what the parent has.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { EFFORTS, type Effort } from '../core/effort'
import { invalid, notFound } from '../core/errors'
import { parse, serialize } from '../core/frontmatter'
import { atomicWrite } from '../core/fs'
import { subagentOf } from '../variant/materialise'
import { BUILTIN_PROFILES } from './builtin'
import { planResearchEligibility, planResearchProfile, type PlanResearchContext } from './planResearch'

export const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]*$/
/** Names a profile cannot take: `main` is how rosters show the agent a person talks to. */
export const RESERVED_PROFILE_NAMES: readonly string[] = ['main']
const reservedRefusal = (name: string): string => `${name} is reserved for the main agent; choose another profile name.`
export const PROFILE_COLORS = ['blue', 'green', 'yellow', 'red', 'magenta', 'cyan', 'orange', 'purple'] as const
export type ProfileColor = (typeof PROFILE_COLORS)[number]
export type ProfileSource = 'builtin' | 'global' | 'project' | 'variant' | 'plugin'
/** Where a person's own profile file lives. */
export type ProfileScope = 'global' | 'project'

/** Which variant a profile's subagent runs: a scope's head or version, none, or the parent's (null). */
export type ProfileVariant = { scope: string; version: string | null } | 'none' | null

export interface AgentProfile {
  name: string
  description: string
  color: ProfileColor
  /** The role instructions: the file's body. */
  instructions: string
  /** Tool allowlist; null keeps every tool the parent has. */
  tools: string[] | null
  /** Plugin ids whose contributions the subagent keeps; null keeps all. Required plugins always stay. */
  plugins: string[] | null
  variant: ProfileVariant
  model: string | null
  effort: Effort | null
  source: ProfileSource
  /** The file it was read from; null for built-ins. */
  path: string | null
}

export interface ProfileProblem {
  name: string
  source: ProfileSource
  path: string
  error: string
}

export interface ProfileListing {
  profiles: AgentProfile[]
  problems: ProfileProblem[]
}

/** The built-in profile definitions, before a source is attached. */
export type ProfileDefinition = Omit<AgentProfile, 'source' | 'path'>

/** Nearest folder above `cwd` that holds `.git`, or `cwd` itself. */
export function projectRoot(cwd: string): string {
  let dir = cwd
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return cwd
    dir = parent
  }
}

export function profileDirs(root: string, cwd?: string | null): { global: string; project: string | null } {
  return { global: join(root, 'agents'), project: cwd ? join(projectRoot(cwd), '.xingular', 'agents') : null }
}

function stringList(value: unknown, field: string): string[] | null {
  if (value === undefined || value === null) return null
  const list = typeof value === 'string' ? value.split(/[\s,]+/u) : value
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw invalid(`${field} must be a list of names.`)
  return [...new Set((list as string[]).map(item => item.trim()).filter(Boolean))]
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw invalid(`${field} must be text.`)
  return value.trim() || null
}

export function parseVariant(value: unknown): ProfileVariant {
  const text = optionalText(value, 'variant')
  if (!text) return null
  if (text === 'none') return 'none'
  const [scope, version, ...rest] = text.split('@')
  if (!scope || rest.length || (version !== undefined && !version)) throw invalid('variant must be <scope>, <scope>@<version> or none.')
  return { scope, version: version ?? null }
}

export function formatVariant(variant: ProfileVariant): string | null {
  if (!variant) return null
  if (variant === 'none') return 'none'
  return variant.version ? `${variant.scope}@${variant.version}` : variant.scope
}

/** Reads one profile file. Throws an `invalid_request` error that names what is wrong. */
export function parseProfile(text: string, name: string, source: ProfileSource, path: string | null): AgentProfile {
  if (!PROFILE_NAME.test(name)) throw invalid('A profile name uses lowercase letters, digits, - and _, and starts with a letter or digit.')
  if (RESERVED_PROFILE_NAMES.includes(name)) throw invalid(reservedRefusal(name))
  const parsed = parse(text)
  if (!parsed) throw invalid('The profile needs a frontmatter block between --- lines.')
  const front = parsed.front
  if (front.name !== undefined && front.name !== name) throw invalid(`The file is named ${name} but its frontmatter says ${String(front.name)}.`)
  const description = optionalText(front.description, 'description')
  if (!description) throw invalid('The profile needs a description.')
  const color = optionalText(front.color, 'color') ?? 'blue'
  if (!(PROFILE_COLORS as readonly string[]).includes(color)) throw invalid(`color must be one of ${PROFILE_COLORS.join(', ')}.`)
  const effort = optionalText(front.effort, 'effort')
  if (effort && !(EFFORTS as readonly string[]).includes(effort)) throw invalid(`effort must be one of ${EFFORTS.join(', ')}.`)
  return {
    name, description, color: color as ProfileColor, instructions: parsed.body.trim(),
    tools: stringList(front.tools, 'tools'), plugins: stringList(front.plugins, 'plugins'),
    variant: parseVariant(front.variant), model: optionalText(front.model, 'model'), effort: effort as Effort | null,
    source, path
  }
}

/** The file text for a profile, as `createProfile` writes it. */
export function profileText(profile: ProfileDefinition): string {
  const front: Record<string, unknown> = { name: profile.name, description: profile.description, color: profile.color }
  if (profile.tools) front.tools = profile.tools
  if (profile.plugins) front.plugins = profile.plugins
  const variant = formatVariant(profile.variant)
  if (variant) front.variant = variant
  if (profile.model) front.model = profile.model
  if (profile.effort) front.effort = profile.effort
  return serialize(front, profile.instructions)
}

function readFolder(dir: string | null, source: ProfileSource, into: Map<string, AgentProfile>, problems: ProfileProblem[]): void {
  if (!dir || !existsSync(dir)) return
  for (const file of readdirSync(dir).filter(entry => entry.endsWith('.md')).sort()) {
    const path = join(dir, file)
    const name = file.slice(0, -3)
    try {
      if (!statSync(path).isFile()) continue
      into.set(name, parseProfile(readFileSync(path, 'utf8'), name, source, path))
    } catch (error) {
      problems.push({ name, source, path, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

function variantDefinitions(variantDir: string | null | undefined): AgentProfile[] {
  const folder = variantDir ? join(variantDir, 'sub_agents') : null
  if (!folder || !existsSync(folder)) return []
  return readdirSync(folder).sort().flatMap(name => {
    const definition = RESERVED_PROFILE_NAMES.includes(name) ? null : subagentOf(variantDir!, name)
    if (!definition) return []
    return [{
      name, description: definition.description || name, color: 'blue' as const, instructions: definition.instructions || definition.description,
      tools: null, plugins: null, variant: null, model: null, effort: null,
      source: 'variant' as const, path: join(folder, name, 'AGENT.md')
    }]
  })
}

// Tool names that agent plugins written for other harnesses use, as this harness names them.
const FOREIGN_TOOLS: Readonly<Record<string, string>> = {
  Read: 'read', Grep: 'grep', Glob: 'find', LS: 'ls', Edit: 'edit', MultiEdit: 'edit', Write: 'write', Bash: 'bash',
  WebSearch: 'web_search', WebFetch: 'web_fetch', TodoWrite: 'todo_write'
}

/**
 * A profile a package brings. It is named by its frontmatter, since such packages are often written
 * for other agent harnesses whose files are not named after their agents. What only those
 * harnesses understand is dropped: their tool names are translated, a model without a provider
 * (`inherit`, `sonnet`) is left to the parent, and a package never pins a variant or plugins. A
 * tool list of which nothing translates gives the subagent no tools. A representable denylist
 * narrows an explicit allowlist; other denylists make the profile unavailable.
 */
export function parsePackageProfile(text: string, path: string): AgentProfile {
  const parsed = parse(text)
  if (!parsed) throw invalid('The profile needs a frontmatter block between --- lines.')
  const front = parsed.front
  const name = optionalText(front.name, 'name')
  if (!name || !PROFILE_NAME.test(name)) throw invalid('A profile name uses lowercase letters, digits, - and _, and starts with a letter or digit.')
  if (RESERVED_PROFILE_NAMES.includes(name)) throw invalid(reservedRefusal(name))
  const description = optionalText(front.description, 'description')
  if (!description) throw invalid('The profile needs a description.')
  const declared = stringList(front.tools, 'tools')
  const denied = stringList(front.disallowedTools, 'disallowedTools')
  const translate = (tool: string): string | null => Object.hasOwn(FOREIGN_TOOLS, tool) ? FOREIGN_TOOLS[tool]! : (/^[a-z][a-z0-9_]*$/.test(tool) ? tool : null)
  if (denied?.length && (!declared || denied.some(tool => !translate(tool)))) throw invalid('disallowedTools cannot be enforced for this package profile; provide an explicit tool list and supported tool names.')
  const blocked = new Set((denied ?? []).map(translate))
  const tools = declared ? [...new Set(declared.flatMap(tool => { const name = translate(tool); return name && !blocked.has(name) ? [name] : [] }))] : null
  const color = typeof front.color === 'string' && (PROFILE_COLORS as readonly string[]).includes(front.color) ? front.color as ProfileColor : 'blue'
  const model = typeof front.model === 'string' && front.model.includes('/') ? front.model : null
  const effort = typeof front.effort === 'string' && (EFFORTS as readonly string[]).includes(front.effort) ? front.effort as Effort : null
  return {
    name, description, color, instructions: parsed.body.trim(),
    tools, plugins: null, variant: null, model, effort,
    source: 'plugin', path
  }
}

/**
 * Every profile a session in `cwd` can use. An unreadable file is reported in `problems`; it hides
 * nothing, so a broken project file leaves the global or built-in profile of that name in force.
 * `packageProfiles` are the profile files of the session's switched-on packages.
 */
export function listProfiles(root: string, cwd?: string | null, variantDir?: string | null, packageProfiles: readonly string[] = []): ProfileListing {
  const profiles = new Map<string, AgentProfile>()
  const problems: ProfileProblem[] = []
  for (const definition of BUILTIN_PROFILES) profiles.set(definition.name, { ...definition, source: 'builtin', path: null })
  const dirs = profileDirs(root, cwd)
  readFolder(dirs.global, 'global', profiles, problems)
  readFolder(dirs.project, 'project', profiles, problems)
  for (const definition of variantDefinitions(variantDir)) if (!profiles.has(definition.name)) profiles.set(definition.name, definition)
  // A package cannot replace a profile a person, the harness or the variant already has.
  for (const path of packageProfiles) {
    try {
      const profile = parsePackageProfile(readFileSync(path, 'utf8'), path)
      if (!profiles.has(profile.name)) profiles.set(profile.name, profile)
      else problems.push({ name: profile.name, source: 'plugin', path, error: `A ${profiles.get(profile.name)!.source} profile already has this name, so the package's is not used.` })
    } catch (error) {
      problems.push({ name: basename(path, '.md'), source: 'plugin', path, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { profiles: [...profiles.values()].sort((left, right) => left.name.localeCompare(right.name)), problems }
}

export function resolveProfile(root: string, cwd: string | null | undefined, name: string, variantDir?: string | null, packageProfiles: readonly string[] = []): AgentProfile | null {
  if (!PROFILE_NAME.test(name)) return null
  return listProfiles(root, cwd, variantDir, packageProfiles).profiles.find(profile => profile.name === name) ?? null
}

function scopeDir(root: string, cwd: string | null | undefined, scope: ProfileScope): string {
  const dirs = profileDirs(root, cwd)
  if (scope === 'global') return dirs.global
  if (!dirs.project) throw invalid('A project profile needs a working folder.')
  return dirs.project
}

const TEMPLATE: Omit<ProfileDefinition, 'name'> = {
  description: 'What this agent is for, in one line.',
  color: 'blue',
  instructions: 'Describe how this agent should work: what to do with a brief, what to avoid, and what to report back.',
  tools: null, plugins: null, variant: null, model: null, effort: null
}

/** Writes a new profile file from the template, or a copy of `from`. Refuses to overwrite one. */
export function createProfile(root: string, cwd: string | null | undefined, input: { name: string; scope: ProfileScope; from?: string | null }): AgentProfile {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!PROFILE_NAME.test(name)) throw invalid('A profile name uses lowercase letters, digits, - and _, and starts with a letter or digit.')
  if (RESERVED_PROFILE_NAMES.includes(name)) throw invalid(reservedRefusal(name))
  if (input.scope !== 'global' && input.scope !== 'project') throw invalid('scope must be global or project.')
  const dir = scopeDir(root, cwd, input.scope)
  const path = join(dir, `${name}.md`)
  if (existsSync(path)) throw invalid(`There is already a ${input.scope} profile named ${name}.`)
  let source: ProfileDefinition = { ...TEMPLATE, name }
  if (input.from) {
    const original = resolveProfile(root, cwd, input.from)
    if (!original) throw notFound(`The profile ${input.from}`)
    source = { ...original, name }
  }
  mkdirSync(dir, { recursive: true })
  const text = profileText(source)
  atomicWrite(path, text)
  return parseProfile(text, name, input.scope, path)
}

/** Deletes a person's own profile file. Built-ins and variant subagents cannot be removed here. */
export function removeProfile(root: string, cwd: string | null | undefined, input: { name: string; scope: ProfileScope }): void {
  if (!PROFILE_NAME.test(input.name)) throw invalid('That is not a profile name.')
  if (input.scope !== 'global' && input.scope !== 'project') throw invalid('scope must be global or project.')
  const path = join(scopeDir(root, cwd, input.scope), `${input.name}.md`)
  if (!existsSync(path)) throw notFound(`The ${input.scope} profile ${input.name}`)
  rmSync(path)
}

/** Where the profile list sits among the prompt sections: the slot a variant's subagents used. */
export const PROFILE_SECTION_ORDER = 64

export function profileAllowed(profile: AgentProfile, allow: readonly string[] | null | undefined): boolean {
  return profile.source === 'variant' || !allow || allow.includes(profile.name)
}

/** The prompt section that lists the profiles a run can start subagents from. */
export function profileSection(root: string, cwd: string | null | undefined, variantDir?: string | null, planResearchOnly = false, researchContext?: PlanResearchContext, packageProfiles: readonly string[] = [], allow: readonly string[] | null = null): { id: string; title: string; body: string; budget: number; order: number; dynamic: true } {
  const profiles = listProfiles(root, cwd, variantDir, packageProfiles).profiles.filter(profile => profileAllowed(profile, allow))
  const listed = planResearchOnly
    ? profiles.filter(profile => researchContext
      ? planResearchEligibility(profile, researchContext).eligible
      : planResearchProfile(profile))
    : profiles
  return {
    id: 'subagents',
    title: 'Subagents',
    body: [
      planResearchOnly
        ? 'Plan mode may start only a named profile listed here, for read-only research. Do not omit agent or use a profile not listed. Omit the optional tools field to inherit the safe available intersection; specify it only to narrow further.'
        : 'Delegate when it meaningfully reduces work: choose a substantial, bounded task that can proceed independently, such as unfamiliar cross-file research likely to take several searches or a self-contained implementation. Do a known-file lookup, one or two simple tool calls, a tiny edit or tightly coupled work yourself. Prefer a named profile: explorer for repository research, researcher for public-source research, and worker for a defined change it can own end to end; omit agent only when no profile fits. Each child starts without this conversation, so give it the goal, relevant context or paths, non-goals, expected result and acceptance or verification; use its own todo list for multi-step work. Prefer context-heavy research with concise evidence-backed findings. Parallelize only independent tasks and never assign overlapping edits. Return without waiting only when useful independent work remains; otherwise wait. You own integration, verification and the user-facing report. A profile can only narrow your tools.',
      ...(listed.length ? listed.map((profile) => `- ${profile.name} — ${profile.description}`) : ['- No eligible read-only research profiles are configured.'])
    ].join('\n'),
    budget: 6_000,
    order: PROFILE_SECTION_ORDER,
    dynamic: true
  }
}
