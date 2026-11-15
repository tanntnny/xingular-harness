import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Bus } from '../core/bus'
import { readJsonOr, writeJson } from '../core/fs'
import type { Harness } from '../harness'
import * as packageApi from '../plugins/api'
import * as packageInstall from '../plugins/install'
import type { Plugin } from '../plugins/types'
import { normalizeMarketplaceSource, parseClaudeMarketplace } from './claudeMarketplace'
import { needsSnapshot, pluginSourceBlock, safeRepoPath, snapshotTarget } from './claudeSupport'
import { DEFAULT_MARKETPLACES, marketplaceIdOf } from './defaults'
import { runHubCli } from './cli'
import { Hub } from './hub'
import { receiptPackageSource } from './receipts'
import { archive, type Entry } from './tarFixture'

const folders: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

const SHA = 'c'.repeat(40)
const MARKETPLACE_ID = marketplaceIdOf({ kind: 'github', repo: 'example/market', ref: null, path: '.claude-plugin/marketplace.json' })
const top = 'market-cccc'
const file = (path: string, content = 'x', extra: Partial<Entry> = {}): Entry => ({ name: `${top}/${path}`, content, ...extra })

function server(manifest: unknown, archives: Record<string, Buffer>): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input)
    const match = /^https:\/\/codeload\.github\.com\/example\/market\/tar\.gz\/(.+)$/.exec(url)
    if (match) {
      const ref = match[1]
      const bytes = archives[ref] ?? (ref === 'HEAD' ? archives[SHA] : undefined)
      return bytes ? new Response(new Uint8Array(bytes)) : new Response('', { status: 404 })
    }
    if (url.startsWith('https://raw.githubusercontent.com/example/market/')) return new Response(JSON.stringify(manifest))
    return new Response('', { status: 404 })
  }) as unknown as typeof fetch
}

function fixture(manifest: unknown, archives: Record<string, Buffer>, options: { defaults?: boolean } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'snapshot-test-')); folders.push(base)
  const root = join(base, 'data')
  const harness = { dataRoot: root, env: { root }, stateDir: join(base, 'state'), accountsDir: join(root, 'accounts'), bus: new Bus() } as unknown as Harness
  const hub = new Hub(harness, { catalog: { schemaVersion: 1, entries: [] }, fetch: server(manifest, archives), ...(options.defaults ? {} : { defaultMarketplaces: [] }) })
  return { hub, harness, root, base }
}

/** Stands in for Pi: a package is installed when its source is in settings.json. */
function fakePi(harness: Harness, name = 'kit') {
  const settings = join(harness.accountsDir, '_shared', 'pi', 'settings.json')
  const sources = (): string[] => (readJsonOr<{ packages?: string[] }>(settings, {}).packages ?? [])
  const plugins = (): Plugin[] => sources().map(source => ({ id: `package:${name}`, path: source, install: { kind: 'settings', source } }) as unknown as Plugin)
  vi.spyOn(packageApi, 'list').mockImplementation(async () => plugins())
  const install = vi.spyOn(packageInstall, 'install').mockImplementation(async (_harness, params) => { writeJson(settings, { packages: [...sources(), params.source] }); return plugins() })
  const removeSource = vi.spyOn(packageInstall, 'removeConfiguredSource').mockImplementation(async (_harness, source) => { writeJson(settings, { packages: sources().filter(item => item !== source) }) })
  const removeDirect = vi.spyOn(packageInstall, 'removeDirect').mockImplementation(async (_harness, params) => { writeJson(settings, { packages: [] }); void params; return [] })
  return { install, removeSource, removeDirect, sources }
}

const plugin = (path: string, extra: Record<string, unknown> = {}) => ({ name: 'kit', description: 'A kit.', source: path, ...extra })
const manifestOf = (plugins: unknown[]) => ({ name: 'market', owner: { name: 'Owner' }, plugins })
const kitArchive = (extra: Entry[] = []) => archive([
  { name: `${top}/`, type: '5' }, file('plugins/kit/.claude-plugin/plugin.json', '{"name":"kit","description":"A kit."}'),
  file('plugins/kit/skills/review/SKILL.md', '---\nname: review\ndescription: d\n---\nbody'), file('plugins/other/ignored.txt', 'no'), file('README.md', 'root'), ...extra
], { commit: SHA })

