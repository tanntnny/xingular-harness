import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PRESET_IDS } from '../presets'
import * as variants from '../../variant/store'
import { resetPresetVariant, seedPresetVariants, upgradeUntouchedPresets } from '../../variant/seed'
import { SYSTEM_PROMPT } from '../../variant/surface'
import { standardSections } from '../../prompt/standard'
import { PRESET_PROMPTS, roleFor } from './index'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'preset-prompts-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('per-preset prompts', () => {
  it('words a different role for each preset and keeps the shared tail', () => {
    const roles = PRESET_IDS.map((id) => roleFor(id))
    expect(new Set(roles).size).toBe(PRESET_IDS.length)
    for (const role of [...roles, roleFor(null)]) expect(role).toContain('Work on the request yourself.')
    expect(roleFor(null)).toContain('research, writing and coding')
  })

  it('puts the preset role in the standard Role section', () => {
    const role = (preset: 'chat' | 'code' | null) => standardSections({ cwd: '/w', preset }, []).find((s) => s.id === 'role')!.body
    expect(role('code')).toContain('software engineer')
    expect(role('chat')).not.toContain('software engineer')
    expect(role(null)).toBe(roleFor(null))
  })

  it('keeps c1 to procedure, without repeating the role', () => {
    for (const id of PRESET_IDS) expect(PRESET_PROMPTS[id].instructions).not.toMatch(/You are working in the/)
  })

  it('resets a preset to its default as a new version and undoes with restore', () => {
    seedPresetVariants(root)
    const first = variants.head(root, 'code')!.fingerprint
    expect(resetPresetVariant(root, 'code').changed).toBe(false)
    const edited = { ...variants.headVariant(root, 'code')!.variant, [SYSTEM_PROMPT]: 'Mine.\n' }
    variants.commit(root, 'code', edited, { kind: 'edit' })
    const reset = resetPresetVariant(root, 'code')
    expect(reset.changed).toBe(true)
    expect(reset.fingerprint).toBe(first)
  })

  it('upgrades only presets whose head is the untouched seed', () => {
    seedPresetVariants(root)
    const edited = { ...variants.headVariant(root, 'chat')!.variant, [SYSTEM_PROMPT]: 'Mine.\n' }
    variants.commit(root, 'chat', edited, { kind: 'edit' })
    const mine = variants.head(root, 'chat')!.fingerprint
    upgradeUntouchedPresets(root)
    expect(variants.head(root, 'chat')!.fingerprint).toBe(mine)
  })
})
