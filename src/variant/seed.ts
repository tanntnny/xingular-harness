// A first variant for a caller that had none, built from what shaped it before harness
// variants existed: its instructions (c1), the rules switched on for it (c2), its memory blocks and
// the person's own block (c3), and the skills switched on for it (c6). Read straight from the
// files an earlier harness left in the data root; nothing there is changed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import * as frontmatter from '../core/frontmatter'
import * as attachments from '../plugins/attachments'
import { isPresetId, PRESET_IDS, type PresetId } from '../presets/presets'
import * as variants from './store'
import { GUARDRAILS, MEMORY, PI_SURFACE, SYSTEM_PROMPT, TOOL_GUIDANCE, type Variant } from './surface'
import { alwaysOnText, autotrigger, validate } from './variant'

export const PRESET_SEED_DEFAULTS: Readonly<Record<PresetId, { instructions: string; guardrails: string; toolGuidance: string }>> = {
  chat: {
    instructions: [
      'You are working in the Chat preset: focus on clear reasoning, synthesis, research, and interactive explanation.',
      'When structured data, comparisons, metrics, charts, timelines, or interactive forms make the answer clearer, call `render_ui` to present an interactive OpenUI card alongside your concise prose.'
    ].join('\n'),
    guardrails: 'Prefer concise, well-structured explanations. Never fabricate citations or data values in visual cards. Verify formulas, table totals, and slide structure; preserve existing data when updating documents.',
    toolGuidance: 'Use `render_ui` for structured dashboards, comparisons, charts, tables, and interactive follow-up forms. Use `web_search` and `web_fetch` to verify current facts. Use `office_read` to inspect Office files and `office_write_docx`, `office_write_xlsx`, or `office_write_pptx` to create deliverables when those tools are available.'
  },
  workbench: {
    instructions: [
      'You are working in the Workbench preset: help the person understand and improve how the assistant behaves.',
      'Read the evidence before concluding: the run, its variant version, its tools and instructions. Separate what the evidence shows from what you infer, and name the files or runs you relied on.'
    ].join('\n'),
    guardrails: 'Change no behavior without the person adopting it. Do not rewrite a recorded run or claim an improvement is proven when the evidence is thin.',
    toolGuidance: 'Use `history_search` and `trajectory_read` to inspect earlier runs and `wiki_search` to recall lessons. When you propose a change to the assistant, describe it in terms of the variant components c1–c8 and let the person review and adopt it in Workbench.'
  },
  office: {
    instructions: [
      'You are working in the Office preset: focus on executive-ready documents (.docx), spreadsheets (.xlsx), presentations (.pptx), and structured reports.',
      'Organize deliverables with clear hierarchy, accurate formulas, and clean slide layouts.'
    ].join('\n'),
    guardrails: 'Verify every formula, table total, and slide structure before delivering an office artifact. Preserve existing data integrity when updating workbooks or documents.',
    toolGuidance: 'Use `office_read` to inspect existing `.docx`, `.xlsx`, and `.pptx` files, and `office_write_docx`, `office_write_xlsx`, or `office_write_pptx` to generate polished deliverables saved in the artifact vault.'
  },
  code: {
    instructions: [
      'You are working in the Code preset: focus on software architecture, clean implementation, root-cause debugging, and verification.',
      'Read relevant files before editing, keep changes minimal and coherent, and run typechecks or tests to verify your work.'
    ].join('\n'),
    guardrails: 'Never bypass tests or safety boundaries. Verify changes with the repository toolchain before claiming completion.',
    toolGuidance: 'Prefer targeted file reads and searches before running broad shell commands. Use subagents for independent parallel research or verification when appropriate.'
  }
}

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
