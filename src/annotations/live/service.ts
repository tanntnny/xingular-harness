// The Annotate live service (ADR-0106). One per Harness. For each live session it owns the journal,
// pumps the existing page toolbar into it, releases batches to the agent one at a time, and moves the
// working tree between Before and After on the person's Apply and Discard.
//
// The agent never talks to the page. It runs the one-shot monitor helper, which reads the journal and
// prints the next unacknowledged event, then answers through `begin`, `ready` and `ack`. Everything the
// page sends is untrusted data (a page can forge its own replies): the service never grants it more
// than the toolbar already could, never overwrites an edit it did not make (restore.ts), and asks the
// agent to stop and ask the person on any conflict. The pump lives only as long as its run.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { invalid } from '../../core/errors'
import { snapshotWorkingTree, type WorkspaceSnapshot } from '../../worktrees/snapshot'
import type { AnnotationCapture, InspectState, LivePageTarget } from '../capture'
import type { ToolbarSyncState } from '../pageScript'
import type { NoteSource } from '../store'
import { activeBatch, Journal, nextQueued, type AgentEvent, type Batch, type BatchMode, type LiveNote, type LiveState } from './journal'
import { migrateLegacy, takeNotice } from './migrate'
import { changedFileCount, restoreSnapshot, type RestoreResult } from './restore'

type Capture = Pick<AnnotationCapture, 'next' | 'toast' | 'stopInspect' | 'attach' | 'inspect' | 'selectWindow' | 'waitForPages' | 'pages'>

export interface LiveOptions {
  stateDir: string
  capture: Capture
  /** Replaced in tests. */
  snapshot?: (cwd: string) => Promise<WorkspaceSnapshot | null>
  restore?: (from: WorkspaceSnapshot, to: WorkspaceSnapshot) => Promise<RestoreResult>
  changedFiles?: (before: WorkspaceSnapshot | null, after: WorkspaceSnapshot | null) => Promise<number>
  /** Milliseconds between toolbar polls. */
  pollMs?: number
  /** Consecutive failed polls before the page is treated as gone. */
  lostAfter?: number
  /** How long `connect` waits for a page to load the bridge script, in milliseconds. */
  waitMs?: number
  onChange?: (sessionId: string) => void
  /** The data root that may still hold legacy annotation records; they are deleted on first use. */
  legacyRoot?: () => string
}

interface Session {
  id: string
  runId: string
  cwd: string
  journal: Journal
  stopped: boolean
  failures: number
  timer: NodeJS.Timeout | null
  lock: Promise<unknown>
}

/** A page that is connected to the bridge now, as the person sees it. */
export type ConnectResult =
  | { status: 'connected'; kind: 'bridge'; url: string; title: string }
  | { status: 'choose'; pages: LivePageTarget[] }

export interface BeginResult {
  batchId: string
  mode: BatchMode
  prompt: string
  notes: LiveNote[]
  before: boolean
  alreadyBegun: boolean
}

const MAX_MESSAGE = 500
const clip = (text: string, size: number): string => (text.length > size ? `${text.slice(0, size - 1)}…` : text)

/** One note as the toolbar reads it: the same shape for the queue and the batch being worked on. */
const toolbarNote = (note: LiveNote): NonNullable<ToolbarSyncState['queued']>[number] => ({
  id: note.id,
  body: note.body,
  label: note.target.kind === 'text' ? `“${note.target.exact.slice(0, 40)}”` : note.target.kind === 'element' ? `<${note.target.tag}> ${note.target.name || note.target.text || note.target.selector}`.slice(0, 50) : 'Whole page',
  url: note.source.url,
  target: note.target
})

export class LiveAnnotate {
  private readonly sessions = new Map<string, Session>()

  constructor(private readonly options: LiveOptions) {}

  /** Where a session's journal lives: its own folder, apart from the legacy annotation store. */
  journalPath(sessionId: string): string {
    return join(this.options.stateDir, 'annotate-live', 'sessions', sessionId.replace(/[^A-Za-z0-9_-]/g, '_'), 'journal.jsonl')
  }

