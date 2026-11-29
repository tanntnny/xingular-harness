// What an agent gives the model, for any build, in the four groups it is delivered in
// (specs/agent-inspection). Read-only: it compiles the prompt a session on that build would get and
// attributes every part to the Foundation, the Variation (with its component), the App or a plugin.
import { Type } from 'typebox'

import type { Harness } from '../harness'
import { inspectPreset, type InspectInput, type InspectSection, type PresetInspection } from '../presets/inspect'
import { BUILTIN_PLUGIN_REGISTRY } from '../plugins/builtin'
import { HARNESS_TOOLS } from '../tools/definitions'
import type { ToolSpec } from '../tools/types'
import * as variants from '../variant/store'
import { foundationDefaults, foundationRelease, normalizeSpaceId, type SpaceId } from './foundation'

export type Owner = 'foundation' | 'variation' | 'app' | 'plugin'

export interface AgentRow extends InspectSection {
  /** Who owns this part, in Bench's words. */
  part: Owner
  /** c1..c8 for a Variation part. */
  component: string | null
  /** For a Variation part: inherited, pinned, removed or base changed. */
  state: variants.FileState | null
}

export interface ToolRow {
  name: string
  group: string
  pluginId: string | null
  description: string | null
  /** The tool's input schema, when it can be read without a run. */
  schema: unknown
  /** Whether a call asks the person first by default. */
  approval: boolean
}

export interface IndexRow {
  kind: 'skill' | 'subagent'
  name: string
  description: string
}

export interface AgentInspection extends PresetInspection {
  agent: { space: SpaceId; scope: string; version: string; profile: string | null }
  foundation: { release: string; defaults: string; current: boolean; note: string | null }
  groups: {
    system: AgentRow[]
    context: AgentRow[]
    tools: ToolRow[]
    index: IndexRow[]
  }
  needsRebase: string | null
}

export interface AgentInspectInput extends Omit<InspectInput, 'preset'> {
  space?: string | null
  scope?: string | null
  version?: string | null
  /** The Foundation defaults a build recorded, to inspect it as it ran. */
  defaults?: string | null
  /** A subagent profile to inspect as its child run would see it. */
  profile?: string | null
}

const PART: Record<InspectSection['owner'], Owner> = { base: 'foundation', preset: 'foundation', variant: 'variation', application: 'app', plugin: 'plugin' }
const GATED = new Set(['bash', 'write', 'edit', 'office_write_docx', 'office_write_xlsx', 'office_write_pptx', 'mcp_call_tool'])
const NATIVE: Record<string, string> = {
  read: 'Read a file.', write: 'Write a file.', edit: 'Edit a file by replacing text.', bash: 'Run a shell command.',
  grep: 'Search file contents.', find: 'Find files by name.', ls: 'List a folder.'
}

/** Tool specs the built-in plugins would build, read without a run; a module that needs a live run is skipped. */
function builtinSpecs(harness: Harness, tools: readonly string[]): Map<string, ToolSpec> {
  const out = new Map<string, ToolSpec>()
  const stub = new Proxy({}, { get: () => () => undefined })
  for (const module of BUILTIN_PLUGIN_REGISTRY.modules) {
    if (!module.tools) continue
    try {
      const specs = module.tools({
        env: harness.env, caller: { actor: 'Code' }, variantDir: null, builtinContributions: [], skillPaths: [], run: stub as never, runId: 'inspect',
        allowedTools: tools, harnessTools: true, subagents: stub as never, sessionName: { name: 'session_name', label: '', description: '', parameters: () => ({}), execute: async () => '' }
      } as never)
      for (const spec of specs) if (!out.has(spec.name)) out.set(spec.name, spec)
    } catch {
      // This module builds its tools only inside a run; its rows keep their declared description.
    }
  }
  return out
}

function schemaOf(spec: ToolSpec | undefined): unknown {
  if (!spec) return null
  try {
    return spec.parameters(Type)
  } catch {
    return null
  }
}

/** Inspects any space's agent, a fork, or a subagent profile at any build. */
export async function inspectAgent(harness: Harness, input: AgentInspectInput): Promise<AgentInspection> {
  const root = harness.env.root
  const scope = input.scope ?? normalizeSpaceId(input.space ?? null)
  if (!scope) throw new Error('Name a space or an agent scope.')
  const space = variants.spaceOf(root, scope) ?? normalizeSpaceId(input.space ?? null)
  if (!space) throw new Error(`The agent '${scope}' belongs to no space.`)
  const version = input.version ? variants.resolveRef(root, scope, input.version) : null
  const base = await inspectPreset(harness, { ...input, preset: space, scope, version, defaults: input.defaults ?? null, profile: input.profile ?? null })
  const fp = base.variant.fingerprint
  const states = new Map(variants.fileStates(root, scope, fp).map((entry) => [entry.path, entry.state]))
  const rows = base.sections.map((section): AgentRow => {
    const part = PART[section.owner]
    const state = part === 'variation' && section.edit ? (states.get(section.edit.path) ?? (section.edit.path.endsWith('/') ? null : 'inherited')) : null
    return { ...section, part, component: part === 'variation' ? section.edit?.component ?? null : null, state }
  })
  const declared = new Map<string, { description: string; pluginId: string }>()
  for (const descriptor of harness.descriptors) for (const tool of descriptor.tools ?? []) if (!declared.has(tool.name)) declared.set(tool.name, { description: tool.description ?? '', pluginId: descriptor.id })
  const own = new Map(HARNESS_TOOLS.map((tool) => [tool.name, tool]))
  const specs = builtinSpecs(harness, base.tools.map((tool) => tool.name))
  const tools: ToolRow[] = base.tools.map((tool) => {
    const spec = specs.get(tool.name)
    const definition = own.get(tool.name)
    return {
      name: tool.name,
      group: tool.group,
      pluginId: tool.pluginId ?? declared.get(tool.name)?.pluginId ?? null,
      description: definition?.description ?? spec?.description ?? declared.get(tool.name)?.description ?? NATIVE[tool.name] ?? null,
      schema: definition?.parameters ?? schemaOf(spec),
      approval: GATED.has(tool.name)
    }
  })
  const files = variants.readVersion(root, scope, fp)
  const index: IndexRow[] = []
  for (const [rel, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(rel)
    const subagent = /^sub_agents\/([^/]+)\/AGENT\.md$/.exec(rel)
    const description = /^description:\s*(.+)$/m.exec(text.slice(0, 600))?.[1]?.trim() ?? ''
    if (skill) index.push({ kind: 'skill', name: skill[1]!, description })
    if (subagent) index.push({ kind: 'subagent', name: subagent[1]!, description })
  }
  for (const profile of base.profiles ?? []) if (!index.some((row) => row.kind === 'subagent' && row.name === profile.name)) index.push({ kind: 'subagent', name: profile.name, description: profile.description })
  const current = foundationDefaults(space)
  const asked = input.defaults ?? null
  const stillHas = !asked || asked === current || base.foundationBuilt === asked
  return {
    ...base,
    agent: { space, scope, version: fp, profile: input.profile ?? null },
    foundation: {
      release: foundationRelease(), defaults: stillHas && asked ? asked : current, current: stillHas,
      note: stillHas ? null : 'This build ran on an earlier Foundation that this release no longer has; it is shown with today\'s Foundation.'
    },
    groups: { system: rows.filter((row) => row.delivery === 'system'), context: rows.filter((row) => row.delivery === 'context'), tools, index },
    needsRebase: base.needsRebase ?? null
  }
}
