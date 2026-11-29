// What a preset tells the model, section by section, with the owner of each part. Read-only: it
// compiles the prompt a new session in this preset would get and attributes every piece, so a
// person can see the real text, who wrote it, and which part they may edit. A host passes the
// launch and tools it would send for a real turn; without them the terminal's defaults apply.
import type { CallerContext } from '../core/caller'
import type { Harness } from '../harness'
import { inventoryFor, type PluginScope } from '../plugins/api'
import { APPROVAL_GUIDANCE, NATIVE_GROUP, sessionLaunch, toolGroups, type Launch, type Section } from '../prompt/compile'
import { tokensOf } from '../context/attribution'
import { ASK_USER } from '../tools/askUser'
import { DEFAULT_TOOL_NAMES } from '../tools/definitions'
import { TODO_WRITE } from '../tools/todo'
import { NEXT_STEPS } from '../tools/nextSteps'
import { SESSION_NAME } from '../tools/sessionName'
import * as variants from '../variant/store'
import { materialise } from '../variant/materialise'
import { GUARDRAILS, MEMORY, PI_SURFACE, SYSTEM_PROMPT, TOOL_GUIDANCE } from '../variant/surface'
import { invalid } from '../core/errors'
import { listProfiles, resolveProfile } from '../agents/profiles'
import { narrowForProfile } from '../agents/narrow'
import { normalizeSpaceId } from '../spaces/foundation'
import { parsePresetId, PRESETS, type PresetSpec } from './presets'
import { presetTools } from './tools'

export type SectionOwner = 'base' | 'preset' | 'variant' | 'application' | 'plugin'

export interface InspectInput extends PluginScope {
  preset: string
  /** The agent to inspect: the space's own scope by default, or a fork. */
  scope?: string | null
  /** A version, tag or draft of that scope; the head by default. */
  version?: string | null
  /** The Foundation defaults a build recorded, to read it as it ran when this release still has it. */
  defaults?: string | null
  /** A subagent profile, inspected as its child run sees it. */
  profile?: string | null
  model?: string | null
  context?: CallerContext
  launch?: Launch
  tools?: string[]
  connections?: boolean
}

export interface InspectSection {
  id: string
  title: string
  body: string
  chars: number
  tokens: number
  budget: number | null
  cut: boolean
  /** `system` is the stable prefix; `context` is delivered as an update with a request. */
  delivery: 'system' | 'context'
  owner: SectionOwner
  pluginId: string | null
  /** The variant component that holds this text, when a person may edit it. */
  edit: { component: string; path: string } | null
}

export interface PresetInspection {
  preset: PresetSpec
  variant: {
    scope: string
    fingerprint: string
    source: string
    note: string | null
    createdAt: string | null
    tags: string[]
    versions: number
  }
  sections: InspectSection[]
  /** The exact system prompt a new session in this preset starts with. */
  prompt: { text: string; chars: number; tokens: number }
  tools: { name: string; group: string; pluginId: string | null }[]
  plugins: { reaching: string[]; others: string[] }
  totals: Record<SectionOwner, { chars: number; tokens: number }>
  alwaysOnMax: number
  /** The subagent profiles this agent may spawn. */
  profiles?: { name: string; description: string; source: string }[]
  /** The Foundation defaults the inspected build was resolved for. */
  foundationBuilt?: string | null
  /** Set when the head no longer builds with this Foundation. */
  needsRebase?: string | null
}

const BASE_SECTIONS = new Set(['harness-identity', 'autonomy', 'personality', 'permission', 'steering', 'writing', 'working-folder', 'reporting', 'session-state', 'references', 'required-skills', 'wiki'])
const VARIANT_FILES: Record<string, { component: string; path: string }> = {
  system: { component: 'c1', path: SYSTEM_PROMPT },
  guardrails: { component: 'c2', path: GUARDRAILS },
  memory: { component: 'c3', path: MEMORY },
  subagents: { component: 'c5', path: 'sub_agents/' },
  scripts: { component: 'c7', path: 'scripts/' }
}
const C4 = { component: 'c4', path: TOOL_GUIDANCE }

