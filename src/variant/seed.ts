// A first variant for a caller that had none, built from what shaped it before harness
// variants existed: its instructions (c1), the rules switched on for it (c2), its memory blocks and
// the person's own block (c3), and the skills switched on for it (c6). Read straight from the
// files an earlier harness left in the data root; nothing there is changed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import * as frontmatter from '../core/frontmatter'
import * as attachments from '../plugins/attachments'
import { isPresetId, PRESET_IDS, type PresetId } from '../presets/presets'
import { PRESET_PROMPTS } from '../presets/prompts'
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
  const variant: Variant = {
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

/** Seeds selectable preset scopes only when no version already exists. Legacy scopes are untouched. */
export function seedPresetVariants(root: string): void {
  for (const preset of PRESET_IDS) {
    if (!variants.head(root, preset)) {
      variants.seed(root, preset, seedVariant(root, { agentId: preset }), `Initial ${preset} preset variant`)
    }
  }
}

/**
 * Puts a preset's own c1, c2 and c4 back as a new version; every other component is kept. Nothing
 * is lost: `variants.restore` returns to the version it replaced.
 */
export function resetPresetVariant(root: string, preset: PresetId, note = `Reset ${preset} prompt to the preset default`): { fingerprint: string; changed: boolean } {
  const defaults = PRESET_SEED_DEFAULTS[preset]
  const current = variants.headVariant(root, preset)
  if (!current) {
    variants.seed(root, preset, seedVariant(root, { agentId: preset }), `Initial ${preset} preset variant`)
    return { fingerprint: variants.head(root, preset)!.fingerprint, changed: true }
  }
  const next: Variant = {
    ...current.variant,
    [SYSTEM_PROMPT]: `${defaults.instructions}\n`,
    [GUARDRAILS]: `${defaults.guardrails}\n`,
    [TOOL_GUIDANCE]: `${defaults.toolGuidance}\n`
  }
  autotrigger(PI_SURFACE, next)
  validate(PI_SURFACE, next, { compileScripts: false })
  if (variants.fingerprint(next) === current.fingerprint) return { fingerprint: current.fingerprint, changed: false }
  const record = variants.commit(root, preset, next, { kind: 'edit', note, components: ['c1', 'c2', 'c4'] })
  return { fingerprint: record.fingerprint, changed: true }
}

/** Whether a scope still holds only the version the harness first seeded for it. */
export function isUntouchedSeed(root: string, scope: string): boolean {
  const entries = variants.lineage(root, scope)
  return entries.length === 1 && entries[0]!.source.kind === 'seed' && variants.head(root, scope)?.fingerprint === entries[0]!.fingerprint
}

/** Brings presets that were never edited up to the current preset prompts. Edited ones are left alone. */
export function upgradeUntouchedPresets(root: string): PresetId[] {
  const upgraded: PresetId[] = []
  for (const preset of PRESET_IDS) {
    if (!isUntouchedSeed(root, preset)) continue
    if (resetPresetVariant(root, preset, `Updated the ${preset} preset prompt`).changed) upgraded.push(preset)
  }
  return upgraded
}
