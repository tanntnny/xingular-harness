// One-time, non-destructive import: interactive cards that earlier versions saved as `.openui`
// files in the files vault become Data artifacts. The vault files are left as they were, and each
// imported file id is remembered so a later open does not import it twice (INV-STO-5).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { readJsonOr, writeJson } from '../core/fs'
import { openUiSpecSchema } from '../tools/openui'
import type { ArtifactStore } from './store'

interface VaultRecord {
  fileId?: string
  revision?: string
  name?: string
  kind?: string
  runId?: string | null
  agentId?: string | null
  chatIds?: string[]
}

export async function importOpenUiCards(root: string, store: ArtifactStore): Promise<number> {
  const filesRoot = join(root, 'files')
  let names: string[]
  try {
    names = readdirSync(filesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return 0
  }
  const markerPath = join(root, 'artifact-store', 'imported-openui.json')
  const done = new Set(readJsonOr<string[]>(markerPath, []))
  let imported = 0
  for (const name of names) {
    if (done.has(name)) continue
    const record = readJsonOr<VaultRecord | null>(join(filesRoot, name, 'file.json'), null)
    if (!record || record.kind !== 'openui' || !record.revision || !record.name) continue
    try {
      const spec = openUiSpecSchema.parse(JSON.parse(readFileSync(join(filesRoot, name, 'revisions', record.revision, record.name), 'utf8')))
      await store.create({
        type: 'data',
        title: spec.title,
        files: [{ path: 'card.json', text: `${JSON.stringify(spec, null, 2)}\n` }],
        author: { kind: 'agent', runId: record.runId ?? null },
        origin: { sessionId: record.chatIds?.[0] ?? null, runId: record.runId ?? null, agentId: record.agentId ?? null }
      })
      imported += 1
    } catch {
      // An unreadable card stays in the vault and is not retried.
    }
    done.add(name)
  }
  if (imported || done.size) writeJson(markerPath, [...done])
  return imported
}
