// Direct computer-to-computer Tailscale / private LAN peer server & client.
// Reuses `src/remote/addresses.ts` for private-network-only binding and X25519 sealed frames
// authenticated against persistent paired `DeviceRegistry` keys.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { HarnessError } from '../core/errors'
import { hostPart, pickRemoteAddress, remoteAddresses, type RemoteAddress, type RemoteInterfaceChoice } from '../remote/addresses'
import { openFromPeer, sealForPeer, verifyDetached, signDetached, toB64, fromB64 } from './crypto'
import type { DeviceRegistry } from './devices'
import type { DeviceInfo, RemoteLogBatch, SyncTransport } from './types'

const MAX_BODY_BYTES = 64 * 1024 * 1024

export type PeerRpcHandler = (method: string, params: Record<string, unknown>, peer: DeviceInfo) => Promise<unknown>

interface SignedPeerEnvelope {
  senderId: string
  timestamp: number
  frame: string
  signature: string
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.from(chunk as Buffer)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw new HarnessError('too_large', 'Peer request exceeds size limit.')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export class PeerServer {
  private server: Server | null = null
  private address: RemoteAddress | null = null
  private port = 0
  private readonly sockets = new Set<Socket>()
  private readonly handlers = new Map<string, PeerRpcHandler>()

  constructor(
    private readonly registry: DeviceRegistry,
    private readonly options: { addresses?: () => RemoteAddress[]; bindHost?: string; port?: number } = {}
  ) {}

  onRpc(prefix: string, handler: PeerRpcHandler): void {
    this.handlers.set(prefix, handler)
  }

  get url(): string | null {
    if (!this.server || !this.address) return null
    return `http://${hostPart(this.address)}:${this.port}`
  }

  async start(choice: RemoteInterfaceChoice = 'auto'): Promise<string> {
    if (this.server && this.url) return this.url
    const bindHost = this.options.bindHost
    const picked = bindHost
      ? { kind: 'lan' as const, address: bindHost, family: bindHost.includes(':') ? ('IPv6' as const) : ('IPv4' as const), interface: 'bind' }
      : pickRemoteAddress(choice, (this.options.addresses ?? remoteAddresses)())
    const server = createServer((req, res) => { void this.handle(req, res) })
    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host: picked.address, port: this.options.port ?? 0, exclusive: true }, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.address = picked
    this.port = (server.address() as AddressInfo).port
    const endpoint = this.url!
    await this.registry.setEndpoints([endpoint])
    return endpoint
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.address = null
    this.port = 0
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      for (const socket of this.sockets) socket.destroy()
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sendJson = (status: number, body: unknown) => {
      if (res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    try {
      if (req.method === 'GET' && req.url === '/v1/peer/ping') {
        const self = await this.registry.self()
        return sendJson(200, { ok: true, deviceId: self.id, label: self.label, platform: self.platform })
      }
      if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' })
      const raw = await readBody(req)
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>

      if (req.url === '/v1/pair/request') {
        const pending = await this.registry.receivePairRequest(
          String(parsed.offerId ?? ''),
          String(parsed.code ?? ''),
          parsed.requester as DeviceInfo
        )
        return sendJson(200, { ok: true, pending })
      }

      if (req.url === '/v1/pair/poll') {
        const decision = this.registry.pairingDecision(String(parsed.offerId ?? ''), String(parsed.requesterId ?? ''))
        return sendJson(200, { ok: true, ...decision })
      }

      if (req.url === '/v1/peer/rpc') {
        const envelope = parsed as unknown as SignedPeerEnvelope
        const peer = await this.registry.findPeer(envelope.senderId)
        if (!peer) return sendJson(401, { error: 'unknown_peer' })
        const now = Date.now()
        if (Math.abs(now - Number(envelope.timestamp)) > 5 * 60_000) return sendJson(401, { error: 'stale_timestamp' })
        const signedBytes = Buffer.from(`${envelope.senderId}:${envelope.timestamp}:${envelope.frame}`, 'utf8')
        if (!verifyDetached(signedBytes, envelope.signature, peer.signPublicKey)) return sendJson(401, { error: 'bad_signature' })
        const secrets = await this.registry.getSecrets()
        const plain = openFromPeer(envelope.frame, peer.boxPublicKey, secrets.boxSecretKey)
        const rpc = JSON.parse(Buffer.from(plain).toString('utf8')) as { method: string; params?: Record<string, unknown> }
        const prefix = rpc.method.split('.')[0]
        const handler = this.handlers.get(prefix) ?? this.handlers.get('*')
        if (!handler) return sendJson(404, { error: 'unknown_method' })
        const result = await handler(rpc.method, rpc.params ?? {}, peer)
        const replyFrame = sealForPeer(Buffer.from(JSON.stringify({ result }), 'utf8'), peer.boxPublicKey, secrets.boxSecretKey)
        const replyTs = Date.now()
        const self = await this.registry.self()
        const replySig = signDetached(Buffer.from(`${self.id}:${replyTs}:${replyFrame}`, 'utf8'), secrets.signSecretKey)
        return sendJson(200, { senderId: self.id, timestamp: replyTs, frame: replyFrame, signature: replySig })
      }

      return sendJson(404, { error: 'not_found' })
    } catch (error) {
      const code = error instanceof HarnessError ? error.code : 'invalid_request'
      const message = error instanceof Error ? error.message : String(error)
      return sendJson(code === 'unauthorized' || code === 'sync_auth_failed' ? 401 : 400, { error: code, message })
    }
  }
}

export async function callPeerRpc<T = unknown>(
  registry: DeviceRegistry,
  peer: DeviceInfo,
  method: string,
  params: Record<string, unknown> = {},
  options: { endpoint?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<T> {
  const endpoint = options.endpoint ?? peer.endpoints[0]
  if (!endpoint) throw new HarnessError('peer_offline', `No reachable endpoint for device ${peer.label}.`)
  const self = await registry.self()
  const secrets = await registry.getSecrets()
  const frame = sealForPeer(Buffer.from(JSON.stringify({ method, params }), 'utf8'), peer.boxPublicKey, secrets.boxSecretKey)
  const timestamp = Date.now()
  const signature = signDetached(Buffer.from(`${self.id}:${timestamp}:${frame}`, 'utf8'), secrets.signSecretKey)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000)
  try {
    const res = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/v1/peer/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ senderId: self.id, timestamp, frame, signature }),
      signal: controller.signal
    })
    const body = (await res.json()) as Partial<SignedPeerEnvelope> & { error?: string; message?: string }
    if (!res.ok) throw new HarnessError(body.error ?? 'peer_rpc_failed', body.message ?? `Peer RPC failed (${res.status}).`)
    if (!body.senderId || body.senderId !== peer.id || !body.frame || !body.signature || typeof body.timestamp !== 'number') {
      throw new HarnessError('sync_auth_failed', 'Peer returned a malformed sealed reply.')
    }
    const verifyBytes = Buffer.from(`${body.senderId}:${body.timestamp}:${body.frame}`, 'utf8')
    if (!verifyDetached(verifyBytes, body.signature, peer.signPublicKey)) {
      throw new HarnessError('sync_auth_failed', 'Peer reply signature verification failed.')
    }
    const opened = openFromPeer(body.frame, peer.boxPublicKey, secrets.boxSecretKey)
    return (JSON.parse(Buffer.from(opened).toString('utf8')) as { result: T }).result
  } finally {
    clearTimeout(timer)
  }
}

