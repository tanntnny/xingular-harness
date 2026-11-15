// The one-time removal of the legacy annotation records (ADR-0106). Before Annotate live, a person's
// annotations were saved notes in `<data root>/annotations/*.json`, shared with sessions and sent in
// batches. Live annotation keeps its own journals and never reads them, so on first use after the
// upgrade every one of those records is deleted for good, unsent, shared and resolved alike, and the
// person is told. The person authorised this.
//
// Safe to repeat and to interrupt. A marker file under the live folder (a different tree from the
// records) says how far it got: `deleting` carries the count found at the start, and a rerun finishes
// the rest; `done` carries the total and whether the person has been told. The notice stays pending
// until it has been handed out, so a crash between the delete and the notice still tells them. Only
// files directly inside the legacy folder that look like note records are touched, and nothing is
// deleted if the live folder were ever the legacy folder or inside it.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

interface Marker {
  version: 1
  phase: 'deleting' | 'done'
  found: number
  startedAt: string
  completedAt?: string
  noticeShown: boolean
}

export interface MigrationOptions {
  /** The data root that holds the legacy `annotations` folder. */
  legacyRoot: string
  /** The state folder that holds the live data and the marker. */
  stateDir: string
  /** Test hook: called after each record is deleted. */
  afterDelete?: (path: string) => void
}

const record = /^[A-Za-z0-9_-]+\.json$/

export function legacyDir(root: string): string {
  return join(root, 'annotations')
}

function markerPath(stateDir: string): string {
  return join(stateDir, 'annotate-live', 'migration.json')
}

function readMarker(path: string): Marker | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Marker
    return value && value.version === 1 && (value.phase === 'deleting' || value.phase === 'done') ? value : null
  } catch {
    return null
  }
}

function writeMarker(path: string, marker: Marker): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(marker), { mode: 0o600 })
  // A rename replaces atomically: a crash leaves the old marker or the new one, never half of one.
  renameSync(temp, path)
}

function inside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child))
  return path === '' || (!path.startsWith('..') && !path.startsWith(sep) && !/^[A-Za-z]:/.test(path))
}

/** The note records still on disk: regular files or links named like a record, directly in the legacy folder. */
function records(dir: string): string[] {
  if (!existsSync(dir)) return []
  try {
    if (!lstatSync(dir).isDirectory()) return []
    return readdirSync(dir).filter(name => record.test(name)).map(name => join(dir, name))
  } catch {
    return []
  }
}

/**
 * Runs the migration if it has not finished. Returns how many records this call deleted and whether it
 * is complete. Never throws for a record it cannot remove: that record is left and reported, and the
 * next call tries again.
 */
export function migrateLegacy(options: MigrationOptions): { complete: boolean; deleted: number; failed: string[] } {
  const marker = markerPath(options.stateDir)
  const state = readMarker(marker)
  if (state?.phase === 'done') return { complete: true, deleted: 0, failed: [] }
  const dir = legacyDir(options.legacyRoot)
  const live = join(options.stateDir, 'annotate-live')
  // Live data must never be inside what is deleted.
  if (inside(dir, live)) return { complete: false, deleted: 0, failed: [] }
  const pending = records(dir)
  const started = state ?? { version: 1 as const, phase: 'deleting' as const, found: pending.length, startedAt: new Date().toISOString(), noticeShown: false }
  if (!state) writeMarker(marker, started)
  let deleted = 0
  const failed: string[] = []
  for (const path of pending) {
    try {
      // `rmSync` on a link removes the link, never what it points at.
      rmSync(path, { force: true })
      deleted += 1
    } catch {
      failed.push(path)
      continue
    }
    // Outside the try: a test uses it to stop the process here, as a crash would.
    options.afterDelete?.(path)
  }
  if (failed.length) return { complete: false, deleted, failed }
  try { rmdirSync(dir) } catch { /* Not empty (other files stay) or already gone. */ }
  writeMarker(marker, { ...started, phase: 'done', completedAt: new Date().toISOString() })
  return { complete: true, deleted, failed: [] }
}

/**
 * The notice for the person, once. Null when there was nothing to delete or it was already handed out.
 * Marking it shown is a separate write after the notice is built, so a crash in between shows it again
 * rather than never.
 */
export function takeNotice(stateDir: string): string | null {
  const path = markerPath(stateDir)
  const state = readMarker(path)
  if (!state || state.phase !== 'done' || state.noticeShown) return null
  writeMarker(path, { ...state, noticeShown: true })
  if (state.found === 0) return null
  return `Annotate live replaced the old saved annotations. ${state.found} old annotation${state.found === 1 ? '' : 's'} (unsent, shared and resolved) ${state.found === 1 ? 'was' : 'were'} permanently deleted and cannot be recovered. New annotations are kept separately.`
}
