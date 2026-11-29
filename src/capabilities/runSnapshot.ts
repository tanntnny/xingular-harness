import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { HarnessError, invalid } from '../core/errors'
import { readJson, safeId, writeJson } from '../core/fs'
import type { CapabilitySet } from './types'

export interface RunCapabilitySnapshot {
  version: 1
  caller: { agentId: string | null; projectId: string | null }
  tools: string[]
  connectors: string[]
  contributions: string[]
  variantVersion?: string | null
  /** Always written. A record from before the marker is read as unfiltered when it has no contributions, as it behaved then. */
  unfiltered: boolean
}

const path = (root: string, runId: string): string => join(root, 'runs', safeId(runId), 'capabilities.json')

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0))] : []
}

/** Tool names that were renamed; a pinned run keeps the current name so a continuation can use it. */
const RENAMED_TOOLS: Record<string, string> = { checklist_write: 'todo_write' }

function tools(value: unknown): string[] {
  return [...new Set(strings(value).map((name) => RENAMED_TOOLS[name] ?? name))]
}

export function capabilitySet(value: unknown): CapabilitySet {
  if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) throw invalid('A capability set must use version 1.')
  const record = value as Record<string, unknown>
  return { version: 1, tools: tools(record.tools), connectors: strings(record.connectors), contributions: strings(record.contributions), ...(record.unfiltered === true ? { unfiltered: true } : {}) }
}

/** What an old record without the marker meant: no contributions was the unfiltered case. */
function unfilteredOf(record: Record<string, unknown>): boolean {
  return typeof record.unfiltered === 'boolean' ? record.unfiltered : strings(record.contributions).length === 0
}

/** Writes a run's capability set once. A resumed or duplicate launch cannot replace it. */
export function freezeRun(root: string, runId: string, caller: { agentId?: string | null; projectId?: string | null }, set: CapabilitySet, variantVersion?: string | null): RunCapabilitySnapshot {
  const target = path(root, runId)
  const snapshot: RunCapabilitySnapshot = {
    version: 1,
    caller: { agentId: caller.agentId ?? null, projectId: caller.projectId ?? null },
    tools: tools(set.tools),
    connectors: strings(set.connectors),
    contributions: strings(set.contributions),
    unfiltered: set.unfiltered === true,
    ...(variantVersion === undefined ? {} : { variantVersion })
  }
  const stored = existsSync(target) ? readJson<RunCapabilitySnapshot>(target) : null
  const existing = stored ? { ...stored, tools: tools(stored.tools) } : null
  if (existing) {
    // A record from before the marker cannot say; it is compared without it and keeps its old reading.
    const legacy = typeof stored?.unfiltered !== 'boolean'
    const comparable = (value: RunCapabilitySnapshot) => ({
      ...value,
      unfiltered: legacy ? undefined : value.unfiltered,
      variantVersion: stored?.variantVersion === undefined ? undefined : value.variantVersion
    })
    const same = JSON.stringify(comparable(existing)) === JSON.stringify(comparable(snapshot))
    if (!same) throw new HarnessError('capabilities_frozen', 'This run already has a different frozen capability set.')
    return { ...existing, unfiltered: unfilteredOf(existing as unknown as Record<string, unknown>) }
  }
  writeJson(target, snapshot)
  return snapshot
}

export function loadRun(root: string, runId: string): RunCapabilitySnapshot | null {
  const stored = readJson<unknown>(path(root, runId))
  if (!stored || typeof stored !== 'object' || (stored as { version?: unknown }).version !== 1) return null
  const record = stored as Record<string, unknown>
  const caller = record.caller && typeof record.caller === 'object' ? record.caller as Record<string, unknown> : {}
  return {
    version: 1,
    caller: { agentId: typeof caller.agentId === 'string' ? caller.agentId : null, projectId: typeof caller.projectId === 'string' ? caller.projectId : null },
    tools: tools(record.tools),
    connectors: strings(record.connectors),
    contributions: strings(record.contributions),
    unfiltered: unfilteredOf(record),
    ...(typeof record.variantVersion === 'string' || record.variantVersion === null ? { variantVersion: record.variantVersion } : {})
  }
}
