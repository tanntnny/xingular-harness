// Share links for artifacts: a person makes one for one artifact, any device on the same private
// network or Tailscale opens it, and stopping it kills the link. The page server runs only while a
// share needs it, with at most one listener per kind of network, each on one address and on one
// saved port.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import { HarnessError, invalid, notFound } from '../../core/errors'
import { newId, now } from '../../core/fs'
import { hostPart, remoteAddresses, type RemoteAddress, type RemoteAddressKind, type RemoteInterfaceChoice } from '../../remote/addresses'
import type { ArtifactStore } from '../store'
import { sharePage } from './pages'
import { ShareRecords, type ArtifactShare } from './records'
import { listenShares, type ShareListening } from './server'

export interface ArtifactSharingOptions {
  /** Addresses to choose from; the computer's own by default. */
  addresses?: () => RemoteAddress[]
  /** Listen here, and name it in links, instead of the chosen address; for tests. */
  bindHost?: string
  /** Listen on this port instead of the saved one; 0 picks a free one. For tests. */
  port?: number
}

/** A share as the person sees it. The token appears only inside `url`. */
export interface ShareView {
  shareId: string
  artifactId: string
  scope: 'network'
  interface: RemoteAddressKind
  /** Null while no address of this kind is available. */
  url: string | null
  address: string | null
  createdAt: string
}

const LINK = (shareId: string) => `link:${shareId}`

const digest = (token: string): Buffer => createHash('sha256').update(token).digest()

/** Says what to do, naming the network the person picked; never points to remote control. */
export function noAddress(choice: RemoteInterfaceChoice): HarnessError {
  if (choice === 'tailscale') return new HarnessError('remote_unavailable', 'No Tailscale address found. Start Tailscale on this computer, or share on Wi-Fi instead.')
  if (choice === 'lan') return new HarnessError('remote_unavailable', 'No private Wi-Fi or LAN address found. Join a network, or share on Tailscale instead.')
  return new HarnessError('remote_unavailable', 'No Wi-Fi, LAN or Tailscale address found. Join a Wi-Fi network or start Tailscale, then share again.')
}

interface Listener {
  address: RemoteAddress
  listening: ShareListening
}

export class ArtifactSharing {
  private readonly records: ShareRecords
  private readonly listeners = new Map<RemoteAddressKind, Listener>()
  private readonly starting = new Map<RemoteAddressKind, Promise<Listener | null>>()
  private closed = false
  /** Removals still being checked; a listing waits for them. */
  private cleaning: Promise<void> = Promise.resolve()

  constructor(private readonly input: { stateDir: string; store: () => ArtifactStore; options?: ArtifactSharingOptions }) {
    this.records = new ShareRecords(input.stateDir)
  }

  private addresses(): RemoteAddress[] {
    return (this.input.options?.addresses ?? remoteAddresses)()
  }

  private pick(kind: RemoteInterfaceChoice): RemoteAddress | null {
    const candidates = this.addresses()
    return (kind === 'auto' ? candidates[0] : candidates.find((candidate) => candidate.kind === kind)) ?? null
  }

  /** Serves the saved shares again, after a restart. A kind with no address waits for the next share. */
  async resume(): Promise<void> {
    const kinds = new Set(this.records.all().map((share) => share.interface))
    await Promise.all([...kinds].map((kind) => this.listener(kind).catch(() => null)))
  }

  async create(artifactId: string, choice: RemoteInterfaceChoice = 'auto'): Promise<ShareView> {
    if (choice !== 'auto' && choice !== 'lan' && choice !== 'tailscale') throw invalid('interface is auto, lan or tailscale.')
    const record = await this.input.store().get(artifactId)
    const address = this.pick(choice)
    if (!address) throw noAddress(choice)
    const share: ArtifactShare = { id: newId(), artifactId: record.id, token: randomBytes(32).toString('base64url'), scope: 'network', interface: address.kind, createdAt: now() }
    const listener = await this.listener(address.kind)
    if (!listener) throw noAddress(choice)
    this.records.add(share)
    try {
      await this.mirror(record.id)
    } catch (error) {
      this.records.remove((entry) => entry.id === share.id)
      await this.idle()
      throw error
    }
    return this.view(share)
  }

  /** The kinds of network a link can be made on right now, Tailscale first. */
  networks(): RemoteAddressKind[] {
    return [...new Set(this.addresses().map((address) => address.kind))]
  }

