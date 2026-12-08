// Sync adapters for Harness Wiki/Memory (with non-destructive `.conflict` preservation),
// content-addressed Artifacts, session pins, and optional Variation overlays.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import type { SyncAdapterContext, SyncLogEntry, SyncNamespaceAdapter } from '../types'

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

function listFilesRecursive(baseDir: string, rootDir = baseDir): string[] {
  if (!existsSync(baseDir)) return []
  const out: string[] = []
  for (const name of readdirSync(baseDir).sort()) {
    if (name.startsWith('.') || name.includes('.conflict-')) continue
    const full = join(baseDir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...listFilesRecursive(full, rootDir))
    else if (st.isFile()) out.push(relative(rootDir, full).replace(/\\/g, '/'))
  }
  return out
}

function conflictFileName(relPath: string, remoteDeviceId: string): string {
  const ext = extname(relPath)
  const dir = dirname(relPath)
  const stem = basename(relPath, ext)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const shortDev = remoteDeviceId.slice(0, 8)
  const name = `${stem}.conflict-${shortDev}-${stamp}${ext}`
  return dir === '.' ? name : `${dir}/${name}`
}

/** Syncs Wiki/Memory markdown notes under `<dataRoot>/wiki/`, creating `.conflict` files on concurrent edits. */
export function createWikiSyncAdapter(getRoot: () => string | null): SyncNamespaceAdapter {
  const lastSyncedHash = new Map<string, string>()

  return {
    namespace: 'harness:wiki',

    async collectChanges(ctx: SyncAdapterContext): Promise<SyncLogEntry[]> {
      const root = getRoot()
      if (!root || !ctx.policy.defaults.memory) return []
      const wikiDir = join(root, 'wiki')
      const entries: SyncLogEntry[] = []
      for (const relPath of listFilesRecursive(wikiDir)) {
        const bytes = new Uint8Array(readFileSync(join(wikiDir, ...relPath.split('/'))))
        const digest = sha(bytes)
        const baseHash = lastSyncedHash.get(relPath) ?? null
        if (baseHash === digest) continue
        lastSyncedHash.set(relPath, digest)
        const blobRef = await ctx.putBlob(bytes)
        entries.push({
          id: randomUUID(),
          hlc: ctx.tick(),
          deviceId: ctx.deviceId,
          namespace: 'harness:wiki',
          scopeId: relPath,
          op: 'put',
          blobRef,
          meta: { baseHash }
        })
      }
      return entries
    },

    async applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void> {
      const root = getRoot()
      if (!root || !ctx.policy.defaults.memory || !entry.blobRef) return
      if (entry.scopeId.includes('..') || entry.scopeId.startsWith('/')) return
      const remoteBytes = await ctx.getBlob(entry.blobRef)
      if (!remoteBytes) return
      const target = join(root, 'wiki', ...entry.scopeId.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      const remoteHash = sha(remoteBytes)
      const remoteBase = typeof entry.meta?.baseHash === 'string' ? entry.meta.baseHash : null

      if (existsSync(target)) {
        const localBytes = new Uint8Array(readFileSync(target))
        const localHash = sha(localBytes)
        if (localHash === remoteHash) {
          lastSyncedHash.set(entry.scopeId, remoteHash)
          return
        }
        // Only fast-forward overwrite when the remote edit was explicitly based on our exact local version.
        if (remoteBase !== localHash) {
          const conflictRel = conflictFileName(entry.scopeId, entry.deviceId)
          const conflictFull = join(root, 'wiki', ...conflictRel.split('/'))
          mkdirSync(dirname(conflictFull), { recursive: true })
          writeFileSync(conflictFull, remoteBytes)
          ctx.recordConflict({
            namespace: 'harness:wiki',
            scopeId: entry.scopeId,
            path: `wiki/${entry.scopeId}`,
            conflictPath: `wiki/${conflictRel}`,
            localDeviceId: ctx.deviceId,
            remoteDeviceId: entry.deviceId
          })
          return
        }
      }

      writeFileSync(target, remoteBytes)
      lastSyncedHash.set(entry.scopeId, remoteHash)
    }
  }
}

/** Generic content-addressed tree adapter for Harness `artifacts/`, `pins/`, and optional `variants/`. */
export function createTreeSyncAdapter(options: {
  namespace: string
  subDir: string
  enabled: (ctx: SyncAdapterContext) => boolean
  getRoot: () => string | null
}): SyncNamespaceAdapter {
  const seen = new Map<string, string>()

  return {
    namespace: options.namespace,

    async collectChanges(ctx: SyncAdapterContext): Promise<SyncLogEntry[]> {
      const root = options.getRoot()
      if (!root || !options.enabled(ctx)) return []
      const baseDir = join(root, options.subDir)
      const entries: SyncLogEntry[] = []
      for (const relPath of listFilesRecursive(baseDir)) {
        const bytes = new Uint8Array(readFileSync(join(baseDir, ...relPath.split('/'))))
        const digest = sha(bytes)
        if (seen.get(relPath) === digest) continue
        seen.set(relPath, digest)
        const blobRef = await ctx.putBlob(bytes)
        entries.push({
          id: randomUUID(),
          hlc: ctx.tick(),
          deviceId: ctx.deviceId,
          namespace: options.namespace,
          scopeId: relPath,
          op: 'put',
          blobRef
        })
      }
      return entries
    },

    async applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void> {
      const root = options.getRoot()
      if (!root || !options.enabled(ctx) || !entry.blobRef) return
      if (entry.scopeId.includes('..') || entry.scopeId.startsWith('/')) return
      const bytes = await ctx.getBlob(entry.blobRef)
      if (!bytes) return
      const target = join(root, options.subDir, ...entry.scopeId.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, bytes)
      seen.set(entry.scopeId, sha(bytes))
    }
  }
}

/**
 * Generic host-owned opaque record adapter (`host:records`). Embedding hosts can push/pull logical
 * projects, thread metadata, managed chat workspace files, and library blobs without the Harness
 * ever naming any application concept.
 */
export interface HostSyncRecord {
  key: string
  bytesB64: string
  hlc?: string
  deleted?: boolean
}

export class HostSyncOutbox implements SyncNamespaceAdapter {
  readonly namespace = 'host:records'
  private readonly pendingOut = new Map<string, HostSyncRecord>()
  private readonly inbox: Array<{ key: string; hlc: string; deviceId: string; bytesB64: string | null; deleted: boolean }> = []

  enqueue(record: HostSyncRecord): void {
    this.pendingOut.set(record.key, record)
  }

  drainInbox(): Array<{ key: string; hlc: string; deviceId: string; bytesB64: string | null; deleted: boolean }> {
    return this.inbox.splice(0, this.inbox.length)
  }

  async collectChanges(ctx: SyncAdapterContext): Promise<SyncLogEntry[]> {
    const entries: SyncLogEntry[] = []
    for (const [key, record] of this.pendingOut) {
      if (record.deleted) {
        entries.push({ id: randomUUID(), hlc: ctx.tick(), deviceId: ctx.deviceId, namespace: this.namespace, scopeId: key, op: 'delete' })
      } else {
        const blobRef = await ctx.putBlob(Buffer.from(record.bytesB64, 'base64'))
        entries.push({ id: randomUUID(), hlc: ctx.tick(), deviceId: ctx.deviceId, namespace: this.namespace, scopeId: key, op: 'put', blobRef })
      }
    }
    this.pendingOut.clear()
    return entries
  }

  async applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void> {
    if (entry.op === 'delete') {
      this.inbox.push({ key: entry.scopeId, hlc: entry.hlc, deviceId: entry.deviceId, bytesB64: null, deleted: true })
      return
    }
    if (!entry.blobRef) return
    const bytes = await ctx.getBlob(entry.blobRef)
    if (!bytes) return
    this.inbox.push({
      key: entry.scopeId,
      hlc: entry.hlc,
      deviceId: entry.deviceId,
      bytesB64: Buffer.from(bytes).toString('base64'),
      deleted: false
    })
  }
}
