import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { InspectState, LivePageTarget } from '../capture'
import type { ToolbarCommand } from '../pageScript'
import type { WorkspaceSnapshot } from '../../worktrees/snapshot'
import { LiveAnnotate } from './service'
import type { RestoreResult } from './restore'

let dir: string
let commands: Partial<InspectState>[]
let syncs: unknown[]
let discoveredPages: LivePageTarget[]
let selectedWindows: string[]
let toasts: string[]
let restores: string[]
let restoreResult: RestoreResult
let changedCount = 0
let snapshots: number
const made: LiveAnnotate[] = []

const snap = (): WorkspaceSnapshot => ({ kind: 'git-snapshot', repo: '/w', commit: `c${++snapshots}` })

function service(stateDir = dir): LiveAnnotate {
  const live = new LiveAnnotate({
    stateDir,
    changedFiles: async (before, after) => (before && after ? changedCount : 0),
    pollMs: 1,
    lostAfter: 3,
    snapshot: async () => snap(),
    restore: async (from, to) => { restores.push(`${from.commit}->${to.commit}`); return restoreResult },
    capture: {
      attach: async () => ({ kind: 'bridge', app: null, windows: [] }),
      pages: () => discoveredPages,
      waitForPages: async () => discoveredPages,
      selectWindow: async (_key: string, id: string) => { selectedWindows.push(id) },
      inspect: async (_key: string, input?: { sync?: unknown }) => { syncs.push(input?.sync); return { captureId: 'c' } },
      stopInspect: async () => undefined,
      toast: async (_key: string, text: string) => { toasts.push(text) },
      next: async (_key: string, sync?: unknown) => {
        syncs.push(sync)
        const next = commands.shift()
        return { active: true, url: 'http://localhost:5173/', title: 'Dev', documentId: 'd', result: null, command: null, trusted: false, app: null, ...next } as InspectState
      }
    } as never
  })
  made.push(live)
  return live
}

const comment = (body: string): Partial<InspectState> => ({ result: { url: 'http://localhost:5173/', title: 'Dev', documentId: 'd', target: { kind: 'page' }, body, action: 'save' } })
const send = (prompt = '', alternatives = false): Partial<InspectState> => ({ command: { kind: 'sendBatch', prompt, url: 'http://localhost:5173/', title: 'Dev', documentId: 'd', alternatives } satisfies ToolbarCommand })
const command = (value: ToolbarCommand): Partial<InspectState> => ({ command: value })

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'annotate-live-'))
  commands = []
  syncs = []
  discoveredPages = []
  selectedWindows = []
  toasts = []
  restores = []
  restoreResult = { ok: true, changed: [] }
  snapshots = 0
  changedCount = 0
})
afterEach(async () => {
  await Promise.all(made.splice(0).map(live => live.closeAll()))
  rmSync(dir, { recursive: true, force: true })
})

const page = (id: string, url = 'http://localhost:5173/', title = 'Dev'): LivePageTarget => ({ id: `bridge:${id}`, kind: 'bridge', title, url, windowId: id })

async function started(live: LiveAnnotate) {
  if (!discoveredPages.length) discoveredPages = [page('w1')]
  await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
  await live.connect('s1')
}