async function added(context: ReturnType<typeof fixture>) {
  const overview = await context.hub.addMarketplace('example/market')
  return overview.entries.filter(entry => entry.marketplace)
}

describe('snapshot support rules', () => {
  const entry = (source: unknown, extra: Record<string, unknown> = {}) => ({
    id: 'claude-code/abc', title: 'Kit', description: 'A kit.', publisher: 'Owner', license: 'MIT', version: '1.0.0', category: 'plugin', channel: 'community' as const, tags: [], requires: {}, sourceUrl: 'https://github.com/example/market',
    delivery: { kind: 'claude-plugin' as const, marketplaceId: MARKETPLACE_ID, pluginName: 'kit', source, ...extra }
  }) as unknown as Parameters<typeof snapshotTarget>[0]
  const github = { kind: 'github' as const, repo: 'example/market', ref: SHA, path: '.claude-plugin/marketplace.json' }

  it('targets only immutable GitHub sources', () => {
    expect(snapshotTarget(entry({ kind: 'relative', path: 'plugins/kit', pinnedRoot: { repo: 'example/market', sha: SHA } }), github)).toEqual({ repo: 'example/market', sha: SHA, path: 'plugins/kit' })
    expect(snapshotTarget(entry({ kind: 'git-subdir', url: 'https://github.com/o/r.git', path: 'a/b', ref: null, sha: SHA }), null)).toEqual({ repo: 'o/r', sha: SHA, path: 'a/b' })
    expect(snapshotTarget(entry({ kind: 'url', url: 'https://github.com/o/r', ref: null, sha: SHA }), null)).toEqual({ repo: 'o/r', sha: SHA, path: '.' })
    expect(snapshotTarget(entry({ kind: 'github', repo: 'o/r', ref: null, sha: SHA }), null)).toEqual({ repo: 'o/r', sha: SHA, path: '.' })
  })

  it('refuses unpinned, foreign, local and escaping sources', () => {
    expect(snapshotTarget(entry({ kind: 'relative', path: 'plugins/kit' }), github)).toBeNull()
    expect(snapshotTarget(entry({ kind: 'relative', path: 'plugins/kit', pinnedRoot: { repo: 'example/market', sha: SHA } }), { kind: 'directory', path: '/tmp/m' })).toBeNull()
    expect(snapshotTarget(entry({ kind: 'relative', path: 'plugins/kit', pinnedRoot: { repo: 'other/repo', sha: SHA } }), github)).toBeNull()
    expect(snapshotTarget(entry({ kind: 'git-subdir', url: 'https://gitlab.com/o/r', path: 'a', ref: null, sha: SHA }), null)).toBeNull()
    expect(snapshotTarget(entry({ kind: 'git-subdir', url: 'https://github.com/o/r', path: '../x', ref: null, sha: SHA }), null)).toBeNull()
    expect(snapshotTarget(entry({ kind: 'git-subdir', url: 'https://github.com/o/r', path: 'a', ref: 'main', sha: null }), null)).toBeNull()
    expect(snapshotTarget(entry({ kind: 'command', command: 'x', timeout: null, mode: 'copy' }), github)).toBeNull()
    expect(safeRepoPath('a/../b')).toBeNull()
    expect(safeRepoPath('./a/b')).toBe('a/b')
  })

  it('explains why an entry is blocked and when only features are missing', () => {
    expect(pluginSourceBlock(entry({ kind: 'command', command: 'x', timeout: null, mode: 'copy' }))).toContain('never executes')
    expect(pluginSourceBlock(entry({ kind: 'relative', path: 'p' }), github)).toContain('resolved to a full commit')
    expect(pluginSourceBlock(entry({ kind: 'git-subdir', url: 'https://github.com/o/r', path: 'a', ref: null, sha: SHA }))).toBeNull()
    expect(needsSnapshot({ repo: 'o/r', sha: SHA, path: '.' }, entry({ kind: 'github', repo: 'o/r', ref: null, sha: SHA }))).toBe(false)
    expect(needsSnapshot({ repo: 'o/r', sha: SHA, path: 'a' }, entry({ kind: 'github', repo: 'o/r', ref: null, sha: SHA }))).toBe(true)
    expect(needsSnapshot({ repo: 'o/r', sha: SHA, path: '.' }, entry({ kind: 'github', repo: 'o/r', ref: null, sha: SHA }, { declared: { skills: ['skills/a'] } }))).toBe(true)
  })
})

