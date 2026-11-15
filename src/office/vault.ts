// Shared artifact vault writer (<dataRoot>/files/<fileId>/file.json) compatible with the
// host's VaultFile contract so artifacts created by `render_ui` and `office_write_*` appear in
// both the conversation stream and the curated Artifacts gallery.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { PresetId } from '../presets/presets'

export interface VaultFileRef {
  fileId: string
  revision: string
  name: string
  kind: 'word' | 'workbook' | 'presentation' | 'openui' | 'markdown' | 'pdf' | 'sheet' | 'code' | 'text' | 'image'
  sizeBytes?: number
  relativePath?: string
}

export interface VaultFileRecord extends VaultFileRef {
  bytes: number
  createdAt: string
  updatedAt: string
  agentId: string | null
  runId: string | null
  chatIds: string[]
  source: VaultFileRef | null
  preset?: PresetId | null
}

export function saveVaultArtifact(input: {
  dataRoot: string
  name: string
  kind: 'word' | 'workbook' | 'presentation' | 'openui' | 'markdown' | 'pdf' | 'sheet' | 'code' | 'text'
  mimeType: string
  extension: string
  bytes: Buffer
  preset?: PresetId | null
  sessionId?: string | null
  agentId?: string | null
  projectId?: string | null
  runId?: string | null
}): VaultFileRecord {
  const safeName = basename(input.name.trim() || `artifact.${input.extension}`)
  const sha256 = createHash('sha256').update(input.bytes).digest('hex')
  const filesRoot = join(input.dataRoot, 'files')
  mkdirSync(filesRoot, { recursive: true })

  let existing: VaultFileRecord | null = null
  try {
    for (const dirEntry of readdirSync(filesRoot, { withFileTypes: true })) {
      if (!dirEntry.isDirectory()) continue
      const metaPath = join(filesRoot, dirEntry.name, 'file.json')
      if (!existsSync(metaPath)) continue
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as VaultFileRecord
      if (parsed.revision === sha256 || parsed.name.toLowerCase() === safeName.toLowerCase()) {
        existing = parsed
        break
      }
    }
  } catch {
    // Best-effort lookup; creates a new vault record if none matches.
  }

  const now = new Date().toISOString()
  const fileId = existing?.fileId ?? randomUUID()
  const revDir = join(filesRoot, fileId, 'revisions', sha256)
  mkdirSync(revDir, { recursive: true })
  const storedPath = join(revDir, safeName)
  if (!existsSync(storedPath)) {
    writeFileSync(storedPath, input.bytes)
  }

  const chatIds = [...new Set([...(existing?.chatIds ?? []), ...(input.sessionId ? [input.sessionId] : [])])]

  const record: VaultFileRecord = {
    fileId,
    revision: sha256,
    name: existing?.name ?? safeName,
    kind: input.kind,
    sizeBytes: input.bytes.length,
    bytes: input.bytes.length,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    agentId: input.agentId ?? existing?.agentId ?? null,
    runId: input.runId ?? existing?.runId ?? null,
    chatIds,
    source: existing?.source ?? null,
    ...(input.preset ?? existing?.preset ? { preset: input.preset ?? existing?.preset ?? null } : {})
  }

  writeFileSync(join(filesRoot, fileId, 'file.json'), JSON.stringify(record, null, 2))
  return record
}
