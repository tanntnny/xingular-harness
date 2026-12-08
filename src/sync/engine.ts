// SyncEngine: coordinates E2EE blob/log replication, selective SyncPolicy, HLC ordering,
// per-device cursors, conflict recording, and pluggable transports across registered namespace adapters.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { SecretStore } from '../accounts/secrets'
import { HarnessError } from '../core/errors'
import { readJsonOr, writeJson } from '../core/fs'
import { blindBlobId, openVaultBytes, openVaultJson, sealVaultBytes, sealVaultJson, sha256Hex, vaultFingerprint } from './crypto'
import type { DeviceRegistry } from './devices'
import { FolderTransport } from './folderTransport'
import { HlcClock } from './hlc'
import { ObjectStoreTransport } from './objectStoreTransport'
import { PeerServer, PeerSyncTransport, pingPeer } from './peerTransport'
import { SyncServerTransport } from './serverTransport'
import {
  DEFAULT_SYNC_POLICY,
  type SyncAdapterContext,
  type SyncBlobRef,
  type SyncConflict,
  type SyncLogEntry,
  type SyncNamespaceAdapter,
  type SyncPolicy,
  type SyncStatus,
  type SyncTransport,
  type SyncTransportConfig
} from './types'

interface SyncStateFile {
  version: 1
  transport: SyncTransportConfig
  cursors: Record<string, string>
  lastPushHlc: Record<string, string>
  lastSyncedAt: string | null
  conflicts: SyncConflict[]
}

const TRANSPORT_SECRET_KEY = 'sync/transport-secret'
const POLICY_NAMESPACE = 'harness:sync-policy'

export class SyncEngine {
  private readonly statePath: string
  private readonly policyPath: string
  private readonly adapters = new Map<string, SyncNamespaceAdapter>()
  private transport: SyncTransport | null = null
  private clock: HlcClock | null = null
  private peerServer: PeerServer | null = null
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null
  private unsubscribePush: (() => void) | null = null
  private syncing = false
  private state: SyncStateFile
  private policy: SyncPolicy

  constructor(
    private readonly dataRoot: () => string | null,
    stateDir: string,
    readonly devices: DeviceRegistry,
    private readonly secrets: SecretStore
  ) {
    this.statePath = join(stateDir, 'sync-state.json')
    this.policyPath = join(stateDir, 'sync-policy.json')
    const saved = readJsonOr<Partial<SyncStateFile>>(this.statePath, {})
    this.state = {
      version: 1,
      transport: saved.transport ? structuredClone(saved.transport) : { kind: 'none' },
      cursors: { ...(saved.cursors ?? {}) },
      lastPushHlc: { ...(saved.lastPushHlc ?? {}) },
      lastSyncedAt: saved.lastSyncedAt ?? null,
      conflicts: Array.isArray(saved.conflicts) ? saved.conflicts.map((c) => ({ ...c })) : []
    }
    this.policy = this.loadPolicy()
  }

  private resolvedPolicyPath(): string {
    const root = this.dataRoot()
    return root ? join(root, 'sync-policy.json') : this.policyPath
  }

  private loadPolicy(): SyncPolicy {
    const raw = readJsonOr<Partial<SyncPolicy> | null>(this.resolvedPolicyPath(), null)
    if (!raw || raw.version !== 1) return structuredClone(DEFAULT_SYNC_POLICY)
    return {
      version: 1,
      defaults: { ...DEFAULT_SYNC_POLICY.defaults, ...(raw.defaults ?? {}) },
      projects: { ...(raw.projects ?? {}) },
      sessions: { ...(raw.sessions ?? {}) }
    }
  }

  private saveState(): void {
    writeJson(this.statePath, this.state)
  }

  private savePolicy(): void {
    writeJson(this.resolvedPolicyPath(), this.policy)
  }

  registerAdapter(adapter: SyncNamespaceAdapter): void {
    this.adapters.set(adapter.namespace, adapter)
  }

  getPolicy(): SyncPolicy {
    this.policy = this.loadPolicy()
    return structuredClone(this.policy)
  }

