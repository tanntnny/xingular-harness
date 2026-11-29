import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import '../plugins/builtin'
import { readSkillFile } from '../tools/defaultSkills'
import { artifactTools } from './tools'
import { sceneMistake } from './types'
import { LocalArtifactStore } from './store'

const person = { kind: 'person' as const }

const box = { id: 'box-a', type: 'rectangle', x: 100, y: 100, width: 200, height: 100, isDeleted: false }
const other = { id: 'box-b', type: 'rectangle', x: 420, y: 100, width: 200, height: 100, isDeleted: false }
const arrow = {
  id: 'arrow-1', type: 'arrow', x: 300, y: 150, width: 120, height: 0, points: [[0, 0], [120, 0]],
  startBinding: { elementId: 'box-a', focus: 0, gap: 4 }, endBinding: { elementId: 'box-b', focus: 0, gap: 4 }, isDeleted: false
}
const scene = (elements: unknown[]): string => JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: {} })

describe('whiteboard scene checks', () => {
  it('accepts a bound arrow and a label that is not only an arrow', () => {
    expect(sceneMistake(scene([box, other, arrow]))).toBeNull()
    expect(sceneMistake(scene([{ id: 't', type: 'text', text: '→ next step', isDeleted: false }]))).toBeNull()
  })

  it('names an arrow with no points and a text element that is only an arrow character', () => {
    expect(sceneMistake(scene([{ id: 'arrow-x', type: 'arrow', x: 0, y: 0, width: 0, height: 0, isDeleted: false }]))).toContain('Arrow arrow-x has no points')
    expect(sceneMistake(scene([{ id: 't', type: 'text', text: ' ⟶ ', isDeleted: false }]))).toContain('is only an arrow character')
    expect(sceneMistake(scene([{ id: 't', type: 'text', text: '-->', isDeleted: false }]))).toContain('is only an arrow character')
  })

  it('ignores deleted elements and leaves unreadable text to validation', () => {
    expect(sceneMistake(scene([{ id: 'gone', type: 'text', text: '→', isDeleted: true }]))).toBeNull()
    expect(sceneMistake('not json')).toBeNull()
  })
})

describe('whiteboard tools', () => {
  let root: string
  let store: LocalArtifactStore

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-whiteboard-'))
    store = new LocalArtifactStore(() => root, () => undefined)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const tools = () => Object.fromEntries(artifactTools({ store, caller: { sessionId: 'session' } }).map((tool) => [tool.name, tool]))

  it('refuses an agent-created scene with a glyph label and creates nothing', async () => {
    const result = String(await tools().artifact_create!.execute({ type: 'whiteboard', title: 'Flow', files: [{ path: 'scene.excalidraw', text: scene([{ id: 't', type: 'text', text: '→', isDeleted: false }]) }] }))
    expect(result).toMatch(/^That did not work: Text "→" is only an arrow character/)
    expect(await store.list()).toHaveLength(0)
  })

  it('refuses an agent update that draws an arrow without points, and accepts a sound one', async () => {
    const made = await store.create({ type: 'whiteboard', title: 'Flow', author: person })
    const read = await store.read(made.id)
    const bad = { path: 'scene.excalidraw', text: scene([box, other, { ...arrow, points: undefined }]) }
    const refused = String(await tools().artifact_update!.execute({ id: made.id, expected_revision: read.revision, changes: [bad] }))
    expect(refused).toContain('has no points')
    const good = { path: 'scene.excalidraw', text: scene([box, other, arrow]) }
    expect(String(await tools().artifact_update!.execute({ id: made.id, expected_revision: read.revision, changes: [good] }))).toContain('Updated')
  })

  it('still saves a person\'s own edit that holds an arrow-only label', async () => {
    const made = await store.create({ type: 'whiteboard', title: 'Notes', author: person })
    const read = await store.read(made.id)
    const saved = await store.commit(made.id, { files: [{ path: 'scene.excalidraw', text: scene([{ id: 't', type: 'text', text: '→', isDeleted: false }]) }], expectedRevision: read.revision, author: person })
    expect(saved.revisions).toBe(2)
  })
})

describe('excalidraw-authoring skill', () => {
  it('ships with the artifacts plugin and loads only with its contribution', () => {
    expect(readSkillFile(null, 'excalidraw-authoring')).toBeNull()
    const skill = readSkillFile(null, 'excalidraw-authoring', ['artifacts/skill/excalidraw-authoring'])
    expect(skill?.body).toContain('Arrow recipe')
    expect(skill?.body).toContain('"type": "arrow"')
  })
})
