import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { watch } from 'node:fs'

import { HarnessError, invalid } from '../core/errors'
import { atomicWrite, now, readJson, readJsonOr, writeJson } from '../core/fs'
import type { Harness } from '../harness'
import * as pluginApi from '../plugins/api'
import * as packages from '../plugins/install'
import * as registry from '../variant/components'
import * as attachments from '../plugins/attachments'
import manifest from '../../package.json' with { type: 'json' }
import bundled from './catalog.json' with { type: 'json' }
import { HUB_CATALOG_URL, HUB_MAX_BYTES, HUB_PREVIEW_PAGE_BYTES, claudeMarketplaceCacheSchema, claudeMarketplaceRecordSchema, hubCatalogSchema, hubEntrySchema, hubReceiptSchema, marketplaceDefaultsSchema, meetsMinimum, type ClaudeMarketplaceRecord, type ClaudeMarketplaceSource, type HubCatalog, type HubEntry, type HubOverview, type HubReceipt } from './schema'
import { marketplaceSourceLabel, normalizeMarketplaceSource, parseClaudeMarketplace } from './claudeMarketplace'
import { hasExactNpmVersion, needsSnapshot, pluginSourceBlock, snapshotTarget, type SnapshotTarget } from './claudeSupport'
import { DEFAULT_MARKETPLACES, marketplaceIdOf, type DefaultMarketplace } from './defaults'
import { archiveUrl, bodyChunks, download, resolveCommit } from './github'
import { canonicalRoot, receiptName, receiptPackageSource, snapshotFolder } from './receipts'
import { treeDigest, treeFingerprint } from './snapshotTree'
import { DEFAULT_TAR_LIMITS, extractTarGz } from './tar'
import type { Plugin } from '../plugins/types'

const variantVersion = manifest.version

export interface HubOptions {
  catalogUrl?: string
  catalog?: HubCatalog
  fetch?: typeof globalThis.fetch
  /** The marketplaces shipped with the Harness. Tests pass [] to start without any. */
  defaultMarketplaces?: readonly DefaultMarketplace[]
}

const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
type PayloadDelivery = Extract<HubEntry['delivery'], { kind: 'registry' | 'document' }>
const isPayloadDelivery = (delivery: HubEntry['delivery']): delivery is PayloadDelivery => delivery.kind === 'registry' || delivery.kind === 'document'