  setPolicy(patch: {
    defaults?: Partial<SyncPolicy['defaults']>
    projects?: Record<string, 'sync' | 'local-only' | null>
    sessions?: Record<string, 'sync' | 'local-only' | null>
  }): SyncPolicy {
    this.policy = this.loadPolicy()
    if (patch.defaults) {
      this.policy.defaults = { ...this.policy.defaults, ...patch.defaults }
    }
    if (patch.projects) {
      for (const [id, value] of Object.entries(patch.projects)) {
        if (value === null) delete this.policy.projects[id]
        else this.policy.projects[id] = value
      }
    }
    if (patch.sessions) {
      for (const [id, value] of Object.entries(patch.sessions)) {
        if (value === null) delete this.policy.sessions[id]
        else this.policy.sessions[id] = value
      }
    }
    this.savePolicy()
    return structuredClone(this.policy)
  }

  setTransport(transport: SyncTransport | null, config?: SyncTransportConfig): void {
    this.transport = transport
    if (config) {
      this.state.transport = config
      this.saveState()
    }
  }

  attachPeerServer(server: PeerServer): void {
    this.peerServer = server
    // Expose local Folder/Active transport blobs/logs for direct peer sync when configured.
    server.onRpc('sync', async (method, params) => {
      const transport = await this.ensureTransport()
      if (!transport) throw new HarnessError('sync_not_configured', 'No sync transport configured on peer.')
      switch (method) {
        case 'sync.putBlob': {
          await transport.putBlob(String(params.id), Buffer.from(String(params.dataB64), 'base64url'))
          return { ok: true }
        }
        case 'sync.getBlob': {
          const bytes = await transport.getBlob(String(params.id))
          return { dataB64: bytes ? Buffer.from(bytes).toString('base64url') : null }
        }
        case 'sync.hasBlob': {
          return { has: await transport.hasBlob(String(params.id)) }
        }
        case 'sync.appendLog': {
          const cursor = await transport.appendLog(String(params.deviceId), Buffer.from(String(params.dataB64), 'base64url'))
          return { cursor }
        }
        case 'sync.listLogs': {
          const batches = await transport.listLogs((params.since as Record<string, string>) ?? {})
          return {
            batches: batches.map((b) => ({
              deviceId: b.deviceId,
              cursor: b.cursor,
              payloadB64: Buffer.from(b.payload).toString('base64url')
            }))
          }
        }
        default:
          throw new HarnessError('not_found', `Unknown peer sync method: ${method}`)
      }
    })
  }

  getPeerServer(): PeerServer | null {
    return this.peerServer
  }

  async configure(config: SyncTransportConfig, secret?: string | null): Promise<SyncStatus> {
    if (secret !== undefined && secret !== null) {
      await this.secrets.set(TRANSPORT_SECRET_KEY, secret)
    }
    this.state.transport = config
    this.transport = null
    this.saveState()
    await this.ensureTransport()
    return this.status()
  }

  async ensureTransport(): Promise<SyncTransport | null> {
    if (this.transport) return this.transport
    const cfg = this.state.transport
    if (cfg.kind === 'none') return null
    if (cfg.kind === 'folder') {
      this.transport = new FolderTransport(cfg.path)
      return this.transport
    }
    if (cfg.kind === 'object-store') {
      const secretAccessKey = (await this.secrets.get(cfg.secretKeyRef ?? TRANSPORT_SECRET_KEY)) ?? ''
      if (!secretAccessKey) throw new HarnessError('sync_auth_failed', 'Object store secret key is missing from SecretStore.')
      this.transport = new ObjectStoreTransport({
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        region: cfg.region,
        prefix: cfg.prefix,
        accessKeyId: cfg.accessKeyId,
        secretAccessKey,
        forcePathStyle: cfg.forcePathStyle
      })
      return this.transport
    }
    if (cfg.kind === 'sync-server') {
      const token = (await this.secrets.get(cfg.tokenRef ?? TRANSPORT_SECRET_KEY)) ?? undefined
      const self = await this.devices.self()
      this.transport = new SyncServerTransport({ url: cfg.url, token, vault: 'agent', deviceId: self.id })
      return this.transport
    }
    return null
  }

