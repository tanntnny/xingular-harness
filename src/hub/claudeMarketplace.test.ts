import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as packageApi from '../plugins/api'
import * as packageInstall from '../plugins/install'
import type { Plugin } from '../plugins/types'
import { Bus } from '../core/bus'
import type { Harness } from '../harness'
import { Hub } from './hub'
import { hasExactNpmVersion, normalizeMarketplaceSource, parseClaudeMarketplace, pinnedGitHubUrl, pluginSourceWarning } from './claudeMarketplace'

const folders: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

const manifest = { name: 'example', owner: { name: 'Example' }, metadata: { pluginRoot: './plugins' }, plugins: [
  { name: 'one', source: './one' },
  { name: 'two', source: 'two' },
  { name: 'bad', source: { source: 'github', repo: 'owner/repo', sha: 'invalid' } },
  { name: 'one', source: './duplicate' },
  { name: 'escape', source: '../escape' }
] }

describe('Claude marketplace imports', () => {
  it('refuses repositories written with dot segments, which an address parser would rewrite to another repository', () => {
    for (const input of ['../x', './x', 'owner/..', 'owner/.', 'github:../x', 'https://github.com/../x', 'https://github.com/owner/..']) expect(() => normalizeMarketplaceSource(input), input).toThrow()
    expect(normalizeMarketplaceSource('owner/.repo')).toMatchObject({ repo: 'owner/.repo' })
  })

  it('accepts GitHub repository URLs without credentials or query parameters', () => {
    expect(normalizeMarketplaceSource('https://github.com/owner/repo.git')).toMatchObject({ kind: 'github', repo: 'owner/repo' })
    expect(() => normalizeMarketplaceSource('https://user:secret@github.com/owner/repo')).toThrow()
  })

  it('keeps valid entries when another source is invalid and resolves relative paths correctly', () => {
    const parsed = parseClaudeMarketplace(manifest, normalizeMarketplaceSource('owner/repo'), 'a'.repeat(24))
    expect(parsed.entries.map(entry => entry.delivery.kind === 'claude-plugin' ? entry.delivery.source : null)).toEqual([
      { kind: 'relative', path: 'one' }, { kind: 'relative', path: 'plugins/two' }, { kind: 'unsupported', type: 'relative-path' }
    ])
    expect(parsed.problems).toHaveLength(2)
  })

  it('rejects platform-dependent and control-character relative paths', () => {
    const listing = { name: 'test', owner: { name: 'Owner' }, plugins: [
      { name: 'drive', source: './C:escape' },
      { name: 'backslash', source: './folder\\child' },
      { name: 'control', source: './folder\nchild' }
    ] }
    const parsed = parseClaudeMarketplace(listing, normalizeMarketplaceSource('owner/repo'), 'a'.repeat(24))
    expect(parsed.entries.map(entry => entry.delivery.kind === 'claude-plugin' && entry.delivery.source)).toEqual([
      { kind: 'unsupported', type: 'relative-path' },
      { kind: 'unsupported', type: 'relative-path' },
      { kind: 'unsupported', type: 'relative-path' }
    ])
  })

  it('changes the review version if a publisher changes the source without changing its version', () => {
    const source = normalizeMarketplaceSource('owner/repo')
    const listing = (packageVersion: string) => ({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', version: '1.0.0', source: { source: 'npm', package: 'kit', version: packageVersion } }] })
    const first = parseClaudeMarketplace(listing('1.0.0'), source, 'a'.repeat(24)).entries[0]!
    const second = parseClaudeMarketplace(listing('2.0.0'), source, 'a'.repeat(24)).entries[0]!
    expect(first.id).toBe(second.id)
    expect(first.version).not.toBe(second.version)
  })

  it('reports marketplace-declared components as inactive and binds them to review', () => {
    const source = normalizeMarketplaceSource('owner/repo')
    const listing = (skills: string[]) => ({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: { source: 'npm', package: 'kit', version: '1.0.0' }, skills }] })
    const first = parseClaudeMarketplace(listing(['./skills']), source, 'a'.repeat(24)).entries[0]!
    const changed = parseClaudeMarketplace(listing(['./other']), source, 'a'.repeat(24)).entries[0]!
    expect(first.compatibility).toMatchObject({ supported: [], unsupported: ['Marketplace-declared Skills'] })
    expect(first.version).not.toBe(changed.version)
  })

  it('rejects malformed npm names and conflicting versions before installation', () => {
    expect(hasExactNpmVersion('@example/kit', '1.2.3')).toBe(true)
    expect(hasExactNpmVersion('@example/kit@1.2.3', '1.2.3')).toBe(true)
    expect(hasExactNpmVersion('@example/kit@1.2.3', '2.0.0')).toBe(false)
    expect(hasExactNpmVersion('https://example.com/archive.tgz', '1.2.3')).toBe(false)
  })

  it('pins npm installations to their reviewed package and keeps the receipt', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-install-')); folders.push(base)
    const marketplace = join(base, 'marketplace')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    writeFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: { source: 'npm', package: '@example/kit', version: '1.2.3' } }] }))
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] } })
    const item = (await hub.addMarketplace(marketplace)).entries[0]!
    vi.spyOn(packageApi, 'list').mockResolvedValue([])
    const install = vi.spyOn(packageInstall, 'install').mockResolvedValue([{ id: 'package:kit', install: { kind: 'settings', source: 'npm:@example/kit@1.2.3' } } as Plugin])
    const receipt = await hub.install(item.id, item.version)
    expect(install).toHaveBeenCalledWith(harness, { source: 'npm:@example/kit@1.2.3' })
    expect(receipt.resourceIds).toEqual(['package:kit'])
    expect(receipt.entry.marketplace?.name).toBe('test')
    expect(receipt.provenance).toMatchObject({ marketplaceSource: { kind: 'directory', path: marketplace }, pluginSource: { kind: 'npm', package: '@example/kit', version: '1.2.3' } })
  })

  it('fails closed for mutable local relative plugin folders without writing an installation', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-relative-')); folders.push(base)
    const marketplace = join(base, 'marketplace')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    writeFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: './plugins/kit' }] }))
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] } })
    const item = (await hub.addMarketplace(marketplace)).entries[0]!
    expect(item.delivery.kind === 'claude-plugin' && item.delivery.source.kind === 'relative' && item.delivery.source.path).toBe('plugins/kit')
    expect(pluginSourceWarning(item)).toContain('resolved to a full commit')
    const install = vi.spyOn(packageInstall, 'install')
    await expect(hub.install(item.id, item.version)).rejects.toThrow('resolved to a full commit')
    expect(install).not.toHaveBeenCalled()
    expect((await hub.list()).installed).toEqual([])
  })

  it('keeps a pinned GitHub source and its provenance in the installation receipt', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-git-')); folders.push(base)
    const marketplace = join(base, 'marketplace')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    const sha = 'a'.repeat(40)
    writeFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: { source: 'github', repo: 'example/kit', sha } }] }))
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] } })
    const item = (await hub.addMarketplace(marketplace)).entries[0]!
    vi.spyOn(packageApi, 'list').mockResolvedValue([])
    const source = `git:https://github.com/example/kit@${sha}`
    const install = vi.spyOn(packageInstall, 'install').mockResolvedValue([{ id: 'package:kit', install: { kind: 'settings', source } } as Plugin])
    const receipt = await hub.install(item.id, item.version)
    expect(install).toHaveBeenCalledWith(harness, { source })
    expect(receipt.provenance?.pluginSource).toMatchObject({ kind: 'github', repo: 'example/kit', sha })
  })

  it('installs a relative repository-root plugin only when the marketplace is commit-pinned', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-root-')); folders.push(base)
    const root = join(base, 'data')
    const sha = 'b'.repeat(40)
    const body = { name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: './' }] }
    const fetcher = vi.fn(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] }, fetch: fetcher })
    const item = (await hub.addMarketplace(`example/kit@${sha}`)).entries[0]!
    const source = `git:https://github.com/example/kit@${sha}`
    vi.spyOn(packageApi, 'list').mockResolvedValue([])
    vi.spyOn(packageInstall, 'install').mockResolvedValue([{ id: 'package:kit', install: { kind: 'settings', source } } as Plugin])
    const receipt = await hub.install(item.id, item.version)
    expect(receipt.provenance?.pluginSource).toMatchObject({ kind: 'relative', path: '.', pinnedRoot: { repo: 'example/kit', sha } })
    const floating = parseClaudeMarketplace(body, normalizeMarketplaceSource('example/kit'), 'a'.repeat(24)).entries[0]!
    expect(floating.delivery).toMatchObject({ source: { kind: 'relative', path: '.' } })
    expect(floating.delivery.kind === 'claude-plugin' && floating.delivery.source.kind === 'relative' && floating.delivery.source.pinnedRoot).toBeUndefined()
  })

  it('accepts only public, commit-pinned GitHub repository URLs', () => {
    const sha = 'a'.repeat(40)
    expect(pinnedGitHubUrl('https://github.com/example/kit.git', sha)).toBe(`git:https://github.com/example/kit@${sha}`)
    expect(pinnedGitHubUrl('https://user@github.com/example/kit', sha)).toBeNull()
    expect(pinnedGitHubUrl('https://github.com/example/kit/tree/main', sha)).toBeNull()
    expect(pinnedGitHubUrl('https://github.com/example/kit', null)).toBeNull()
  })

  it('installs a pinned GitHub URL and retains its original provenance', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-url-')); folders.push(base)
    const marketplace = join(base, 'marketplace')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    const sha = 'a'.repeat(40)
    writeFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'test', owner: { name: 'Owner' }, plugins: [{ name: 'kit', source: { source: 'url', url: 'https://github.com/example/kit.git', sha } }] }))
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] } })
    const item = (await hub.addMarketplace(marketplace)).entries[0]!
    vi.spyOn(packageApi, 'list').mockResolvedValue([])
    const source = `git:https://github.com/example/kit@${sha}`
    const install = vi.spyOn(packageInstall, 'install').mockResolvedValue([{ id: 'package:kit', install: { kind: 'settings', source } } as Plugin])
    const receipt = await hub.install(item.id, item.version)
    expect(install).toHaveBeenCalledWith(harness, { source })
    expect(receipt.provenance?.pluginSource).toMatchObject({ kind: 'url', url: 'https://github.com/example/kit.git', sha })
  })

  it('serializes marketplace changes while a remote source is being read', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-lock-')); folders.push(base)
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    let respond!: (response: Response) => void
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] }, fetch: ((url: string) => String(url).includes('codeload') ? Promise.resolve(new Response('', { status: 404 })) : new Promise<Response>(resolve => { respond = resolve })) as typeof fetch })
    const pending = hub.addMarketplace('owner/repo')
    await expect(hub.addMarketplace('other/repo')).rejects.toThrow('Another installation')
    expect(hub.busy).toBe(true)
    respond(new Response(JSON.stringify(manifest)))
    expect((await pending).marketplaces).toHaveLength(1)
    expect(hub.busy).toBe(false)
  })

  it('imports and refreshes local catalogs, retains cached entries on error, and removes only the source', async () => {
    const base = mkdtempSync(join(tmpdir(), 'marketplace-test-')); folders.push(base)
    const marketplace = join(base, 'marketplace')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    const file = join(marketplace, '.claude-plugin', 'marketplace.json')
    writeFileSync(file, JSON.stringify(manifest))
    const root = join(base, 'data')
    const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as Harness
    const hub = new Hub(harness, { defaultMarketplaces: [], catalog: { schemaVersion: 1, entries: [] } })
    const added = await hub.addMarketplace(marketplace)
    expect(added.entries).toHaveLength(3)
    const id = added.marketplaces![0]!.id
    writeFileSync(file, '{broken')
    const failed = await hub.refreshMarketplace(id)
    expect(failed.entries).toHaveLength(3)
    expect(failed.marketplaces![0]!.error).toBeTruthy()
    const removed = await hub.removeMarketplace(id)
    expect(removed.entries).toEqual([])
    expect(removed.marketplaces).toEqual([])
  })
})
