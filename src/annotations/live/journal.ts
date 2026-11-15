// The Annotate live journal (ADR-0106): the durable, append-only record of one session's live
// annotation work. Every comment, batch, decision and agent event is one JSON line. The journal is
// canonical: the toolbar queue, the review and the agent's outbox are all projections of it, so a
// restart, a reconnect or a new run replays it instead of guessing. Only the Harness writes it; the
// monitor helper (builtin/skills/annotate-live/scripts) only reads it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

import type { WorkspaceSnapshot } from '../../worktrees/snapshot'
import type { NoteSource, NoteTarget } from '../store'

export type BatchMode = 'fix' | 'alternatives'
export type BatchStatus = 'queued' | 'working' | 'variants' | 'review' | 'applied' | 'discarded'

export interface LiveNote {
  id: string
  source: NoteSource
  target: NoteTarget
  body: string
}

/** What the monitor helper hands the agent. Page-derived fields inside `notes` are untrusted data. */
export type AgentEvent =
  | { type: 'batch'; batchId: string; mode: BatchMode; prompt: string; notes: LiveNote[]; previous: { batchId: string; decision: 'applied' | 'discarded' }[] }
  | { type: 'accept'; batchId: string; variant: number }
  | { type: 'conflict'; batchId: string; files: string[]; message: string }
  | { type: 'resume'; batchId: string; status: BatchStatus; mode: BatchMode; prompt: string; notes: LiveNote[] }
  | { type: 'exit'; reason: string }

export type LiveRecord =
  | { type: 'session.started'; cwd: string; runId: string; target: string | null }
  | { type: 'session.ended'; reason: string }
  | { type: 'note.added'; noteId: string; source: NoteSource; target: NoteTarget; body: string }
  | { type: 'note.removed'; noteId: string }
  | { type: 'queue.cleared' }
  | { type: 'batch.queued'; batchId: string; noteIds: string[]; notes: LiveNote[]; prompt: string; mode: BatchMode }
  | { type: 'batch.begun'; batchId: string; before: WorkspaceSnapshot | null }
  | { type: 'batch.variants'; batchId: string; after: WorkspaceSnapshot | null; variants: number }
  | { type: 'batch.accepted'; batchId: string; variant: number }
  | { type: 'batch.review'; batchId: string; after: WorkspaceSnapshot | null; changedFiles: number; canToggle: boolean; summary: string }
  | { type: 'review.view'; batchId: string; view: 'before' | 'after' }
  | { type: 'batch.applied'; batchId: string }
  | { type: 'batch.discarded'; batchId: string }
  | { type: 'review.conflict'; batchId: string; files: string[]; message: string }
  | { type: 'agent.event'; eventId: string; event: AgentEvent }
  | { type: 'agent.ack'; eventId: string }

export type Stored = LiveRecord & { seq: number; at: string }

export interface Batch {
  id: string
  noteIds: string[]
  notes: LiveNote[]
  prompt: string
  mode: BatchMode
  status: BatchStatus
  before: WorkspaceSnapshot | null
  after: WorkspaceSnapshot | null
  view: 'before' | 'after'
  changedFiles: number
  canToggle: boolean
  variants: number
  variant: number | null
  summary: string
}

export interface LiveState {
  started: boolean
  ended: boolean
  cwd: string | null
  runId: string | null
  /** Comments waiting in the toolbar, oldest first. */
  queued: LiveNote[]
  /** Every batch in submission order. */
  batches: Batch[]
  /** Events the agent has not acknowledged, in order. The helper hands out the first. */
  outbox: { eventId: string; event: AgentEvent }[]
  lastSeq: number
}

const LIVE_STATES: readonly BatchStatus[] = ['working', 'variants', 'review']

/** The batch that owns the workspace now, if any. At most one is ever active. */
export function activeBatch(state: LiveState): Batch | null {
  return state.batches.find(batch => LIVE_STATES.includes(batch.status)) ?? null
}

/** The next batch to release: the oldest queued one, only while none is active. */
export function nextQueued(state: LiveState): Batch | null {
  if (activeBatch(state)) return null
  return state.batches.find(batch => batch.status === 'queued') ?? null
}