  private async ensureClock(): Promise<HlcClock> {
    if (!this.clock) {
      const self = await this.devices.self()
      this.clock = new HlcClock(self.id)
    }
    return this.clock
  }

  private makeContext(transport: SyncTransport, vaultKey: Uint8Array, deviceId: string, clock: HlcClock): SyncAdapterContext {
    return {
      deviceId,
      policy: this.getPolicy(),
      tick: () => clock.tick(),
      putBlob: async (bytes: Uint8Array): Promise<SyncBlobRef> => {
        const sha256 = sha256Hex(bytes)
        const id = blindBlobId(vaultKey, sha256)
        if (!(await transport.hasBlob(id))) {
          await transport.putBlob(id, sealVaultBytes(vaultKey, bytes))
        }
        return { id, sha256, size: bytes.byteLength }
      },
      getBlob: async (ref: SyncBlobRef): Promise<Uint8Array | null> => {
        const ciphertext = await transport.getBlob(ref.id)
        if (!ciphertext) return null
        const plain = openVaultBytes(vaultKey, ciphertext)
        if (sha256Hex(plain) !== ref.sha256) {
          throw new HarnessError('sync_auth_failed', 'Decrypted sync blob hash does not match manifest.')
        }
        return plain
      },
      recordConflict: (conflict) => {
        const entry: SyncConflict = {
          ...conflict,
          id: randomUUID(),
          detectedAt: new Date().toISOString(),
          resolvedAt: null
        }
        this.state.conflicts.push(entry)
        this.saveState()
      }
    }
  }

  /** Starts periodic background sync and subscribes to real-time push wakeups when supported. */
  startAutoSync(intervalMs = 30_000): void {
    this.stopAutoSync()
    const safeMs = Math.max(2_000, Math.min(intervalMs, 3_600_000))
    this.autoSyncTimer = setInterval(() => {
      if (this.syncing) return
      void this.syncNow().catch(() => undefined)
    }, safeMs)
    this.autoSyncTimer.unref?.()
    void this.ensureTransport().then((transport) => {
      if (!transport?.subscribe || !this.autoSyncTimer) return
      this.unsubscribePush?.()
      this.unsubscribePush = transport.subscribe(() => {
        if (!this.syncing) void this.syncNow().catch(() => undefined)
      })
    }).catch(() => undefined)
  }

  stopAutoSync(): void {
    if (this.autoSyncTimer) {
      clearInterval(this.autoSyncTimer)
      this.autoSyncTimer = null
    }
    if (this.unsubscribePush) {
      this.unsubscribePush()
      this.unsubscribePush = null
    }
  }

  /** Runs a full push + pull cycle against the configured Async Transport (or an explicit peer). */
  async syncNow(options: { peerDeviceId?: string } = {}): Promise<{ pushed: number; pulled: number; conflicts: number; syncedAt: string }> {
    if (this.syncing) throw new HarnessError('sync_in_progress', 'A sync cycle is already running.')
    this.syncing = true
    try {
      return await this.runSyncCycle(options)
    } finally {
      this.syncing = false
    }
  }