export async function pingPeer(peer: DeviceInfo, fetchImpl: typeof fetch = globalThis.fetch): Promise<boolean> {
  const endpoint = peer.endpoints[0]
  if (!endpoint) return false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2_000)
  try {
    const res = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/v1/peer/ping`, { signal: controller.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** Polls Host A once for an active pairing decision and completes pairing automatically if approved. */
export async function pollPairingDecision(
  registry: DeviceRegistry,
  input: { endpoint: string; offerId: string },
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ status: 'pending' | 'accepted' | 'rejected'; vaultFingerprint: string | null; peer: DeviceInfo | null }> {
  const self = await registry.self()
  const res = await fetchImpl(`${input.endpoint.replace(/\/+$/, '')}/v1/pair/poll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ offerId: input.offerId, requesterId: self.id })
  })
  if (!res.ok) return { status: 'rejected', vaultFingerprint: null, peer: null }
  const body = (await res.json()) as {
    status?: 'pending' | 'accepted' | 'rejected'
    sealedVaultKey?: string | null
    hostDevice?: DeviceInfo | null
  }
  if (body.status === 'accepted' && body.sealedVaultKey && body.hostDevice) {
    const done = await registry.completePairing(body.hostDevice, body.sealedVaultKey)
    return { status: 'accepted', vaultFingerprint: done.vaultFingerprint, peer: done.peer }
  }
  return { status: body.status ?? 'pending', vaultFingerprint: null, peer: null }
}

/** SyncTransport backed by a paired peer's PeerServer exposing `sync.*` RPC methods. */
export class PeerSyncTransport implements SyncTransport {
  readonly kind = 'peer' as const

  constructor(
    private readonly registry: DeviceRegistry,
    private readonly peer: DeviceInfo,
    private readonly fetchImpl: typeof fetch = globalThis.fetch
  ) {}

  async putBlob(id: string, ciphertext: Uint8Array): Promise<void> {
    await callPeerRpc(this.registry, this.peer, 'sync.putBlob', { id, dataB64: toB64(ciphertext) }, { fetchImpl: this.fetchImpl })
  }

  async getBlob(id: string): Promise<Uint8Array | null> {
    const res = await callPeerRpc<{ dataB64: string | null }>(this.registry, this.peer, 'sync.getBlob', { id }, { fetchImpl: this.fetchImpl })
    return res.dataB64 ? fromB64(res.dataB64) : null
  }

  async hasBlob(id: string): Promise<boolean> {
    const res = await callPeerRpc<{ has: boolean }>(this.registry, this.peer, 'sync.hasBlob', { id }, { fetchImpl: this.fetchImpl })
    return res.has
  }

  async appendLog(deviceId: string, batch: Uint8Array): Promise<string> {
    const res = await callPeerRpc<{ cursor: string }>(this.registry, this.peer, 'sync.appendLog', { deviceId, dataB64: toB64(batch) }, { fetchImpl: this.fetchImpl })
    return res.cursor
  }

  async listLogs(since: Record<string, string> = {}): Promise<RemoteLogBatch[]> {
    const res = await callPeerRpc<{ batches: Array<{ deviceId: string; cursor: string; payloadB64: string }> }>(
      this.registry,
      this.peer,
      'sync.listLogs',
      { since },
      { fetchImpl: this.fetchImpl }
    )
    return res.batches.map((b) => ({ deviceId: b.deviceId, cursor: b.cursor, payload: fromB64(b.payloadB64) }))
  }
}
