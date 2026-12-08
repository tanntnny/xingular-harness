// Client adapter for the personal Xingular Sync Hub (Cloudflare Workers + R2 + SQLite Durable Object)
// with streaming encrypted blobs, incremental log queries, and hibernating WebSocket push wakeups.
import { HarnessError } from '../core/errors'
import { fromB64, toB64 } from './crypto'
import type { RemoteLogBatch, SyncTransport } from './types'

export interface SyncServerOptions {
  url: string
  token?: string
  vault?: string
  deviceId?: string
  fetchImpl?: typeof fetch
}

export class SyncServerTransport implements SyncTransport {
  readonly kind = 'sync-server' as const
  private readonly baseUrl: string
  private readonly vault: string
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: SyncServerOptions) {
    this.baseUrl = options.url.replace(/\/+$/, '')
    this.vault = options.vault ?? 'agent'
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  private endpoint(path: string): string {
    const sep = path.includes('?') ? '&' : '?'
    return `${this.baseUrl}${path}${sep}vault=${encodeURIComponent(this.vault)}`
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
      ...extra
    }
  }

  async putBlob(id: string, ciphertext: Uint8Array): Promise<void> {
    const res = await this.fetchImpl(this.endpoint(`/v1/blobs/${encodeURIComponent(id)}`), {
      method: 'PUT',
      headers: this.headers({ 'content-type': 'application/octet-stream' }),
      body: Buffer.from(ciphertext)
    })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Sync hub putBlob failed (${res.status}).`)
  }

  async getBlob(id: string): Promise<Uint8Array | null> {
    const res = await this.fetchImpl(this.endpoint(`/v1/blobs/${encodeURIComponent(id)}`), { headers: this.headers() })
    if (res.status === 404) return null
    if (!res.ok) throw new HarnessError('sync_transport_error', `Sync hub getBlob failed (${res.status}).`)
    return new Uint8Array(await res.arrayBuffer())
  }

  async hasBlob(id: string): Promise<boolean> {
    const res = await this.fetchImpl(this.endpoint(`/v1/blobs/${encodeURIComponent(id)}`), { method: 'HEAD', headers: this.headers() })
    return res.ok
  }

  async appendLog(deviceId: string, batch: Uint8Array): Promise<string> {
    const res = await this.fetchImpl(this.endpoint(`/v1/devices/${encodeURIComponent(deviceId)}/logs`), {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/octet-stream' }),
      body: Buffer.from(batch)
    })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Sync hub appendLog failed (${res.status}).`)
    const data = (await res.json()) as { cursor?: string }
    if (!data?.cursor) throw new HarnessError('sync_transport_error', 'Sync hub returned no log cursor.')
    return data.cursor
  }

  async listLogs(since: Record<string, string> = {}): Promise<RemoteLogBatch[]> {
    const res = await this.fetchImpl(this.endpoint('/v1/logs/query'), {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ since })
    })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Sync hub listLogs failed (${res.status}).`)
    const data = (await res.json()) as { batches?: Array<{ deviceId: string; cursor: string; payloadB64: string }> }
    return (data.batches ?? []).map((item) => ({
      deviceId: item.deviceId,
      cursor: item.cursor,
      payload: fromB64(item.payloadB64)
    }))
  }

  /** Subscribes to the Durable Object's Hibernating WebSocket so this device wakes up instantly on remote pushes. */
  subscribe(onUpdate: (deviceId: string) => void): () => void {
    const WsCtor = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WsCtor) return () => undefined

    let closed = false
    let socket: WebSocket | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let backoffMs = 2_000

    const wsUrl = (() => {
      const parsed = new URL(this.endpoint('/v1/events'))
      parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
      if (this.options.deviceId) parsed.searchParams.set('deviceId', this.options.deviceId)
      if (this.options.token) parsed.searchParams.set('token', this.options.token)
      return parsed.toString()
    })()

    const connect = (): void => {
      if (closed) return
      try {
        socket = new WsCtor(wsUrl)
        socket.addEventListener('open', () => {
          backoffMs = 2_000
        })
        socket.addEventListener('message', (event) => {
          if (typeof event.data !== 'string' || event.data === 'pong') return
          try {
            const msg = JSON.parse(event.data) as { type?: string; deviceId?: string }
            if (msg.type === 'sync.updated' && msg.deviceId) onUpdate(msg.deviceId)
          } catch {
            // Ignore non-JSON frames.
          }
        })
        socket.addEventListener('close', () => {
          socket = null
          if (closed) return
          reconnectTimer = setTimeout(connect, backoffMs)
          reconnectTimer.unref?.()
          backoffMs = Math.min(backoffMs * 2, 60_000)
        })
        socket.addEventListener('error', () => {
          try { socket?.close() } catch { /* ignore */ }
        })
      } catch {
        if (!closed) {
          reconnectTimer = setTimeout(connect, backoffMs)
          reconnectTimer.unref?.()
          backoffMs = Math.min(backoffMs * 2, 60_000)
        }
      }
    }

    connect()
    return () => {
      closed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      try { socket?.close() } catch { /* ignore */ }
      socket = null
    }
  }
}

export { toB64 }
