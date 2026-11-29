// A first variant for a caller that had none, built from what shaped it before harness
// variants existed: its instructions (c1), the rules switched on for it (c2), its memory blocks and
// the person's own block (c3), and the skills switched on for it (c6). Read straight from the
// files an earlier harness left in the data root; nothing there is changed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import * as frontmatter from '../core/frontmatter'
import * as attachments from '../plugins/attachments'
import { isPresetId, type PresetId } from '../presets/presets'
import { PRESET_PROMPTS } from '../presets/prompts'
import { foundationVariant, isSpaceId, normalizeSpaceId, SPACE_IDS, type SpaceId } from '../spaces/foundation'
import * as variants from './store'
import { GUARDRAILS, MEMORY, PI_SURFACE, SYSTEM_PROMPT, TOOL_GUIDANCE, type Variant } from './surface'
import { alwaysOnText, autotrigger, validate } from './variant'

/** What a preset's variant starts with: c1, c2 and c4, from `presets/prompts`. */
export const PRESET_SEED_DEFAULTS: Readonly<Record<PresetId, { instructions: string; guardrails: string; toolGuidance: string }>> = PRESET_PROMPTS

export interface SeedInput {
  /** The caller whose rules, skills and memory blocks to carry over. */
  agentId?: string | null
  projectId?: string | null
  /** The caller's own instructions. */
  instructions?: string
}

function body(text: string): string {
  return (frontmatter.parse(text)?.body ?? text).trim()
}

function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function folders(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith('.')).sort()
  } catch {
    return []
  }
}

/** Where an earlier Wiki kept memory blocks: in place, or where they were moved aside. */
function blocksDir(root: string): string | null {
  if (existsSync(join(root, 'wiki', 'blocks'))) return join(root, 'wiki', 'blocks')
  const moved = folders(join(root, 'legacy')).filter((name) => name.startsWith('wiki-')).reverse()
  for (const name of moved) if (existsSync(join(root, 'legacy', name, 'blocks'))) return join(root, 'legacy', name, 'blocks')
  return null
}

function skillName(stem: string): string {
  return stem.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 64) || 'skill'
}

/** The legacy pieces for a caller, before they are put together. */
export function legacyPieces(root: string, input: SeedInput): { rules: string[]; skills: Record<string, string>; memory: string[] } {
  const choices = attachments.load(root)
  const scope = { agentId: input.agentId ?? null, projectId: input.projectId ?? null }
  const on = (id: string) => attachments.attached(choices, [id], scope, false)

  const rules: string[] = []
  const rulesDir = join(root, 'registry', 'rules')
  for (const name of folders(rulesDir)) {
    const stem = name.replace(/\.md$/, '')
    const path = name.endsWith('.md') ? join(rulesDir, name) : join(rulesDir, name, 'SKILL.md')
    const text = read(path)
    if (text && on(`rules/${stem}`)) rules.push(body(text))
  }

  const skills: Record<string, string> = {}
  const skillsDir = join(root, 'registry', 'skills')
  for (const name of folders(skillsDir)) {
    const stem = name.replace(/\.md$/, '')
    let path = join(skillsDir, name)
    try {
      if (statSync(path).isDirectory()) path = join(path, 'SKILL.md')
    } catch {
      continue
    }
    const text = read(path)
    if (!text || !on(`skills/${stem}`)) continue
    const slug = skillName(stem)
    const parsed = frontmatter.parse(text)
    const description = typeof parsed?.front.description === 'string' && parsed.front.description.trim() ? parsed.front.description.trim() : `the ${slug} workflow applies`
    skills[`skills/${slug}/SKILL.md`] = `---\nname: ${slug}\ndescription: ${description.replace(/\n/g, ' ')}\n---\n${body(text)}\n`
  }

  const memory: string[] = []
  const blocks = blocksDir(root)
  if (blocks) {
    const user = read(join(blocks, 'shared', 'user.md'))
    if (user && body(user)) memory.push(`## About the person\n\n${body(user)}`)
    if (input.agentId && /^[A-Za-z0-9_-]+$/.test(input.agentId)) {
      for (const [file, title] of [['persona.md', 'Persona'], ['notes.md', 'Notes']] as const) {
        const text = read(join(blocks, 'agents', input.agentId, file))
        if (text && body(text)) memory.push(`## ${title}\n\n${body(text)}`)
      }
    }
  }
  return { rules, skills, memory }
}

export function normalizePresetScope(id: string | null | undefined): PresetId | null {
  if (!id) return null
  if (isPresetId(id)) return id
  if (id.startsWith('preset-')) {
    const suffix = id.slice('preset-'.length)
    if (isPresetId(suffix)) return suffix
  }
  return null
}

/**
 * Builds a valid seed variant. Rules become guardrails, blocks become memory, and every skill gets a
 * trigger line. When the always-on text would be over the cap, memory is shortened first, then
 * guardrails; nothing else is dropped.
 */