export function project(records: readonly Stored[]): LiveState {
  const state: LiveState = { started: false, ended: false, cwd: null, runId: null, queued: [], batches: [], outbox: [], lastSeq: 0 }
  const acked = new Set<string>()
  const events: { eventId: string; event: AgentEvent }[] = []
  const batch = (id: string): Batch | undefined => state.batches.find(entry => entry.id === id)
  for (const record of records) {
    state.lastSeq = Math.max(state.lastSeq, record.seq)
    switch (record.type) {
      case 'session.started': state.started = true; state.ended = false; state.cwd = record.cwd; state.runId = record.runId; break
      case 'session.ended': state.ended = true; break
      case 'note.added': state.queued.push({ id: record.noteId, source: record.source, target: record.target, body: record.body }); break
      case 'note.removed': state.queued = state.queued.filter(note => note.id !== record.noteId); break
      case 'queue.cleared': state.queued = []; break
      case 'batch.queued':
        state.queued = state.queued.filter(note => !record.noteIds.includes(note.id))
        state.batches.push({ id: record.batchId, noteIds: record.noteIds, notes: record.notes, prompt: record.prompt, mode: record.mode, status: 'queued', before: null, after: null, view: 'after', changedFiles: 0, canToggle: false, variants: 0, variant: null, summary: '' })
        break
      case 'batch.begun': { const entry = batch(record.batchId); if (entry) { entry.status = 'working'; entry.before = record.before } break }
      case 'batch.variants': { const entry = batch(record.batchId); if (entry) { entry.status = 'variants'; entry.after = record.after; entry.variants = record.variants; entry.variant = null } break }
      case 'batch.accepted': { const entry = batch(record.batchId); if (entry) { entry.status = 'working'; entry.variant = record.variant } break }
      case 'batch.review': { const entry = batch(record.batchId); if (entry) { entry.status = 'review'; entry.after = record.after; entry.changedFiles = record.changedFiles; entry.canToggle = record.canToggle; entry.summary = record.summary; entry.view = 'after' } break }
      case 'review.view': { const entry = batch(record.batchId); if (entry) entry.view = record.view; break }
      case 'batch.applied': { const entry = batch(record.batchId); if (entry) entry.status = 'applied'; break }
      case 'batch.discarded': { const entry = batch(record.batchId); if (entry) entry.status = 'discarded'; break }
      case 'review.conflict': break
      case 'agent.event': events.push({ eventId: record.eventId, event: record.event }); break
      case 'agent.ack': acked.add(record.eventId); break
    }
  }
  state.outbox = events.filter(entry => !acked.has(entry.eventId))
  return state
}

/** Parses a journal file. A line cut off by a crash is dropped; everything before it is kept. */
export function parseJournal(text: string): Stored[] {
  const out: Stored[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as Stored
      if (value && typeof value.seq === 'number' && typeof value.type === 'string') out.push(value)
    } catch {
      // A torn last line from a crash; the next append starts a fresh line.
    }
  }
  return out
}

export class Journal {
  private seq: number | null = null

  constructor(readonly path: string, private readonly clock: () => string = () => new Date().toISOString()) {}

  read(): Stored[] {
    if (!existsSync(this.path)) return []
    return parseJournal(readFileSync(this.path, 'utf8'))
  }

  state(): LiveState {
    return project(this.read())
  }

  /** Appends one record; the sequence is monotonic across restarts. */
  append(record: LiveRecord): Stored {
    if (this.seq === null) this.seq = this.read().reduce((max, entry) => Math.max(max, entry.seq), 0)
    mkdirSync(dirname(this.path), { recursive: true })
    const stored = { ...record, seq: this.seq + 1, at: this.clock() } as Stored
    // A crash can leave a line without its newline; start a fresh line so the record parses.
    const lead = existsSync(this.path) && statSync(this.path).size > 0 && !readFileSync(this.path, 'utf8').endsWith('\n') ? '\n' : ''
    appendFileSync(this.path, `${lead}${JSON.stringify(stored)}\n`, { mode: 0o600 })
    this.seq += 1
    return stored
  }
}
