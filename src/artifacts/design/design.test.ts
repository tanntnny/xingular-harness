import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ToolResult } from '../../tools/types'
import { LocalArtifactStore } from '../store'
import { artifactTools } from '../tools'
import { artifactMethods } from '../serverMethods'
import { DESIGN_FILE } from '../types'
import { designEngineDir, resetDesignEngine } from './engine'

const person = { kind: 'person' as const }
const PNG = (data: string) => Buffer.from(data, 'base64').subarray(1, 4).toString()

const EARLIER = {
  version: 1,
  pages: [{
    id: 'page1',
    name: 'Flow',
    items: [
      { id: 'title', kind: 'text', x: 0, y: -80, w: 300, h: 40, text: 'Sign-in flow' },
      { id: 'login', kind: 'frame', x: 0, y: 0, w: 390, h: 500, name: 'Login', file: 'frames/login.html' },
      { id: 'note', kind: 'note', x: 480, y: 0, w: 200, h: 120, text: 'Check the error state' },
      { id: 'dot', kind: 'shape', x: 480, y: 160, w: 80, h: 80, style: { shape: 'ellipse', color: '#60a5fa' } },
      { id: 'tick', kind: 'draw', x: 480, y: 280, w: 100, h: 60, points: [[0, 0], [50, 60], [100, 0]] },
      { id: 'blank', kind: 'frame', x: 800, y: 0, w: 390, h: 844, name: 'Blank', file: 'frames/blank.html' }
    ]
  }]
}

