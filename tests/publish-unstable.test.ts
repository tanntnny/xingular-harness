import { describe, expect, it, vi } from 'vitest'
import {
  checkVersionUnused,
  confirmAndPublish,
  isUnstableVersion,
  prepareReleaseMetadata,
  promoteUnreleased,
  selectPackedPackage,
  suggestNextUnstableVersion
} from '../scripts/publish-unstable.mjs'

const changelog = `# Changelog

## Unreleased

- New feature from the current worktree.

## 2.3.1-unstable

- Previous feature.
`

const manifest = { name: '@xingular/harness', version: '2.3.1-unstable', license: 'Apache-2.0' }
const lockfile = {
  name: '@xingular/harness',
  version: '2.3.1-unstable',
  packages: { '': { name: '@xingular/harness', version: '2.3.1-unstable' } }
}
const packedPackage = {
  name: '@xingular/harness',
  version: '2.3.2-unstable',
  filename: 'xingular-harness-2.3.2-unstable.tgz',
  integrity: 'sha512-example',
  files: [{ path: 'package.json' }]
}

describe('fast unstable publisher', () => {
  it('selects packed metadata from both npm JSON formats', () => {
    expect(selectPackedPackage([packedPackage], '@xingular/harness', '2.3.2-unstable')).toBe(packedPackage)
    expect(selectPackedPackage({ '@xingular/harness': packedPackage }, '@xingular/harness', '2.3.2-unstable')).toBe(packedPackage)
  })

  it('reports missing, incomplete, and mismatched packed metadata', () => {
    expect(() => selectPackedPackage({}, '@xingular/harness', '2.3.2-unstable')).toThrow('did not return metadata')
    expect(() => selectPackedPackage([{ name: '@xingular/harness', version: '2.3.2-unstable' }], '@xingular/harness', '2.3.2-unstable')).toThrow('incomplete metadata')
    expect(() => selectPackedPackage([{ ...packedPackage, version: '2.3.1-unstable' }], '@xingular/harness', '2.3.2-unstable'))
      .toThrow('expected @xingular/harness@2.3.2-unstable, received @xingular/harness@2.3.1-unstable')
  })

  it('accepts only unstable semver and suggests the next patch or serial', () => {
    expect(isUnstableVersion('2.3.2-unstable')).toBe(true)
    expect(isUnstableVersion('2.3.2-unstable.4')).toBe(true)
    expect(isUnstableVersion('02.3.2-unstable')).toBe(false)
    expect(isUnstableVersion('2.3.2')).toBe(false)
    expect(suggestNextUnstableVersion('2.3.1-unstable')).toBe('2.3.2-unstable')
    expect(suggestNextUnstableVersion('2.3.1-unstable.4')).toBe('2.3.1-unstable.5')
  })

  it('promotes Unreleased notes while preserving older entries', () => {
    const result = promoteUnreleased(changelog, '2.3.2-unstable')
    expect(result.notes).toContain('New feature from the current worktree.')
    expect(result.changelog).toContain('## Unreleased\n\n## 2.3.2-unstable')
    expect(result.changelog).toContain('## 2.3.1-unstable\n\n- Previous feature.')
    expect(result.changelog).toContain('OIDC provenance were skipped')
  })

  it('rejects empty notes and an existing version section', () => {
    expect(() => promoteUnreleased('# Changelog\n\n## Unreleased\n\n## Old\n', '2.3.2-unstable')).toThrow('empty')
    expect(() => promoteUnreleased(changelog, '2.3.1-unstable')).toThrow('already has')
  })

  it('updates package and lockfile versions and creates release notes', () => {
    const result = prepareReleaseMetadata({ manifest, lockfile, changelog, version: '2.3.2-unstable' })
    expect(result.manifest.version).toBe('2.3.2-unstable')
    expect(result.lockfile.version).toBe('2.3.2-unstable')
    expect(result.lockfile.packages[''].version).toBe('2.3.2-unstable')
    expect(result.releaseNotes).toContain('building on 2.3.1-unstable')
    expect(result.releaseNotes).toContain('has no OIDC provenance')
    expect(result.alreadyPrepared).toBe(false)
  })

  it('allows resuming an already prepared version without rewriting its files', () => {
    const first = prepareReleaseMetadata({ manifest, lockfile, changelog, version: '2.3.2-unstable' })
    const resumed = prepareReleaseMetadata({
      manifest: first.manifest,
      lockfile: first.lockfile,
      changelog: first.changelog,
      version: '2.3.2-unstable',
      existingReleaseNotes: true
    })
    expect(resumed.alreadyPrepared).toBe(true)
    expect(resumed.releaseNotes).toBeNull()
  })

  it('stops if a requested registry version is already published', async () => {
    await expect(checkVersionUnused('2.3.2-unstable', async () => new Response('{}', { status: 200 }))).rejects.toThrow('already exists')
    await expect(checkVersionUnused('2.3.2-unstable', async () => new Response('', { status: 404 }))).resolves.toBeUndefined()
    await expect(checkVersionUnused('2.3.2-unstable', async () => new Response('', { status: 503 }))).rejects.toThrow('HTTP 503')
  })

  it('does not publish when the person declines the final confirmation', async () => {
    const publish = vi.fn()
    const result = await confirmAndPublish('n', publish, 'candidate.tgz')
    expect(result.status).toBe('canceled')
    expect(publish).not.toHaveBeenCalled()
  })

  it('attempts a confirmed publish once and reports an uncertain failure without retrying', async () => {
    const publish = vi.fn().mockRejectedValue(new Error('connection closed'))
    const result = await confirmAndPublish('yes', publish, 'candidate.tgz')
    expect(result.status).toBe('unknown')
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith('candidate.tgz')
  })
})
