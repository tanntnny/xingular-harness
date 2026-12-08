// Zero-lock encrypted sync transport backed by a local or OS-synced directory (Syncthing, iCloud, OneDrive, NAS).
// Every blob is immutable and content-addressed; every device appends logs only inside its own prefix.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { HarnessError } from '../core/errors'
import type { RemoteLogBatch, SyncTransport } from './types'

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

function safeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new HarnessError('invalid_request', `Invalid ${label} for folder sync transport.`)
  }
  return value
}

function writeAtomic(target: string, bytes: Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 })
    renameSync(tmp, target)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

export class FolderTransport implements SyncTransport {
  readonly kind = 'folder' as const
  private seq = 0

  constructor(private readonly rootDir: string) {
    mkdirSync(join(rootDir, 'blobs'), { recursive: true })
    mkdirSync(join(rootDir, 'devices'), { recursive: true })
  }

  private blobPath(id: string): string {
    const safe = safeSegment(id, 'blob id')
    return join(this.rootDir, 'blobs', safe.slice(0, 2), `${safe}.enc`)
  }

  async putBlob(id: string, ciphertext: Uint8Array): Promise<void> {
    const path = this.blobPath(id)
    if (existsSync(path)) return
    writeAtomic(path, ciphertext)
  }

  async getBlob(id: string): Promise<Uint8Array | null> {
    const path = this.blobPath(id)
    if (!existsSync(path)) return null
    return new Uint8Array(readFileSync(path))
  }

  async hasBlob(id: string): Promise<boolean> {
    return existsSync(this.blobPath(id))
  }

  async appendLog(deviceId: string, batch: Uint8Array): Promise<string> {
    const safeDevice = safeSegment(deviceId, 'device id')
    const logsDir = join(this.rootDir, 'devices', safeDevice, 'logs')
    mkdirSync(logsDir, { recursive: true })
    this.seq += 1
    const stamp = String(Date.now()).padStart(15, '0')
    const seq = String(this.seq).padStart(6, '0')
    const cursor = `${stamp}-${seq}-${randomBytes(4).toString('hex')}`
    writeAtomic(join(logsDir, `${cursor}.enc`), batch)
    return cursor
  }

  async listLogs(since: Record<string, string> = {}): Promise<RemoteLogBatch[]> {
    const devicesDir = join(this.rootDir, 'devices')
    if (!existsSync(devicesDir)) return []
    const batches: RemoteLogBatch[] = []
    for (const deviceId of readdirSync(devicesDir).sort()) {
      if (!SAFE_SEGMENT.test(deviceId)) continue
      const logsDir = join(devicesDir, deviceId, 'logs')
      if (!existsSync(logsDir)) continue
      const after = since[deviceId] ?? ''
      const files = readdirSync(logsDir).filter((name) => name.endsWith('.enc')).sort()
      for (const file of files) {
        const cursor = file.slice(0, -4)
        if (after && cursor <= after) continue
        batches.push({ deviceId, cursor, payload: new Uint8Array(readFileSync(join(logsDir, file))) })
      }
    }
    return batches
  }
}
