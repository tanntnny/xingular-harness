// Saved session cases: a person's note, a frozen digest of the settled runs, and the run ids.
// `<data root>/cases/<id>/case.json` and `transcript.md` are canonical; the `cases` table in
// index.sqlite is derived and can be rebuilt from them.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import { HarnessError, invalid, notFound } from '../core/errors'
import { atomicWrite, newId, now, readJson, safeId, writeJson } from '../core/fs'
import { all, run as execute, transaction, withIndex } from '../core/index'
import { listProjects } from '../core/projects'
import { looksSecret } from '../core/secrets'
import { isActiveStatus, type RunRecord } from '../sessions/contracts'
import { readAllRuns } from '../sessions/runIndex'
import { CASE_LIST_MAX, CASE_NOTE_MAX, CASE_READ_PAGE, CASE_TRANSCRIPT_MAX, caseRecordSchema, caseChecksSchema, caseRevisionSchema, type CaseRevision, type CaseRead, type CaseRecord, type CaseSaveInput, type CaseSaveResult, type CaseSummary } from './contracts'
import { buildCaseDigest } from './digest'
import { indexCase, listCases, removeCaseIndex, upsertCase } from './index'

const INTERNAL_TRIGGERS = new Set(['probe', 'improver', 'reflection'])

export function casesDir(root: string): string {
  return join(root, 'cases')
}

export function caseDir(root: string, id: string): string {
  return join(casesDir(root), safeId(id))
}

function transcriptPath(root: string, id: string): string {
  return join(caseDir(root, id), 'transcript.md')
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'case'
}

function firstLine(text: string): string {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) ?? 'Case'
  return line.replace(/^#+\s*/, '').slice(0, 120) || 'Case'
}