  /**
   * Starts, or resumes, the live session for `sessionId` under `runId`. Work the journal already holds
   * (queued batches, a batch the agent was in the middle of, a review waiting for the person) is
   * recovered here, not replayed blindly: a half-done batch comes back as a `resume` event so the
   * agent inspects the working tree first.
   */
  async open(input: { sessionId: string; runId: string; cwd: string }): Promise<{ journalPath: string; recovered: { queued: number; working: string | null; review: string | null }; notice: string | null }> {
    // First use after the upgrade: delete the legacy records. The notice is handed out once, here.
    if (this.options.legacyRoot) migrateLegacy({ legacyRoot: this.options.legacyRoot(), stateDir: this.options.stateDir })
    const notice = takeNotice(this.options.stateDir)
    const existing = this.sessions.get(input.sessionId)
    if (existing && existing.runId !== input.runId) await this.close(existing, 'superseded', false)
    let session = this.sessions.get(input.sessionId)
    if (!session) {
      session = { id: input.sessionId, runId: input.runId, cwd: input.cwd, journal: new Journal(this.journalPath(input.sessionId)), stopped: false, failures: 0, timer: null, lock: Promise.resolve() }
      this.sessions.set(input.sessionId, session)
      session.journal.append({ type: 'session.started', cwd: input.cwd, runId: input.runId, target: null })
      await this.recover(session)
    }
    return { journalPath: session.journal.path, recovered: this.recovered(session), notice }
  }

  private recovered(session: Session): { queued: number; working: string | null; review: string | null } {
    const state = session.journal.state()
    return {
      queued: state.batches.filter(batch => batch.status === 'queued').length,
      working: state.batches.find(batch => batch.status === 'working')?.id ?? null,
      review: state.batches.find(batch => batch.status === 'review' || batch.status === 'variants')?.id ?? null
    }
  }

  private async recover(session: Session): Promise<void> {
    await this.locked(session, async () => {
      const state = session.journal.state()
      // An exit left over from the previous run must not end this one.
      for (const entry of state.outbox) if (entry.event.type === 'exit') session.journal.append({ type: 'agent.ack', eventId: entry.eventId })
      const working = state.batches.find(batch => batch.status === 'working')
      if (working && !state.outbox.some(entry => entry.event.type === 'resume' && entry.event.batchId === working.id)) {
        this.emit(session, { type: 'resume', batchId: working.id, status: working.status, mode: working.mode, prompt: working.prompt, notes: working.notes })
      }
      this.release(session)
    })
  }

  /**
   * Attaches the page bridge, waits for a page that loaded its script, and turns the toolbar on there.
   * One connected page is used without asking. Several come back as `choose`; the agent asks the
   * person once and calls again with that page's `pageId`. No page within the wait is an error.
   */
  async connect(sessionId: string, request: { pageId?: string } = {}): Promise<ConnectResult> {
    const session = this.need(sessionId)
    const { capture } = this.options
    await capture.attach(sessionId, { kind: 'bridge' })
    let pages: LivePageTarget[]
    if (request.pageId) {
      pages = capture.pages().filter(page => page.id === request.pageId)
      if (pages.length !== 1) throw invalid('That page is no longer connected. Call annotate_live_open again without a pageId.')
    } else {
      pages = await capture.waitForPages(this.options.waitMs ?? 45_000, () => session.stopped)
      if (!pages.length) throw invalid('No page has loaded the toolbar script yet. Ask the person to open or reload their dev page (the script is injected with page_notes_attach), then call annotate_live_open again.')
      if (pages.length > 1) return { status: 'choose', pages }
    }
    const page = pages[0]
    await capture.selectWindow(sessionId, page.windowId)
    await capture.inspect(sessionId, { pickActive: true, sync: this.toolbar(session) })
    this.schedule(session)
    return { status: 'connected', kind: 'bridge', url: page.url, title: page.title }
  }

  /** The state the agent needs to see; the same as the helper reads. */
  status(sessionId: string): LiveState {
    return this.need(sessionId).journal.state()
  }

  /**
   * The agent starts a batch from its `batch` event. Takes the Before snapshot, then acknowledges the
   * event. Calling it again for the same event is harmless: a lost reply or a restarted helper never
   * produces duplicate work or a second Before.
   */
  begin(sessionId: string, eventId: string): Promise<BeginResult> {
    const session = this.need(sessionId)
    return this.locked(session, async () => {
      const state = session.journal.state()
      const entry = state.outbox.find(item => item.eventId === eventId)
      const batchId = entry && (entry.event.type === 'batch' || entry.event.type === 'resume') ? entry.event.batchId : null
      if (!entry || !batchId) {
        // Already acknowledged: say what it was instead of failing the retry.
        const done = this.history(session, eventId)
        if (done) return { batchId: done.id, mode: done.mode, prompt: done.prompt, notes: done.notes, before: done.before !== null, alreadyBegun: true }
        throw invalid(`There is no waiting batch event ${eventId}.`)
      }
      const batch = state.batches.find(item => item.id === batchId)!
      if (batch.status !== 'queued') {
        session.journal.append({ type: 'agent.ack', eventId })
        return { batchId, mode: batch.mode, prompt: batch.prompt, notes: batch.notes, before: batch.before !== null, alreadyBegun: true }
      }
      const before = await this.snapshot(session)
      session.journal.append({ type: 'batch.begun', batchId, before })
      session.journal.append({ type: 'agent.ack', eventId })
      this.changed(session)
      return { batchId, mode: batch.mode, prompt: batch.prompt, notes: batch.notes, before: before !== null, alreadyBegun: false }
    })
  }