export function seedVariant(root: string, input: SeedInput): Variant {
  const pieces = legacyPieces(root, input)
  const presetId = normalizePresetScope(input.agentId)
  const presetDefaults = presetId ? PRESET_SEED_DEFAULTS[presetId] : null
  const instructions = (input.instructions ?? '').trim() || presetDefaults?.instructions || ''
  const guardrails = [...(presetDefaults?.guardrails ? [presetDefaults.guardrails] : []), ...pieces.rules]
  const space = normalizeSpaceId(input.agentId)
  const variant: Variant = {
    // A space's agent starts from its Foundation's files, including its plugin choices.
    ...(space && isSpaceId(input.agentId) ? foundationVariant(space) : {}),
    [SYSTEM_PROMPT]: instructions ? `${instructions}\n` : '',
    [GUARDRAILS]: guardrails.length ? `${guardrails.join('\n\n')}\n` : '',
    [MEMORY]: pieces.memory.length ? `${pieces.memory.join('\n\n')}\n` : '',
    [TOOL_GUIDANCE]: presetDefaults?.toolGuidance ? `${presetDefaults.toolGuidance}\n` : '',
    ...pieces.skills
  }
  const cap = PI_SURFACE.alwaysOnMax - 2_000
  for (const rel of [MEMORY, GUARDRAILS, SYSTEM_PROMPT]) {
    const over = alwaysOnText(PI_SURFACE, variant).length - cap
    if (over > 0) variant[rel] = `${variant[rel]!.slice(0, Math.max(0, variant[rel]!.length - over - 40)).trimEnd()}\n\n(Shortened when this harness was created.)\n`
  }
  autotrigger(PI_SURFACE, variant)
  validate(PI_SURFACE, variant, { compileScripts: false })
  return variant
}

/** Seeds each space's own scope when it has no version yet. A space's first version inherits its Foundation. */
export function seedPresetVariants(root: string): void {
  for (const space of SPACE_IDS) {
    if (!variants.head(root, space)) variants.seed(root, space, seedVariant(root, { agentId: space }), `Initial ${space} agent`)
  }
}

/**
 * Makes a space's c1, c2 and c4 inherit the Foundation again, as a new version; every other
 * component is kept. Nothing is lost: `variants.restore` returns to the version it replaced.
 */
export function resetPresetVariant(root: string, preset: PresetId, note = `Reset ${preset} prompt to the Foundation`): { fingerprint: string; changed: boolean } {
  const space = normalizeSpaceId(preset) ?? 'chat'
  const current = variants.headVariant(root, space)
  if (!current) {
    variants.seed(root, space, seedVariant(root, { agentId: space }), `Initial ${space} agent`)
    return { fingerprint: variants.head(root, space)!.fingerprint, changed: true }
  }
  const defaults = foundationVariant(space)
  const next: Variant = { ...current.variant, [SYSTEM_PROMPT]: defaults[SYSTEM_PROMPT]!, [GUARDRAILS]: defaults[GUARDRAILS]!, [TOOL_GUIDANCE]: defaults[TOOL_GUIDANCE]! }
  const record = variants.commit(root, space, next, { kind: 'edit', note, components: ['c1', 'c2', 'c4'] })
  return { fingerprint: record.fingerprint, changed: record.fingerprint !== current.fingerprint }
}

/** Text the Harness itself wrote into a space's scope: a seed, or an automatic preset refresh or reset. */
function harnessWritten(source: variants.VersionSource, space: string): boolean {
  if (source.kind === 'seed') return true
  if (source.kind !== 'edit') return false
  const note = source.note ?? ''
  return note === `Updated the ${space} preset prompt` || note === `Reset ${space} prompt to the preset default`
}

/**
 * Turns each space scope whose head is a full copy into an overlay, once (fv-06). A c1, c2 or c4
 * still holding the newest text the Harness wrote becomes inherited, so it follows releases again;
 * anything the person changed stays pinned, with that Harness text as its base. The migration is a
 * version of its own (`migrate`), so restoring the version before it gives back the old fingerprint.
 */
export function migrateSpaceScopes(root: string): SpaceId[] {
  const migrated: SpaceId[] = []
  for (const space of SPACE_IDS) {
    const current = variants.head(root, space)
    if (!current || variants.versionRecord(root, space, current.fingerprint)?.format === 2) continue
    const tree = variants.readVersion(root, space, current.fingerprint)
    const history = variants.lineage(root, space)
    if (history.some(({ source }) => source.kind === 'migrate')) continue
    const written = history.find((entry) => harnessWritten(entry.source, space))
    const harnessText = written ? variants.readVersion(root, space, written.fingerprint) : null
    const defaults = foundationVariant(space)
    const next: Variant = { ...tree }
    const bases: Record<string, string> = {}
    for (const rel of [SYSTEM_PROMPT, GUARDRAILS, TOOL_GUIDANCE]) {
      const own = tree[rel] ?? ''
      if (harnessText && own === (harnessText[rel] ?? '')) next[rel] = defaults[rel]!
      else if (harnessText?.[rel] !== undefined && own !== defaults[rel]) bases[rel] = harnessText[rel]!
    }
    try {
      variants.commit(root, space, next, { kind: 'migrate', from: current.fingerprint, note: `Moved the ${space} agent onto its Foundation` }, { bases, validate: { compileScripts: false } })
      migrated.push(space)
    } catch {
      // A head that cannot become a valid overlay stays a full copy and keeps running as before.
    }
  }
  return migrated
}