  private async runSyncCycle(options: { peerDeviceId?: string } = {}): Promise<{ pushed: number; pulled: number; conflicts: number; syncedAt: string }> {
    const { self, secrets } = await this.devices.init()
    const clock = await this.ensureClock()
    let transport: SyncTransport | null = null
    if (options.peerDeviceId) {
      const peer = await this.devices.findPeer(options.peerDeviceId)
      if (!peer) throw new HarnessError('not_found', 'Paired device was not found.')
      transport = new PeerSyncTransport(this.devices, peer)
    } else {
      transport = await this.ensureTransport()
    }
    if (!transport) throw new HarnessError('sync_not_configured', 'Configure a sync folder, S3/R2 bucket, or paired peer first.')

    const ctx = this.makeContext(transport, secrets.vaultKey, self.id, clock)
    const outgoing: SyncLogEntry[] = []

    // 1. Collect changes from every registered namespace adapter.
    for (const [namespace, adapter] of this.adapters) {
      const since = this.state.lastPushHlc[namespace] ?? null
      const entries = await adapter.collectChanges(ctx, since)
      if (entries.length > 0) {
        outgoing.push(...entries)
        this.state.lastPushHlc[namespace] = entries[entries.length - 1].hlc
      }
    }

    // Also include current SyncPolicy snapshot when pushing changes.
    if (outgoing.length > 0) {
      const policyBlob = await ctx.putBlob(Buffer.from(JSON.stringify(this.getPolicy()), 'utf8'))
      outgoing.push({
        id: randomUUID(),
        hlc: clock.tick(),
        deviceId: self.id,
        namespace: POLICY_NAMESPACE,
        scopeId: 'global',
        op: 'put',
        blobRef: policyBlob
      })
      const sealedBatch = sealVaultJson(secrets.vaultKey, { version: 1, entries: outgoing })
      const cursor = await transport.appendLog(self.id, sealedBatch)
      this.state.cursors[self.id] = cursor
    }

    // 2. Pull unseen remote batches from other devices and apply in HLC order.
    const remoteBatches = await transport.listLogs(this.state.cursors)
    const incoming: SyncLogEntry[] = []
    for (const batch of remoteBatches) {
      this.state.cursors[batch.deviceId] = batch.cursor
      if (batch.deviceId === self.id) continue
      const decoded = openVaultJson<{ version: number; entries: SyncLogEntry[] }>(secrets.vaultKey, batch.payload)
      if (decoded?.version === 1 && Array.isArray(decoded.entries)) {
        for (const entry of decoded.entries) {
          clock.receive(entry.hlc)
          incoming.push(entry)
        }
      }
    }
    incoming.sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0))

    let pulled = 0
    for (const entry of incoming) {
      if (entry.namespace === POLICY_NAMESPACE && entry.blobRef) {
        const bytes = await ctx.getBlob(entry.blobRef)
        if (bytes) {
          const remotePolicy = JSON.parse(Buffer.from(bytes).toString('utf8')) as SyncPolicy
          if (remotePolicy?.version === 1) {
            this.policy = {
              version: 1,
              defaults: { ...this.policy.defaults, ...remotePolicy.defaults },
              projects: { ...this.policy.projects, ...remotePolicy.projects },
              sessions: { ...this.policy.sessions, ...remotePolicy.sessions }
            }
            this.savePolicy()
          }
        }
        pulled += 1
        continue
      }
      const adapter = this.adapters.get(entry.namespace)
      if (!adapter) continue
      await adapter.applyEntry(ctx, entry)
      pulled += 1
    }

    const syncedAt = new Date().toISOString()
    this.state.lastSyncedAt = syncedAt
    this.saveState()
    return { pushed: outgoing.length, pulled, conflicts: this.listConflicts().length, syncedAt }
  }

  listConflicts(): SyncConflict[] {
    return this.state.conflicts.filter((c) => !c.resolvedAt)
  }

  resolveConflict(conflictId: string): { resolved: boolean } {
    const found = this.state.conflicts.find((c) => c.id === conflictId && !c.resolvedAt)
    if (!found) return { resolved: false }
    found.resolvedAt = new Date().toISOString()
    this.saveState()
    return { resolved: true }
  }

  async status(options: { probePeers?: boolean } = {}): Promise<SyncStatus> {
    const { self, secrets } = await this.devices.init()
    const peers = await this.devices.listPeers()
    const peersWithOnline = await Promise.all(
      peers.map(async (peer) => ({
        ...peer,
        online: options.probePeers ? await pingPeer(peer) : false
      }))
    )
    const cfg = this.state.transport
    const detail =
      cfg.kind === 'folder'
        ? cfg.path
        : cfg.kind === 'object-store'
          ? `${cfg.endpoint}/${cfg.bucket}`
          : cfg.kind === 'sync-server'
            ? cfg.url
            : null
    return {
      device: self,
      vaultFingerprint: vaultFingerprint(secrets.vaultKey),
      transport: { kind: cfg.kind, configured: cfg.kind !== 'none' || this.transport !== null, detail },
      peers: peersWithOnline,
      lastSyncedAt: this.state.lastSyncedAt,
      conflicts: this.listConflicts(),
      policy: this.getPolicy()
    }
  }
}