  private history(session: Session, eventId: string): Batch | null {
    const record = session.journal.read().find(item => item.type === 'agent.event' && item.eventId === eventId)
    if (!record || record.type !== 'agent.event') return null
    const event = record.event
    return (event.type === 'batch' || event.type === 'resume' || event.type === 'accept') ? session.journal.state().batches.find(batch => batch.id === event.batchId) ?? null : null
  }

  /**
   * The agent finished a batch. With `variants` it wrote that many alternatives into the source and the
   * person now picks one in the toolbar; without it, the person reviews Before and After.
   */
  ready(sessionId: string, batchId: string, input: { summary?: string; variants?: number }): Promise<{ status: string }> {
    const session = this.need(sessionId)
    return this.locked(session, async () => {
      const batch = session.journal.state().batches.find(item => item.id === batchId)
      if (!batch) throw invalid(`There is no batch ${batchId}.`)
      if (batch.status === 'review' || batch.status === 'variants') return { status: batch.status }
      if (batch.status !== 'working') throw invalid(`Batch ${batchId} is ${batch.status}, not being worked on.`)
      const after = await this.snapshot(session)
      const variants = input.variants ?? 0
      if (batch.mode === 'alternatives' && batch.variant === null) {
        if (variants !== 3) throw invalid('An alternatives batch needs exactly three variants in the source.')
        session.journal.append({ type: 'batch.variants', batchId, after, variants })
        this.changed(session)
        return { status: 'variants' }
      }
      // When the count cannot be read, assume files changed and offer no automatic move: Discard is then
      // refused and the agent is told, instead of silently keeping changes the person rejected.
      const counted = await (this.options.changedFiles ?? changedFileCount)(batch.before, after).then(count => ({ count, known: true }), () => ({ count: 1, known: false }))
      session.journal.append({ type: 'batch.review', batchId, after, changedFiles: counted.count, canToggle: counted.known && Boolean(batch.before && after && counted.count > 0), summary: clip((input.summary ?? '').trim(), MAX_MESSAGE) })
      this.changed(session)
      return { status: 'review' }
    })
  }

  /** The agent has dealt with an event (a conflict it asked the person about, an accept, a resume). */
  ack(sessionId: string, eventId: string): Promise<{ acknowledged: boolean }> {
    const session = this.need(sessionId)
    return this.locked(session, async () => {
      if (!session.journal.state().outbox.some(entry => entry.eventId === eventId)) return { acknowledged: false }
      session.journal.append({ type: 'agent.ack', eventId })
      return { acknowledged: true }
    })
  }

  /** The run ended (finished, stopped, interrupted): stop the toolbar pump. The journal keeps everything. */
  async runEnded(runId: string): Promise<void> {
    for (const session of [...this.sessions.values()]) if (session.runId === runId) await this.close(session, 'run-ended', false)
  }

  async close(session: Session, reason: string, emitExit: boolean): Promise<void> {
    if (session.stopped) return
    session.stopped = true
    if (session.timer) clearTimeout(session.timer)
    this.sessions.delete(session.id)
    await this.options.capture.stopInspect(session.id).catch(() => undefined)
    session.journal.append({ type: 'session.ended', reason })
    if (emitExit) this.emit(session, { type: 'exit', reason })
  }