// Anchor to the selected root's real location, but never follow links below it.
function ownedPath(root: string, ...parts: string[]): string {
  let path = realpathSync(root)
  for (const part of parts) {
    path = join(path, part)
    try {
      if (lstatSync(path).isSymbolicLink()) throw invalid('A Hub-owned path contains a symbolic link; it was left untouched.')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return path
}

function registryPath(root: string, id: string, kind: string): string {
  if (!/^(skills|prompts|rules)\/[a-z0-9-]{1,64}$/.test(id)) throw invalid('The Hub receipt contains an invalid registry resource path.')
  const [actual, name] = id.split('/')
  if (actual !== kind) throw invalid('The Hub receipt contains a resource outside its registry kind.')
  return ownedPath(root, 'registry', kind, kind === 'skills' ? name : `${name}.md`)
}

/** Acquires an exclusive writer lock. A crashed writer's lock is recovered only when its PID is gone. */
function acquire(path: string): () => void {
  mkdirSync(join(path, '..'), { recursive: true })
  try {
    const file = openSync(path, 'wx', 0o600)
    try { writeFileSync(file, `${process.pid}`) } finally { closeSync(file) }
    return () => rmSync(path, { force: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    // Serialize stale-lock recovery too: two reapers must never remove a new writer's lock.
    let recovery: number
    try { recovery = openSync(`${path}.recovery`, 'wx', 0o600) } catch {
      throw new HarnessError('hub_busy', 'Another installation is using this library. Wait and retry.')
    }
    try {
      const pid = Number(readFileSync(path, 'utf8'))
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0) } catch (probe) {
          if ((probe as NodeJS.ErrnoException).code === 'ESRCH') {
            rmSync(path)
            return acquire(path)
          }
        }
      }
      throw new HarnessError('hub_busy', 'Another installation is using this library. Wait for it to finish and retry.')
    } finally { closeSync(recovery); rmSync(`${path}.recovery`, { force: true }) }
  }
}

/** Catalog data never loads extensions or changes attachment, trust, or connector scopes. */
export class Hub {
  private readonly fallback: HubCatalog
  private readonly fetcher: typeof globalThis.fetch
  private readonly catalogUrl: string
  private readonly defaults: readonly DefaultMarketplace[]
  private readonly memo = new Map<string, { key: string; value: unknown }>()
  private readonly verdicts = new Map<string, { fingerprint: string; digest: string }>()
  private watcher: ReturnType<typeof watch> | null = null
  private refresh: Promise<HubOverview> | null = null
  private installing = false
  private cachedPayload: { key: string; bytes: Buffer; expiresAt: number } | null = null
  get busy(): boolean { return this.installing }

  constructor(private readonly harness: Harness, options: HubOptions = {}) {
    this.fallback = hubCatalogSchema.parse(options.catalog ?? bundled)
    this.fetcher = options.fetch ?? globalThis.fetch
    this.catalogUrl = options.catalogUrl ?? HUB_CATALOG_URL
    this.defaults = options.defaultMarketplaces ?? DEFAULT_MARKETPLACES
  }

  /** Parses a JSON file once per change: a marketplace holds hundreds of entries and `find` reads them on every call. */
  private cached<T>(path: string, parse: (raw: unknown) => T): T {
    let key = 'missing'
    try { const stat = statSync(path); key = `${stat.mtimeMs}:${stat.size}:${stat.ino}` } catch { /* a missing file reads as empty */ }
    const hit = this.memo.get(path)
    if (hit?.key === key) return hit.value as T
    const value = parse(readJson<unknown>(path))
    this.memo.set(path, { key, value })
    return value
  }

  private marketplaceRecords(): ClaudeMarketplaceRecord[] {
    const root = this.harness.dataRoot
    if (!root) return []
    return this.cached(join(root, 'hub', 'marketplaces.json'), raw => claudeMarketplaceRecordSchema.array().max(100).parse(raw ?? []))
  }

  private removedDefaults(): string[] {
    const root = this.harness.dataRoot
    if (!root) return []
    return this.cached(join(root, 'hub', 'marketplace-defaults.json'), raw => {
      const parsed = marketplaceDefaultsSchema.safeParse(raw ?? { removed: [] })
      return parsed.success ? parsed.data.removed : []
    })
  }

  private isDefault(id: string): boolean { return this.defaults.some(item => item.id === id) }

  /** Built-in marketplaces the person has not removed, then the ones they added. */
  private allMarketplaces(): Array<ClaudeMarketplaceRecord & { builtin: boolean }> {
    const removed = new Set(this.removedDefaults())
    const builtin = this.defaults.filter(item => !removed.has(item.id)).map(item => {
      const cache = this.marketplaceCache(item.id)
      return { id: item.id, name: cache?.name ?? item.name, owner: cache?.owner ?? item.owner, description: item.description, source: item.source, importedAt: '', builtin: true }
    })
    return [...builtin, ...this.marketplaceRecords().filter(record => !this.isDefault(record.id)).map(record => ({ ...record, builtin: false }))]
  }

  private marketplaceCache(id: string) {
    return this.cached(join(this.harness.stateDir, 'hub', 'marketplaces', `${id}.json`), raw => claudeMarketplaceCacheSchema.nullable().parse(raw))
  }

  private async marketplaceDocument(source: ClaudeMarketplaceSource): Promise<{ document: unknown; commit: string | null }> {
    if (source.kind === 'directory' || source.kind === 'file') {
      const path = source.kind === 'directory' ? join(source.path, '.claude-plugin', 'marketplace.json') : source.path
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size > HUB_MAX_BYTES) throw invalid('The marketplace manifest must be a regular file under 16 MiB.')
      return { document: JSON.parse(this.decode(readFileSync(path))), commit: null }
    }
    if (source.kind === 'url') return { document: JSON.parse(this.decode(await this.bytes(source.url))), commit: null }
    const path = source.path.split('/').map(encodeURIComponent).join('/')
    // Read the manifest at one commit, so its relative plugin paths name bytes that cannot change. If the
    // commit cannot be learned, fall back to the branch; relative paths are then refused rather than guessed.
    let commit: string | null = null
    try { commit = await resolveCommit(this.fetcher, source.repo, source.ref) } catch { commit = null }
    const attempts: Array<{ ref: string; commit: string | null }> = [
      ...(commit ? [{ ref: commit, commit }] : []),
      ...(source.ref ? [{ ref: source.ref, commit: null }] : [{ ref: 'main', commit: null }, { ref: 'master', commit: null }])
    ]
    let failure: unknown
    for (const attempt of attempts) {
      try { return { document: JSON.parse(this.decode(await this.bytes(`https://raw.githubusercontent.com/${source.repo}/${encodeURIComponent(attempt.ref)}/${path}`))), commit: attempt.commit } } catch (error) { failure = error }
    }
    throw failure
  }

  private async changeMarketplace(action: () => Promise<void>): Promise<HubOverview> {
    const root = this.harness.env.root
    const releaseState = acquire(join(this.harness.stateDir, 'hub', 'install.lock'))
    this.installing = true
    let releaseData: (() => void) | null = null
    try {
      releaseData = acquire(join(root, 'hub', 'install.lock'))
      await action()
      this.harness.bus.emit({ type: 'hub.changed' })
    } finally {
      this.installing = false
      releaseData?.()
      releaseState()
    }
    return this.list()
  }

  private writeCache(id: string, cache: unknown): void {
    writeJson(join(this.harness.stateDir, 'hub', 'marketplaces', `${id}.json`), claudeMarketplaceCacheSchema.parse(cache))
  }

  /** Reads one marketplace again. A failure keeps what was cached and records why. */
  private async refreshOne(record: ClaudeMarketplaceRecord & { builtin: boolean }): Promise<void> {
    const previous = this.marketplaceCache(record.id)
    try {
      const { document, commit } = await this.marketplaceDocument(record.source)
      const parsed = parseClaudeMarketplace(document, record.source, record.id, { commit, ...(record.builtin ? { publisher: record.owner } : {}) })
      if (!record.builtin && parsed.name !== record.name) throw invalid('The marketplace name changed. Remove and add the new marketplace explicitly.')
      this.writeCache(record.id, { entries: parsed.entries, refreshedAt: now(), error: parsed.problems.length ? parsed.problems.join(' ').slice(0, 2000) : null, commit, ...(record.builtin ? { name: parsed.name.slice(0, 100) } : {}) })
    } catch (error) {
      this.writeCache(record.id, { entries: previous?.entries ?? [], refreshedAt: previous?.refreshedAt ?? null, error: (error instanceof Error ? error.message : String(error)).slice(0, 2000), commit: previous?.commit ?? null, ...(previous?.name ? { name: previous.name } : {}) })
    }
  }

  /** Brings the built-in marketplaces back. A name another marketplace already uses blocks the restore. */
  private async restoreDefaultsLocked(ids: readonly string[]): Promise<void> {
    const removed = new Set(this.removedDefaults())
    const restoring = this.defaults.filter(item => ids.includes(item.id) && removed.has(item.id))
    if (!restoring.length) return
    const visible = this.allMarketplaces()
    for (const item of restoring) {
      if (visible.some(record => record.name.toLowerCase() === item.name.toLowerCase())) throw invalid(`A marketplace named ${item.name} is already added. Remove it before restoring the built-in one.`)
    }
    writeJson(join(this.harness.env.root, 'hub', 'marketplace-defaults.json'), { removed: [...removed].filter(id => !restoring.some(item => item.id === id)) })
    for (const item of restoring) await this.refreshOne({ id: item.id, name: item.name, owner: item.owner, description: item.description, source: item.source, importedAt: '', builtin: true })
  }

  async addMarketplace(input: string): Promise<HubOverview> {
    return this.changeMarketplace(async () => {
      const source = normalizeMarketplaceSource(input)
      const id = marketplaceIdOf(source)
      if (this.isDefault(id)) {
        // Adding a built-in marketplace's own source is how it is restored.
        if (!this.removedDefaults().includes(id)) throw invalid('This marketplace is already added.')
        return this.restoreDefaultsLocked([id])
      }
      const records = this.marketplaceRecords()
      if (records.some(record => record.id === id)) throw invalid('This marketplace is already added.')
      if (records.length >= 100) throw invalid('At most 100 marketplaces can be added. Remove one first.')
      const { document, commit } = await this.marketplaceDocument(source)
      const parsed = parseClaudeMarketplace(document, source, id, { commit })
      if (this.allMarketplaces().some(record => record.name.toLowerCase() === parsed.name.toLowerCase())) throw invalid('A marketplace with this name is already added.')
      const record = claudeMarketplaceRecordSchema.parse({ id, name: parsed.name, owner: parsed.owner, description: parsed.description.slice(0, 500), source, importedAt: now() })
      this.writeCache(id, { entries: parsed.entries, refreshedAt: now(), error: parsed.problems.length ? parsed.problems.join(' ').slice(0, 2000) : null, commit })
      writeJson(join(this.harness.env.root, 'hub', 'marketplaces.json'), [...records, record])
    })
  }

  async refreshMarketplace(id: string): Promise<HubOverview> {
    return this.changeMarketplace(async () => {
      const record = this.allMarketplaces().find(item => item.id === id)
      if (!record) throw invalid('Marketplace not found.')
      await this.refreshOne(record)
    })
  }

  /** Refreshes every marketplace in one pass. A busy library is skipped rather than waited for. */
  private async refreshMarketplaces(): Promise<void> {
    let releaseState: (() => void) | null = null
    let releaseData: (() => void) | null = null
    try {
      releaseState = acquire(join(this.harness.stateDir, 'hub', 'install.lock'))
      releaseData = acquire(join(this.harness.env.root, 'hub', 'install.lock'))
    } catch (error) {
      releaseData?.(); releaseState?.()
      if (error instanceof HarnessError) return
      throw error
    }
    this.installing = true
    try {
      await Promise.allSettled(this.allMarketplaces().map(record => this.refreshOne(record)))
      this.harness.bus.emit({ type: 'hub.changed' })
    } finally { this.installing = false; releaseData(); releaseState() }
  }

  async removeMarketplace(id: string): Promise<HubOverview> {
    return this.changeMarketplace(async () => {
      const records = this.marketplaceRecords()
      if (this.isDefault(id)) {
        // A built-in marketplace is hidden, not deleted: its source stays known so it can be restored.
        writeJson(join(this.harness.env.root, 'hub', 'marketplace-defaults.json'), { removed: [...new Set([...this.removedDefaults(), id])] })
        if (records.some(record => record.id === id)) writeJson(join(this.harness.env.root, 'hub', 'marketplaces.json'), records.filter(record => record.id !== id))
        rmSync(join(this.harness.stateDir, 'hub', 'marketplaces', `${id}.json`), { force: true })
        return
      }
      if (!records.some(record => record.id === id)) throw invalid('Marketplace not found.')
      writeJson(join(this.harness.env.root, 'hub', 'marketplaces.json'), records.filter(record => record.id !== id))
    })
  }

  async restoreDefaultMarketplaces(): Promise<HubOverview> {
    return this.changeMarketplace(() => this.restoreDefaultsLocked(this.defaults.map(item => item.id)))
  }

  private receipts(): HubReceipt[] {
    const root = this.harness.dataRoot
    if (!root) return []
    const values = readJson<unknown[]>(join(root, 'hub', 'installed.json')) ?? []
    if (!Array.isArray(values)) throw invalid('The hub installation records could not be read.')
    return values.map((value) => hubReceiptSchema.parse(value))
  }

  private snapshot(): HubOverview {
    const cached = readJsonOr<{ catalog: unknown; at: string } | null>(join(this.harness.stateDir, 'hub', 'catalog.json'), null)
    const parsed = hubCatalogSchema.safeParse(cached?.catalog)
    const catalog = parsed.success ? parsed.data : this.fallback
    const installed = this.receipts().map((receipt) => ({ ...receipt, state: this.receiptState(receipt), packageSource: receiptPackageSource(this.harness.env.root, receipt) }))
    const visible = this.allMarketplaces()
    const marketplaces = visible.map(record => {
      const cache = this.marketplaceCache(record.id)
      return { id: record.id, name: record.name, format: 'claude-code' as const, source: marketplaceSourceLabel(record.source), pluginCount: cache?.entries.length ?? 0, refreshedAt: cache?.refreshedAt ?? null, error: cache?.error ?? null, ...(record.builtin ? { builtin: true } : {}) }
    })
    const entries = new Map(catalog.entries.map((entry) => [`${entry.id}@${entry.version}`, entry]))
    for (const record of visible) for (const entry of this.marketplaceCache(record.id)?.entries ?? []) entries.set(`${entry.id}@${entry.version}`, entry)
    for (const receipt of installed) if (!entries.has(`${receipt.entry.id}@${receipt.entry.version}`)) entries.set(`${receipt.entry.id}@${receipt.entry.version}`, receipt.entry)
    return { entries: [...entries.values()], installed, marketplaces, hiddenDefaults: this.defaults.filter(item => this.removedDefaults().includes(item.id)).map(item => item.name), origin: parsed.success ? 'cached' : 'bundled', refreshedAt: parsed.success ? cached!.at : null, error: null, dataRoot: this.harness.dataRoot, stateDir: this.harness.stateDir }
  }

  private receiptState(receipt: HubReceipt): 'installed' | 'changed' | 'incomplete' {
    if (receipt.entry.delivery.kind === 'snapshot') return this.snapshotState(receipt, receipt.entry.delivery.sha256)
    if (receipt.document && receipt.entry.delivery.kind === 'document') {
      if (receipt.document !== `${receiptName(receipt.entry)}.json`) return 'incomplete'
      try {
        const path = ownedPath(this.harness.dataRoot!, 'hub', 'documents', receipt.document)
        const stat = lstatSync(path)
        if (!stat.isFile() || stat.size > HUB_MAX_BYTES) return 'incomplete'
        return digest(readFileSync(path)) === receipt.entry.delivery.sha256 ? 'installed' : 'changed'
      } catch { return 'incomplete' }
    }
    return this.present(receipt) ? 'installed' : 'incomplete'
  }

  private configured(source: string): boolean {
    const settings = readJsonOr<{ packages?: Array<string | { source: string }> }>(join(this.harness.accountsDir, '_shared', 'pi', 'settings.json'), {})
    return settings.packages?.some((item) => (typeof item === 'string' ? item : item.source) === source) ?? false
  }

  /** A snapshot is installed when its folder is there, Pi's settings name it, and its files still match the reviewed digest. */
  private snapshotState(receipt: HubReceipt, expected: string): 'installed' | 'changed' | 'incomplete' {
    const root = this.harness.dataRoot
    if (!root) return 'incomplete'
    try {
      const folder = ownedPath(root, 'hub', 'snapshots', receiptName(receipt.entry))
      if (!lstatSync(folder).isDirectory() || !this.configured(folder)) return 'incomplete'
      // Hashing every file on each listing would be slow; hash again only when the folder's metadata changed.
      const fingerprint = treeFingerprint(folder)
      const known = this.verdicts.get(folder)
      const actual = known?.fingerprint === fingerprint ? known.digest : treeDigest(folder).digest
      this.verdicts.set(folder, { fingerprint, digest: actual })
      return actual === expected ? 'installed' : 'changed'
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'incomplete' : 'changed'
    }
  }

  private present(receipt: HubReceipt): boolean {
    const root = this.harness.dataRoot
    if (!root) return false
    try {
      if (receipt.entry.delivery.kind === 'snapshot') {
        const folder = ownedPath(root, 'hub', 'snapshots', receiptName(receipt.entry))
        return lstatSync(folder).isDirectory() && this.configured(folder)
      }
      if (receipt.document) {
        if (receipt.entry.delivery.kind !== 'document' || receipt.document !== `${receiptName(receipt.entry)}.json`) return false
        const path = ownedPath(root, 'hub', 'documents', receipt.document)
        const stat = lstatSync(path)
        return stat.isFile() && stat.size <= HUB_MAX_BYTES && digest(readFileSync(path)) === receipt.entry.delivery.sha256
      }
      if (receipt.entry.delivery.kind === 'registry') return receipt.resourceIds.length > 0 && receipt.resourceIds.every((id) => {
        const kind = receipt.entry.delivery.kind === 'registry' ? receipt.entry.delivery.registryKind : ''
        const path = registryPath(root, id, kind)
        return lstatSync(kind === 'skills' ? ownedPath(root, 'registry', kind, id.split('/')[1], 'SKILL.md') : path).isFile()
      })
      if (receipt.entry.delivery.kind === 'pi-package') {
        return this.configured(receipt.entry.delivery.source)
      }
    } catch { return false }
    return false
  }

  async list(refresh = false): Promise<HubOverview> {
    let overview: HubOverview
    if (refresh) {
      this.refresh ??= (async () => {
        const [catalog] = await Promise.all([this.refreshCatalog(), this.refreshMarketplaces()])
        return { ...this.snapshot(), origin: catalog.origin, error: catalog.error }
      })().finally(() => { this.refresh = null })
      overview = await this.refresh
    } else overview = this.snapshot()
    if (overview.installed.some(receipt => receipt.state === 'installed' && receiptPackageSource(this.harness.env.root, receipt))) {
      try {
        const plugins = await pluginApi.list(this.harness, {})
        overview.installed = overview.installed.map(receipt => {
          const source = receiptPackageSource(this.harness.env.root, receipt)
          if (receipt.state !== 'installed' || !source) return receipt
          const found = plugins.some(plugin => plugin.install?.source === source && plugin.path !== null && receipt.resourceIds.includes(plugin.id))
          return found ? receipt : { ...receipt, state: 'incomplete' as const }
        })
      } catch {
        // Listing must retain cached receipts if package discovery is unavailable.
      }
    }
    return overview
  }

  private async bytes(url: string): Promise<Buffer> {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.port || parsed.hostname !== 'raw.githubusercontent.com') throw invalid('Hub downloads must use public raw.githubusercontent.com HTTPS URLs.')
    const response = await this.fetcher(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`The catalog source returned ${response.status}.`)
    if (Number(response.headers.get('content-length') ?? 0) > HUB_MAX_BYTES) throw invalid('The hub download exceeds 16 MiB.')
    if (!response.body) throw invalid('The hub download has no body.')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > HUB_MAX_BYTES) throw invalid('The hub download exceeds 16 MiB.')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => undefined) }
    return Buffer.concat(chunks)
  }

  private async refreshCatalog(): Promise<HubOverview> {
    try {
      const catalog = hubCatalogSchema.parse(JSON.parse(this.decode(await this.bytes(this.catalogUrl))))
      writeJson(join(this.harness.stateDir, 'hub', 'catalog.json'), { catalog, at: now() })
      this.harness.bus.emit({ type: 'hub.changed' })
      return { ...this.snapshot(), origin: 'remote' }
    } catch (error) {
      return { ...this.snapshot(), error: error instanceof Error ? error.message : String(error) }
    }
  }

  private decode(bytes: Buffer): string {
    const text = bytes.toString('utf8')
    if (!Buffer.from(text).equals(bytes)) throw invalid('Hub JSON must use valid UTF-8.')
    return text
  }

  private find(id: string, version: string): HubEntry {
    const entry = this.snapshot().entries.find((item) => item.id === id && item.version === version)
    if (!entry) throw invalid('That item version is not in this catalog. Refresh the Hub and try again.')
    return entry
  }

  /**
   * Resolves what a person types to one exact item. `id@version` is exact; `marketplace/plugin` with an
   * optional `@version` names a Claude plugin the way Claude Code does. An unclear name lists the choices.
   */
  resolveRef(ref: string): { id: string; version: string } {
    const entries = this.snapshot().entries
    const exact = entries.find(entry => `${entry.id}@${entry.version}` === ref)
    if (exact) return { id: exact.id, version: exact.version }
    const at = ref.lastIndexOf('@')
    const name = at > 0 ? ref.slice(0, at) : ref
    const version = at > 0 ? ref.slice(at + 1) : null
    const matches = entries.filter(entry => (!version || entry.version === version) && (entry.id === name || (entry.delivery.kind === 'claude-plugin' && entry.marketplace && `${entry.marketplace.name}/${entry.delivery.pluginName}` === name)))
    if (matches.length === 1) return { id: matches[0].id, version: matches[0].version }
    if (!matches.length) throw invalid(`No marketplace item matches ${ref}. Refresh the marketplaces and try again.`)
    throw invalid(`${ref} matches more than one item: ${matches.map(entry => `${entry.id}@${entry.version}`).join(', ')}. Name one exactly.`)
  }

  async get(id: string, version: string, preview = false): Promise<HubEntry> {
    const entry = this.find(id, version)
    if (!preview || !isPayloadDelivery(entry.delivery) || entry.delivery.bundled !== undefined) return entry
    const bytes = await this.bytes(entry.delivery.url)
    if (digest(bytes) !== entry.delivery.sha256) throw invalid('The downloaded item differs from the reviewed version.')
    return { ...entry, delivery: { ...entry.delivery, bundled: this.decode(bytes) } }
  }

  private async verifiedPayload(entry: HubEntry): Promise<Buffer> {
    if (!isPayloadDelivery(entry.delivery)) throw invalid('This item does not have a JSON payload preview.')
    const key = `${entry.id}@${entry.version}`
    if (this.cachedPayload?.key === key && this.cachedPayload.expiresAt > Date.now()) return this.cachedPayload.bytes
    const bytes = entry.delivery.bundled === undefined ? await this.bytes(entry.delivery.url) : Buffer.from(entry.delivery.bundled)
    if (digest(bytes) !== entry.delivery.sha256) throw invalid('The downloaded item differs from the reviewed version. Nothing was installed.')
    this.decode(bytes)
    this.cachedPayload = { key, bytes, expiresAt: Date.now() + 5 * 60 * 1000 }
    return bytes
  }

  async preview(id: string, version: string, offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw invalid('Preview offset must be a non-negative byte position.')
    const entry = this.find(id, version)
    const bytes = await this.verifiedPayload(entry)
    if (offset > bytes.length || offset < bytes.length && (bytes[offset] & 0xc0) === 0x80) throw invalid('Preview offset is outside the payload or splits a UTF-8 character.')
    let end = Math.min(offset + HUB_PREVIEW_PAGE_BYTES, bytes.length)
    while (end > offset && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1
    const content = this.decode(bytes.subarray(offset, end))
    return { entry, content, offset, nextOffset: end, totalBytes: bytes.length, done: end >= bytes.length }
  }

  async install(id: string, version: string): Promise<HubReceipt> {
    const root = this.harness.env.root
    const releaseState = acquire(join(this.harness.stateDir, 'hub', 'install.lock'))
    this.installing = true
    let releaseData: (() => void) | null = null
    let snapshotToClean: string | null = null
    try {
      mkdirSync(root, { recursive: true })
      releaseData = acquire(ownedPath(root, 'hub', 'install.lock'))
      let entry = hubEntrySchema.parse(this.find(id, version))
      let provenance: HubReceipt['provenance']
      let snapshotPlan: SnapshotTarget | null = null
      if (entry.delivery.kind === 'claude-plugin') {
        const { source, marketplaceId } = entry.delivery
        const marketplace = this.allMarketplaces().find(record => record.id === marketplaceId)
        if (!marketplace) throw invalid('The source marketplace is no longer registered.')
        provenance = { marketplaceSource: marketplace.source, pluginSource: source }
        const target = snapshotTarget(entry, marketplace.source)
        let packageSource: string | null = null
        if (target && needsSnapshot(target, entry)) snapshotPlan = target
        else if (target) packageSource = `git:https://github.com/${target.repo}@${target.sha}`
        else if (source.kind === 'npm' && !source.registry && hasExactNpmVersion(source.package, source.version)) {
          const packageName = source.version && !/@\d+\.\d+\.\d/.test(source.package) ? `${source.package}@${source.version}` : source.package
          packageSource = `npm:${packageName}`
        } else throw invalid(`This Claude marketplace source cannot yet be installed. ${pluginSourceBlock(entry, marketplace.source) ?? ''}`.trim())
        if (packageSource) entry = hubEntrySchema.parse({ ...entry, delivery: { kind: 'pi-package', source: packageSource } })
      }
      if (entry.requires.harness && !meetsMinimum(variantVersion, entry.requires.harness)) throw invalid(`This item requires Harness ${entry.requires.harness} or newer.`)
      const records = this.receipts()
      const existing = records.find((receipt) => receipt.entry.id === id && receipt.entry.version === version)
      if (existing && this.receiptState(existing) === 'installed') {
        const source = receiptPackageSource(root, existing)
        if (!source) return existing
        if ((await pluginApi.list(this.harness, {})).some(plugin => plugin.install?.source === source && plugin.path !== null && existing.resourceIds.includes(plugin.id))) return existing
      }
      if (existing) throw invalid('This marketplace receipt is changed or incomplete. Uninstall it before installing this version again.')
      const remaining = records.filter((record) => record !== existing)
      if (snapshotPlan) {
        const staged = await this.fetchSnapshot(entry, snapshotPlan)
        snapshotToClean = staged.folder
        entry = hubEntrySchema.parse({ ...entry, delivery: staged.delivery })
      }
      const receipt: HubReceipt = { entry, installedAt: now(), resourceIds: [], document: null, ...(provenance ? { provenance } : {}) }
      const choicesBefore = attachments.load(root)
      if (entry.delivery.kind === 'pi-package' || entry.delivery.kind === 'snapshot') {
        const source = receiptPackageSource(root, { entry })!
        if (remaining.some((record) => record.entry.id === id && this.present(record))) throw invalid('Another version is already installed. Manage the existing plugin before replacing it.')
        const before = await pluginApi.list(this.harness, {})
        // A pinned package is the same package at another version; a snapshot folder is only itself.
        const identity = (value: string): string => (entry.delivery.kind === 'snapshot' ? value : value.slice(0, value.lastIndexOf('@')))
        const configured = this.harness.accountsDir ? readJsonOr<{ packages?: Array<string | { source: string }> }>(join(this.harness.accountsDir, '_shared', 'pi', 'settings.json'), {}).packages ?? [] : []
        if (before.some((plugin) => plugin.install && identity(plugin.install.source) === identity(source)) || configured.some(item => identity(typeof item === 'string' ? item : item.source) === identity(source))) throw invalid('This package is already installed. Manage it in Plugins.')
        let after: Awaited<ReturnType<typeof packages.install>>
        try { after = await packages.install(this.harness, { source }) } catch (error) {
          try { await packages.removeConfiguredSource(this.harness, source) } catch {
            throw invalid('Installation failed and its configured source could not be removed. Review the source in Plugins before retrying.')
          }
          throw error
        }
        receipt.resourceIds = after.filter((plugin) => plugin.install?.source === source && !before.some((old) => old.id === plugin.id)).map((plugin) => plugin.id)
        if (!receipt.resourceIds.length) {
          try { await packages.removeConfiguredSource(this.harness, source) } catch {
            throw invalid('The package could not be discovered or removed. Review its configured source in Plugins before retrying.')
          }
          throw invalid('The package did not add an installable plugin. Its configured source was removed; no marketplace installation was recorded.')
        }
      } else {
        const delivery = entry.delivery
        if (delivery.kind === 'claude-plugin') throw invalid('This plugin source cannot be installed.')
        const bytes = await this.verifiedPayload(entry)
        const text = this.decode(bytes)
        if (delivery.kind === 'document') {
          JSON.parse(text)
          receipt.document = `${receiptName(entry)}.json`
          const documentPath = ownedPath(root, 'hub', 'documents', receipt.document)
          try { lstatSync(documentPath); throw invalid('A file already exists at the Hub document path. Review or remove it before installing.') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          atomicWrite(documentPath, bytes)
        } else {
          const payload = JSON.parse(text)
          ownedPath(root, 'registry', delivery.registryKind)
          const previous = new Set(registry.list(root).map((item) => item.id))
          const imported = registry.importItems(root, delivery.registryKind, payload.items)
          receipt.resourceIds = imported.filter((item) => !previous.has(item.id)).map((item) => item.id)
          const choices = structuredClone(choicesBefore)
          const ids = new Set(receipt.resourceIds)
          for (const scope of [choices.global, ...Object.values(choices.agents), ...Object.values(choices.projects)]) {
            scope.on = scope.on.filter((id) => !ids.has(id))
            scope.off = scope.off.filter((id) => !ids.has(id))
          }
          try { attachments.save(root, choices) } catch (error) {
            const failed: string[] = []
            for (const id of receipt.resourceIds) {
              try { rmSync(registryPath(root, id, delivery.registryKind), { recursive: true, force: true }) } catch { failed.push(id) }
            }
            if (failed.length) throw invalid(`Installation failed and could not remove ${failed.join(', ')}. Review those registry paths before retrying. Original error: ${error instanceof Error ? error.message : String(error)}`)
            throw error
          }
        }
      }
      try { writeJson(join(root, 'hub', 'installed.json'), [...remaining, receipt]) } catch (error) {
        const failed: string[] = []
        if (receipt.document) try { rmSync(ownedPath(root, 'hub', 'documents', receipt.document), { force: true }) } catch { failed.push(`document ${receipt.document}`) }
        if (entry.delivery.kind === 'registry') {
          for (const id of receipt.resourceIds) {
            try { rmSync(registryPath(root, id, entry.delivery.registryKind), { recursive: true, force: true }) } catch { failed.push(id) }
          }
          try { attachments.save(root, choicesBefore) } catch { failed.push('attachment choices') }
        }
        if (entry.delivery.kind === 'pi-package' || entry.delivery.kind === 'snapshot') for (const pluginId of receipt.resourceIds) await packages.removeDirect(this.harness, { pluginId })
        if (failed.length) throw invalid(`Installation failed and could not restore ${failed.join(', ')}. Review these resources before retrying. Original error: ${error instanceof Error ? error.message : String(error)}`)
        throw error
      }
      snapshotToClean = null
      this.harness.bus.emit({ type: 'hub.changed' })
      this.harness.bus.emit({ type: 'plugins.changed' })
      return receipt
    } catch (error) {
      // A failed install leaves no snapshot behind: nothing owns the folder without a receipt.
      if (snapshotToClean) try { rmSync(snapshotToClean, { recursive: true, force: true }) } catch { /* swept by the next install */ }
      throw error
    } finally { this.installing = false; releaseData?.(); releaseState() }
  }

  /**
   * Downloads the plugin's folder of one GitHub commit into a managed snapshot. The bytes are
   * addressed by the commit, extracted by a bounded extractor that never writes a link, hashed as
   * they are written, and read back before the folder is put in place. No code is run.
   */
  private async fetchSnapshot(entry: HubEntry, target: SnapshotTarget): Promise<{ delivery: Extract<HubEntry['delivery'], { kind: 'snapshot' }>; folder: string }> {
    const root = this.harness.env.root
    const base = ownedPath(root, 'hub', 'snapshots')
    mkdirSync(base, { recursive: true })
    // The install lock is held, so a staging folder from an earlier run belongs to a writer that died.
    for (const name of readdirSync(base)) if (name.startsWith('.stage-')) rmSync(join(base, name), { recursive: true, force: true })
    const folder = snapshotFolder(canonicalRoot(root), entry)
    try { lstatSync(folder); rmSync(folder, { recursive: true, force: true }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const stage = mkdtempSync(join(base, '.stage-'))
    try {
      const tree = join(stage, 'tree')
      mkdirSync(tree)
      const response = await download(this.fetcher, archiveUrl(target.repo, target.sha), { timeoutMs: DEFAULT_TAR_LIMITS.timeoutMs })
      const result = await extractTarGz(bodyChunks(response, DEFAULT_TAR_LIMITS.compressedBytes), { subPath: target.path, destination: tree })
      if (result.commit !== target.sha) throw invalid('The downloaded archive does not name the reviewed commit. Nothing was installed.')
      const overlay = this.writeOverlay(tree, entry)
      const summary = treeDigest(tree)
      renameSync(tree, folder)
      return { folder, delivery: { kind: 'snapshot', repo: target.repo, sha: target.sha, path: target.path, sha256: summary.digest, files: summary.files, bytes: summary.bytes, overlay } }
    } finally { rmSync(stage, { recursive: true, force: true }) }
  }

  /**
   * A folder with no plugin manifest of its own (a skill bundle a marketplace describes) gets one
   * written from the marketplace entry, so it has a name and the components the entry declares.
   */
  private writeOverlay(tree: string, entry: HubEntry): boolean {
    if (['package.json', 'plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json'].some(file => existsSync(join(tree, file)))) return false
    if (entry.delivery.kind !== 'claude-plugin') return false
    const declared = entry.delivery.declared
    const present = (path: string): boolean => { try { const stat = lstatSync(join(tree, path)); return stat.isDirectory() || stat.isFile() } catch { return false } }
    const listed = (paths: string[] | undefined): string[] => (paths ?? []).filter(present).map(path => `./${path}`)
    const manifest: Record<string, unknown> = { name: entry.delivery.pluginName, description: entry.description, version: entry.version }
    for (const key of ['skills', 'commands', 'agents'] as const) {
      const paths = listed(declared?.[key])
      if (paths.length) manifest[key] = paths
    }
    // Claude's own name for "this entry is the whole definition": only the listed skills belong to the plugin.
    if (manifest.skills) manifest.strict = false
    mkdirSync(join(tree, '.claude-plugin'), { recursive: true })
    atomicWrite(join(tree, '.claude-plugin', 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    return true
  }

  async uninstall(id: string, version: string): Promise<HubReceipt> {
    const root = this.harness.env.root
    const releaseState = acquire(join(this.harness.stateDir, 'hub', 'install.lock'))
    this.installing = true
    let releaseData: (() => void) | null = null
    try {
      releaseData = acquire(ownedPath(root, 'hub', 'install.lock'))
      const records = this.receipts()
      const receipt = records.find((item) => item.entry.id === id && item.entry.version === version)
      if (!receipt) throw invalid('This Hub installation receipt no longer exists.')
      const staged = mkdtempSync(ownedPath(root, 'hub', '.uninstall-'))
      const moves: Array<{ source: string; staged: string }> = []
      let choicesBefore: ReturnType<typeof attachments.load> | null = null
      let committed = false
      let rollbackComplete = true
      // A snapshot's package is unregistered after its folder moves; this remembers it so a failure can undo that.
      let unregistered: string | null = null
      try {
        const ownedPaths: string[] = []
        if (receipt.document) {
          if (receipt.entry.delivery.kind !== 'document' || receipt.document !== `${receiptName(receipt.entry)}.json`) throw invalid('The Hub receipt has an invalid document path.')
          const path = ownedPath(root, 'hub', 'documents', receipt.document)
          try {
            const stat = lstatSync(path)
            if (!stat.isFile()) throw invalid('The receipt-owned document path is not a regular file; it was left untouched.')
            ownedPaths.push(path)
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        }
        let snapshotPlugin: Plugin | undefined
        const snapshotSource = receipt.entry.delivery.kind === 'snapshot' ? snapshotFolder(canonicalRoot(root), receipt.entry) : null
        if (snapshotSource) {
          const folder = ownedPath(root, 'hub', 'snapshots', receiptName(receipt.entry))
          try {
            if (!lstatSync(folder).isDirectory()) throw invalid('The receipt-owned snapshot path is not a folder; it was left untouched.')
            ownedPaths.push(folder)
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          // Found while the folder still exists: afterwards the package can no longer be discovered.
          snapshotPlugin = (await pluginApi.list(this.harness, {})).find(plugin => plugin.install?.source === snapshotSource && plugin.path !== null && receipt.resourceIds.includes(plugin.id))
        }
        if (receipt.entry.delivery.kind === 'registry') {
          const expectedKind = receipt.entry.delivery.registryKind
          for (const id of receipt.resourceIds) {
            const path = registryPath(root, id, expectedKind)
            try {
              const stat = lstatSync(path)
              if (expectedKind === 'skills' ? !stat.isDirectory() : !stat.isFile()) throw invalid('The receipt-owned registry path has an unexpected type; it was left untouched.')
              ownedPaths.push(path)
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          }
          choicesBefore = attachments.load(root)
          const choices = structuredClone(choicesBefore)
          const owned = new Set(receipt.resourceIds)
          for (const scope of [choices.global, ...Object.values(choices.agents), ...Object.values(choices.projects)]) {
            scope.on = scope.on.filter((value) => !owned.has(value))
            scope.off = scope.off.filter((value) => !owned.has(value))
          }
          writeJson(join(staged, 'recovery.json'), { receipt: { id, version }, paths: ownedPaths, choicesBefore })
          for (let index = 0; index < ownedPaths.length; index += 1) {
            const source = ownedPaths[index]
            const destination = join(staged, String(index))
            renameSync(source, destination)
            moves.push({ source, staged: destination })
          }
          attachments.save(root, choices)
        } else {
          if (ownedPaths.length) writeJson(join(staged, 'recovery.json'), { receipt: { id, version }, paths: ownedPaths })
          for (let index = 0; index < ownedPaths.length; index += 1) {
            const source = ownedPaths[index]
            const destination = join(staged, String(index))
            renameSync(source, destination)
            moves.push({ source, staged: destination })
          }
        }
        if (receipt.entry.delivery.kind === 'pi-package') {
          const source = receipt.entry.delivery.source
          const sameSource = (await pluginApi.list(this.harness, {})).filter(plugin => plugin.install?.source === source)
          const discovered = sameSource.find(plugin => plugin.path !== null && receipt.resourceIds.includes(plugin.id))
          if (discovered) await packages.removeDirect(this.harness, { pluginId: discovered.id })
          else await packages.removeConfiguredSource(this.harness, source)
        }
        if (snapshotSource) {
          await packages.removeConfiguredSource(this.harness, snapshotSource)
          unregistered = snapshotSource
          if (snapshotPlugin) packages.forgetPackage(this.harness, snapshotPlugin)
        }
        writeJson(join(root, 'hub', 'installed.json'), records.filter((item) => item !== receipt))
        committed = true
        try { rmSync(staged, { recursive: true, force: true }) } catch { /* The receipt is removed; leave the staged copy for disk recovery. */ }
        this.cachedPayload = this.cachedPayload?.key === `${id}@${version}` ? null : this.cachedPayload
        this.harness.bus.emit({ type: 'hub.changed' })
        this.harness.bus.emit({ type: 'plugins.changed' })
        return receipt
      } catch (error) {
        if (!committed) {
          if (choicesBefore) try { attachments.save(root, choicesBefore) } catch { rollbackComplete = false }
          for (const move of moves.reverse()) {
            try {
              const relative = move.source.slice(realpathSync(root).length + 1).split(/[\\/]/)
              const destination = ownedPath(root, ...relative)
              try { lstatSync(destination); throw invalid('The original path is occupied.') } catch (check) {
                if ((check as NodeJS.ErrnoException).code !== 'ENOENT') throw check
              }
              renameSync(move.staged, destination)
            } catch { rollbackComplete = false }
          }
          if (unregistered) try { await packages.registerConfiguredFolder(this.harness, unregistered) } catch { rollbackComplete = false }
          if (rollbackComplete) try { rmSync(staged, { recursive: true, force: true }) } catch { /* Keep the staging directory for recovery. */ }
          else throw invalid(`Uninstall failed and could not be fully restored. Recovery data remains at ${staged}. Original error: ${error instanceof Error ? error.message : String(error)}`)
        }
        throw error
      }
    } finally { this.installing = false; releaseData?.(); releaseState() }
  }

  readDocument(id: string, version: string): { entry: HubEntry; content: string } {
    const receipt = this.receipts().find((item) => item.entry.id === id && item.entry.version === version)
    if (!receipt?.document || receipt.document !== `${receiptName(receipt.entry)}.json`) throw invalid('Install this document before opening it.')
    const path = ownedPath(this.harness.env.root, 'hub', 'documents', receipt.document)
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > HUB_MAX_BYTES) throw invalid('The saved document is not a bounded regular file.')
    const content = readFileSync(path, 'utf8')
    if (receipt.entry.delivery.kind !== 'document' || digest(content) !== receipt.entry.delivery.sha256) throw invalid('The saved document differs from the installed version. Import edited files explicitly instead.')
    return { entry: receipt.entry, content }
  }

  watch(root: string): void {
    this.watcher?.close()
    mkdirSync(join(root, 'hub'), { recursive: true })
    this.watcher = watch(join(root, 'hub'), { persistent: false }, (_event, name) => {
      if (name === 'installed.json') this.harness.bus.emit({ type: 'hub.changed' })
    })
    this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null })
  }

  close(): void { this.watcher?.close(); this.watcher = null }
}
