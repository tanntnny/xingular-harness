// What reaches one caller: every prompt section, tool, skill, connection and extension, each
// attributed to the plugin it comes from. Anything no plugin accounts for is reported, so a new
// source of model-visible text cannot appear without showing up here.
import { readFileSync } from 'node:fs'

import type { HarnessEnv } from '../core/env'
import { charCount } from '../core/text'
import { allowed } from '../mcp/connections'
import type { Connection } from '../mcp/types'
import type { CallerContext } from '../core/caller'
import { BUILT_IN_DYNAMIC, compile, toolGroups, type Launch } from '../prompt/compile'
import type { Materialised } from '../variant/materialise'
import { ASK_USER } from '../tools/askUser'
import { TODO_WRITE } from '../tools/todo'
import { NEXT_STEPS } from '../tools/nextSteps'
import { DEFAULT_TOOL_NAMES } from '../tools/definitions'
import { VARIANT_PLUGIN } from './builtin'
import type { Contribution, Inventory, InventoryItem, Plugin, PluginDescriptor } from './types'

export interface InventoryInput {
  env: HarnessEnv
  context: CallerContext
  /** What the application adds to the prompt for this caller, as it would for a session. */
  launch: Launch
  /** The tools the caller has switched on, as a session's `allow` list. */
  tools: readonly string[]
  /** Whether the caller gets the connected-apps tools. */
  connections: boolean
  plugins: readonly Plugin[]
  descriptors: readonly PluginDescriptor[]
  saved: readonly Connection[]
  /** The variant the caller runs, when it has one. */
  variant?: Materialised | null
}

const size = (path: string | null): number | null => {
  if (!path) return null
  try {
    return charCount(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function inventory(input: InventoryInput): Inventory {
  const { env, context, launch, descriptors } = input
  const items: InventoryItem[] = []
  const unattributed: Inventory['unattributed'] = []
  const item = (pluginId: string, kind: InventoryItem['kind'], name: string, delivery: InventoryItem['delivery'], chars: number | null, rest: Partial<InventoryItem> = {}): void => {
    items.push({ pluginId, contributionId: null, kind, name, delivery, chars, cut: false, ...rest })
  }

  const pack = compile(env, context, launch, input.variant ?? null)
  const dynamic = new Set([...BUILT_IN_DYNAMIC.map((entry) => entry.id), ...(launch.sections ?? []).filter((section) => section.dynamic).map((section) => section.id)])
  let systemChars = 0
  let contextChars = 0

  for (const section of pack.sections) {
    const delivery = dynamic.has(section.id) ? 'context' : 'system'
    if (delivery === 'context') contextChars += section.size
    else systemChars += section.size
    if (section.id === 'tools') {
      // One paragraph per tool group; each belongs to the plugin that provides the group.
      for (const group of toolGroups(context, launch)) {
        if (!group.guidance) continue
        const plugin = descriptors.find((descriptor) => descriptor.toolGroups?.includes(group.group))
        if (!plugin) unattributed.push({ kind: 'toolGroup', id: group.group })
        item(plugin?.id ?? '', 'instruction', `Tool guidance: ${group.group}`, delivery, charCount(group.guidance), { cut: section.cut })
      }
      continue
    }
    const plugin = descriptors.find((descriptor) => descriptor.sections?.some((declared) => declared.id === section.id))
    if (!plugin) unattributed.push({ kind: 'section', id: section.id })
    const name = plugin?.sections?.find((declared) => declared.id === section.id)?.name ?? section.title
    item(plugin?.id ?? '', 'instruction', name, delivery, section.size, { contributionId: plugin ? `${plugin.id}/instruction/${name}` : null, cut: section.cut })
  }

  // The variant's skills are loaded only when used; its plugins run in the tool loop.
  const variant = input.variant ?? null
  if (variant) {
    for (const rel of Object.keys(variant.files).filter((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path)).sort()) {
      const name = rel.split('/')[1]!
      item(VARIANT_PLUGIN.id, 'skill', name, 'on-demand', charCount(variant.files[rel]!), { contributionId: `${VARIANT_PLUGIN.id}/skill/${name}` })
    }
    for (const path of variant.extensionPaths) {
      const name = path.split('/').pop()!
      item(VARIANT_PLUGIN.id, 'code', name, 'code', size(path), { contributionId: `${VARIANT_PLUGIN.id}/code/${name}` })
    }
  }

  const names = [...input.tools]
  const extensionToolNames = new Set(input.plugins.filter((plugin) => ['project', 'package', 'shared', 'home'].includes(plugin.source)).flatMap((plugin) => plugin.contributions.filter((entry) => entry.kind === 'tool' && entry.state === 'on').map((entry) => entry.name)))
  for (const name of [ASK_USER, TODO_WRITE, NEXT_STEPS, ...DEFAULT_TOOL_NAMES, ...(input.connections ? ['mcp_list_tools', 'mcp_call_tool'] : [])]) if (!names.includes(name)) names.push(name)
  for (const name of names) {
    if (extensionToolNames.has(name)) continue
    const plugin = descriptors.find((descriptor) => descriptor.tools?.some((tool) => tool.name === name))
    if (!plugin) unattributed.push({ kind: 'tool', id: name })
    item(plugin?.id ?? '', 'tool', name, 'tool', null, { contributionId: plugin ? `${plugin.id}/tool/${name}` : null })
  }

  if (input.connections) {
    for (const connection of input.saved.filter((candidate) => allowed(candidate, { agentId: context.agentId ?? null, projectId: context.projectId ?? null }))) {
      item('connected-apps', 'connection', connection.name || connection.id, 'tool', null, { contributionId: `connected-apps/connection/${connection.id}` })
    }
  }

  // What the harness found on disk and lets load. The pi command's own extensions load in no
  // Xingular session, so a terminal and a host have the same (PROP-0039).
  const delivered: Record<Contribution['kind'], InventoryItem['delivery']> = { code: 'code', skill: 'on-demand', command: 'on-demand', agent: 'on-demand', instruction: 'system', theme: 'code', tool: 'tool', connection: 'tool' }
  const terminal = context.surface === 'cli'
  for (const plugin of input.plugins) {
    if (!['project', 'package', 'shared', 'home'].includes(plugin.source)) continue
    for (const found of plugin.contributions) {
      if (found.state !== 'on' || (found.kind === 'theme' && !terminal)) continue
      item(plugin.id, found.kind, found.name, found.background ? 'background' : delivered[found.kind], ['instruction', 'skill', 'command'].includes(found.kind) ? size(found.path) : null, { contributionId: found.id })
    }
  }
  // The harness's own switched-on extensions.
  for (const plugin of input.plugins) {
    if (plugin.source !== 'builtin') continue
    for (const own of plugin.contributions) {
      if (own.state !== 'on') continue
      if (own.kind === 'code') item(plugin.id, 'code', own.name, 'code', null, { contributionId: own.id })
      if (own.kind === 'skill' && !variant?.files[`skills/${own.name}/SKILL.md`]) item(plugin.id, 'skill', own.name, 'on-demand', size(own.path), { contributionId: own.id })
    }
  }
  item('pi', 'instruction', 'Base prompt', 'system', null)

  const used = new Set(items.map((entry) => entry.pluginId))
  return { plugins: input.plugins.filter((plugin) => used.has(plugin.id)), others: input.plugins.filter((plugin) => !used.has(plugin.id)), items, unattributed, systemChars, contextChars }
}
