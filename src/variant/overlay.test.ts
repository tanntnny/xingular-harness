// specs/foundation-variation fv-01..fv-07 and specs/spaces spaces-01..03, against a throwaway data root.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { foundationDefaults, foundationVariant, normalizeSpaceId, overrideFoundationForTest, SPACE_IDS } from '../spaces/foundation'
import { materialise } from './materialise'
import { migrateSpaceScopes, seedPresetVariants } from './seed'
import * as variants from './store'
import { GUARDRAILS, MEMORY, SYSTEM_PROMPT, TOOL_GUIDANCE, type Variant } from './surface'

const skill = (name: string) => `---\nname: ${name}\ndescription: reviewing a contract\n---\nSteps.\n`

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'overlay-')) })
afterEach(() => {
  for (const space of SPACE_IDS) overrideFoundationForTest(space, null)
  rmSync(root, { recursive: true, force: true })
})

const headTree = (scope = 'chat'): Variant => variants.headVariant(root, scope)!.variant
const states = (scope = 'chat') => Object.fromEntries(variants.fileStates(root, scope, variants.head(root, scope)!.fingerprint).map((entry) => [entry.path, entry.state]))

describe('spaces (spaces-01, spaces-03)', () => {
  it('maps old names and refuses unknown ones', () => {
    expect(normalizeSpaceId('office')).toBe('chat')
    expect(normalizeSpaceId('bench')).toBe('workbench')
    expect(normalizeSpaceId('workbench')).toBe('workbench')
    expect(normalizeSpaceId('preset-code')).toBe('code')
    expect(normalizeSpaceId('team')).toBeNull()
    expect(SPACE_IDS).toEqual(['chat', 'code', 'workbench'])
  })
})

