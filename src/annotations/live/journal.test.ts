import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { activeBatch, Journal, nextQueued, parseJournal, type LiveNote } from './journal'

let dir: string
let journal: Journal

const note = (id: string): LiveNote => ({ id, body: `comment ${id}`, source: { url: 'http://localhost:5173/', title: 'Dev', capturedAt: '2026-01-01T00:00:00.000Z', surface: 'terminal' } as LiveNote['source'], target: { kind: 'page' } })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'annotate-journal-'))
  journal = new Journal(join(dir, 'sub', 'journal.jsonl'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('journal projection', () => {
  it('keeps distinct batches in submission order and releases one at a time', () => {
    journal.append({ type: 'session.started', cwd: '/w', runId: 'r1', target: null })
    journal.append({ type: 'note.added', noteId: 'n1', source: note('n1').source, target: { kind: 'page' }, body: 'one' })
    journal.append({ type: 'batch.queued', batchId: 'b1', noteIds: ['n1'], notes: [note('n1')], prompt: '', mode: 'fix' })
    journal.append({ type: 'note.added', noteId: 'n2', source: note('n2').source, target: { kind: 'page' }, body: 'two' })
    journal.append({ type: 'batch.queued', batchId: 'b2', noteIds: ['n2'], notes: [note('n2')], prompt: 'later', mode: 'alternatives' })
    let state = journal.state()
    expect(state.queued).toEqual([])
    expect(state.batches.map(batch => batch.id)).toEqual(['b1', 'b2'])
    expect(nextQueued(state)?.id).toBe('b1')
    journal.append({ type: 'batch.begun', batchId: 'b1', before: null })
    state = journal.state()
    expect(activeBatch(state)?.id).toBe('b1')
    expect(nextQueued(state)).toBeNull()
    journal.append({ type: 'batch.review', batchId: 'b1', after: null, changedFiles: 1, canToggle: false, summary: 'done' })
    expect(nextQueued(journal.state())).toBeNull()
    journal.append({ type: 'batch.applied', batchId: 'b1' })
    expect(nextQueued(journal.state())?.id).toBe('b2')
  })

  it('keeps an event in the outbox until it is acknowledged, and survives a reopen', () => {
    journal.append({ type: 'agent.event', eventId: 'e1', event: { type: 'exit', reason: 'x' } })
    expect(journal.state().outbox.map(entry => entry.eventId)).toEqual(['e1'])
    const reopened = new Journal(journal.path)
    expect(reopened.append({ type: 'agent.ack', eventId: 'e1' }).seq).toBe(2)
    expect(reopened.state().outbox).toEqual([])
  })

  it('drops a line torn by a crash and keeps appending after it', () => {
    journal.append({ type: 'session.ended', reason: 'a' })
    appendFileSync(journal.path, '{"type":"session.sta')
    expect(parseJournal(readFileSync(journal.path, 'utf8'))).toHaveLength(1)
    const next = journal.append({ type: 'session.ended', reason: 'b' })
    expect(next.seq).toBe(2)
    expect(journal.read().map(entry => entry.seq)).toEqual([1, 2])
  })

  it('ignores a record for an unknown batch', () => {
    writeFileSync(join(dir, 'x.jsonl'), '')
    journal.append({ type: 'batch.applied', batchId: 'nope' })
    expect(journal.state().batches).toEqual([])
  })
})
