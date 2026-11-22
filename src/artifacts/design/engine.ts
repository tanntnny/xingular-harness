// The design engine: OpenPencil's headless worker, run once per operation in a child process that
// reads only the engine's own folder (Node's permission model), with an empty environment, a heap
// cap and a time limit. The worker locks a script out of the network and process modules on top.
// This file is the only one that knows the engine exists; everything else calls these functions.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { HarnessError, invalid } from '../../core/errors'

const PACKAGE = '@xingular/open-pencil-headless'

/** A layer in a design's outline, four levels deep. */
export interface DesignNode {
  id: string
  name: string
  type: string
  x: number
  y: number
  w: number
  h: number
  text?: string
  children?: DesignNode[]
}
export interface DesignPage {
  id: string
  name: string
  nodes: DesignNode[]
}
export interface DesignOutline {
  pages: DesignPage[]
  text: string
}

/** A design saved in the earlier format: pages of items, a frame's screen in its own HTML file. */
export interface CanvasItem {
  id: string
  kind: 'frame' | 'text' | 'note' | 'shape' | 'draw' | 'image'
  x: number
  y: number
  w: number
  h: number
  name?: string
  /** A frame's HTML file, or an image's asset path. */
  file?: string
  text?: string
  style?: Record<string, unknown>
  /** Points of a freehand stroke, relative to x and y. */
  points?: number[][]
}
export interface CanvasFile {
  version: 1
  pages: { id: string; name: string; items: CanvasItem[] }[]
}

let located: string | null | undefined