describe('Foundation and Variation', () => {
  it('fv-01: a fresh space agent inherits every file from its Foundation', () => {
    seedPresetVariants(root)
    for (const space of SPACE_IDS) {
      const record = variants.versionRecord(root, space, variants.head(root, space)!.fingerprint)!
      expect(record.format).toBe(2)
      expect(Object.values(states(space)).every((state) => state === 'inherited')).toBe(true)
      expect(headTree(space)).toEqual(foundationVariant(space))
    }
  })

  it('fv-02: injects, pins and removes files, and refuses an invalid save without moving the head', () => {
    seedPresetVariants(root)
    const next = { ...headTree(), [GUARDRAILS]: 'Be careful.\n- When reviewing a contract, load the `review` skill.\n', 'skills/review/SKILL.md': skill('review') }
    delete (next as Record<string, string>)[TOOL_GUIDANCE]
    variants.commit(root, 'chat', next, { kind: 'edit' })
    expect(states()).toMatchObject({ [GUARDRAILS]: 'pinned', 'skills/review/SKILL.md': 'injected', [TOOL_GUIDANCE]: 'removed', [SYSTEM_PROMPT]: 'inherited' })
    const before = variants.head(root, 'chat')!.fingerprint
    expect(() => variants.commit(root, 'chat', { ...headTree(), [GUARDRAILS]: 'x'.repeat(30_000) }, { kind: 'edit' })).toThrow(/always-on|characters|cap/i)
    expect(variants.head(root, 'chat')!.fingerprint).toBe(before)
  })

  it('fv-03: a release reaches inherited files and leaves pinned ones', () => {
    seedPresetVariants(root)
    variants.commit(root, 'code', { ...headTree('code'), [TOOL_GUIDANCE]: 'Mine.\n' }, { kind: 'edit' })
    const oldDefaults = foundationDefaults('chat')
    overrideFoundationForTest('chat', { ...foundationVariant('chat'), [TOOL_GUIDANCE]: 'New chat guidance.\n' }, '9.9.9')
    overrideFoundationForTest('code', { ...foundationVariant('code'), [TOOL_GUIDANCE]: 'New code guidance.\n' }, '9.9.9')
    expect(headTree('chat')[TOOL_GUIDANCE]).toBe('New chat guidance.\n')
    expect(headTree('code')[TOOL_GUIDANCE]).toBe('Mine.\n')
    const built = materialise(root, { scope: 'chat' })
    expect(built.toolGuidance).toBe('New chat guidance.')
    expect(built.build).toMatchObject({ space: 'chat', foundationRelease: '9.9.9' })
    expect(built.build!.foundationDefaults).not.toBe(oldDefaults)
  })

  it('fv-04: a pinned file whose base changed can be kept, reset or merged', () => {
    seedPresetVariants(root)
    variants.commit(root, 'chat', { ...headTree(), [GUARDRAILS]: 'My rule.\n' }, { kind: 'edit' })
    const oldGuardrails = foundationVariant('chat')[GUARDRAILS]
    overrideFoundationForTest('chat', { ...foundationVariant('chat'), [GUARDRAILS]: 'New default rule.\n' })
    expect(states()[GUARDRAILS]).toBe('baseChanged')
    const fp = variants.head(root, 'chat')!.fingerprint
    expect(variants.baseComparison(root, 'chat', fp, GUARDRAILS)).toEqual({ base: oldGuardrails, current: 'New default rule.\n', pinned: 'My rule.\n' })
    // Keep mine: a new version, pinned on the new base.
    const kept = variants.commit(root, 'chat', headTree(), { kind: 'edit' }, { rebase: [GUARDRAILS] })
    expect(kept.fingerprint).not.toBe(fp)
    expect(states()[GUARDRAILS]).toBe('pinned')
    // Take the default: inherited again.
    variants.commit(root, 'chat', { ...headTree(), [GUARDRAILS]: 'New default rule.\n' }, { kind: 'edit' })
    expect(states()[GUARDRAILS]).toBe('inherited')
  })

  it('fv-05: a release that breaks the build keeps turns on the last valid build', () => {
    seedPresetVariants(root)
    variants.commit(root, 'chat', { ...headTree(), [MEMORY]: 'm'.repeat(20_000) }, { kind: 'edit' })
    const good = materialise(root, { scope: 'chat' })
    expect(good.needsRebase).toBeNull()
    overrideFoundationForTest('chat', { ...foundationVariant('chat'), [SYSTEM_PROMPT]: 'p'.repeat(6_000) })
    expect(variants.rebaseStatus(root, 'chat').needsRebase).toBe(true)
    const fallback = materialise(root, { scope: 'chat' })
    expect(fallback.needsRebase).toMatch(/Foundation/)
    expect(fallback.dir).toBe(good.dir)
    variants.commit(root, 'chat', { ...headTree(), [MEMORY]: 'short\n' }, { kind: 'edit' })
    expect(variants.rebaseStatus(root, 'chat').needsRebase).toBe(false)
  })

  it('fv-06: migrates a full-copy space scope once, keeping the person\'s edit pinned', () => {
    // A head as the earlier Harness left it: a seed, its automatic refresh, then the person's c1.
    const legacy = (scope: string, tree: Variant, source: variants.VersionSource) => variants.commit(root, `tmp-${scope}`, tree, source)
    void legacy
    const old: Variant = { ...foundationVariant('chat'), [GUARDRAILS]: 'Old harness guardrails.\n' }
    const stored = join(root, 'variants', 'chat')
    // Write format-1 versions directly by committing under a non-space scope and moving the folder.
    variants.commit(root, 'legacy', old, { kind: 'seed' })
    variants.commit(root, 'legacy', { ...old, [SYSTEM_PROMPT]: 'My own instructions.\n' }, { kind: 'edit' })
    rmSync(stored, { recursive: true, force: true })
    require('node:fs').renameSync(join(root, 'variants', 'legacy'), stored)
    const before = variants.head(root, 'chat')!.fingerprint
    expect(variants.versionRecord(root, 'chat', before)!.format).toBeUndefined()
    expect(migrateSpaceScopes(root)).toEqual(['chat'])
    expect(states()).toMatchObject({ [SYSTEM_PROMPT]: 'pinned', [GUARDRAILS]: 'inherited', [TOOL_GUIDANCE]: 'inherited' })
    expect(headTree()[GUARDRAILS]).toBe(foundationVariant('chat')[GUARDRAILS])
    expect(migrateSpaceScopes(root)).toEqual([])
    expect(variants.lineage(root, 'chat')[0]!.source.kind).toBe('migrate')
    variants.restore(root, 'chat', before)
    expect(variants.head(root, 'chat')!.fingerprint).toBe(before)
    expect(variants.readVersion(root, 'chat', before)[SYSTEM_PROMPT]).toBe('My own instructions.\n')
    expect(migrateSpaceScopes(root)).toEqual([])
    expect(variants.head(root, 'chat')!.fingerprint).toBe(before)
  })

  it('fv-07: a draft never moves the head until adopted; reject keeps it in history', () => {
    seedPresetVariants(root)
    const head = variants.head(root, 'chat')!.fingerprint
    const { record, draft } = variants.saveDraft(root, 'chat', { ...headTree(), [GUARDRAILS]: 'Draft rule.\n' }, { kind: 'proposal', note: 'try' })
    expect(draft.state).toBe('open')
    expect(variants.head(root, 'chat')!.fingerprint).toBe(head)
    expect(materialise(root, { scope: 'chat' }).fingerprint).toBe(head)
    expect(() => variants.adopt(root, 'chat', record.fingerprint, () => ['plugins/guard.ts'])).toThrow(/Trust the plugin code/)
    variants.adopt(root, 'chat', record.fingerprint)
    expect(variants.head(root, 'chat')!.fingerprint).toBe(record.fingerprint)
    expect(variants.drafts(root, 'chat')[0]!.state).toBe('adopted')
    const diff = variants.compare(root, 'chat', head, record.fingerprint)
    expect(diff.files.map((file) => file.path)).toEqual([GUARDRAILS])
    const other = variants.saveDraft(root, 'chat', { ...headTree(), [MEMORY]: 'note\n' }, { kind: 'edit' })
    variants.reject(root, 'chat', other.record.fingerprint)
    expect(variants.drafts(root, 'chat').find((entry) => entry.fingerprint === other.record.fingerprint)!.state).toBe('rejected')
  })

  it('keeps scopes outside every space as full copies with unchanged fingerprints', () => {
    const tree: Variant = { [SYSTEM_PROMPT]: 'Solo.\n', [GUARDRAILS]: '', [MEMORY]: '', [TOOL_GUIDANCE]: '' }
    const record = variants.commit(root, 'solo-assistant', tree, { kind: 'seed' })
    expect(record.format).toBeUndefined()
    expect(record.fingerprint).toBe(variants.fingerprint(tree))
    expect(variants.versionPath(root, 'solo-assistant', record.fingerprint)).toContain(join('versions', record.fingerprint, 'variant'))
  })
})