export function tagsOf(note: string, extra: readonly string[] = []): string[] {
  const found = new Set<string>()
  for (const value of [...extra, ...[...note.matchAll(/#([a-z0-9][a-z0-9-]*)/gi)].map((match) => match[1]!)]) {
    const clean = value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
    if (clean) found.add(clean)
    if (found.size >= 20) break
  }
  return [...found]
}

/** The case id: a readable date and title slug, plus a short suffix that makes the folder unique. */
function caseId(createdAt: string, title: string): string {
  return `${createdAt.slice(0, 10)}-${slug(title)}-${newId().slice(0, 8)}`
}

function recordOf(value: unknown): CaseRecord | null {
  const parsed = caseRecordSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function readCase(root: string, id: string): CaseRecord | null {
  try {
    return recordOf(readJson<unknown>(join(caseDir(root, id), 'case.json')))
  } catch {
    return null
  }
}

/** Every readable case, newest first. Malformed folders are skipped. */
export function readAllCases(root: string): CaseRecord[] {
  let names: string[]
  try {
    names = readdirSync(casesDir(root), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
  const records = names.map((name) => readCase(root, name)).filter((record): record is CaseRecord => record !== null)
  return records.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
}

/** Resolves an exact id or an unambiguous prefix. */
export function findCase(root: string, idOrPrefix: string): CaseRecord {
  const wanted = idOrPrefix.trim()
  if (!wanted) throw invalid('Give a case id. /session-meta:list shows the saved cases.')
  let exact: CaseRecord | null = null
  try {
    exact = readCase(root, wanted)
  } catch {
    exact = null
  }
  if (exact) return exact
  const matches = readAllCases(root).filter((record) => record.id.startsWith(wanted))
  if (!matches.length) throw notFound('Case')
  if (matches.length > 1) throw invalid(`The case prefix ${wanted} matches ${matches.length} cases. Use the full id from /session-meta:list.`)
  return matches[0]!
}

interface ResolvedRuns {
  settled: RunRecord[]
  runningExcluded: boolean
  sessionId: string | null
  nativeSessionId: string | null
}

/** The settled, top-level runs of the conversation named by a run, a session id or a native id. */
export function resolveRuns(root: string, input: Pick<CaseSaveInput, 'runId' | 'sessionId' | 'nativeSessionId'>): ResolvedRuns {
  const runs = readAllRuns(root)
  let sessionId = input.sessionId?.trim() || null
  let nativeSessionId = input.nativeSessionId?.trim() || null
  if (input.runId?.trim()) {
    const current = runs.find((run) => run.id === input.runId!.trim())
    if (!current) throw notFound('Run')
    sessionId ||= current.sessionId
    nativeSessionId ||= current.nativeSessionId
  }
  if (!sessionId && !nativeSessionId) throw invalid('A case needs the conversation it was saved from.')
  const matched = runs.filter((run) => (sessionId !== null && run.sessionId === sessionId) || (nativeSessionId !== null && run.nativeSessionId === nativeSessionId))
  const runningExcluded = matched.some((run) => isActiveStatus(run.status))
  const settled = matched
    .filter((run) => !isActiveStatus(run.status) && run.parentRunId === null && !INTERNAL_TRIGGERS.has(run.trigger ?? ''))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id))
  const latest = settled[settled.length - 1]
  // A terminal snapshot names the Pi session; a run record names the terminal's own session.
  const storedSession = sessionId && settled.some((run) => run.sessionId === sessionId) ? sessionId : latest?.sessionId ?? sessionId
  return {
    settled,
    runningExcluded,
    sessionId: storedSession ?? null,
    nativeSessionId: nativeSessionId ?? latest?.nativeSessionId ?? null
  }
}

/** Saves the conversation as a case. The digest is built once; a later reply does not change it. */
export function save(root: string, input: CaseSaveInput, options: { now?: string } = {}): CaseSaveResult {
  const note = String(input.note ?? '').trim()
  if (!note) throw invalid('A case needs a note: what went wrong or what to remember. Use /session-meta:save <note>.')
  if (note.length > CASE_NOTE_MAX) throw invalid(`A case note may hold at most ${CASE_NOTE_MAX.toLocaleString('en-US')} characters.`)
  if (looksSecret(note)) throw new HarnessError('secret_refused', 'That note looks like it contains a credential, so it was not saved.')
  const resolved = resolveRuns(root, input)
  if (!resolved.settled.length) {
    throw invalid(resolved.runningExcluded
      ? 'This conversation has not finished a reply yet. Save the case after the reply ends.'
      : 'This conversation has no finished reply to save yet.')
  }
  const createdAt = options.now ?? now()
  const title = (input.title?.trim() || firstLine(note)).slice(0, 120)
  const tags = tagsOf(note, input.tags ?? [])
  const latest = resolved.settled[resolved.settled.length - 1]!
  let project: { id: string; name: string; slug: string } | null = null
  if (latest.projectId) {
    try {
      const found = listProjects(root).find((entry) => entry.id === latest.projectId)
      project = found ? { id: found.id, name: found.name, slug: found.slug } : null
    } catch {
      project = null
    }
  }
  const digest = buildCaseDigest(root, resolved.settled, note, title, createdAt, tags, project ? { id: project.id, name: project.name, slug: project.slug } : null)
  const id = caseId(createdAt, title)
  const record: CaseRecord = {
    version: 1,
    id,
    title,
    note,
    tags,
    createdAt,
    updatedAt: createdAt,
    projectId: project?.id ?? latest.projectId,
    projectSlug: project?.slug ?? null,
    projectName: project?.name ?? null,
    workingDirectory: latest.workspaceRoot ?? latest.workingDirectory ?? null,
    sessionId: resolved.sessionId,
    nativeSessionId: resolved.nativeSessionId,
    runs: digest.runs,
    runningExcluded: resolved.runningExcluded,
    truncated: digest.truncated,
    chars: digest.transcript.length
  }
  mkdirSync(caseDir(root, id), { recursive: true })
  atomicWrite(transcriptPath(root, id), digest.transcript)
  writeJson(join(caseDir(root, id), 'case.json'), record)
  const source = input.runId ? resolved.settled.find(run => run.id === input.runId) : latest
  const request = digest.runs.find(run => run.id === source?.id)?.request.trim()
  if (source && request && !looksSecret(request)) {
    const dir = join(caseDir(root, id), 'revisions')
    mkdirSync(dir, { recursive: true })
    writeJson(join(dir, '1.json'), { caseId: id, version: 1, createdAt, checks: [],
      replay: { runId: source.id, request, snapshot: source.workspaceSnapshot ?? null, attachmentCount: source.attachmentCount } } satisfies CaseRevision)
  }
  indexCase(root, record)
  return { case: record, runningExcluded: resolved.runningExcluded }
}

/** Replay data is kept outside the transcript and is only read by the experiment surfaces. */
export function revision(root: string, id: string, version?: number): CaseRevision {
  const record = findCase(root, id)
  const dir = join(caseDir(root, record.id), 'revisions')
  const latest = readJson<{ version: number }>(join(dir, 'head.json'))?.version ?? 1
  const chosen = version ?? latest
  if (!Number.isSafeInteger(chosen) || chosen < 1 || chosen > latest) throw notFound('Case revision')
  const value = readJson<unknown>(join(dir, `${chosen}.json`))
  if (value) return caseRevisionSchema.parse(value)
  if (chosen === 1) return { caseId: record.id, version: 1, createdAt: record.createdAt, checks: [], replay: null }
  throw notFound('Case revision')
}

export function saveChecks(root: string, id: string, expected: number, input: unknown): CaseRevision {
  const parsed = caseChecksSchema.safeParse(input)
  if (!parsed.success) throw invalid('Give up to 30 named command, file or rubric checks with non-empty fields.')
  for (const check of parsed.data) {
    if (check.kind === 'file' && (check.path.startsWith('/') || check.path.includes('\\') || check.path.split('/').includes('..'))) throw invalid('A file check needs a path inside the trial workspace.')
  }
  const current = revision(root, id)
  if (current.version !== expected) throw invalid('The case checks changed. Read the current version before saving.')
  if (JSON.stringify(current.checks) === JSON.stringify(parsed.data)) return current
  const next: CaseRevision = { ...current, version: current.version + 1, createdAt: now(), checks: parsed.data }
  const dir = join(caseDir(root, next.caseId), 'revisions')
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, `${next.version}.json`), next)
  writeJson(join(dir, 'head.json'), { version: next.version })
  return next
}

function summaryOf(record: CaseRecord): CaseSummary {
  const last = record.runs[record.runs.length - 1]
  return {
    id: record.id,
    title: record.title,
    note: record.note.length > 400 ? `${record.note.slice(0, 399)}…` : record.note,
    tags: record.tags,
    createdAt: record.createdAt,
    projectId: record.projectId,
    projectSlug: record.projectSlug,
    projectName: record.projectName,
    workingDirectory: record.workingDirectory,
    sessionId: record.sessionId,
    nativeSessionId: record.nativeSessionId,
    runs: record.runs.length,
    lastStatus: last?.status ?? null,
    lastStop: last?.stop ?? null,
    chars: record.chars
  }
}

export interface CaseListOptions {
  query?: string | null
  tag?: string | null
  project?: string | null
  since?: string | null
  limit?: number | null
}

function fromFiles(root: string, options: CaseListOptions): CaseSummary[] {
  const query = options.query?.trim().toLowerCase() || null
  const tag = options.tag?.trim().toLowerCase() || null
  const project = options.project?.trim() || null
  const since = options.since?.trim() || null
  const limit = Math.max(1, Math.min(CASE_LIST_MAX, Math.floor(options.limit ?? CASE_LIST_MAX)))
  return readAllCases(root)
    .filter((record) => !tag || record.tags.includes(tag))
    .filter((record) => !project || record.projectId === project)
    .filter((record) => !since || record.createdAt >= since)
    .filter((record) => !query || record.title.toLowerCase().includes(query) || record.note.toLowerCase().includes(query) || record.tags.some((entry) => entry.includes(query)))
    .slice(0, limit)
    .map(summaryOf)
}

/** The saved cases, newest first. The derived index is used when it can be read. */
export function list(root: string, options: CaseListOptions = {}): CaseSummary[] {
  try {
    const indexed = listCases(root, options)
    // A deleted or empty index is rebuilt from the case files on the next read.
    if (indexed.length || !readAllCases(root).length) return indexed
    syncCases(root)
    return listCases(root, options)
  } catch {
    return fromFiles(root, options)
  }
}

/** One case and a page of its transcript. The terminal and App ask for the whole case; a model tool gets a page. */
export function read(root: string, idOrPrefix: string, options: { offset?: number; limit?: number } = {}): CaseRead {
  const record = findCase(root, idOrPrefix)
  let text = ''
  try {
    text = readFileSync(transcriptPath(root, record.id), 'utf8')
  } catch {
    text = `# Case: ${record.title}\n\n${record.note}\n`
  }
  const total = text.length
  const offset = Math.max(0, Math.min(total, Math.floor(options.offset ?? 0)))
  const limit = Math.max(1, Math.min(CASE_TRANSCRIPT_MAX, Math.floor(options.limit ?? CASE_READ_PAGE)))
  const transcript = text.slice(offset, offset + limit)
  const nextOffset = offset + transcript.length < total ? offset + transcript.length : null
  return { case: record, transcript, total, offset, nextOffset }
}

/** Removes a case by moving its folder to trash; the run records are never touched. */
export function remove(root: string, idOrPrefix: string): { id: string; path: string } {
  const record = findCase(root, idOrPrefix)
  const source = caseDir(root, record.id)
  if (!existsSync(source)) throw notFound('Case')
  const trash = join(root, 'trash', 'cases')
  mkdirSync(trash, { recursive: true })
  const target = join(trash, `${record.id}-${now().replace(/[:.]/g, '-')}`)
  renameSync(source, target)
  removeCaseIndex(root, record.id)
  return { id: record.id, path: target }
}

/** Rebuilds the `cases` table from the case files. Missing folders lose their rows. */
export function syncCases(root: string): number {
  const records = readAllCases(root)
  try {
    withIndex(root, (database) => transaction(database, () => {
      const known = new Set(all<{ id: string }>(database, 'SELECT id FROM cases').map((row) => row.id))
      for (const record of records) {
        upsertCase(database, record)
        known.delete(record.id)
      }
      for (const id of known) execute(database, 'DELETE FROM cases WHERE id = ?', id)
    }))
  } catch {
    // The files are canonical; a later open or rebuild repairs the table.
  }
  return records.length
}

/** A short list for a model tool. */
export function formatList(found: readonly CaseSummary[]): string {
  if (!found.length) return 'No saved cases yet. Save one with /session-meta:save <note> in the conversation it is about.'
  return found.map((entry) => [
    `- ${entry.id} — ${entry.title}`,
    `  ${entry.createdAt.slice(0, 10)}${entry.projectName ? ` · ${entry.projectName}` : ''} · ${entry.runs} run${entry.runs === 1 ? '' : 's'}${entry.lastStatus ? ` · ${entry.lastStatus}` : ''}${entry.lastStop ? ` (${entry.lastStop})` : ''}`,
    `  ${entry.note.replace(/\s+/g, ' ').slice(0, 240)}${entry.note.length > 240 ? '…' : ''}`,
    entry.tags.length ? `  tags: ${entry.tags.join(', ')}` : ''
  ].filter(Boolean).join('\n')).join('\n')
}

/** One case and its transcript page for a model tool. */
export function formatRead(found: CaseRead): string {
  const next = found.nextOffset === null ? '' : `\n\n(Transcript continues at offset ${found.nextOffset} of ${found.total}; call cases_read again with that offset.)`
  return `${found.transcript}${next}`
}
