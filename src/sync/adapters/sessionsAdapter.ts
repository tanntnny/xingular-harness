// Sync adapter for Harness canonical runs (`runs/<id>/run.json`, `events.jsonl`) and Pi `.jsonl`
// histories. Because Pi `.jsonl` entries form a DAG via `parentId`, concurrent offline edits merge
// cleanly as sibling branches with zero lost messages.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { readJsonOr } from '../../core/fs'
import type { RunRecord } from '../../sessions/contracts'
import { shouldSyncSession, type SyncAdapterContext, type SyncLogEntry, type SyncNamespaceAdapter } from '../types'

interface PiLine {
  id?: string
  type?: string
  parentId?: string | null
  timestamp?: string
  [key: string]: unknown
}

/**
 * Merges two Pi native `.jsonl` files by entry `id`, preserving header line first and keeping all
 * entries from both devices so concurrent offline turns form sibling branches under their common ancestor.
 */
export function mergePiJsonl(localText: string, remoteText: string): { merged: string; diverged: boolean } {
  const parse = (text: string): Array<{ raw: string; obj: PiLine | null }> =>
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((raw) => {
        try {
          return { raw, obj: JSON.parse(raw) as PiLine }
        } catch {
          return { raw, obj: null }
        }
      })

  const localLines = parse(localText)
  const remoteLines = parse(remoteText)
  const header = localLines.find((l) => l.obj?.type === 'session') ?? remoteLines.find((l) => l.obj?.type === 'session')

  const byId = new Map<string, { raw: string; obj: PiLine | null }>()
  const anonymous: string[] = []
  const localIds = new Set<string>()
  const remoteIds = new Set<string>()

  for (const item of localLines) {
    if (item === header) continue
    if (item.obj?.id) {
      byId.set(item.obj.id, item)
      localIds.add(item.obj.id)
    } else if (!anonymous.includes(item.raw)) {
      anonymous.push(item.raw)
    }
  }
  for (const item of remoteLines) {
    if (item.obj?.type === 'session') continue
    if (item.obj?.id) {
      remoteIds.add(item.obj.id)
      if (!byId.has(item.obj.id)) byId.set(item.obj.id, item)
    } else if (!anonymous.includes(item.raw)) {
      anonymous.push(item.raw)
    }
  }

  const localOnly = [...localIds].filter((id) => !remoteIds.has(id))
  const remoteOnly = [...remoteIds].filter((id) => !localIds.has(id))
  const diverged = localOnly.length > 0 && remoteOnly.length > 0

  const entries = [...byId.values()].sort((a, b) => {
    const ta = typeof a.obj?.timestamp === 'string' ? a.obj.timestamp : ''
    const tb = typeof b.obj?.timestamp === 'string' ? b.obj.timestamp : ''
    return ta.localeCompare(tb)
  })
  const lines = [...(header ? [header.raw] : []), ...entries.map((e) => e.raw), ...anonymous]
  return { merged: lines.length ? `${lines.join('\n')}\n` : '', diverged }
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

function normalizeSpace(preset?: string | null): 'chat' | 'code' | 'workbench' {
  if (preset === 'chat' || preset === 'office') return 'chat'
  if (preset === 'workbench') return 'workbench'
  return 'code'
}

export interface RunsSyncPayload {
  kind: 'run'
  runId: string
  sessionId: string
  runJson: string
  eventsJsonl: string
}

export interface PiHistorySyncPayload {
  kind: 'pi-jsonl'
  sessionId: string
  relPath: string
  content: string
}

export function createSessionsSyncAdapter(getRoot: () => string | null): SyncNamespaceAdapter {
  const pushedHashes = new Map<string, string>()

  return {
    namespace: 'harness:sessions',

    async collectChanges(ctx: SyncAdapterContext): Promise<SyncLogEntry[]> {
      const root = getRoot()
      if (!root) return []
      const entries: SyncLogEntry[] = []
      const runsDir = join(root, 'runs')

      if (existsSync(runsDir)) {
        for (const runId of readdirSync(runsDir).sort()) {
          const dir = join(runsDir, runId)
          if (!statSync(dir).isDirectory()) continue
          const runFile = join(dir, 'run.json')
          if (!existsSync(runFile)) continue
          const record = readJsonOr<RunRecord | null>(runFile, null)
          if (!record?.sessionId) continue
          const space = normalizeSpace(record.preset)
          if (!shouldSyncSession(ctx.policy, { sessionId: record.sessionId, space, projectId: record.projectId ?? null })) continue

          const runJson = readFileSync(runFile, 'utf8')
          const eventsFile = join(dir, 'events.jsonl')
          const eventsJsonl = existsSync(eventsFile) ? readFileSync(eventsFile, 'utf8') : ''
          const payload: RunsSyncPayload = { kind: 'run', runId, sessionId: record.sessionId, runJson, eventsJsonl }
          const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
          const digest = sha(bytes)
          const key = `run:${runId}`
          if (pushedHashes.get(key) === digest) continue
          pushedHashes.set(key, digest)
          const blobRef = await ctx.putBlob(bytes)
          entries.push({
            id: randomUUID(),
            hlc: ctx.tick(),
            deviceId: ctx.deviceId,
            namespace: 'harness:sessions',
            scopeId: key,
            op: 'put',
            blobRef,
            meta: { kind: 'run', runId, sessionId: record.sessionId }
          })
        }
      }

      // Also sync any Pi `.jsonl` histories saved under `<root>/sessions/` or `<root>/solo/threads/*/pi/`.
      const piRoots = [join(root, 'sessions'), join(root, 'solo', 'threads')]
      const walkPi = (dir: string, sessionIdHint?: string): Array<{ file: string; sessionId: string }> => {
        if (!existsSync(dir)) return []
        const found: Array<{ file: string; sessionId: string }> = []
        for (const name of readdirSync(dir)) {
          const full = join(dir, name)
          const st = statSync(full)
          if (st.isDirectory()) {
            const nextHint = dir === join(root, 'solo', 'threads') ? name : sessionIdHint
            found.push(...walkPi(full, nextHint))
          } else if (name.endsWith('.jsonl') && (full.includes('/pi/') || full.includes('\\pi\\') || full.startsWith(join(root, 'sessions')))) {
            found.push({ file: full, sessionId: sessionIdHint ?? name.replace(/\.jsonl$/, '') })
          }
        }
        return found
      }

      for (const base of piRoots) {
        for (const item of walkPi(base)) {
          const relPath = relative(root, item.file).replace(/\\/g, '/')
          const metaFile = join(root, 'solo', 'threads', item.sessionId, 'meta.json')
          const meta = readJsonOr<{ preset?: string | null; projectId?: string | null } | null>(metaFile, null)
          const space = normalizeSpace(meta?.preset ?? 'chat')
          if (!shouldSyncSession(ctx.policy, { sessionId: item.sessionId, space, projectId: meta?.projectId ?? null })) continue
          const content = readFileSync(item.file, 'utf8')
          const payload: PiHistorySyncPayload = { kind: 'pi-jsonl', sessionId: item.sessionId, relPath, content }
          const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
          const digest = sha(bytes)
          const key = `pi:${relPath}`
          if (pushedHashes.get(key) === digest) continue
          pushedHashes.set(key, digest)
          const blobRef = await ctx.putBlob(bytes)
          entries.push({
            id: randomUUID(),
            hlc: ctx.tick(),
            deviceId: ctx.deviceId,
            namespace: 'harness:sessions',
            scopeId: key,
            op: 'put',
            blobRef,
            meta: { kind: 'pi-jsonl', sessionId: item.sessionId, relPath }
          })
        }
      }

      return entries
    },

    async applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void> {
      const root = getRoot()
      if (!root || !entry.blobRef) return
      const bytes = await ctx.getBlob(entry.blobRef)
      if (!bytes) return
      const payload = JSON.parse(Buffer.from(bytes).toString('utf8')) as RunsSyncPayload | PiHistorySyncPayload

      if (payload.kind === 'run') {
        const dir = join(root, 'runs', payload.runId)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'run.json'), payload.runJson, 'utf8')
        if (payload.eventsJsonl) {
          const eventsFile = join(dir, 'events.jsonl')
          const existing = existsSync(eventsFile) ? readFileSync(eventsFile, 'utf8') : ''
          if (payload.eventsJsonl.length >= existing.length) {
            writeFileSync(eventsFile, payload.eventsJsonl, 'utf8')
          }
        }
        pushedHashes.set(`run:${payload.runId}`, sha(bytes))
        return
      }

      if (payload.kind === 'pi-jsonl') {
        if (payload.relPath.includes('..') || payload.relPath.startsWith('/')) return
        const target = join(root, ...payload.relPath.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        const localText = existsSync(target) ? readFileSync(target, 'utf8') : ''
        const { merged } = mergePiJsonl(localText, payload.content)
        writeFileSync(target, merged, 'utf8')
        const mergedPayload: PiHistorySyncPayload = { ...payload, content: merged }
        pushedHashes.set(`pi:${payload.relPath}`, sha(Buffer.from(JSON.stringify(mergedPayload), 'utf8')))
      }
    }
  }
}