  /** The conversation's session ended: stop its live session if it has one. */
  async releaseSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session) await this.close(session, 'session-ended', false)
  }

  async closeAll(): Promise<void> {
    for (const session of [...this.sessions.values()]) await this.close(session, 'host-closed', false)
  }

  // ---- the toolbar pump

  private schedule(session: Session): void {
    if (session.stopped || session.timer) return
    session.timer = setTimeout(() => {
      session.timer = null
      void this.tick(session).finally(() => this.schedule(session))
    }, this.options.pollMs ?? 300)
    session.timer.unref?.()
  }

  private async tick(session: Session): Promise<void> {
    if (session.stopped) return
    let state: InspectState
    try {
      state = await this.options.capture.next(session.id, this.toolbar(session))
      session.failures = 0
    } catch {
      session.failures += 1
      if (session.failures >= (this.options.lostAfter ?? 100)) await this.close(session, 'disconnected', true)
      return
    }
    await this.locked(session, async () => {
      if (state.result) this.comment(session, state)
      if (state.command) await this.command(session, state)
    }).catch(() => undefined)
  }

  private source(state: InspectState, url?: string, title?: string, documentId?: string): NoteSource {
    return { url: url || state.url, title: title ?? state.title, capturedAt: new Date().toISOString(), surface: 'live', representationHint: documentId || state.documentId, ...(state.app ? { app: state.app } : {}) } as NoteSource
  }

  private comment(session: Session, state: InspectState): void {
    const result = state.result!
    const noteId = `n${randomUUID().slice(0, 8)}`
    session.journal.append({ type: 'note.added', noteId, source: this.source(state, result.url, result.title, result.documentId), target: result.target, body: result.body })
    if (result.action === 'send') this.queueBatch(session, '', 'fix')
    void this.toast(session, result.action === 'send' ? 'Sent to the agent' : 'Annotated — queued in toolbar')
    this.changed(session)
  }

  private async command(session: Session, state: InspectState): Promise<void> {
    const command = state.command!
    const live = session.journal.state()
    switch (command.kind) {
      case 'detach':
        await this.close(session, 'detached', true)
        return
      case 'deleteNote':
        if (live.queued.some(note => note.id === command.id)) session.journal.append({ type: 'note.removed', noteId: command.id })
        break
      case 'clearQueue':
        if (live.queued.length) session.journal.append({ type: 'queue.cleared' })
        break
      case 'sendBatch': {
        const prompt = command.prompt.trim()
        if (!live.queued.length && prompt) {
          session.journal.append({ type: 'note.added', noteId: `n${randomUUID().slice(0, 8)}`, source: this.source(state, command.url, command.title, command.documentId), target: { kind: 'page' }, body: prompt })
        }
        const mode: BatchMode = command.alternatives === true ? 'alternatives' : 'fix'
        const queued = this.queueBatch(session, live.queued.length ? prompt : '', mode)
        await this.toast(session, queued ? `Sent ${queued.noteIds.length} annotation${queued.noteIds.length === 1 ? '' : 's'} to the agent` : 'Nothing to send')
        break
      }
      case 'reviewPreview': await this.preview(session, command.view); break
      case 'reviewApply':
      case 'reviewAnnotateMore': await this.decide(session, 'applied'); break
      case 'reviewDiscard': await this.decide(session, 'discarded'); break
      case 'variantAccept': await this.accept(session, command.variant); break
      default: break
    }
    this.changed(session)
  }

  /** One batch from everything queued, in submission order. A batch holds frozen copies: later edits never change it. */
  private queueBatch(session: Session, prompt: string, mode: BatchMode): { batchId: string; noteIds: string[] } | null {
    const state = session.journal.state()
    if (!state.queued.length) return null
    const batchId = `b${state.batches.length + 1}`
    const notes = structuredClone(state.queued)
    session.journal.append({ type: 'batch.queued', batchId, noteIds: notes.map(note => note.id), notes, prompt, mode })
    this.release(session)
    return { batchId, noteIds: notes.map(note => note.id) }
  }

  /** Hands the agent the oldest queued batch, but only while no other batch is in progress or under review. */
  private release(session: Session): void {
    const state = session.journal.state()
    const next = nextQueued(state)
    if (!next) return
    if (state.outbox.some(entry => entry.event.type === 'batch' && entry.event.batchId === next.id)) return
    const previous = state.batches.filter(batch => batch.status === 'applied' || batch.status === 'discarded').slice(-3).map(batch => ({ batchId: batch.id, decision: batch.status as 'applied' | 'discarded' }))
    this.emit(session, { type: 'batch', batchId: next.id, mode: next.mode, prompt: next.prompt, notes: next.notes, previous })
  }

  private emit(session: Session, event: AgentEvent): void {
    const seq = session.journal.state().lastSeq + 1
    session.journal.append({ type: 'agent.event', eventId: `e${seq}`, event })
  }

  // ---- review: the person's decisions, and the safe moves they cause

  private async conflict(session: Session, batch: Batch, result: Extract<RestoreResult, { ok: false }>): Promise<void> {
    session.journal.append({ type: 'review.conflict', batchId: batch.id, files: result.files, message: result.message })
    this.emit(session, { type: 'conflict', batchId: batch.id, files: result.files, message: result.message })
    await this.toast(session, 'Stopped: files changed outside this review. Ask the agent in the conversation.')
  }

  private async preview(session: Session, view: 'before' | 'after'): Promise<void> {
    const batch = activeBatch(session.journal.state())
    if (!batch || batch.status !== 'review') { await this.toast(session, 'Nothing to review yet'); return }
    if (batch.view === view) return
    if (batch.canToggle && batch.before && batch.after) {
      const result = await (this.options.restore ?? restoreSnapshot)(view === 'before' ? batch.after : batch.before, view === 'before' ? batch.before : batch.after)
      if (!result.ok) { await this.conflict(session, batch, result); return }
    }
    session.journal.append({ type: 'review.view', batchId: batch.id, view })
    await this.toast(session, view === 'before' ? 'Showing Before changes' : 'Showing After changes')
  }

  private async decide(session: Session, decision: 'applied' | 'discarded'): Promise<void> {
    const batch = activeBatch(session.journal.state())
    if (!batch || batch.status !== 'review') { await this.toast(session, batch ? 'The agent is still working' : 'Nothing to review'); return }
    // Apply keeps After; Discard goes back to Before. Either may need a move, and either may be refused.
    const target = decision === 'applied' ? 'after' : 'before'
    if (batch.view !== target) {
      if (!batch.canToggle || !batch.before || !batch.after) {
        if (decision === 'discarded' && batch.changedFiles > 0) {
          await this.conflict(session, batch, { ok: false, files: [], written: [], message: 'The changes of this batch cannot be restored automatically.' })
          return
        }
      } else {
        const result = await (this.options.restore ?? restoreSnapshot)(decision === 'applied' ? batch.before : batch.after, decision === 'applied' ? batch.after : batch.before)
        if (!result.ok) { await this.conflict(session, batch, result); return }
      }
    }
    session.journal.append(decision === 'applied' ? { type: 'batch.applied', batchId: batch.id } : { type: 'batch.discarded', batchId: batch.id })
    await this.toast(session, decision === 'applied' ? 'Applied changes' : 'Discarded changes')
    this.release(session)
  }

  private async accept(session: Session, variant: number): Promise<void> {
    const batch = activeBatch(session.journal.state())
    if (!batch || batch.status !== 'variants' || !Number.isInteger(variant) || variant < 1 || variant > batch.variants) { await this.toast(session, 'Nothing to accept'); return }
    session.journal.append({ type: 'batch.accepted', batchId: batch.id, variant })
    this.emit(session, { type: 'accept', batchId: batch.id, variant })
    await this.toast(session, `Variant ${variant} chosen — the agent is applying it`)
  }

  // ---- helpers

  /** What the toolbar shows: the queue, the batch being worked on, whether the agent is busy, and the review. */
  toolbar(session: Session): ToolbarSyncState {
    const state = session.journal.state()
    const batch = activeBatch(state)
    // The batch the agent is changing now, or the one handed to it and not yet started. A batch in
    // review or variants belongs to the person, so it never lights components up as working.
    const live = batch ? (batch.status === 'working' ? batch : null) : state.batches.find(item => item.status === 'queued') ?? null
    return {
      queued: state.queued.map(toolbarNote),
      active: live ? live.notes.map(toolbarNote) : null,
      agentBusy: batch?.status === 'working' || state.batches.some(item => item.status === 'queued'),
      review: batch && (batch.status === 'review' || batch.status === 'working')
        ? { status: batch.status === 'review' ? 'review' : 'working', view: batch.view, canToggle: batch.canToggle, changedFiles: batch.changedFiles, noteCount: batch.noteIds.length }
        : null,
      variants: batch?.status === 'variants' ? { batchId: batch.id, count: batch.variants } : null
    }
  }

  private async snapshot(session: Session): Promise<WorkspaceSnapshot | null> {
    return (this.options.snapshot ?? ((cwd: string) => snapshotWorkingTree(cwd, { timeoutMs: 10_000 })))(session.cwd).catch(() => null)
  }

  private async toast(session: Session, text: string): Promise<void> {
    await this.options.capture.toast(session.id, text).catch(() => undefined)
  }

  private changed(session: Session): void {
    this.options.onChange?.(session.id)
  }

  private need(sessionId: string): Session {
    const session = this.sessions.get(sessionId)
    if (!session) throw invalid('There is no live annotation session. Start one with annotate_live_open.')
    return session
  }

  private locked<T>(session: Session, work: () => Promise<T>): Promise<T> {
    const next = session.lock.then(work, work)
    session.lock = next.catch(() => undefined)
    return next
  }
}
