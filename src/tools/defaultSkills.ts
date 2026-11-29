import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bodyOf, parse } from '../core/frontmatter'

/** A skill folder name, without `skills/` or backticks. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9_-]*$/

/** One skill's file: what `skill_load` reads, and what the prompt compiler includes. */
export interface SkillFile {
  name: string
  /** The `SKILL.md` file the text came from. */
  path: string
  /** The skill folder that relative references resolve against. */
  baseDir: string
  /** The instructions after the frontmatter. */
  body: string
  /** Files in the skill's `scripts/` folder, empty when it has none. */
  helpers: string[]
}

/** Locate release-owned resources from source, the SDK, or a bundled executable. */
export const TUI_SKILL_ID = 'tui-inspection/skill/tui-inspection'
export const REA_SKILL_ID = 'rea/skill/reverse-engineer-anything'

export function defaultSkillPath(name = 'plugin-authoring'): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const path = join(dir, 'builtin', 'skills', name, 'SKILL.md')
    if (existsSync(path)) return path
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`The bundled ${name} skill is missing.`)
    dir = parent
  }
}

/**
 * The release-owned skills a plugin brings, by contribution id (`<plugin>/skill/<name>`) to the folder under
 * `builtin/skills`. The ids are exact, so a package that names a skill the same cannot switch a shipped one on.
 * Plugins register theirs from their descriptors (`registerBuiltinSkills`); two are seeded for tests that load this file alone.
 */
const BUILTIN_SKILLS = new Map<string, string>([[TUI_SKILL_ID, 'tui-inspection'], [REA_SKILL_ID, 'reverse-engineer-anything']])

export function registerBuiltinSkills(plugins: readonly { id: string; skills?: readonly { name: string; path: string }[] }[]): void {
  for (const plugin of plugins) {
    for (const skill of plugin.skills ?? []) BUILTIN_SKILLS.set(`${plugin.id}/skill/${skill.name}`, basename(dirname(skill.path)))
  }
}

/** Variant skills win on a name collision, without modifying a pinned variant. */
export function defaultSkillPaths(variantDir: string | null | undefined, contributions: readonly string[] = []): string[] {
  const names = [...new Set(['plugin-authoring', 'web-artifacts-builder', ...[...BUILTIN_SKILLS].filter(([id]) => contributions.includes(id)).map(([, folder]) => folder)])]
  return names.filter(name => !variantDir || !existsSync(join(variantDir, 'skills', name, 'SKILL.md'))).map(name => defaultSkillPath(name))
}

/** A discovered skill's `SKILL.md`: the path may name the file or its folder. */
function discoveredFile(path: string): string | null {
  try {
    const file = statSync(path).isDirectory() ? join(path, 'SKILL.md') : path
    return basename(file) === 'SKILL.md' && statSync(file).isFile() ? file : null
  } catch {
    return null
  }
}

/** What Pi calls a discovered skill, and what `$name` matches: its frontmatter `name`, else its folder. */
function discoveredName(file: string): string | null {
  let declared: unknown
  try { declared = parse(readFileSync(file, 'utf8'))?.front.name } catch { /* unreadable: fall back to the folder */ }
  const name = typeof declared === 'string' && declared.trim() ? declared.trim() : basename(dirname(file))
  return SKILL_NAME.test(name) ? name : null
}

/**
 * Every skill a session can load, by folder name. Precedence follows the order the session hands
 * its skills to Pi: the pinned variant, then the shipped skills, then `discovered` ones (the
 * `.agents/skills` folders, plugins and packages the terminal or run loaded).
 */
export function skillFiles(variantDir: string | null | undefined, contributions: readonly string[] = [], discovered: readonly string[] = []): Map<string, string> {
  const found = new Map<string, string>()
  const add = (name: string, path: string): void => { if (!found.has(name)) found.set(name, path) }
  const root = variantDir ? join(variantDir, 'skills') : null
  if (root && existsSync(root)) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = join(root, entry.name, 'SKILL.md')
      if (entry.isDirectory() && SKILL_NAME.test(entry.name) && existsSync(path)) add(entry.name, path)
    }
  }
  for (const path of defaultSkillPaths(variantDir, contributions)) add(basename(dirname(path)), path)
  for (const entry of discovered) {
    const path = discoveredFile(entry)
    const name = path && discoveredName(path)
    if (path && name) add(name, path)
  }
  return found
}

/** One skill a session can load, as a `$name` picker lists it. */
export interface SkillListing {
  name: string
  description: string
}

/**
 * The skills a session can load, by the same resolution `skill_load` uses, with the one-line
 * description each declares. A skill with none is described by its name.
 */
export function listSkills(variantDir: string | null | undefined, contributions: readonly string[] = [], discovered: readonly string[] = []): SkillListing[] {
  const listing: SkillListing[] = []
  for (const [name, path] of skillFiles(variantDir, contributions, discovered)) {
    let declared: unknown
    try { declared = parse(readFileSync(path, 'utf8'))?.front.description } catch { /* unreadable: described by its name */ }
    const description = typeof declared === 'string' ? declared.trim().replace(/\s+/g, ' ') : ''
    listing.push({ name, description: description || `the ${name} workflow applies` })
  }
  return listing.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * A skill by folder name: the pinned variant first, then the shipped skills, then the skills the
 * session discovered. The body has its frontmatter removed. Returns null when no skill has that name.
 */
export function readSkillFile(variantDir: string | null | undefined, name: string, contributions: readonly string[] = [], discovered: readonly string[] = []): SkillFile | null {
  const wanted = name.trim().replace(/^skills\//, '').replace(/`/g, '')
  if (!SKILL_NAME.test(wanted)) return null
  const path = skillFiles(variantDir, contributions, discovered).get(wanted)
  if (!path || !statSync(path).isFile()) return null
  const baseDir = dirname(path)
  const scripts = join(baseDir, 'scripts')
  return {
    name: wanted,
    path,
    baseDir,
    body: bodyOf(readFileSync(path, 'utf8')),
    helpers: existsSync(scripts) ? readdirSync(scripts) : []
  }
}
