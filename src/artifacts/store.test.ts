import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readZipArchive } from '../office/ooxml'
import { ARTIFACT_TEXT_MAX, ARTIFACT_TYPE_NAMES } from './contracts'
import { findArtifact, LocalArtifactStore } from './store'
import { artifactTools } from './tools'
import { artifactMethods } from './serverMethods'

const person = { kind: 'person' as const }

describe('artifact store', () => {
  let root: string
  let changed: string[]
  let store: LocalArtifactStore

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-artifacts-'))
    changed = []
    store = new LocalArtifactStore(() => root, (id) => changed.push(id))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('creates every type from its template and reads it back as text', async () => {
    for (const type of ARTIFACT_TYPE_NAMES) {
      const record = await store.create({ type, title: `A ${type}`, author: person })
      expect(record.type).toBe(type)
      expect(record.revisions).toBe(1)
      const digest = await store.digest(record.id)
      expect(typeof digest.text).toBe('string')
    }
    expect((await store.list()).length).toBe(ARTIFACT_TYPE_NAMES.length)
    expect((await store.list({ type: 'doc' })).map((record) => record.title)).toEqual(['A doc'])
  })

  it('keeps each revision, refuses a stale write and restores an earlier one', async () => {
    const created = await store.create({ type: 'doc', title: 'Plan', files: [{ path: 'doc.md', text: '# Plan\n\nFirst.\n' }], author: person })
    const second = await store.commit(created.id, { files: [{ path: 'doc.md', text: '# Plan\n\nSecond.\n' }], expectedRevision: created.revision, author: person })
    expect(second.revision).not.toBe(created.revision)
    expect(second.revisions).toBe(2)
    expect(second.preview).toContain('Second.')
    await expect(store.commit(created.id, { files: [{ path: 'doc.md', text: 'late' }], expectedRevision: created.revision, author: person })).rejects.toMatchObject({ code: 'conflict' })
    // Writing the same content again is not a new revision.
    const same = await store.commit(created.id, { files: [{ path: 'doc.md', text: '# Plan\n\nSecond.\n' }], author: person })
    expect(same.revision).toBe(second.revision)
    expect((await store.revisions(created.id)).length).toBe(2)
    const restored = await store.restore(created.id, created.revision, person)
    expect(restored.revision).toBe(created.revision)
    expect((await store.read(created.id)).files[0]!.text).toContain('First.')
    expect(changed).toContain(created.id)
  })

  it('validates content against its type and keeps the artifact unchanged on a refusal', async () => {
    await expect(store.create({ type: 'data', title: 'Bad', files: [{ path: 'card.json', text: '{"title":1}' }], author: person })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(await store.list()).toEqual([])
    const deck = await store.create({ type: 'slides', title: 'Deck', author: person })
    await expect(store.commit(deck.id, { files: [{ path: 'deck.json', text: JSON.stringify({ version: 1, slides: [{ id: 'x', file: 'slides/missing.html' }] }) }], author: person })).rejects.toMatchObject({ code: 'invalid_request' })
    expect((await store.get(deck.id)).revision).toBe(deck.revision)
    await expect(store.commit(deck.id, { files: [{ path: '../escape.md', text: 'x' }], author: person })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('validates structured decks, exports assets and rejects stale edits', async () => {
    const deck = { version: 1, theme: 'forest', slides: [{ id: 's1', layout: 'image', title: 'Photo', asset: 'assets/a.png', alt: 'A photo', notes: 'Speaker notes' }] }
    await expect(store.create({ type: 'slides', title: 'Deck', files: [{ path: 'deck.json', text: JSON.stringify(deck) }], author: person })).rejects.toMatchObject({ code: 'invalid_request' })
    const created = await store.create({ type: 'slides', title: 'Deck', files: [{ path: 'deck.json', text: JSON.stringify(deck) }, { path: 'assets/a.png', data: Buffer.from('image').toString('base64') }], author: person })
    expect((await store.digest(created.id)).text).toContain('Speaker notes')
    const zip = readZipArchive(Buffer.from((await store.export(created.id, 'zip')).data!, 'base64'))
    expect(zip.get('index.html')!.toString()).toContain('assets/a.png')
    expect(zip.get('assets/a.png')!.toString()).toBe('image')
    const changed = await store.commit(created.id, { files: [{ path: 'deck.json', text: JSON.stringify({ ...deck, theme: 'paper' }) }], expectedRevision: created.revision, author: person })
    await expect(store.commit(created.id, { files: [{ path: 'deck.json', text: JSON.stringify(deck) }], expectedRevision: created.revision, author: person })).rejects.toMatchObject({ code: 'conflict' })
    expect((await store.get(created.id)).revision).toBe(changed.revision)
  })

  it('previews legacy conversion without changing the deck and preserves its old revision', async () => {
    const legacy = await store.create({ type: 'slides', title: 'Old', files: [{ path: 'deck.json', text: JSON.stringify({ version:  1, slides: [{ id: 'old', file: 'slides/old.html', notes: 'Notes' }] }) }, { path: 'slides/old.html', text: '<section><h1>Hello</h1><p>World</p></section>' }, { path: 'theme.css', text: '.slide{}' }], author: person })
    const methods = artifactMethods(() => store)
    const preview = await methods['artifacts.slides.previewConversion']!({ id: legacy.id }) as any
    expect(preview.warnings.join(' ')).toContain('Text-only')
    expect(preview.deck.slides[0].notes).toBe('Notes')
    expect((await store.get(legacy.id)).revision).toBe(legacy.revision)
    const converted = await store.commit(legacy.id, { files: [{ path: 'deck.json', text: JSON.stringify(preview.deck) }], remove: preview.remove, expectedRevision: preview.revision, author: person })
    expect(converted.revision).not.toBe(legacy.revision)
    expect((await store.read(legacy.id, { revision: legacy.revision })).files.some((file) => file.path === 'slides/old.html')).toBe(true)
    expect((await store.digest(legacy.id)).text).toContain('Hello')
    await expect(store.commit(legacy.id, { files: [{ path: 'deck.json', text: JSON.stringify(preview.deck) }], expectedRevision: preview.revision, author: person })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('stores binary assets beside text and shares blobs between revisions', async () => {
    const png = Buffer.from([137, 80, 78, 71, 1, 2, 3]).toString('base64')
    const doc = await store.create({ type: 'doc', title: 'Pictures', files: [{ path: 'doc.md', text: '![a](assets/a.png)\n' }, { path: 'assets/a.png', data: png }], author: person })
    await store.commit(doc.id, { files: [{ path: 'doc.md', text: '![a](assets/a.png)\n\nMore.\n' }], author: person })
    const read = await store.read(doc.id)
    expect(read.files.find((file) => file.path === 'assets/a.png')?.data).toBe(png)
    expect(readdirSync(join(root, 'artifact-store', doc.id, 'blobs')).length).toBe(3)
  })

  it('exports a document as Word and a sheet as CSV', async () => {
    const doc = await store.create({ type: 'doc', title: 'Report', files: [{ path: 'doc.md', text: '# Report\n\nHello **there**.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n' }], author: person })
    const docx = await store.export(doc.id, 'docx')
    expect(docx.name).toBe('Report.docx')
    expect(readZipArchive(Buffer.from(docx.data!, 'base64')).get('word/document.xml')!.toString('utf8')).toContain('Hello there.')
    const sheet = await store.create({ type: 'sheet', title: 'Numbers', files: [{ path: 'workbook.json', text: JSON.stringify({ version: 1, sheets: [{ id: 's', name: 'S', rows: 10, cols: 5, cells: { A1: { v: 'x' }, B2: { v: 3, f: '=1+2' } } }] }) }], author: person })
    const written = await store.export(sheet.id, 'csv', root)
    expect(readFileSync(written.path!, 'utf8')).toBe('x,\n,3\n')
    await expect(store.export(sheet.id, 'pdf')).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('threads comments and counts the open ones', async () => {
    const doc = await store.create({ type: 'doc', title: 'Notes', author: person })
    const first = await store.comment(doc.id, { text: 'Tighten this', author: person, anchor: { path: 'doc.md', quote: 'Notes' } })
    const reply = await store.comment(doc.id, { text: 'Done', author: { kind: 'agent' }, threadId: first.id })
    expect(reply.threadId).toBe(first.id)
    expect((await store.get(doc.id)).openComments).toBe(1)
    await store.resolveComment(doc.id, reply.id, true)
    expect((await store.get(doc.id)).openComments).toBe(0)
    expect((await store.comments(doc.id)).length).toBe(2)
  })

  it('moves a removed artifact to trash and resolves an id prefix', async () => {
    const doc = await store.create({ type: 'web', title: 'Page', author: person })
    expect((await findArtifact(store, doc.id.slice(0, 8))).id).toBe(doc.id)
    await store.remove(doc.id)
    expect(await store.list()).toEqual([])
    expect(readdirSync(join(root, 'trash', 'artifacts')).length).toBe(1)
  })
})

describe('artifact tools', () => {
  it('imports a bounded HTML file and rejects stale, invalid and non-web updates', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-artifact-import-'))
    try {
      const store = new LocalArtifactStore(() => root)
      const events: { type: string; payload: any }[] = []
      const tool = artifactTools({ store, caller: { sessionId: 'session' }, run: { emit: (type, payload) => events.push({ type, payload }) } }).find((entry) => entry.name === 'artifact_import_web')!
      expect(tool.readOnly).not.toBe(true)
      const path = join(root, 'bundle.html')
      const original = '<html><body>First</body></html>'
      writeFileSync(path, original)
      expect(String(await tool.execute({ source_path: path, title: 'Page' }))).toContain('Created')
      const first = events[0]!.payload.artifact
      expect((await store.read(first.id)).files).toMatchObject([{ path: 'index.html', text: original }])
      writeFileSync(path, '<html><body>Second</body></html>')
      expect(String(await tool.execute({ source_path: path, id: first.id }))).toContain('expected_revision')
      expect(String(await tool.execute({ source_path: path, id: first.id, expected_revision: first.revision }))).toContain('Updated')
      const second = events[1]!.payload.artifact
      expect(events.map((event) => event.type)).toEqual(['artifact.added', 'artifact.updated'])
      expect(String(await tool.execute({ source_path: path, id: first.id, expected_revision: first.revision }))).toContain('changed since')
      expect((await store.get(first.id)).revision).toBe(second.revision)
      const doc = await store.create({ type: 'doc', title: 'Doc', author: person })
      expect(String(await tool.execute({ source_path: path, id: doc.id, expected_revision: doc.revision }))).toContain('Only web')
      expect(String(await tool.execute({ source_path: 'relative.html', title: 'Bad' }))).toContain('absolute')
      expect(String(await tool.execute({ source_path: root, title: 'Bad' }))).toContain('regular file')
      writeFileSync(path, Buffer.from([0xff]))
      expect(String(await tool.execute({ source_path: path, title: 'Bad' }))).toContain('UTF-8')
      writeFileSync(path, Buffer.alloc(ARTIFACT_TEXT_MAX + 1))
      expect(String(await tool.execute({ source_path: path, title: 'Bad' }))).toContain('5 MiB')
      expect(events).toHaveLength(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires a read revision for slide updates', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-slide-tool-'))
    try {
      const store = new LocalArtifactStore(() => root)
      const deck = await store.create({ type: 'slides', title: 'Deck', author: person })
      const tool = artifactTools({ store, caller: { sessionId: 'session' } }).find((entry) => entry.name === 'artifact_update')!
      const change = [{ path: 'deck.json', old_text: 'Deck', new_text: 'New deck' }]
      expect(String(await tool.execute({ id: deck.id, changes: change }))).toContain('expected_revision')
      expect(String(await tool.execute({ id: deck.id, expected_revision: deck.revision, changes: change }))).toContain('Updated')
      expect(String(await tool.execute({ id: deck.id, expected_revision: deck.revision, changes: change }))).not.toContain('Updated')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('creates, edits by exact replacement, and reports events', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-artifact-tools-'))
    try {
      const store = new LocalArtifactStore(() => root)
      const events: { type: string; payload: any }[] = []
      const tools = Object.fromEntries(artifactTools({ store, caller: { sessionId: 'session-1' }, run: { emit: (type, payload) => events.push({ type, payload }) }, runId: 'run-1' }).map((tool) => [tool.name, tool]))
      const made = await tools.artifact_create!.execute({ type: 'doc', title: 'Brief', files: [{ path: 'doc.md', text: '# Brief\n\nAlpha beta.\n' }] })
      expect(String(made)).toContain('Created Docs artifact')
      const id = events[0]!.payload.artifactId as string
      expect(events[0]).toMatchObject({ type: 'artifact.added', payload: { type: 'doc', name: 'Brief' } })
      expect(String(await tools.artifact_update!.execute({ id, changes: [{ path: 'doc.md', old_text: 'beta', new_text: 'gamma' }] }))).toContain('Updated')
      expect(String(await tools.artifact_read!.execute({ id, path: 'doc.md' }))).toContain('Alpha gamma.')
      expect(String(await tools.artifact_update!.execute({ id, changes: [{ path: 'doc.md', old_text: 'missing', new_text: 'x' }] }))).toContain('was not found')
      expect(String(await tools.artifact_create!.execute({ type: 'poster', title: 'x' }))).toContain('is not an artifact type')
      await store.comment(id, { text: 'Shorter please', author: { kind: 'person' } })
      expect(String(await tools.artifact_read!.execute({ id }))).toContain('Shorter please')
      expect((await store.get(id)).sessionIds).toEqual(['session-1'])
      expect(String(await tools.artifact_list!.execute({}))).toContain('Brief')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
