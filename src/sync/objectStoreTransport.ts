// Zero-dependency S3 / Cloudflare R2 / MinIO sync transport using AWS Signature Version 4 over fetch.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { HarnessError } from '../core/errors'
import type { RemoteLogBatch, SyncTransport } from './types'

export interface ObjectStoreOptions {
  endpoint: string
  bucket: string
  region: string
  prefix?: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle?: boolean
  fetchImpl?: typeof fetch
  now?: () => Date
}

const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest()

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

export function signAwsV4(input: {
  method: string
  url: URL
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  payloadHash: string
  date: Date
}): Record<string, string> {
  const { amzDate, dateStamp } = formatAmzDate(input.date)
  const canonicalUri = input.url.pathname.split('/').map((seg) => encodeRfc3986(decodeURIComponent(seg))).join('/')
  const queryPairs = [...input.url.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)))
  const canonicalQuery = queryPairs.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&')
  const headers: Record<string, string> = {
    host: input.url.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate
  }
  const signedHeaders = Object.keys(headers).sort().join(';')
  const canonicalHeaders = Object.keys(headers).sort().map((k) => `${k}:${headers[k]}\n`).join('')
  const canonicalRequest = [input.method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, input.payloadHash].join('\n')
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${input.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, input.region)
  const kService = hmac(kRegion, input.service)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  }
}

export function parseListKeysXml(xml: string): string[] {
  const keys: string[] = []
  const pattern = /<Key>([^<]+)<\/Key>/g
  for (const match of xml.matchAll(pattern)) {
    keys.push(match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
  }
  return keys
}

export class ObjectStoreTransport implements SyncTransport {
  readonly kind = 'object-store' as const
  private seq = 0
  private readonly prefix: string
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: ObjectStoreOptions) {
    this.prefix = (options.prefix ?? '').replace(/^\/+|\/+$/g, '')
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  private fullKey(key: string): string {
    return this.prefix ? `${this.prefix}/${key}` : key
  }

  private buildUrl(key: string, query?: Record<string, string>): URL {
    const base = new URL(this.options.endpoint)
    const forcePath = this.options.forcePathStyle !== false
    const cleanKey = key.replace(/^\/+/, '')
    if (forcePath) {
      base.pathname = `/${this.options.bucket}${cleanKey ? `/${cleanKey}` : ''}`
    } else {
      base.hostname = `${this.options.bucket}.${base.hostname}`
      base.pathname = `/${cleanKey}`
    }
    if (query) {
      for (const [k, v] of Object.entries(query)) base.searchParams.set(k, v)
    }
    return base
  }

  private async request(method: string, key: string, options: { body?: Uint8Array; query?: Record<string, string> } = {}): Promise<Response> {
    const url = this.buildUrl(key, options.query)
    const payloadHash = sha256Hex(options.body ?? '')
    const signed = signAwsV4({
      method,
      url,
      region: this.options.region || 'auto',
      service: 's3',
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      payloadHash,
      date: (this.options.now ?? (() => new Date()))()
    })
    const { host: _host, ...headers } = signed
    return this.fetchImpl(url.toString(), {
      method,
      headers,
      ...(options.body ? { body: Buffer.from(options.body) } : {})
    })
  }

  async putBlob(id: string, ciphertext: Uint8Array): Promise<void> {
    const key = this.fullKey(`blobs/${id.slice(0, 2)}/${id}.enc`)
    const res = await this.request('PUT', key, { body: ciphertext })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Object store PUT failed (${res.status}).`)
  }

  async getBlob(id: string): Promise<Uint8Array | null> {
    const key = this.fullKey(`blobs/${id.slice(0, 2)}/${id}.enc`)
    const res = await this.request('GET', key)
    if (res.status === 404) return null
    if (!res.ok) throw new HarnessError('sync_transport_error', `Object store GET failed (${res.status}).`)
    return new Uint8Array(await res.arrayBuffer())
  }

  async hasBlob(id: string): Promise<boolean> {
    const key = this.fullKey(`blobs/${id.slice(0, 2)}/${id}.enc`)
    const res = await this.request('HEAD', key)
    return res.ok
  }

  async appendLog(deviceId: string, batch: Uint8Array): Promise<string> {
    this.seq += 1
    const cursor = `${String(Date.now()).padStart(15, '0')}-${String(this.seq).padStart(6, '0')}-${randomBytes(4).toString('hex')}`
    const key = this.fullKey(`devices/${deviceId}/logs/${cursor}.enc`)
    const res = await this.request('PUT', key, { body: batch })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Object store log append failed (${res.status}).`)
    return cursor
  }

  async listLogs(since: Record<string, string> = {}): Promise<RemoteLogBatch[]> {
    const devicesPrefix = this.fullKey('devices/')
    const res = await this.request('GET', '', { query: { 'list-type': '2', prefix: devicesPrefix } })
    if (!res.ok) throw new HarnessError('sync_transport_error', `Object store list failed (${res.status}).`)
    const keys = parseListKeysXml(await res.text()).sort()
    const batches: RemoteLogBatch[] = []
    for (const key of keys) {
      const relative = this.prefix && key.startsWith(`${this.prefix}/`) ? key.slice(this.prefix.length + 1) : key
      const match = /^devices\/([^/]+)\/logs\/(.+)\.enc$/.exec(relative)
      if (!match) continue
      const [, deviceId, cursor] = match
      if (since[deviceId] && cursor <= since[deviceId]) continue
      const itemRes = await this.request('GET', key)
      if (!itemRes.ok) continue
      batches.push({ deviceId, cursor, payload: new Uint8Array(await itemRes.arrayBuffer()) })
    }
    return batches
  }
}