describe('marketplace parsing with a resolved commit', () => {
  const source = normalizeMarketplaceSource('example/market')
  it('pins every relative plugin to the commit and mixes it into the version', () => {
    const body = manifestOf([plugin('./plugins/kit'), plugin('./', { name: 'root' })])
    const pinned = parseClaudeMarketplace(body, source, 'a'.repeat(24), { commit: SHA })
    const floating = parseClaudeMarketplace(body, source, 'a'.repeat(24))
    expect(pinned.entries.map(item => item.delivery.kind === 'claude-plugin' && item.delivery.source)).toEqual([
      { kind: 'relative', path: 'plugins/kit', pinnedRoot: { repo: 'example/market', sha: SHA } },
      { kind: 'relative', path: '.', pinnedRoot: { repo: 'example/market', sha: SHA } }
    ])
    expect(pinned.entries[0]!.sourceUrl).toBe(`https://github.com/example/market/tree/${SHA}/plugins/kit`)
    expect(pinned.entries[0]!.version).not.toBe(floating.entries[0]!.version)
    expect(parseClaudeMarketplace(body, source, 'a'.repeat(24), { commit: 'd'.repeat(40) }).entries[0]!.version).not.toBe(pinned.entries[0]!.version)
  })

  it('keeps versions of a marketplace added at a full commit stable', () => {
    const body = manifestOf([plugin('./plugins/kit')])
    const at = normalizeMarketplaceSource(`example/market@${SHA}`)
    expect(parseClaudeMarketplace(body, at, 'a'.repeat(24)).entries[0]!.version).toBe(parseClaudeMarketplace(body, at, 'a'.repeat(24), { commit: SHA }).entries[0]!.version)
  })

  it('reads declared skills as supported for snapshots and rejects unsafe paths', () => {
    const body = manifestOf([plugin('./', { strict: false, skills: ['./skills/xlsx', './skills/pdf'], commands: ['../escape'], hooks: {} })])
    const parsed = parseClaudeMarketplace(body, source, 'a'.repeat(24), { commit: SHA })
    const item = parsed.entries[0]!
    expect(item.delivery.kind === 'claude-plugin' && item.delivery.declared).toEqual({ skills: ['skills/xlsx', 'skills/pdf'] })
    expect(item.compatibility?.supported).toContain('Marketplace-declared Skills')
    expect(item.compatibility?.unsupported).toEqual(expect.arrayContaining(['Marketplace-declared Hooks', 'Marketplace-declared Commands']))
    expect(parsed.problems.join(' ')).toContain('not safe relative paths')
  })

  it('shortens an over-long description instead of hiding the plugin', () => {
    const parsed = parseClaudeMarketplace(manifestOf([plugin('./p', { description: 'word '.repeat(300), displayName: 'T'.repeat(300), license: 'L'.repeat(300), tags: ['t'.repeat(200)] })]), source, 'a'.repeat(24), { commit: SHA })
    const item = parsed.entries[0]!
    expect(parsed.problems).toEqual([])
    expect(item.description).toHaveLength(500)
    expect(item.description.endsWith('\u2026')).toBe(true)
    expect([item.title.length, item.license.length, item.tags[0]!.length]).toEqual([100, 100, 60])
  })

  it('shows the publisher chosen for a built-in marketplace', () => {
    expect(parseClaudeMarketplace(manifestOf([plugin('./p')]), source, 'a'.repeat(24), { publisher: 'Anthropic' }).entries[0]!.publisher).toBe('Anthropic')
  })
})