  async list(artifactId?: string | null): Promise<ShareView[]> {
    await this.cleaning
    return this.records.all().filter((share) => !artifactId || share.artifactId === artifactId).map((share) => this.view(share))
  }

  async stop(shareId: string): Promise<{ shareId: string; artifactId: string }> {
    const [removed] = this.records.remove((share) => share.id === shareId)
    if (!removed) throw notFound('Share')
    await this.mirror(removed.artifactId).catch(() => undefined)
    await this.idle()
    return { shareId: removed.id, artifactId: removed.artifactId }
  }

  /** Drops the shares of an artifact that no longer exists (removed to the trash). */
  artifactChanged(artifactId: string): Promise<void> {
    if (!this.records.all().some((share) => share.artifactId === artifactId)) return Promise.resolve()
    const next = this.cleaning.then(() => this.dropIfGone(artifactId)).catch(() => undefined)
    this.cleaning = next
    return next
  }

  private async dropIfGone(artifactId: string): Promise<void> {
    try {
      await this.input.store().get(artifactId)
      return
    } catch (error) {
      if (!(error instanceof HarnessError) || error.code !== 'not_found') return
    }
    this.records.remove((share) => share.artifactId === artifactId)
    await this.idle()
  }

  async close(): Promise<void> {
    this.closed = true
    await Promise.all([...this.starting.values()].map((pending) => pending.catch(() => null)))
    await Promise.all([...this.listeners.values()].map((listener) => listener.listening.close()))
    this.listeners.clear()
  }

  private view(share: ArtifactShare): ShareView {
    const listener = this.listeners.get(share.interface)
    const host = listener ? (this.input.options?.bindHost ? hostOf(this.input.options.bindHost) : hostPart(listener.address)) : null
    return {
      shareId: share.id,
      artifactId: share.artifactId,
      scope: share.scope,
      interface: share.interface,
      url: listener && host ? `http://${host}:${listener.listening.port}/s/${share.token}/` : null,
      address: listener?.address.address ?? null,
      createdAt: share.createdAt
    }
  }

  private async mirror(artifactId: string): Promise<void> {
    const store = this.input.store()
    const record = await store.get(artifactId)
    const links = this.records.all().filter((share) => share.artifactId === artifactId).map((share) => LINK(share.id))
    await store.setSharedWith(artifactId, [...record.sharedWith.filter((entry) => !entry.startsWith('link:')), ...links])
  }

  /** The live share for a token on one listener, compared in constant time against every share. */
  private find(token: string, kind: RemoteAddressKind): ArtifactShare | null {
    const wanted = digest(token)
    let found: ArtifactShare | null = null
    for (const share of this.records.all()) {
      if (timingSafeEqual(digest(share.token), wanted) && share.interface === kind) found = share
    }
    return found
  }

  private listener(kind: RemoteAddressKind): Promise<Listener | null> {
    const running = this.listeners.get(kind)
    if (running) return Promise.resolve(running)
    const pending = this.starting.get(kind)
    if (pending) return pending
    const start = this.start(kind).finally(() => this.starting.delete(kind))
    this.starting.set(kind, start)
    return start
  }

  private async start(kind: RemoteAddressKind): Promise<Listener | null> {
    if (this.closed) return null
    const address = this.pick(kind)
    if (!address) return null
    const host = this.input.options?.bindHost ?? address.address
    const routes = {
      known: (token: string) => this.find(token, kind) !== null,
      page: async (token: string, path: string, download: boolean, authority: string) => {
        const share = this.find(token, kind)
        return share ? sharePage(this.input.store(), share, path, authority, download) : null
      }
    }
    const fixed = this.input.options?.port
    const saved = fixed ?? this.records.port ?? this.listeners.values().next().value?.listening.port ?? 0
    let listening: ShareListening
    try {
      listening = await listenShares(host, saved, routes)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || saved === 0) throw error
      listening = await listenShares(host, 0, routes)
    }
    if (fixed === undefined && this.records.port === null) this.records.setPort(listening.port)
    const listener = { address, listening }
    if (this.closed) {
      await listening.close()
      return null
    }
    this.listeners.set(kind, listener)
    return listener
  }

  /** Stops each listener that no share needs any more. */
  private async idle(): Promise<void> {
    const needed = new Set(this.records.all().map((share) => share.interface))
    for (const [kind, listener] of [...this.listeners]) {
      if (needed.has(kind)) continue
      this.listeners.delete(kind)
      await listener.listening.close()
    }
  }
}

const hostOf = (host: string): string => (host.includes(':') ? `[${host}]` : host)
