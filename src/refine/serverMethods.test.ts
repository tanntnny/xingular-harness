import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { attach } from '../plugins/api'
import * as pluginApi from '../plugins/api'
import { refinementServerMethods } from './serverMethods'
import * as variants from '../variant/store'
import { demoBaseVariant } from './demo'

const open: Harness[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
})

describe('refinement methods respect the Variant management switch', () => {
  it.each(['missing', 'untrusted', 'error'] as const)('fails closed when plugin state is %s', async state => {
    const list = vi.spyOn(pluginApi, 'list').mockImplementation(async () => {
      if (state === 'error') throw new Error('plugin state unavailable')
      return state === 'missing' ? [] : [{ id: 'variant-management', contributions: [{ kind: 'command', name: 'manage', state }] }] as never
    })
    try {
      const methods = refinementServerMethods({ env: { root: '' }, refine: {} } as unknown as Harness)
      for (const method of ['refine.start', 'refine.fromRun', 'refine.adopt', 'library.recover', 'library.forget']) {
        await expect(methods[method]!({})).rejects.toThrow(state === 'error' ? 'plugin state unavailable' : 'Variant management is disabled')
      }
    } finally { list.mockRestore() }
  })

  it('blocks starts, adoption, and library deletion while preserving read methods', async () => {
    const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'refine-switch-')), stateDir: mkdtempSync(join(tmpdir(), 'refine-switch-state-')), secrets: memorySecretStore() })
    open.push(harness)
    await attach(harness, { id: 'variant-management' }, false)
    const methods = refinementServerMethods(harness)

    await expect(methods['refine.start']({})).rejects.toThrow('Variant management is disabled')
    await expect(methods['refine.adopt']({ id: 'missing' })).rejects.toThrow('Variant management is disabled')
    await expect(methods['library.forget']({ scope: 'scope', area: 'scope', tasks: [] })).rejects.toThrow('Variant management is disabled')
    await expect(methods['library.recover']({ scope: 'scope', area: 'scope', task: 'missing' })).rejects.toThrow('Variant management is disabled')
    expect(await methods['library.list']({ scope: 'scope' })).toEqual([])
    await attach(harness, { id: 'variant-management' }, true)
    await expect(methods['refine.adopt']({ id: 'missing' })).rejects.not.toThrow('Variant management is disabled')
    await expect(methods['library.recover']({ scope: 'scope', area: 'scope', task: 'missing' })).rejects.not.toThrow('Variant management is disabled')
  })

  it('recovers a preserved legacy variant as a new validated version and leaves the archive intact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'refine-library-recover-'))
    const harness = createHarness({ dataRoot: root, stateDir: mkdtempSync(join(tmpdir(), 'refine-library-recover-state-')), secrets: memorySecretStore() })
    open.push(harness)
    const entry = join(root, 'library', 'scope', 'area', 'legacy-v1', 'variants', 'old-task')
    const oldVariant = join(entry, 'variant')
    mkdirSync(oldVariant, { recursive: true })
    writeFileSync(join(root, 'library', 'scope', 'area', '.adoption-library-v1'), 'done:legacy-v1\n')
    writeFileSync(join(entry, 'EXPERIENCE.md'), '- adopted: `old`\n- **cue**: recovered\n')
    for (const [path, text] of Object.entries(demoBaseVariant())) {
      const file = join(oldVariant, ...path.split('/'))
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, text)
    }

    const methods = refinementServerMethods(harness)
    const recovered = await methods['library.recover']!({ scope: 'scope', area: 'area', task: 'old-task' }) as variants.VersionRecord
    expect(variants.head(root, 'scope')?.fingerprint).toBe(recovered.fingerprint)
    expect(variants.readVersion(root, 'scope', recovered.fingerprint)).toEqual(demoBaseVariant())
    expect(existsSync(join(oldVariant, Object.keys(demoBaseVariant())[0]!))).toBe(true)
  })

  it('passes archive selection to library reads', async () => {
    const libraryEntry = vi.fn(() => ({ experience: 'legacy', variant: {} }))
    const methods = refinementServerMethods({ env: { root: '' }, refine: { libraryEntry } } as unknown as Harness)
    expect(await methods['library.read']({ scope: 'scope', area: 'area', task: 'task', archive: true })).toEqual({ experience: 'legacy', variant: {} })
    expect(libraryEntry).toHaveBeenCalledWith('scope', 'area', 'task', true)
  })

  it('uses the supplied agent scope for the switch', async () => {
    const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'refine-scoped-')), stateDir: mkdtempSync(join(tmpdir(), 'refine-scoped-state-')), secrets: memorySecretStore() })
    open.push(harness)
    await attach(harness, { id: 'variant-management', scope: { agentId: 'one' } }, false)
    const methods = refinementServerMethods(harness)
    await expect(methods['refine.adopt']({ id: 'missing', agentId: 'one' })).rejects.toThrow('Variant management is disabled')
    await expect(methods['refine.adopt']({ id: 'missing', agentId: 'two' })).rejects.not.toThrow('Variant management is disabled')
  })
})