describe('built-in marketplaces', () => {
  it('ships the two Claude Code marketplaces with ids that match adding their source by hand', () => {
    expect(DEFAULT_MARKETPLACES.map(item => item.id)).toEqual(['4a7b259e61cc01c3113828e0', '3171ef0935dc944331798b53'])
    expect(DEFAULT_MARKETPLACES.map(item => item.id)).toEqual(['anthropics/claude-plugins-official', 'anthropics/skills'].map(repo => marketplaceIdOf(normalizeMarketplaceSource(repo))))
  })

  it('lists them before any refresh without touching the network', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch
    const base = mkdtempSync(join(tmpdir(), 'defaults-test-')); folders.push(base)
    const root = join(base, 'data')
    const hub = new Hub({ dataRoot: root, env: { root }, stateDir: join(base, 'state'), bus: new Bus() } as unknown as Harness, { catalog: { schemaVersion: 1, entries: [] }, fetch: fetcher })
    const overview = await hub.list()
    expect(overview.marketplaces).toHaveLength(2)
    expect(overview.marketplaces!.every(item => item.builtin === true && item.pluginCount === 0 && item.refreshedAt === null)).toBe(true)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('hides a removed default, keeps it hidden, and restores it by adding its source again', async () => {
    const context = fixture(manifestOf([]), {}, { defaults: true })
    const id = DEFAULT_MARKETPLACES[0]!.id
    const removed = await context.hub.removeMarketplace(id)
    expect(removed.marketplaces!.map(item => item.id)).toEqual([DEFAULT_MARKETPLACES[1]!.id])
    expect(JSON.parse(readFileSync(join(context.root, 'hub', 'marketplace-defaults.json'), 'utf8'))).toEqual({ removed: [id] })
    expect((await new Hub(context.harness, { catalog: { schemaVersion: 1, entries: [] } }).list()).marketplaces!.map(item => item.id)).not.toContain(id)
    const restored = await context.hub.addMarketplace('anthropics/claude-plugins-official')
    expect(restored.marketplaces!.map(item => item.id)).toContain(id)
    await expect(context.hub.addMarketplace('anthropics/claude-plugins-official')).rejects.toThrow('already added')
  })

  it('restores every hidden default', async () => {
    const context = fixture(manifestOf([]), {}, { defaults: true })
    for (const item of DEFAULT_MARKETPLACES) await context.hub.removeMarketplace(item.id)
    expect((await context.hub.list()).marketplaces).toEqual([])
    expect((await context.hub.restoreDefaultMarketplaces()).marketplaces).toHaveLength(2)
  })

  it('refuses to restore a default whose name another marketplace now uses', async () => {
    const context = fixture(manifestOf([]), {}, { defaults: true })
    const id = DEFAULT_MARKETPLACES[1]!.id
    await context.hub.removeMarketplace(id)
    mkdirSync(join(context.root, 'hub'), { recursive: true })
    writeJson(join(context.root, 'hub', 'marketplaces.json'), [{ id: '1'.repeat(24), name: DEFAULT_MARKETPLACES[1]!.name, owner: 'o', description: '', source: { kind: 'directory', path: '/tmp/x' }, importedAt: '2026-01-01T00:00:00.000Z' }])
    await expect(context.hub.restoreDefaultMarketplaces()).rejects.toThrow('already added')
    expect((await context.hub.list()).marketplaces!.map(item => item.id)).not.toContain(id)
  })

  it('refreshes every marketplace in one pass, learning the commit and keeping the old entries when one fails', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    await context.hub.addMarketplace('example/market')
    const first = await context.hub.list(true)
    expect(first.marketplaces![0]).toMatchObject({ name: 'market', pluginCount: 1, error: null })
    const cache = JSON.parse(readFileSync(join(context.base, 'state', 'hub', 'marketplaces', `${MARKETPLACE_ID}.json`), 'utf8'))
    expect(cache.commit).toBe(SHA)
    expect(first.entries.find(item => item.marketplace)!.delivery).toMatchObject({ source: { kind: 'relative', pinnedRoot: { sha: SHA } } })
  })

  it('does not let user records pass 100, and counts defaults separately', async () => {
    const context = fixture(manifestOf([]), {}, { defaults: true })
    mkdirSync(join(context.root, 'hub'), { recursive: true })
    const records = Array.from({ length: 100 }, (_, index) => ({ id: index.toString(16).padStart(24, '0'), name: `m${index}`, owner: 'o', description: '', source: { kind: 'directory', path: `/tmp/m${index}` }, importedAt: '2026-01-01T00:00:00.000Z' }))
    writeJson(join(context.root, 'hub', 'marketplaces.json'), records)
    expect((await context.hub.list()).marketplaces).toHaveLength(102)
    await expect(context.hub.addMarketplace('example/market')).rejects.toThrow('At most 100')
  })
})

