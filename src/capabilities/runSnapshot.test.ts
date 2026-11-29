import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { toolIntersection } from './api'
import { capabilitySet, freezeRun, loadRun } from './runSnapshot'
import type { CapabilitySet } from './types'

const set = (contributions: string[], unfiltered?: boolean): CapabilitySet => ({ version: 1, tools: [], connectors: [], contributions, ...(unfiltered ? { unfiltered } : {}) })

describe('a pinned capability set', () => {
  it('reads a pre-rename tool name as the current one', () => {
    const parsed = capabilitySet({ version: 1, tools: ['checklist_write', 'session_name', 'todo_write'], connectors: [], contributions: [] })
    expect(parsed.tools).toEqual(['todo_write', 'session_name'])
  })

  it('is strict unless a host says it resolved no contributions', () => {
    expect(capabilitySet({ version: 1, tools: [], connectors: [], contributions: [] }).unfiltered).toBeUndefined()
    expect(capabilitySet({ version: 1, tools: [], connectors: [], contributions: [], unfiltered: 'yes' }).unfiltered).toBeUndefined()
    expect(capabilitySet({ version: 1, tools: [], connectors: [], contributions: [], unfiltered: true }).unfiltered).toBe(true)
  })

  it('records the marker, and an equal re-freeze passes while a different one is refused', () => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-'))
    expect(freezeRun(root, 'strict', {}, set([])).unfiltered).toBe(false)
    expect(freezeRun(root, 'open', {}, set([], true)).unfiltered).toBe(true)
    expect(() => freezeRun(root, 'strict', {}, set([]))).not.toThrow()
    expect(() => freezeRun(root, 'strict', {}, set([], true))).toThrow(/different frozen/)
    expect(loadRun(root, 'strict')?.unfiltered).toBe(false)
    expect(loadRun(root, 'open')?.unfiltered).toBe(true)
  })

  it('pins the Variation version without rewriting an older snapshot', () => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-build-'))
    freezeRun(root, 'current', {}, set([]), 'build-a')
    expect(loadRun(root, 'current')?.variantVersion).toBe('build-a')
    expect(() => freezeRun(root, 'current', {}, set([]), 'build-b')).toThrow(/different frozen/)
    freezeRun(root, 'legacy', {}, set([]))
    expect(freezeRun(root, 'legacy', {}, set([]), 'build-a').variantVersion).toBeUndefined()
  })

  it('reads a record from before the marker as it behaved then', () => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-legacy-'))
    const write = (id: string, contributions: string[]) => {
      mkdirSync(join(root, 'runs', id), { recursive: true })
      writeFileSync(join(root, 'runs', id, 'capabilities.json'), JSON.stringify({ version: 1, caller: { agentId: null, projectId: null }, tools: [], connectors: [], contributions }))
    }
    write('old-empty', [])
    write('old-full', ['web/tool/web_fetch'])
    expect(loadRun(root, 'old-empty')?.unfiltered).toBe(true)
    expect(loadRun(root, 'old-full')?.unfiltered).toBe(false)
    // A continuation re-freezes a record it did not write with the marker; that is not a different set.
    expect(freezeRun(root, 'old-empty', {}, set([])).unfiltered).toBe(true)
    expect(freezeRun(root, 'old-full', {}, set(['web/tool/web_fetch'])).unfiltered).toBe(false)
    expect(() => freezeRun(root, 'old-full', {}, set([]))).toThrow(/different frozen/)
  })
})

describe('narrowing a capability set', () => {
  it('stays unfiltered only when both sides are', () => {
    expect(toolIntersection(set([], true), set([], true)).unfiltered).toBe(true)
    expect(toolIntersection(set([], true), set(['a'])).unfiltered).toBeUndefined()
    expect(toolIntersection(set(['a']), set([], true)).unfiltered).toBeUndefined()
  })
})
