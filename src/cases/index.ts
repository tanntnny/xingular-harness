// The derived `cases` table in index.sqlite: listing and filtering without reading every case
// folder. The case files stay canonical; deleting the index and syncing rebuilds this table.
import type { DatabaseSync } from 'node:sqlite'

import { logLine } from '../core/bus'
import { all, run as execute, withIndex } from '../core/index'
import { CASE_LIST_MAX, type CaseRecord, type CaseSummary } from './contracts'

interface CaseRow {
  id: string
  title: string
  note: string
  tags: string
  created_at: string
  project_id: string | null
  project_slug: string | null
  project_name: string | null
  session_id: string | null
  native_session_id: string | null
  working_directory: string | null
  runs: number
  last_status: string | null
  last_stop: string | null
  chars: number
}

export interface CaseListQuery {
  query?: string | null
  tag?: string | null
  project?: string | null
  since?: string | null
  limit?: number | null
}

const COLUMNS = 'id, title, note, tags, created_at, project_id, project_slug, project_name, session_id, native_session_id, working_directory, runs, last_status, last_stop, chars'

function tagsText(tags: readonly string[]): string {
  return tags.length ? ` ${tags.join(' ')} ` : ' '
}

function summaryOf(row: CaseRow): CaseSummary {
  return {
    id: row.id,
    title: row.title,
    note: row.note.length > 400 ? `${row.note.slice(0, 399)}…` : row.note,
    tags: row.tags.trim() ? row.tags.trim().split(/\s+/).filter(Boolean) : [],
    createdAt: row.created_at,
    projectId: row.project_id,
    projectSlug: row.project_slug,
    projectName: row.project_name,
    workingDirectory: row.working_directory,
    sessionId: row.session_id,
    nativeSessionId: row.native_session_id,
    runs: row.runs,
    lastStatus: row.last_status,
    lastStop: row.last_stop,
    chars: row.chars
  }
}

export function upsertCase(database: DatabaseSync, record: CaseRecord): void {
  const last = record.runs[record.runs.length - 1]
  execute(
    database,
    `INSERT OR REPLACE INTO cases (id, title, note, tags, created_at, updated_at, project_id, project_slug, project_name, session_id, native_session_id, working_directory, runs, last_status, last_stop, chars, path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    record.id,
    record.title,
    record.note,
    tagsText(record.tags),
    record.createdAt,
    record.updatedAt,
    record.projectId,
    record.projectSlug,
    record.projectName,
    record.sessionId,
    record.nativeSessionId,
    record.workingDirectory,
    record.runs.length,
    last?.status ?? null,
    last?.stop ?? null,
    record.chars,
    `cases/${record.id}`
  )
}

/** Indexes one saved case. An index failure never fails the save; the next sync repairs it. */
export function indexCase(root: string, record: CaseRecord): void {
  try {
    withIndex(root, (database) => upsertCase(database, record))
  } catch (error) {
    logLine(`[cases] ${record.id} was not indexed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function removeCaseIndex(root: string, id: string): void {
  try {
    withIndex(root, (database) => execute(database, 'DELETE FROM cases WHERE id = ?', id))
  } catch (error) {
    logLine(`[cases] ${id} was not removed from the index: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The indexed cases, newest first. Throws when the index cannot be read; the caller falls back to files. */
export function listCases(root: string, options: CaseListQuery = {}): CaseSummary[] {
  const query = options.query?.trim() || null
  const tag = options.tag?.trim() ? ` ${options.tag.trim()} ` : null
  const project = options.project?.trim() || null
  const since = options.since?.trim() || null
  const limit = Math.max(1, Math.min(CASE_LIST_MAX, Math.floor(options.limit ?? CASE_LIST_MAX)))
  return withIndex(root, (database) => {
    const rows = all<CaseRow>(
      database,
      `SELECT ${COLUMNS} FROM cases
       WHERE (? IS NULL OR instr(tags, ?) > 0)
         AND (? IS NULL OR project_id = ?)
         AND (? IS NULL OR created_at >= ?)
         AND (? IS NULL OR instr(lower(title), lower(?)) > 0 OR instr(lower(note), lower(?)) > 0 OR instr(lower(tags), lower(?)) > 0)
       ORDER BY created_at DESC
       LIMIT ?`,
      tag,
      tag,
      project,
      project,
      since,
      since,
      query,
      query,
      query,
      query,
      limit
    )
    return rows.map(summaryOf)
  })
}