describe('snapshot installation', () => {
  it('installs a sub-folder plugin from the exact commit, off and with a verified receipt', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    expect(item!.delivery).toMatchObject({ source: { kind: 'relative', path: 'plugins/kit', pinnedRoot: { sha: SHA } } })
    const receipt = await context.hub.install(item!.id, item!.version)
    const folder = receiptPackageSource(context.root, receipt)!
    expect(receipt.entry.delivery).toMatchObject({ kind: 'snapshot', repo: 'example/market', sha: SHA, path: 'plugins/kit', files: 2, overlay: false })
    expect(readdirSync(folder).sort()).toEqual(['.claude-plugin', 'skills'])
    expect(existsSync(join(folder, 'ignored.txt'))).toBe(false)
    expect(pi.install).toHaveBeenCalledWith(context.harness, { source: folder })
    expect(receipt.resourceIds).toEqual(['package:kit'])
    expect(receipt.provenance).toMatchObject({ marketplaceSource: { kind: 'github', repo: 'example/market' }, pluginSource: { kind: 'relative', path: 'plugins/kit' } })
    expect(readdirSync(join(context.root, 'hub', 'snapshots'))).toEqual([folder.split('/').pop()])
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'installed', packageSource: folder })
    // Installing again changes nothing.
    expect(await context.hub.install(item!.id, item!.version)).toEqual(receipt)
    expect(pi.install).toHaveBeenCalledTimes(1)
  })

  it('refuses an archive that is not the reviewed commit and leaves nothing behind', async () => {
    // HEAD names the reviewed commit, but the commit-addressed archive says it was built from another.
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { HEAD: kitArchive(), [SHA]: archive([file('plugins/kit/a.txt')], { commit: 'e'.repeat(40) }) })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    await expect(context.hub.install(item!.id, item!.version)).rejects.toThrow('does not name the reviewed commit')
    expect(pi.install).not.toHaveBeenCalled()
    expect(readdirSync(join(context.root, 'hub', 'snapshots'))).toEqual([])
    expect((await context.hub.list()).installed).toEqual([])
  })

  it('refuses an archive that reports no commit at all', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { HEAD: kitArchive(), [SHA]: archive([file('plugins/kit/a.txt')], { commit: null }) })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    await expect(context.hub.install(item!.id, item!.version)).rejects.toThrow('does not name the reviewed commit')
    expect(pi.install).not.toHaveBeenCalled()
  })

  it('refuses a plugin whose archive contains a link and writes no installation', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive([file('plugins/kit/evil', '', { type: '2', link: '/etc/passwd' })]) })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    await expect(context.hub.install(item!.id, item!.version)).rejects.toThrow('something other than a file or folder')
    expect(pi.install).not.toHaveBeenCalled()
    expect(readdirSync(join(context.root, 'hub', 'snapshots'))).toEqual([])
    expect((await context.hub.list()).installed).toEqual([])
  })

  it('removes the snapshot when registering the package fails', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    fakePi(context.harness)
    vi.spyOn(packageInstall, 'install').mockRejectedValue(new Error('Pi failed'))
    vi.spyOn(packageInstall, 'removeConfiguredSource').mockResolvedValue()
    const [item] = await added(context)
    await expect(context.hub.install(item!.id, item!.version)).rejects.toThrow('Pi failed')
    expect(readdirSync(join(context.root, 'hub', 'snapshots'))).toEqual([])
    expect((await context.hub.list()).installed).toEqual([])
  })

  it('writes a manifest for a skill bundle from what the marketplace declares', async () => {
    const bundle = archive([
      { name: `${top}/`, type: '5' }, file('skills/xlsx/SKILL.md', 'xlsx'), file('skills/pdf/SKILL.md', 'pdf'), file('skills/unlisted/SKILL.md', 'u'), file('.claude-plugin/marketplace.json', '{}')
    ], { commit: SHA })
    const context = fixture(manifestOf([plugin('./', { name: 'docs', strict: false, skills: ['./skills/xlsx', './skills/pdf', './skills/missing'] })]), { [SHA]: bundle })
    fakePi(context.harness, 'docs')
    const [item] = await added(context)
    const receipt = await context.hub.install(item!.id, item!.version)
    const folder = receiptPackageSource(context.root, receipt)!
    expect(receipt.entry.delivery).toMatchObject({ kind: 'snapshot', path: '.', overlay: true })
    expect(JSON.parse(readFileSync(join(folder, '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({ name: 'docs', strict: false, skills: ['./skills/xlsx', './skills/pdf'] })
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'installed' })
  })

  it('notices a snapshot edited after review, and an added link, instead of trusting it', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    fakePi(context.harness)
    const [item] = await added(context)
    const receipt = await context.hub.install(item!.id, item!.version)
    const folder = receiptPackageSource(context.root, receipt)!
    writeFileSync(join(folder, 'skills', 'review', 'SKILL.md'), 'edited')
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'changed' })
    await expect(context.hub.install(item!.id, item!.version)).rejects.toThrow('changed or incomplete')
    // The digest decides, not the modification time: the reviewed bytes restored are the reviewed snapshot.
    writeFileSync(join(folder, 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: d\n---\nbody')
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'installed' })
    symlinkSync('/etc/hosts', join(folder, 'link'))
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'changed' })
    rmSync(join(folder, 'link'))
    rmSync(folder, { recursive: true })
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'incomplete' })
  })

  it('still notices an edit when the modification time was set back to hide it', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    fakePi(context.harness)
    const [item] = await added(context)
    const receipt = await context.hub.install(item!.id, item!.version)
    const target = join(receiptPackageSource(context.root, receipt)!, 'skills', 'review', 'SKILL.md')
    // A whole-second modification time can be restored exactly, so only the change time can give the edit away.
    utimesSync(target, 1_700_000_000, 1_700_000_000)
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'installed' })
    const before = statSync(target)
    writeFileSync(target, readFileSync(target, 'utf8').replace('body', 'evil'))
    utimesSync(target, 1_700_000_000, 1_700_000_000)
    const after = statSync(target)
    expect([after.size, after.mtimeMs, after.ino]).toEqual([before.size, before.mtimeMs, before.ino])
    expect(after.ctimeMs).not.toBe(before.ctimeMs)
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'changed' })
  })

  it('uninstalls the snapshot folder, its package source and its attachment choices', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    const receipt = await context.hub.install(item!.id, item!.version)
    const folder = receiptPackageSource(context.root, receipt)!
    await context.hub.uninstall(item!.id, item!.version)
    expect(existsSync(folder)).toBe(false)
    expect(pi.removeSource).toHaveBeenCalledWith(context.harness, folder)
    expect(pi.sources()).toEqual([])
    expect((await context.hub.list()).installed).toEqual([])
    expect(readdirSync(join(context.root, 'hub')).filter(name => name.startsWith('.uninstall-'))).toEqual([])
  })

  it('puts the folder and package source back if uninstall cannot finish', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() })
    const pi = fakePi(context.harness)
    const [item] = await added(context)
    const receipt = await context.hub.install(item!.id, item!.version)
    const folder = receiptPackageSource(context.root, receipt)!
    const register = vi.spyOn(packageInstall, 'registerConfiguredFolder').mockImplementation(async (_harness, source) => { writeJson(join(context.harness.accountsDir, '_shared', 'pi', 'settings.json'), { packages: [...pi.sources(), source] }) })
    // Forgetting the package's attachment choices fails after its source was unregistered and its folder moved.
    vi.spyOn(packageInstall, 'forgetPackage').mockImplementation(() => { throw new Error('attachments failed') })
    await expect(context.hub.uninstall(item!.id, item!.version)).rejects.toThrow('attachments failed')
    expect(register).toHaveBeenCalledWith(context.harness, folder)
    expect(existsSync(join(folder, '.claude-plugin', 'plugin.json'))).toBe(true)
    expect(pi.sources()).toEqual([folder])
    expect((await context.hub.list()).installed[0]).toMatchObject({ state: 'installed' })
  })

  it('does not let the Xingular catalog carry a snapshot', async () => {
    const { hubCatalogSchema } = await import('./schema')
    const entry = { id: 'a/b', title: 't', description: 'd', publisher: 'p', license: 'MIT', version: '1.0.0', category: 'plugin', channel: 'community', tags: [], requires: {}, sourceUrl: 'https://github.com/a/b', delivery: { kind: 'snapshot', repo: 'a/b', sha: SHA, path: '.', sha256: 'f'.repeat(64), files: 1, bytes: 1, overlay: false } }
    expect(hubCatalogSchema.safeParse({ schemaVersion: 1, entries: [entry] }).success).toBe(false)
  })
})

