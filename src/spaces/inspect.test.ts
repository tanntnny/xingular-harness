// specs/agent-inspection inspect-01..04: any agent, any build, four groups with owners and states.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { sessionLaunch } from '../prompt/compile'
import { defaultTools } from '../presets/inspect'
import { materialise } from '../variant/materialise'
import { seedPresetVariants } from '../variant/seed'
import * as store from '../variant/store'
import { overrideFoundationForTest } from './foundation'
import { inspectAgent } from './inspect'

const open: Harness[] = []
afterEach(() => {
  overrideFoundationForTest('chat', null)
  for (const harness of open.splice(0)) void harness.close?.()
})

function harness(): Harness {
  const made = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'agent-inspect-root-')), stateDir: mkdtempSync(join(tmpdir(), 'agent-inspect-state-')), secrets: memorySecretStore() })
  open.push(made)
  seedPresetVariants(made.env.root)
  return made
}

describe('agents.inspect', () => {
  it('inspect-01: for each space, the system group joins to the session-launch prompt; c1–c4 name their component', async () => {
    const h = harness()
    for (const space of ['chat', 'code', 'workbench']) {
      const cwd = mkdtempSync(join(tmpdir(), 'agent-inspect-cwd-'))
      const result = await inspectAgent(h, { space, cwd })
      const variant = materialise(h.env.root, { scope: space }, { trust: h.trust, subagents: defaultTools(space).includes('spawn_subagent') })
      const expected = sessionLaunch(h.env, { actor: 'Code' }, { tools: defaultTools(space), standard: { cwd, preset: space as never } }, null, variant).system
      expect(result.prompt.text).toBe(expected)
      expect(result.groups.system.length).toBeGreaterThan(5)
      expect(result.groups.system[0]!.id).toBe('harness-identity')
      expect(result.groups.system.find((row) => row.id === 'guardrails')).toMatchObject({ part: 'variation', component: 'c2', state: 'inherited' })
      expect(result.groups.system.find((row) => row.id === 'autonomy')).toMatchObject({ part: 'foundation', edit: null })
      expect(result.groups.system.every((row) => row.part === 'variation' || row.edit === null)).toBe(true)
    }
  })

  it('inspect-02: a draft differs from the head only in its edited section; an earlier Foundation is flagged', async () => {
    const h = harness()
    const tree = store.headVariant(h.env.root, 'chat')!.variant
    const { record } = store.saveDraft(h.env.root, 'chat', { ...tree, 'guardrails.md': 'Draft rule.\n' }, { kind: 'edit' })
    const headView = await inspectAgent(h, { space: 'chat', cwd: '/w' })
    const draftView = await inspectAgent(h, { space: 'chat', cwd: '/w', version: record.fingerprint })
    const changed = draftView.groups.system.filter((row) => headView.groups.system.find((other) => other.id === row.id)?.body !== row.body).map((row) => row.id)
    expect(changed).toEqual(['guardrails'])
    expect(draftView.groups.system.find((row) => row.id === 'guardrails')!.state).toBe('pinned')
    const old = await inspectAgent(h, { space: 'chat', cwd: '/w', defaults: '0123456789abcdef' })
    expect(old.foundation).toMatchObject({ current: false })
    expect(old.foundation.note).toMatch(/earlier Foundation/)
  })

  it('inspect-03: a subagent profile shows its role and only its narrowed tools; the Meta Agent shows Bench\'s role', async () => {
    const h = harness()
    const explorer = await inspectAgent(h, { space: 'code', cwd: '/w', profile: 'explorer' })
    expect(explorer.groups.system.some((row) => row.id === 'subagent' && row.title === 'Your role: explorer')).toBe(true)
    expect(explorer.groups.tools.map((tool) => tool.name)).not.toContain('write')
    const meta = await inspectAgent(h, { space: 'bench', cwd: '/w' })
    expect(meta.agent).toMatchObject({ space: 'workbench', scope: 'workbench' })
    expect(meta.groups.system.find((row) => row.id === 'role')!.body).toMatch(/review how the assistant behaves|Meta Agent/)
  })

  it('inspect-04: tools carry description, plugin and approval; the index lists subagent profiles', async () => {
    const h = harness()
    const code = await inspectAgent(h, { space: 'code', cwd: '/w' })
    const history = code.groups.tools.find((tool) => tool.name === 'history_search')!
    expect(history.description).toBeTruthy()
    expect(history.schema).toMatchObject({ type: 'object' })
    expect(code.groups.tools.find((tool) => tool.name === 'bash')).toMatchObject({ approval: true })
    expect(code.groups.index.filter((row) => row.kind === 'subagent').map((row) => row.name)).toEqual(expect.arrayContaining(['explorer', 'worker', 'researcher']))
  })
})

describe('inspect-05: one section in the terminal', () => {
  it('lists sections with owners and opens Guardrails with c2 and its state', async () => {
    const { formatInspection, formatSection } = await import('../presets/format')
    const h = harness()
    const result = await inspectAgent(h, { space: 'chat', cwd: '/w' })
    expect(formatInspection(result)).toMatch(/## Guardrails — Variation \(c1–c8\) · \d+ tokens · system prompt · edit c2 \(guardrails\.md\) · inherited/)
    const one = formatSection(result, 'guardrails')!
    expect(one.title).toBe('Guardrails')
    expect(one.text).toMatch(/^Variation \(c1–c8\) · c2 \(guardrails\.md\) · inherited/)
  })
})
