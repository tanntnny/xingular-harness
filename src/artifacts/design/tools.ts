// The model's tools for a Design artifact. A design is an OpenPencil `.fig` document, which a model
// cannot write by hand: it adds screens as HTML, changes layers with Figma Plugin API scripts, and
// looks at the result as a PNG. Each change is one revision of the artifact, as any edit is.
import type { ToolResult, ToolSpec } from '../../tools/types'
import type { ArtifactAuthor, ArtifactCommit, ArtifactExport, ArtifactFile } from '../contracts'
import { DESIGN_FILE } from '../types'
import { findDesignNode as findNode, importDesignHTML, newDesign, outlineDesign, renderDesignFit, runDesignScript, type DesignNode, type DesignPage } from './engine'
import { readDesignFile, resolveDesignFile, writeDesignFile, type DesignFileContext } from './fileTarget'
import { forbiddenPlanningRoots, planningTarget } from '../../sessions/planningFolder'

export const DESIGN_RUN = 'design_run'
export const DESIGN_IMPORT_HTML = 'design_import_html'
export const DESIGN_RENDER = 'design_render'
export const DESIGN_TOOL_NAMES = [DESIGN_RUN, DESIGN_IMPORT_HTML, DESIGN_RENDER] as const

/** What the design tools need from a store: an artifact store, or one conversation's plan drafts. */
export interface DesignRecord { id: string; type: string; title: string; revision: string }
export interface DesignStore<R extends DesignRecord> {
  get(id: string): Promise<R>
  read(id: string, options: { paths: readonly string[] }): Promise<{ revision: string; files: ArtifactFile[] }>
  commit(id: string, change: ArtifactCommit): Promise<R>
  upgrade(id: string, author: ArtifactAuthor): Promise<R>
  export(id: string, format: string): Promise<ArtifactExport>
}

export interface DesignToolsContext<R extends DesignRecord> {
  store: DesignStore<R>
  author: ArtifactAuthor
  sessionId: string | null
  /** Called with every new revision the tools save. */
  emit: (record: R) => void
  /** Every change must name the revision it was made from. */
  requireRevision?: boolean
  /** `file` targets: `.fig` files under the working folder; only the planning folder in Plan mode. */
  files?: DesignFileContext
}

/** The model reads why a call failed and can adjust, rather than the run failing. */
const guarded = (work: (input: Record<string, unknown>) => Promise<string | ToolResult>) => async (input: Record<string, unknown>): Promise<string | ToolResult> => {
  try {
    return await work(input)
  } catch (error) {
    return `That did not work: ${error instanceof Error ? error.message : String(error)}`
  }
}

const str = (input: Record<string, unknown>, key: string): string => (typeof input[key] === 'string' ? (input[key] as string).trim() : '')
const num = (input: Record<string, unknown>, key: string): number | null => (typeof input[key] === 'number' && Number.isFinite(input[key]) ? (input[key] as number) : null)

/** The longest side of a render, in pixels: enough to read a screen, small enough for a model. */
const RENDER_MAX = 1600
const OUTLINE_MAX = 6000
const RESULT_MAX = 4000

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text
}

function outlineLines(pages: readonly DesignPage[]): string {
  const lines: string[] = []
  const walk = (node: DesignNode, indent: string): void => {
    const text = node.text ? ` "${node.text.replace(/\s+/g, ' ').slice(0, 120)}"` : ''
    lines.push(`${indent}${node.type.toLowerCase()} ${node.id}${node.type === 'TEXT' ? '' : ` "${node.name}"`} ${node.x},${node.y} ${node.w}×${node.h}${text}`)
    for (const child of node.children ?? []) walk(child, `${indent}  `)
  }
  for (const page of pages) {
    lines.push(`--- ${page.name} (${page.id}) ---`)
    if (!page.nodes.length) lines.push('(empty)')
    for (const node of page.nodes) walk(node, '')
  }
  return clip(lines.join('\n'), OUTLINE_MAX)
}