describe('LiveAnnotate', () => {
  it('connects the one page that loaded the script without asking', async () => {
    const live = service()
    discoveredPages = [page('w1')]
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    expect(await live.connect('s1')).toEqual({ status: 'connected', kind: 'bridge', url: 'http://localhost:5173/', title: 'Dev' })
    expect(selectedWindows).toEqual(['w1'])
    await live.closeAll()
  })

  it('asks which page when several are connected, then connects the chosen one', async () => {
    const live = service()
    discoveredPages = [page('w1', 'http://localhost:5173/other', 'Other'), page('w2', 'http://localhost:5173/', 'Chosen')]
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    const choice = await live.connect('s1')
    expect(choice).toEqual({ status: 'choose', pages: discoveredPages })
    expect(selectedWindows).toEqual([])
    expect(await live.connect('s1', { pageId: 'bridge:w2' })).toMatchObject({ status: 'connected', title: 'Chosen' })
    expect(selectedWindows).toEqual(['w2'])
    await live.closeAll()
  })

  it('fails with what to ask the person when no page connects, and refuses a stale page choice', async () => {
    const live = service()
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    await expect(live.connect('s1')).rejects.toThrow(/open or reload their dev page/)
    discoveredPages = [page('w1')]
    await expect(live.connect('s1', { pageId: 'bridge:gone' })).rejects.toThrow(/no longer connected/)
    expect(selectedWindows).toEqual([])
    await live.closeAll()
  })

  it('releases batches one at a time, in submission order, and waits for a decision', async () => {
    const live = service()
    await started(live)
    commands.push(comment('first'), send(), comment('second'), send('please'))
    await until(() => live.status('s1').batches.length === 2)
    let state = live.status('s1')
    expect(state.outbox.map(entry => entry.event.type === 'batch' && entry.event.batchId)).toEqual(['b1'])
    const first = state.outbox[0].eventId
    const begun = await live.begin('s1', first)
    expect(begun).toMatchObject({ batchId: 'b1', alreadyBegun: false, before: true })
    // A repeat of the same begin (lost reply, restarted helper) does no second snapshot.
    const snapshotsBefore = snapshots
    expect(await live.begin('s1', first)).toMatchObject({ batchId: 'b1', alreadyBegun: true })
    expect(snapshots).toBe(snapshotsBefore)
    await live.ready('s1', 'b1', { summary: 'done' })
    expect(live.status('s1').outbox).toEqual([])
    commands.push(command({ kind: 'reviewApply' }))
    await until(() => live.status('s1').batches[0].status === 'applied')
    state = live.status('s1')
    expect(state.outbox.map(entry => entry.event.type === 'batch' && entry.event.batchId)).toEqual(['b2'])
    expect(state.outbox[0].event).toMatchObject({ previous: [{ batchId: 'b1', decision: 'applied' }] })
    await live.closeAll()
  })

  it('tells the toolbar which notes the working batch is changing', async () => {
    const live = service()
    await started(live)
    commands.push(comment('a'), send())
    await until(() => live.status('s1').outbox.length === 1)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    await until(() => syncs.some(sync => Array.isArray((sync as { active?: unknown[] } | null)?.active) && (sync as { active: unknown[] }).active.length === 1))
    const working = [...syncs].reverse().find(sync => (sync as { active?: unknown[] } | null)?.active?.length === 1)
    expect(working).toMatchObject({ active: [{ body: 'a', target: { kind: 'page' } }] })
    // Once the agent hands the batch over, the components stop being marked as working.
    await live.ready('s1', 'b1', { summary: 'done' })
    await until(() => (syncs[syncs.length - 1] as { active?: unknown } | null)?.active === null)
    await live.closeAll()
  })

  it('refuses Apply while the agent is still working and never skips ahead', async () => {
    const live = service()
    await started(live)
    commands.push(comment('x'), send())
    await until(() => live.status('s1').outbox.length === 1)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    commands.push(command({ kind: 'reviewApply' }))
    await until(() => toasts.includes('The agent is still working'))
    expect(live.status('s1').batches[0].status).toBe('working')
    await live.closeAll()
  })

  it('Discard restores Before; a conflict stops, tells the agent, and decides nothing', async () => {
    const live = service()
    await started(live)
    commands.push(comment('x'), send())
    await until(() => live.status('s1').outbox.length === 1)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    changedCount = 1
    await live.ready('s1', 'b1', {})
    restoreResult = { ok: false, files: ['index.html'], written: [], message: 'Files changed outside this review: index.html.' }
    commands.push(command({ kind: 'reviewDiscard' }))
    await until(() => live.status('s1').outbox.some(entry => entry.event.type === 'conflict'))
    expect(live.status('s1').batches[0].status).toBe('review')
    expect(toasts.some(text => text.startsWith('Stopped'))).toBe(true)
    await live.closeAll()
  })

  it('preview toggles between Before and After through the safe restore', async () => {
    const live = service()
    await started(live)
    commands.push(comment('x'), send())
    await until(() => live.status('s1').outbox.length === 1)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    changedCount = 2
    await live.ready('s1', 'b1', {})
    expect(live.status('s1').batches[0]).toMatchObject({ canToggle: true, changedFiles: 2 })
    commands.push(command({ kind: 'reviewPreview', view: 'before' }))
    await until(() => live.status('s1').batches[0].view === 'before')
    expect(restores).toEqual(['c2->c1'])
    await live.closeAll()
  })

  it('recovers after a restart: a half-done batch comes back as resume, queued batches are released, an old exit is dropped', async () => {
    let live = service()
    await started(live)
    commands.push(comment('a'), send(), comment('b'), send())
    await until(() => live.status('s1').batches.length === 2)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    await live.closeAll()
    live = service()
    await live.open({ sessionId: 's1', runId: 'r2', cwd: '/w' })
    const state = live.status('s1')
    expect(state.batches.map(batch => batch.status)).toEqual(['working', 'queued'])
    expect(state.outbox.map(entry => entry.event.type)).toEqual(['resume'])
    expect(state.queued).toEqual([])
    await live.closeAll()
  })

  it('a second open for the same run does not duplicate the resume event', async () => {
    const live = service()
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    expect(live.status('s1').outbox).toEqual([])
    await live.closeAll()
  })

  it('ending the run stops the pump and keeps queued work', async () => {
    const live = service()
    await started(live)
    commands.push(comment('keep me'))
    await until(() => live.status('s1').queued.length === 1)
    await live.runEnded('r1')
    expect(() => live.status('s1')).toThrow()
    const reopened = service()
    await reopened.open({ sessionId: 's1', runId: 'r2', cwd: '/w' })
    expect(reopened.status('s1').queued.map(note => note.body)).toEqual(['keep me'])
    await reopened.closeAll()
  })

  it('detaching the toolbar ends the session with an exit event', async () => {
    const live = service()
    await started(live)
    const journal = live.status('s1')
    expect(journal.ended).toBe(false)
    commands.push(command({ kind: 'detach' }))
    await until(() => { try { live.status('s1'); return false } catch { return true } })
    const reopened = service()
    const path = reopened.journalPath('s1')
    const { Journal } = await import('./journal')
    expect(new Journal(path).state().outbox.map(entry => entry.event.type)).toEqual(['exit'])
  })

  it('an alternatives batch needs three variants, waits for the person to choose, then goes to review', async () => {
    const live = service()
    await started(live)
    commands.push(comment('make it pop'), send('', true))
    await until(() => live.status('s1').outbox.length === 1)
    await live.begin('s1', live.status('s1').outbox[0].eventId)
    await expect(live.ready('s1', 'b1', { variants: 2 })).rejects.toThrow(/three/)
    expect(await live.ready('s1', 'b1', { variants: 3 })).toEqual({ status: 'variants' })
    commands.push(command({ kind: 'variantAccept', variant: 2 }))
    await until(() => live.status('s1').outbox.some(entry => entry.event.type === 'accept'))
    const accept = live.status('s1').outbox.find(entry => entry.event.type === 'accept')!
    expect(accept.event).toMatchObject({ batchId: 'b1', variant: 2 })
    await live.ack('s1', accept.eventId)
    expect(await live.ready('s1', 'b1', { summary: 'spliced variant 2' })).toEqual({ status: 'review' })
    await live.closeAll()
  })

  it('treats a lost page as a disconnect after repeated failures and tells the agent to stop', async () => {
    const live = new LiveAnnotate({
      stateDir: dir, pollMs: 1, lostAfter: 3,
      capture: { attach: async () => ({}), pages: () => [page('w1', 'http://x/')], waitForPages: async () => [page('w1', 'http://x/')], selectWindow: async () => undefined, inspect: async () => ({ captureId: 'c' }), stopInspect: async () => undefined, toast: async () => undefined, next: async () => { throw new Error('gone') } } as never
    })
    await live.open({ sessionId: 's1', runId: 'r1', cwd: '/w' })
    await live.connect('s1')
    const { Journal } = await import('./journal')
    await until(() => new Journal(live.journalPath('s1')).state().outbox.some(entry => entry.event.type === 'exit'))
  })
})