describe('naming a plugin the way Claude Code does', () => {
  it('resolves marketplace/plugin, with or without a version, and lists the choices when unclear', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit'), plugin('./plugins/two', { name: 'two' })]), { [SHA]: kitArchive() })
    const [kit] = await added(context)
    expect(context.hub.resolveRef('market/kit')).toEqual({ id: kit!.id, version: kit!.version })
    expect(context.hub.resolveRef(`market/kit@${kit!.version}`)).toEqual({ id: kit!.id, version: kit!.version })
    expect(context.hub.resolveRef(`${kit!.id}@${kit!.version}`)).toEqual({ id: kit!.id, version: kit!.version })
    expect(() => context.hub.resolveRef('market/missing')).toThrow('No marketplace item matches')
    expect(() => context.hub.resolveRef('market/kit@9.9.9')).toThrow('No marketplace item matches')
  })
})

describe('the hub command line', () => {
  async function run(context: ReturnType<typeof fixture>, ...argv: string[]): Promise<{ code: number; text: string }> {
    const output: string[] = []
    const code = await runHubCli(argv, { write: text => output.push(text), createHarness: () => ({ ...context.harness, hub: context.hub, close: async () => undefined }) as unknown as Harness })
    return { code, text: output.join('') }
  }

  it('lists, hides and restores the built-in marketplaces and adds one by name', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit')]), { [SHA]: kitArchive() }, { defaults: true })
    const listed = await run(context, 'marketplace', 'list')
    expect(listed.text).toContain('claude-plugins-official (built-in)')
    expect(listed.text).toContain('anthropic-agent-skills (built-in)')
    expect((await run(context, 'marketplace', 'remove', 'claude-plugins-official')).text).toContain('Hidden claude-plugins-official')
    expect((await run(context, 'marketplace', 'list')).text).not.toContain('claude-plugins-official')
    expect((await run(context, 'marketplace', 'restore-defaults')).text).toContain('claude-plugins-official (built-in)')
    expect((await run(context, 'marketplace', 'add', 'example/market')).text).toContain('market  github.com/example/market')
    expect((await run(context, 'marketplace', 'remove', 'market')).text).toContain('Removed market')
    expect((await run(context, 'marketplace', 'remove', 'nothing')).code).toBe(1)
    expect((await run(context, 'marketplace', 'bogus')).code).toBe(2)
  })

  it('filters, searches and pages the catalog, and names plugins like Claude Code', async () => {
    const context = fixture(manifestOf([plugin('./plugins/kit'), plugin('./plugins/two', { name: 'two', description: 'Second plugin.' })]), { [SHA]: kitArchive() })
    await context.hub.addMarketplace('example/market')
    const all = await run(context, 'list')
    expect(all.text).toContain('market/kit  ')
    expect(all.text).toContain('market/two  ')
    expect((await run(context, 'list', '--marketplace', 'market', '--search', 'second')).text).not.toContain('market/kit')
    const paged = await run(context, 'list', '--marketplace', 'market', '--limit', '1')
    expect(paged.text).toContain('Showing 1-1 of 2. Use --offset 1 for more.')
    expect((await run(context, 'list', '--limit', '0')).code).toBe(2)
    expect((await run(context, 'show', 'market/kit')).text).toContain('Delivery:')
    fakePi(context.harness)
    const installed = await run(context, 'install', 'market/kit')
    expect(installed.code).toBe(0)
    expect(installed.text).toContain(`from example/market@${SHA.slice(0, 7)}, switched off`)
  })
})