/** The engine's folder: `XAGENT_DESIGN_ENGINE`, else the installed package. Null when it is missing. */
export function designEngineDir(): string | null {
  if (located !== undefined) return located
  const override = process.env.XAGENT_DESIGN_ENGINE?.trim()
  if (override) return (located = existsSync(join(override, 'worker.mjs')) ? override : null)
  try {
    located = dirname(createRequire(import.meta.url).resolve(`${PACKAGE}/package.json`))
  } catch {
    // A bundle whose own node_modules lacks it may sit beside a folder that has it.
    located = null
    let dir = dirname(fileURLToPath(import.meta.url))
    for (;;) {
      const candidate = join(dir, 'node_modules', PACKAGE)
      if (existsSync(join(candidate, 'worker.mjs'))) {
        located = candidate
        break
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return located
}

/** Forgets the located engine, for a test that points `XAGENT_DESIGN_ENGINE` elsewhere. */
export function resetDesignEngine(): void {
  located = undefined
}

const LIMITS = { run: 20_000, migrate: 120_000, default: 45_000 } as const
const HEAP_MB = 1536
const PARALLEL = 2

let running = 0
const waiting: (() => void)[] = []

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    return await work()
  } finally {
    running--
    waiting.shift()?.()
  }
}

type Reply = Record<string, unknown> & { ok: boolean; error?: string; logs?: string[] }

/** One operation in a fresh engine process; the reply, or a `HarnessError` saying what went wrong. */
async function call(op: string, request: Record<string, unknown>, timeoutMs: number = LIMITS.default): Promise<Reply> {
  const dir = designEngineDir()
  if (!dir) throw new HarnessError('unavailable', 'The design engine is not installed, so designs cannot be opened or changed here.')
  return slot(() => new Promise<Reply>((resolve, reject) => {
    const nonce = `${randomUUID()}:`
    // Electron runs as Node only with this set; nothing else of this process's environment passes.
    const env: Record<string, string> = process.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: '1' } : {}
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${dir}`, `--max-old-space-size=${HEAP_MB}`, join(dir, 'worker.mjs')], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let errText = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      if (errText.length < 4000) errText += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new HarnessError('unavailable', `The design engine did not start: ${error.message}`))
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const line = Buffer.concat(out).toString('utf8').split('\n').find((candidate) => candidate.startsWith(nonce))
      if (timedOut) return reject(invalid(`The design operation took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`))
      if (!line) {
        const memory = /heap out of memory|Allocation failed/i.test(errText)
        return reject(invalid(memory ? 'The design operation ran out of memory and was stopped.' : `The design engine stopped without a reply (${signal ?? `exit ${code}`}).`))
      }
      try {
        resolve(JSON.parse(line.slice(nonce.length)) as Reply)
      } catch {
        reject(invalid('The design engine gave an unreadable reply.'))
      }
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(JSON.stringify({ ...request, op, nonce }))
  }))
}

function ok(reply: Reply): Reply {
  if (!reply.ok) throw invalid(reply.error || 'The design operation failed.')
  return reply
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const bytesOf = (value: unknown): Buffer => Buffer.from(typeof value === 'string' ? value : '', 'base64')

const outlines = new Map<string, DesignOutline>()
const OUTLINES_KEPT = 64

function remember(hash: string, outline: DesignOutline): DesignOutline {
  outlines.delete(hash)
  outlines.set(hash, outline)
  while (outlines.size > OUTLINES_KEPT) outlines.delete(outlines.keys().next().value!)
  return outline
}

const hashOf = (fig: Uint8Array): string => createHash('sha256').update(fig).digest('hex')

/** A new design with one empty page, as `.fig` bytes. */
export async function newDesign(pageName?: string): Promise<Buffer> {
  return bytesOf(ok(await call('new', { name: pageName })).fig)
}

/**
 * The design's pages and layers, which opening it checks; each distinct file is opened once, so
 * validating a revision and then summarising it costs one engine run.
 */
export async function outlineDesign(fig: Uint8Array): Promise<DesignOutline> {
  const hash = hashOf(fig)
  const known = outlines.get(hash)
  if (known) return remember(hash, known)
  const reply = ok(await call('outline', { fig: base64(fig) }))
  return remember(hash, { pages: reply.pages as DesignPage[], text: String(reply.text ?? '') })
}

export interface ScriptResult {
  fig: Buffer
  result: unknown
  logs: string[]
  changed: string[]
  pages: DesignPage[]
}

/** Runs a Figma Plugin API script against the design. A failing script changes nothing. */
export async function runDesignScript(fig: Uint8Array, code: string, pageId?: string | null): Promise<ScriptResult> {
  const reply = await call('run', { fig: base64(fig), code, pageId: pageId || undefined }, LIMITS.run)
  if (!reply.ok) throw invalid(`The script failed: ${reply.error ?? 'unknown error'}${reply.logs?.length ? `\nLogs:\n${reply.logs.join('\n')}` : ''}`)
  return { fig: bytesOf(reply.fig), result: reply.result ?? null, logs: reply.logs ?? [], changed: (reply.changed as string[]) ?? [], pages: reply.pages as DesignPage[] }
}

export interface HTMLImport {
  html: string
  name: string
  width: number
  height: number
  x?: number | null
  y?: number | null
  pageId?: string | null
}

/** Lays HTML out at width×height and adds it as one frame of editable layers. */
export async function importDesignHTML(fig: Uint8Array, input: HTMLImport): Promise<{ fig: Buffer; nodeId: string; pages: DesignPage[] }> {
  const reply = ok(await call('import_html', {
    fig: base64(fig),
    html: input.html,
    name: input.name,
    width: input.width,
    height: input.height,
    x: input.x ?? undefined,
    y: input.y ?? undefined,
    pageId: input.pageId || undefined
  }))
  return { fig: bytesOf(reply.fig), nodeId: String(reply.nodeId), pages: reply.pages as DesignPage[] }
}

export interface RenderTarget {
  nodeId?: string | null
  pageId?: string | null
}

/** A PNG of a layer, a page, or the first page. */
export async function renderDesignPNG(fig: Uint8Array, target: RenderTarget = {}, scale = 1): Promise<Buffer> {
  const reply = ok(await call('render', { fig: base64(fig), format: 'png', nodeId: target.nodeId || undefined, pageId: target.pageId || undefined, scale }))
  return bytesOf(reply.png)
}

/** An SVG of a layer, a page, or the first page. */
export async function renderDesignSVG(fig: Uint8Array, target: RenderTarget = {}): Promise<string> {
  const reply = ok(await call('render', { fig: base64(fig), format: 'svg', nodeId: target.nodeId || undefined, pageId: target.pageId || undefined }))
  return String(reply.svg ?? '')
}

/** A layer of the outline by id, at any depth. */
export function findDesignNode(pages: readonly DesignPage[], id: string): DesignNode | null {
  const search = (nodes: readonly DesignNode[]): DesignNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node
      const found = search(node.children ?? [])
      if (found) return found
    }
    return null
  }
  for (const page of pages) {
    const found = search(page.nodes)
    if (found) return found
  }
  return null
}

/** The size of what a render draws: a layer, or the bounds of a page's top-level layers. Null when it draws nothing. */
export function renderedSize(pages: readonly DesignPage[], target: RenderTarget = {}): { w: number; h: number } | null {
  if (target.nodeId) {
    const node = findDesignNode(pages, target.nodeId)
    return node ? { w: node.w, h: node.h } : null
  }
  const page = target.pageId ? pages.find((candidate) => candidate.id === target.pageId) : pages[0]
  if (!page?.nodes.length) return null
  const left = Math.min(...page.nodes.map((node) => node.x))
  const top = Math.min(...page.nodes.map((node) => node.y))
  const right = Math.max(...page.nodes.map((node) => node.x + node.w))
  const bottom = Math.max(...page.nodes.map((node) => node.y + node.h))
  return { w: right - left, h: bottom - top }
}

/**
 * A PNG of a layer or page at up to `scale`, smaller when its longest side would pass `maxSide`
 * pixels, with the size and scale it was drawn at. Null when the target draws nothing.
 */
export async function renderDesignFit(fig: Uint8Array, target: RenderTarget, options: { scale?: number; maxSide: number }): Promise<{ png: Buffer; width: number; height: number; scale: number } | null> {
  const size = renderedSize((await outlineDesign(fig)).pages, target)
  if (!size) return null
  const scale = Math.max(0.02, Math.min(options.scale ?? 1, options.maxSide / Math.max(1, size.w, size.h)))
  const png = await renderDesignPNG(fig, target, scale)
  return { png, width: Math.round(size.w * scale), height: Math.round(size.h * scale), scale }
}

/** A design in the earlier format as `.fig` bytes: frames as layers, items as native layers. */
export async function migrateCanvas(canvas: CanvasFile, text: ReadonlyMap<string, string>, assets: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const reply = ok(await call('migrate', {
    canvas,
    text: Object.fromEntries(text),
    binary: Object.fromEntries([...assets].map(([path, bytes]) => [path, bytes.toString('base64')]))
  }, LIMITS.migrate))
  return bytesOf(reply.fig)
}
