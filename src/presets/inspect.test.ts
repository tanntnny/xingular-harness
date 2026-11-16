import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createHarness, type Harness } from '../harness'
import { memorySecretStore } from '../accounts/secrets'
import { compile, sessionLaunch } from '../prompt/compile'
import { materialise } from '../variant/materialise'
import { inspectPreset, defaultTools } from './inspect'

const open: Harness[] = []
afterEach(() => { for (const harness of open.splice(0)) void harness.close?.() })

function harness(): Harness {
  const made = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'inspect-root-')), stateDir: mkdtempSync(join(tmpdir(), 'inspect-state-')), secrets: memorySecretStore() })
  open.push(made)
  return made
}

describe('presets.inspect', () => {
  it('returns the exact system prompt a session in that preset starts with', async () => {
    const h = harness()
    const cwd = mkdtempSync(join(tmpdir(), 'inspect-cwd-'))
    const result = await inspectPreset(h, { preset: 'code', cwd })
    const variant = materialise(h.env.root, { scope: 'code' }, { trust: h.trust, subagents: true })
    const expected = sessionLaunch(h.env, { actor: 'Code' }, { tools: defaultTools('code'), standard: { cwd } }, null, variant).system
    expect(result.prompt.text).toBe(expected)
    rmSync(cwd, { recursive: true, force: true })
  })

  it('words each preset differently and gives every section an owner', async () => {
    const h = harness()
    const roles = new Set<string>()
    for (const preset of ['chat', 'code', 'workbench']) {
      const result = await inspectPreset(h, { preset, cwd: '/w' })
      roles.add(result.sections.find((section) => section.id === 'role')!.body)
      expect(result.sections.find((section) => section.id === 'role')!.owner).toBe('preset')
      expect(result.sections.every((section) => section.owner)).toBe(true)
      expect(result.sections.find((section) => section.id === 'system')).toMatchObject({ owner: 'variant', edit: { component: 'c1' } })
    }
    expect(roles.size).toBe(3)
  })

  it('adds the Office tools to Chat only, and sums owners over the system prompt', async () => {
    const h = harness()
    const chat = await inspectPreset(h, { preset: 'chat', cwd: '/w' })
    const code = await inspectPreset(h, { preset: 'code', cwd: '/w' })
    expect(chat.tools.some((tool) => tool.name === 'render_ui')).toBe(true)
    expect(code.tools.some((tool) => tool.name === 'render_ui')).toBe(false)
    const system = code.sections.filter((section) => section.delivery === 'system').reduce((sum, section) => sum + section.chars, 0)
    const owned = Object.values(code.totals).reduce((sum, entry) => sum + entry.chars, 0)
    expect(owned).toBe(system)
    expect(system).toBeLessThanOrEqual(code.prompt.chars)
    expect(compile(h.env, { actor: 'Code' }, {}).sections.length).toBeGreaterThan(0)
  })

  it('rejects an unknown preset', async () => {
    await expect(inspectPreset(harness(), { preset: 'nope' })).rejects.toThrow(/Preset must be one of/)
  })
})

describe('formatInspection', () => {
  it('lists owners, sections and the plugins reaching the preset', async () => {
    const { formatInspection } = await import('./format')
    const result = await inspectPreset(harness(), { preset: 'workbench', cwd: '/w' })
    const text = formatInspection(result)
    expect(text).toContain('Workbench preset')
    expect(text).toContain('Preset role')
    expect(text).toContain('edit c1')
    expect(formatInspection(result, 'prompt')).toBe(result.prompt.text)
  })
})