/** The tools a preset's session has when the host names none: the terminal's own. */
export function defaultTools(preset: string): string[] {
  return [...new Set([...NATIVE_GROUP, ...DEFAULT_TOOL_NAMES, ASK_USER, TODO_WRITE, NEXT_STEPS, SESSION_NAME, 'mcp_list_tools', 'mcp_call_tool', ...presetTools(preset), ...(preset === 'code' ? ['spawn_subagent'] : [])])]
}

const row = (section: Pick<Section, 'id' | 'title' | 'body' | 'budget' | 'cut'>, extra: Pick<InspectSection, 'delivery' | 'owner' | 'pluginId' | 'edit'>): InspectSection => ({
  id: section.id,
  title: section.title,
  body: section.body,
  chars: section.body.length,
  tokens: tokensOf(section.body.length),
  budget: section.budget || null,
  cut: section.cut,
  ...extra
})

export async function inspectPreset(harness: Harness, input: InspectInput): Promise<PresetInspection> {
  const presetId = normalizeSpaceId(parsePresetId(input.preset)) ?? 'chat'
  const scope = input.scope ?? presetId
  const { env } = harness
  const root = env.root
  const context: CallerContext = input.context ?? { actor: 'Code', projectId: input.projectId ?? null }
  let tools = input.tools ?? defaultTools(presetId)
  let launch: Launch = { ...input.launch, tools, standard: input.launch?.standard === null ? null : input.launch?.standard ?? { cwd: input.cwd ?? process.cwd(), preset: presetId }, model: input.model ?? input.launch?.model ?? null }
  let choice: { scope: string; version?: string | null; defaults?: string | null } | null = { scope, version: input.version ?? null, defaults: input.defaults ?? null }
  if (input.profile) {
    // A subagent profile reads as its child run: the parent's tools narrowed, its role section, and
    // the parent's variant unless it pins another one or none (inspect-03).
    const profile = resolveProfile(root, input.cwd ?? null, input.profile)
    if (!profile) throw invalid(`There is no agent profile named ${input.profile}.`)
    if (profile.source === 'variant' || profile.variant === 'none') choice = null
    else if (profile.variant) choice = { scope: profile.variant.scope, version: profile.variant.version ?? null }
    tools = narrowForProfile({ version: 1, tools, connectors: [], contributions: [] }, profile, undefined, harness.descriptors).capabilities.tools
    launch = { ...launch, tools, sections: [...(launch.sections ?? []).filter((section) => section.id !== 'subagent'), { id: 'subagent', title: `Your role: ${profile.name}`, body: profile.instructions || profile.description, budget: 16_000, order: 22 }] }
  }
  // Reading a space the harness has not seeded yet seeds it, as a first session would.
  const variant = materialise(root, choice ?? { scope: presetId }, { trust: harness.trust, subagents: tools.includes('spawn_subagent') })
  const { system, pack } = sessionLaunch(env, context, launch, null, variant)
  const systemIds = new Set(pack.delivery?.systemSectionIds ?? [])
  const hostIds = new Set((launch.sections ?? []).map((section) => section.id))
  const descriptors = harness.descriptors
  const pluginOfSection = (id: string): string | null => descriptors.find((descriptor) => descriptor.sections?.some((declared) => declared.id === id))?.id ?? null
  const pluginOfGroup = (group: string): string | null => descriptors.find((descriptor) => descriptor.toolGroups?.includes(group))?.id ?? null
  const hostGroups = new Set((launch.toolGroups ?? []).map((group) => group.group))

  const sections: InspectSection[] = []
  for (const section of pack.sections) {
    const delivery = systemIds.has(section.id) ? 'system' : 'context'
    if (section.id === 'tools') {
      // One row per paragraph, so each is attributed to what wrote it.
      sections.push(row({ id: 'tools-approvals', title: 'Tools: approvals', body: APPROVAL_GUIDANCE, budget: 0, cut: false }, { delivery, owner: 'base', pluginId: null, edit: null }))
      for (const group of toolGroups(context, launch, root)) {
        if (!group.guidance) continue
        const plugin = pluginOfGroup(group.group)
        const owner: SectionOwner = hostGroups.has(group.group) ? 'application' : plugin ? 'plugin' : 'base'
        sections.push(row({ id: `tools-${group.group.toLowerCase()}`, title: `Tools: ${group.group}`, body: group.guidance, budget: 0, cut: section.cut }, { delivery, owner, pluginId: plugin, edit: null }))
      }
      if (variant.toolGuidance) sections.push(row({ id: 'tool-guidance', title: 'Tool guidance (c4)', body: variant.toolGuidance, budget: 0, cut: false }, { delivery, owner: 'variant', pluginId: null, edit: C4 }))
      continue
    }
    const fromVariant = section.sources.some((source) => source.kind === 'variant') && VARIANT_FILES[section.id]
    const plugin = pluginOfSection(section.id)
    const extra: Pick<InspectSection, 'delivery' | 'owner' | 'pluginId' | 'edit'> = section.id === 'role'
      ? { delivery, owner: 'preset', pluginId: null, edit: null }
      : fromVariant ? { delivery, owner: 'variant', pluginId: null, edit: VARIANT_FILES[section.id]! }
        : hostIds.has(section.id) ? { delivery, owner: plugin ? 'plugin' : 'application', pluginId: plugin, edit: null }
          : BASE_SECTIONS.has(section.id) ? { delivery, owner: 'base', pluginId: null, edit: null }
            : { delivery, owner: plugin ? 'plugin' : 'application', pluginId: plugin, edit: null }
    sections.push(row(section, extra))
  }

  const inventory = await inventoryFor(harness, { cwd: input.cwd, accountId: input.accountId, projectId: input.projectId, agentId: input.agentId, context, launch, tools, connections: input.connections, variant: choice ?? { scope: presetId } })
  const groupOf = new Map<string, string>()
  for (const group of pack.toolGroups) for (const name of group.tools) groupOf.set(name, group.group)
  const toolRows = tools.map((name) => ({ name, group: groupOf.get(name) ?? 'Other', pluginId: descriptors.find((descriptor) => descriptor.tools?.some((tool) => tool.name === name))?.id ?? null }))

  const totals = Object.fromEntries((['base', 'preset', 'variant', 'application', 'plugin'] as const).map((owner) => [owner, { chars: 0, tokens: 0 }])) as PresetInspection['totals']
  for (const section of sections) {
    if (section.delivery !== 'system') continue
    totals[section.owner].chars += section.chars
    totals[section.owner].tokens += section.tokens
  }
  const inspectedScope = variant.scope ?? scope
  const fingerprint = variant.fingerprint
  const record = variants.versionRecord(root, inspectedScope, fingerprint)
  const lineage = variants.lineage(root, inspectedScope)
  const profiles = listProfiles(root, input.cwd ?? null, variant.dir).profiles.map((profile) => ({ name: profile.name, description: profile.description, source: profile.source }))
  return {
    preset: PRESETS[presetId],
    variant: {
      scope: inspectedScope,
      fingerprint,
      source: record?.source.kind ?? 'seed',
      note: record?.source.note ?? null,
      createdAt: record?.createdAt ?? null,
      tags: lineage.find((entry) => entry.fingerprint === fingerprint)?.tags ?? [],
      versions: lineage.length
    },
    profiles,
    foundationBuilt: variant.build?.foundationDefaults ?? null,
    needsRebase: variant.needsRebase,
    sections,
    prompt: { text: system, chars: system.length, tokens: tokensOf(system.length) },
    tools: toolRows,
    plugins: { reaching: inventory.plugins.map((plugin) => plugin.id), others: inventory.others.map((plugin) => plugin.id) },
    totals,
    alwaysOnMax: PI_SURFACE.alwaysOnMax
  }
}