describe.runIf(designEngineDir())('design artifacts', { timeout: 60_000 }, () => {
  let root: string
  let store: LocalArtifactStore

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-design-'))
    store = new LocalArtifactStore(() => root)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const tools = () => Object.fromEntries(artifactTools({ store, caller: { sessionId: 'session' } }).map((tool) => [tool.name, tool]))
  const text = (result: string | ToolResult) => (typeof result === 'string' ? result : result.text)

  it('starts a design as an empty .fig document and refuses one it cannot open', async () => {
    const record = await store.create({ type: 'design', title: 'App', author: person })
    const read = await store.read(record.id)
    expect(read.files.map((file) => file.path)).toEqual([DESIGN_FILE])
    expect((await store.digest(record.id)).text).toMatch(/^--- Page 1 .*---\n\(empty\)$/)
    await expect(store.commit(record.id, { files: [{ path: DESIGN_FILE, data: Buffer.from('not a design').toString('base64') }], author: person }))
      .rejects.toThrow(/design\.fig is not a design this editor can open.*design_import_html/s)
  })

  it('converts a design saved in the earlier format as a new revision, keeping the earlier one', async () => {
    const created = await store.create({ type: 'design', title: 'Flow', author: person })
    const earlier = await store.commit(created.id, {
      replace: true,
      files: [
        { path: 'canvas.json', text: JSON.stringify(EARLIER) },
        { path: 'frames/login.html', text: '<!doctype html><body style="margin:0"><h2>Welcome back</h2><button>Sign in</button></body>' },
        // The earlier editor started a frame as a blank page.
        { path: 'frames/blank.html', text: '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"></head>\n<body>\n</body>\n</html>\n' }
      ],
      author: person
    })
    expect((await store.digest(earlier.id)).text).toContain('frame login "Login"')

    const upgraded = await artifactMethods(() => store)['artifacts.upgrade']!({ id: earlier.id }) as Awaited<ReturnType<typeof store.upgrade>>
    expect(upgraded.revision).not.toBe(earlier.revision)
    expect((await store.read(upgraded.id)).files.map((file) => file.path)).toEqual([DESIGN_FILE])
    const digest = (await store.digest(upgraded.id)).text
    expect(digest).toContain('--- Flow')
    expect(digest).toMatch(/text .* 0,-80 300×40 "Sign-in flow"/)
    expect(digest).toMatch(/frame .* "Login" 0,0 390×500/)
    expect(digest).toContain('"Welcome back"')
    expect(digest).toMatch(/frame .* "Note" 480,0 200×120/)
    expect(digest).toMatch(/ellipse .* 480,160 80×80/)
    expect(digest).toMatch(/frame .* "Blank" 800,0 390×844/)
    expect((await store.revisions(upgraded.id)).map((revision) => revision.message)).toEqual(['Converted to the current format', null, 'Created'])
    expect((await store.read(upgraded.id, { revision: earlier.revision })).files.map((file) => file.path)).toEqual(['canvas.json', 'frames/blank.html', 'frames/login.html'])
    // A design already in the current format is left alone.
    expect((await store.upgrade(upgraded.id, person)).revision).toBe(upgraded.revision)
  })

  it('adds screens from HTML, runs scripts, and renders, each change one revision', async () => {
    const { artifact_create, design_import_html, design_run, design_render } = tools()
    const created = text(await artifact_create!.execute({ type: 'design', title: 'Shop' }))
    const id = /id (\S+),/.exec(created)![1]!

    const added = text(await design_import_html!.execute({ id, name: 'Cart', width: 390, height: 844, html: '<!doctype html><body style="margin:0;font-family:Inter"><main style="display:flex;flex-direction:column;gap:12px;padding:24px"><h1>Cart</h1><p>2 items</p><button style="border-radius:12px;background:#111;color:#fff;padding:12px">Check out</button></main></body>' }))
    expect(added).toMatch(/^Added the frame \S+ "Cart"/)
    expect(added).toContain('"Check out"')
    const frameId = /the frame (\S+) "Cart"/.exec(added)![1]!

    const ran = text(await design_run!.execute({ id, code: `const card = figma.createFrame(); card.name = 'Badge'; card.resize(120, 40); card.x = 500; console.log('made', card.name); return { id: card.id }` }))
    expect(ran).toMatch(/^Saved "Shop" as revision \S+ \(\d+ layers? changed\)/)
    expect(ran).toContain('Logs:\nmade Badge')
    expect(ran).toMatch(/frame \S+ "Badge" 500,0 120×40/)
    const revisions = (await store.revisions(id)).length

    const looked = text(await design_run!.execute({ id, code: 'return figma.currentPage.children.map((node) => node.name)' }))
    expect(looked).toMatch(/^The script changed nothing/)
    expect(looked).toContain('"Cart"')
    expect((await store.revisions(id)).length).toBe(revisions)

    const rendered = await design_render!.execute({ id, node_id: frameId }) as ToolResult
    expect(rendered.text).toMatch(/390×\d+px/)
    expect(PNG(rendered.image!.data)).toBe('PNG')
    const page = await design_render!.execute({ id }) as ToolResult
    expect(PNG(page.image!.data)).toBe('PNG')
  })

  it('reports a failing or refused script without saving it', async () => {
    const { design_run } = tools()
    const record = await store.create({ type: 'design', title: 'Scratch', author: person })
    expect(text(await design_run!.execute({ id: record.id, code: 'throw new Error("nope")' }))).toMatch(/That did not work: The script failed: nope/)
    expect(text(await design_run!.execute({ id: record.id, code: 'return await fetch("https://example.com")' }))).toMatch(/fetch is not available/)
    expect(text(await design_run!.execute({ id: record.id, code: 'return (await import("node:child_process")).execSync("id")' }))).toMatch(/not available to a design script/)
    expect(text(await design_run!.execute({ id: record.id, code: 'return Object.keys(process.env).filter((key) => !key.startsWith("__CF") && key !== "ELECTRON_RUN_AS_NODE")' }))).toContain('Result:\n[]')
    expect((await store.revisions(record.id)).length).toBe(1)
  })

  it('keeps the agent from writing design files by hand', async () => {
    const { artifact_create, artifact_update } = tools()
    expect(text(await artifact_create!.execute({ type: 'design', title: 'X', files: [{ path: 'canvas.json', text: JSON.stringify(EARLIER) }] }))).toMatch(/Create a design without files.*design_import_html/)
    const record = await store.create({ type: 'design', title: 'Y', author: person })
    expect(text(await artifact_update!.execute({ id: record.id, changes: [{ path: DESIGN_FILE, data: 'AAAA' }] }))).toMatch(/not edited directly/)
  })

  it('exports the document, a PNG and an SVG', async () => {
    const { design_import_html } = tools()
    const record = await store.create({ type: 'design', title: 'Export me', author: person })
    await design_import_html!.execute({ id: record.id, name: 'Home', width: 320, height: 240, html: '<body><h1>Home</h1></body>' })
    const fig = await store.export(record.id, 'fig')
    expect(fig.name).toBe('Export me.fig')
    expect(Buffer.from(fig.data!, 'base64').subarray(0, 2).toString()).toBe('PK')
    expect(PNG((await store.export(record.id, 'png')).data!)).toBe('PNG')
    expect(Buffer.from((await store.export(record.id, 'svg')).data!, 'base64').toString()).toMatch(/<svg[\s>]/)
  })

  it('draws a small picture of a revision for a card, earlier formats included', async () => {
    const { design_import_html } = tools()
    const record = await store.create({ type: 'design', title: 'Cards', author: person })
    expect(await store.preview(record.id)).toBeNull()
    await design_import_html!.execute({ id: record.id, name: 'Wide', width: 2400, height: 600, html: '<body><h1>Wide</h1></body>' })
    const head = await store.get(record.id)
    const preview = await artifactMethods(() => store)['artifacts.preview']!({ id: record.id }) as Awaited<ReturnType<typeof store.preview>>
    expect(preview).toMatchObject({ revision: head.revision, mimeType: 'image/png' })
    const png = Buffer.from(preview!.data, 'base64')
    expect(PNG(preview!.data)).toBe('PNG')
    // The width at bytes 16..19 of the header: scaled to fit 640 pixels.
    expect(png.readUInt32BE(16)).toBe(640)
    const earlier = await store.commit(record.id, { replace: true, files: [{ path: 'canvas.json', text: JSON.stringify(EARLIER) }, { path: 'frames/login.html', text: '<body>Hi</body>' }, { path: 'frames/blank.html', text: '<body></body>' }], author: person })
    expect(PNG((await store.preview(earlier.id))!.data)).toBe('PNG')
    expect(await store.preview((await store.create({ type: 'doc', title: 'Doc', author: person })).id)).toBeNull()
  })

  it('caps a page export at 8192 pixels on its longest side', async () => {
    const { design_run } = tools()
    const record = await store.create({ type: 'design', title: 'Huge', author: person })
    await design_run!.execute({ id: record.id, code: 'const f = figma.createFrame(); f.resize(6000, 100)' })
    const png = Buffer.from((await store.export(record.id, 'png')).data!, 'base64')
    expect(png.readUInt32BE(16)).toBe(8192)
  })

  it('says the engine is missing instead of failing obscurely', async () => {
    const saved = process.env.XAGENT_DESIGN_ENGINE
    process.env.XAGENT_DESIGN_ENGINE = join(root, 'no-engine')
    resetDesignEngine()
    try {
      await expect(store.create({ type: 'design', title: 'Nope', author: person })).rejects.toThrow(/design engine is not installed/)
    } finally {
      if (saved === undefined) delete process.env.XAGENT_DESIGN_ENGINE
      else process.env.XAGENT_DESIGN_ENGINE = saved
      resetDesignEngine()
    }
  })
})

describe('artifact store changes', () => {
  it('writes concurrent changes to one artifact one after another', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-design-'))
    try {
      const store = new LocalArtifactStore(() => root)
      const record = await store.create({ type: 'doc', title: 'Log', files: [{ path: 'doc.md', text: '# Log\n' }], author: person })
      const writes = await Promise.all(['a', 'b', 'c'].map((line) => store.commit(record.id, { files: [{ path: `${line}.md`, text: `# ${line}\n` }], author: person })))
      const head = await store.read(record.id)
      expect(head.files.map((file) => file.path).sort()).toEqual(['a.md', 'b.md', 'c.md', 'doc.md'])
      expect(head.revision).toBe(writes[2]!.revision)
      const chain = await store.revisions(record.id)
      expect(chain.map((revision) => revision.parent)).toEqual([writes[1]!.revision, writes[0]!.revision, record.revision, null])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