export function designTools<R extends DesignRecord>(context: DesignToolsContext<R>): ToolSpec[] {
  const { store, author, sessionId, emit, requireRevision, files } = context

  /** A `file` call in Plan mode is safe only inside the planning folder. */
  const planSafeFile = (input: Record<string, unknown>): boolean => {
    const file = str(input, 'file')
    if (!file || !files) return false
    return !('refusal' in planningTarget({ cwd: files.cwd, forbidden: forbiddenPlanningRoots() }, file))
  }
  const fileOf = (input: Record<string, unknown>): string | null => {
    const file = str(input, 'file')
    if (!file) return null
    if (!files) throw new Error('Design files are not available in this session; use a Design artifact id.')
    return resolveDesignFile(files, file)
  }
  const targetError = (input: Record<string, unknown>): void => {
    if (!str(input, 'file') && !str(input, 'id')) throw new Error('Give id (a Design artifact) or file (a .fig path).')
  }

  /** The design's document at its head, converted first when it is saved in the earlier format. */
  async function open(id: string, expected: string) {
    const record = await store.get(id)
    if (record.type !== 'design') throw new Error(`${record.title} is a ${record.type}; the design tools change designs only.`)
    if (requireRevision && !expected) throw new Error('Give expected_revision: the revision you read.')
    const current = await store.upgrade(id, author)
    if (current.revision !== record.revision) emit(current)
    if (expected && expected !== current.revision && expected !== record.revision) {
      throw new Error('This design changed since you read it. Read it again and reapply the change.')
    }
    const read = await store.read(id, { paths: [DESIGN_FILE] })
    return { record: current, revision: read.revision, fig: Buffer.from(read.files[0]!.data ?? '', 'base64') }
  }

  async function save(id: string, revision: string, fig: Buffer, message: string): Promise<R> {
    const record = await store.commit(id, { files: [{ path: DESIGN_FILE, data: fig.toString('base64') }], expectedRevision: revision, author, message, sessionId })
    emit(record)
    return record
  }

  return [
    {
      name: DESIGN_RUN,
      label: 'Run a design script',
      description: [
        'Run JavaScript against a Design artifact with the Figma Plugin API: `figma` is in scope (figma.currentPage, figma.createFrame, createText, createRectangle, createComponent, getNodeById, loadFontAsync, variables, styles), and top-level await works.',
        'Load a font with await figma.loadFontAsync({ family, style }) before setting text; Inter is always available, other families are drawn in a stand-in.',
        'Return a value to read it back; console.log output is returned too. Edits are saved as one new revision; a script that changes nothing saves nothing, so a script can also just inspect the design.',
        'The script has no network, files or modules, and stops after 20 seconds.'
      ].join(' '),
      planModeSafe: planSafeFile,
      parameters: (Type) => Type.Object({
        id: Type.Optional(Type.String({ description: 'The Design artifact id' })),
        file: Type.Optional(Type.String({ description: 'Or a .fig file under the working folder (in Plan mode, under .xagent/plan/<slug>/designs/)' })),
        expected_hash: Type.Optional(Type.String({ description: 'For an existing file: the hash a design tool last returned for it' })),
        code: Type.String({ description: 'JavaScript using the Figma Plugin API' }),
        page_id: Type.Optional(Type.String({ description: 'The page to run on (figma.currentPage); the first page by default' })),
        expected_revision: Type.Optional(Type.String({ description: 'The revision you read' })),
        message: Type.Optional(Type.String({ description: 'One line on what the script changes' }))
      }),
      execute: guarded(async (input) => {
        targetError(input)
        const code = typeof input.code === 'string' ? input.code : ''
        if (!code.trim()) throw new Error('Give the script as code.')
        const path = fileOf(input)
        if (path) {
          const current = readDesignFile(path, str(input, 'expected_hash'))
          if (!current) throw new Error(`No design at ${str(input, 'file')} yet. Add a screen with ${DESIGN_IMPORT_HTML} first.`)
          const run = await runDesignScript(current.bytes, code, str(input, 'page_id') || null)
          const hash = run.changed.length ? await writeDesignFile(files!, path, run.fig, false) : current.hash
          const result = run.result === null || run.result === undefined ? '' : clip(JSON.stringify(run.result, null, 2) ?? '', RESULT_MAX)
          return [run.changed.length ? `Saved ${str(input, 'file')} (${run.changed.length} layer${run.changed.length === 1 ? '' : 's'} changed). hash: ${hash}` : `The script changed nothing. hash: ${hash}`, result && `Result:\n${result}`, run.logs.length ? `Logs:\n${clip(run.logs.join('\n'), RESULT_MAX)}` : '', `Layers:\n${outlineLines(run.pages)}`].filter(Boolean).join('\n\n')
        }
        const id = str(input, 'id')
        const design = await open(id, str(input, 'expected_revision'))
        const run = await runDesignScript(design.fig, code, str(input, 'page_id') || null)
        const result = run.result === null || run.result === undefined ? '' : clip(JSON.stringify(run.result, null, 2) ?? '', RESULT_MAX)
        const logs = run.logs.length ? clip(run.logs.join('\n'), RESULT_MAX) : ''
        let saved = `The script changed nothing; the design stays at revision ${design.revision}.`
        if (run.changed.length) {
          const record = await save(id, design.revision, run.fig, str(input, 'message') || 'Ran a design script')
          saved = `Saved "${record.title}" as revision ${record.revision} (${run.changed.length} layer${run.changed.length === 1 ? '' : 's'} changed).`
        }
        return [saved, result && `Result:\n${result}`, logs && `Logs:\n${logs}`, `Layers:\n${outlineLines(run.pages)}`].filter(Boolean).join('\n\n')
      })
    },
    {
      name: DESIGN_IMPORT_HTML,
      label: 'Add a screen from HTML',
      description: 'Lay out a complete HTML document (inline CSS, flex and grid, web fonts are drawn in Inter) at width×height, as a browser window of that size would, and add it to a Design artifact as one frame of editable layers: auto layout, text, fills, borders, radii and shadows. Without x and y it goes to the right of what the page holds. Scripts in the HTML do not run, and inputs lose their placeholder text. Saved as one new revision.',
      planModeSafe: planSafeFile,
      parameters: (Type) => Type.Object({
        id: Type.Optional(Type.String({ description: 'The Design artifact id' })),
        file: Type.Optional(Type.String({ description: 'Or a .fig file under the working folder, made if missing (in Plan mode, under .xagent/plan/<slug>/designs/)' })),
        expected_hash: Type.Optional(Type.String({ description: 'For an existing file: the hash a design tool last returned for it' })),
        html: Type.String({ description: 'A complete HTML document' }),
        name: Type.String({ description: 'The frame\'s name, such as "Login" or "Settings – dark"' }),
        width: Type.Integer({ minimum: 1, maximum: 4096, description: 'The window width, such as 390 for a phone or 1440 for a desktop' }),
        height: Type.Integer({ minimum: 1, maximum: 8192, description: 'The window height, such as 844 or 900; taller content makes the frame taller' }),
        x: Type.Optional(Type.Number()),
        y: Type.Optional(Type.Number()),
        page_id: Type.Optional(Type.String({ description: 'The page to add it to; the first page by default' })),
        expected_revision: Type.Optional(Type.String({ description: 'The revision you read' }))
      }),
      execute: guarded(async (input) => {
        targetError(input)
        const html = typeof input.html === 'string' ? input.html : ''
        const name = str(input, 'name')
        const width = num(input, 'width')
        const height = num(input, 'height')
        if (!html.trim() || !name || !width || !height) throw new Error('Give html, name, width and height.')
        const path = fileOf(input)
        if (path) {
          const current = readDesignFile(path, str(input, 'expected_hash'))
          const imported = await importDesignHTML(current?.bytes ?? await newDesign(), { html, name, width, height, x: num(input, 'x'), y: num(input, 'y'), pageId: str(input, 'page_id') || null })
          const hash = await writeDesignFile(files!, path, imported.fig, !current)
          return `Added the frame ${imported.nodeId} "${name}" to ${str(input, 'file')}. hash: ${hash}. Check it with ${DESIGN_RENDER}, the same file, expected_hash ${hash} and node_id ${imported.nodeId}.`
        }
        const id = str(input, 'id')
        const design = await open(id, str(input, 'expected_revision'))
        const imported = await importDesignHTML(design.fig, { html, name, width, height, x: num(input, 'x'), y: num(input, 'y'), pageId: str(input, 'page_id') || null })
        const record = await save(id, design.revision, imported.fig, `Added ${name}`)
        const frame = findNode(imported.pages, imported.nodeId)
        return [
          `Added the frame ${imported.nodeId} "${name}" to "${record.title}" (revision ${record.revision}). Check it with ${DESIGN_RENDER} and node_id ${imported.nodeId}.`,
          frame ? `Layers:\n${outlineLines([{ id: '', name, nodes: [frame] }]).split('\n').slice(1).join('\n')}` : ''
        ].filter(Boolean).join('\n\n')
      })
    },
    {
      name: DESIGN_RENDER,
      label: 'Render a design',
      description: `Render a layer, a page, or a Design artifact's first page as a PNG, to check how it looks. Large renders are scaled to fit ${RENDER_MAX}px.`,
      readOnly: true,
      planModeSafe: () => true,
      parameters: (Type) => Type.Object({
        id: Type.Optional(Type.String({ description: 'The Design artifact id' })),
        file: Type.Optional(Type.String({ description: 'Or a .fig file under the working folder' })),
        expected_hash: Type.Optional(Type.String({ description: 'For a file: the hash a design tool last returned for it' })),
        node_id: Type.Optional(Type.String({ description: 'A layer to render, such as a frame' })),
        page_id: Type.Optional(Type.String({ description: 'A page to render whole' })),
        scale: Type.Optional(Type.Number({ minimum: 0.1, maximum: 3, description: 'Pixels per point; 1 by default' }))
      }),
      execute: guarded(async (input) => {
        targetError(input)
        const path = fileOf(input)
        const current = path ? readDesignFile(path, str(input, 'expected_hash')) : null
        if (path && !current) throw new Error(`No design at ${str(input, 'file')}.`)
        const record = current ? { title: str(input, 'file'), revision: `hash ${current.hash}` } : await store.get(str(input, 'id'))
        if (!current && (record as R).type !== 'design') throw new Error(`${record.title} is a ${(record as R).type}; ${DESIGN_RENDER} renders designs only.`)
        // Rendering changes nothing: a design in the earlier format is converted in memory only.
        const bytes = current ? current.bytes : Buffer.from((await store.export(str(input, 'id'), 'fig')).data ?? '', 'base64')
        const pages = (await outlineDesign(bytes)).pages
        const nodeId = str(input, 'node_id')
        const pageId = str(input, 'page_id')
        if (nodeId && !findNode(pages, nodeId)) throw new Error(`No layer ${nodeId} in this design. ${DESIGN_RUN} or artifact_read lists its layers.`)
        const wanted = num(input, 'scale') ?? 1
        const drawn = await renderDesignFit(bytes, { nodeId: nodeId || null, pageId: pageId || null }, { scale: wanted, maxSide: RENDER_MAX })
        if (!drawn) throw new Error(nodeId ? `Nothing to render for ${nodeId}.` : 'The page is empty.')
        return {
          text: `${nodeId ? `Layer ${nodeId}` : pageId ? `Page ${pageId}` : 'The first page'} of "${record.title}" at revision ${record.revision}, ${drawn.width}×${drawn.height}px${drawn.scale < wanted ? ` (scaled to ${drawn.scale.toFixed(2)} to fit)` : ''}.`,
          image: { data: drawn.png.toString('base64'), mimeType: 'image/png' }
        }
      })
    }
  ]
}
