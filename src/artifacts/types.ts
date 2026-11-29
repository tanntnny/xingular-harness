// The artifact type registry: for each type, its main content file, an empty template, validation
// of what is written, a plain-text reading for the terminal and for cards, and its export formats.
// Adding a type is one entry here plus a host editor.
import { parseHTML } from 'linkedom'

import { HarnessError, invalid } from '../core/errors'
import { buildDocx, buildPptx, buildXlsx, createZipArchive, type DocxSectionInput } from '../office/ooxml'
import { openUiSpecSchema, renderOpenUiAscii } from '../tools/openui'
import type { ArtifactFileInput, ArtifactType } from './contracts'
import { migrateCanvas, newDesign, outlineDesign, renderDesignFit, renderDesignSVG, type CanvasFile } from './design/engine'
import { buildSlidePdf, buildSlidePptx } from './slideExport'
import { missingSlideAssets, renderStructuredDeck, renderStructuredSlide, SLIDE_LAYOUTS, SLIDE_THEMES, structuredDeckSchema, type StructuredDeck } from './slideSpec'

/** The content of one revision as a type sees it: text files by path, and binary assets by path. */
export interface ArtifactContent {
  title: string
  text: ReadonlyMap<string, string>
  assets: ReadonlyMap<string, Buffer>
}

export interface ArtifactExportFormat {
  id: string
  label: string
  extension: string
  mimeType: string
  build(content: ArtifactContent): Buffer | Promise<Buffer>
}

export interface ArtifactTypeSpec {
  type: ArtifactType
  label: string
  /** What the type is for, in a model tool description. */
  purpose: string
  /** The file a reader opens first. */
  main: string
  /** How an agent should write the content, shown by `artifact_create` and on a validation failure. */
  format: string
  template(title: string): ArtifactFileInput[] | Promise<ArtifactFileInput[]>
  /** Throws `invalid_request` when the content cannot be opened by an editor. */
  validate(content: ArtifactContent): void | Promise<void>
  /** The whole artifact as plain text for a terminal reader or a model. */
  digest(content: ArtifactContent): string | Promise<string>
  /**
   * Content saved in an earlier format of the type, as the whole content in the current one; null
   * when it is current. An editor opens only the current format.
   */
  upgrade?(content: ArtifactContent): Promise<ArtifactFileInput[] | null>
  /** A small picture of the content, for a card; null when it shows nothing. */
  preview?(content: ArtifactContent): Promise<ArtifactPreview | null>
  exports: readonly ArtifactExportFormat[]
}

export interface ArtifactPreview {
  mimeType: string
  bytes: Buffer
}

const TEXT_EXTENSIONS = new Set(['md', 'html', 'htm', 'css', 'js', 'json', 'csv', 'tsv', 'txt', 'svg', 'excalidraw'])

export function isTextPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot > 0 && TEXT_EXTENSIONS.has(path.slice(dot + 1).toLowerCase())
}

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function htmlText(html: string): string {
  try {
    const { document } = parseHTML(/<html[\s>]/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`)
    for (const node of document.querySelectorAll('script, style, noscript, template')) node.remove()
    // What assistive technology skips is decoration or a visual copy (KaTeX draws each formula twice);
    // a formula reads as its TeX source when the page kept it.
    for (const node of document.querySelectorAll('[aria-hidden="true"]')) node.remove()
    for (const math of document.querySelectorAll('math')) {
      const tex = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim()
      if (tex) math.replaceWith(document.createTextNode(`$${tex}$`))
    }
    const blocks: string[] = []
    for (const node of document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, td, th, blockquote, pre, figcaption, button, a, label, span, div')) {
      // Only leaves, so a paragraph inside a section is not read twice, and no inline element of a
      // block that is read already.
      if (node.querySelector('h1, h2, h3, h4, h5, h6, p, li, td, th, blockquote, pre, div')) continue
      if (/^(SPAN|A|BUTTON|LABEL)$/.test(node.tagName) && node.parentElement?.closest('h1, h2, h3, h4, h5, h6, p, li, td, th, blockquote, pre, figcaption, button, a, label')) continue
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!text || blocks[blocks.length - 1] === text) continue
      blocks.push(/^H[1-6]$/.test(node.tagName) ? `${'#'.repeat(Number(node.tagName[1]))} ${text}` : text)
    }
    if (blocks.length) return blocks.join('\n')
    return (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim()
  } catch {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
}

function json<T>(content: ArtifactContent, path: string, what: string): T {
  const text = content.text.get(path)
  if (text === undefined) throw invalid(`${what} needs a ${path} file.`)
  try {
    return JSON.parse(text) as T
  } catch (error) {
    throw invalid(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ---- Docs -----------------------------------------------------------------------------------

interface MarkdownBlock {
  kind: 'heading' | 'paragraph' | 'bullets' | 'table' | 'code'
  level?: number
  text?: string
  items?: string[]
  headers?: string[]
  rows?: string[][]
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())

/** A small block reader for exports. The editor and the terminal render the Markdown themselves. */
export function markdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (!line.trim()) {
      index += 1
      continue
    }
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !lines[index]!.trim().startsWith(fence[1]!)) body.push(lines[index++]!)
      index += 1
      blocks.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.trim() })
      index += 1
      continue
    }
    if (line.trim().startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1] ?? '')) {
      const headers = cells(line)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index]!.trim().startsWith('|')) rows.push(cells(lines[index++]!))
      blocks.push({ kind: 'table', headers, rows })
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[index]!)) items.push(lines[index++]!.replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
      blocks.push({ kind: 'bullets', items })
      continue
    }
    const body: string[] = []
    while (index < lines.length && lines[index]!.trim() && !/^(#{1,6})\s+/.test(lines[index]!) && !/^\s*(```|~~~)/.test(lines[index]!) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[index]!)) body.push(lines[index++]!.trim())
    blocks.push({ kind: 'paragraph', text: body.join(' ') })
  }
  return blocks
}

const plainInline = (text: string): string => text
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/(\*\*|__)(.+?)\1/g, '$2')
  .replace(/(\*|_)(.+?)\1/g, '$2')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/^\[[ xX]\]\s+/, '')

const htmlInline = (text: string): string => escapeHtml(text)
  .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img alt="$1" src="$2">')
  .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
  .replace(/(\*\*|__)(.+?)\1/g, '<strong>$2</strong>')
  .replace(/(\*|_)(.+?)\1/g, '<em>$2</em>')
  .replace(/`([^`]+)`/g, '<code>$1</code>')

export function markdownHtml(title: string, markdown: string): string {
  const body = markdownBlocks(markdown).map((block) => {
    switch (block.kind) {
      case 'heading': return `<h${block.level}>${htmlInline(block.text ?? '')}</h${block.level}>`
      case 'code': return `<pre><code>${escapeHtml(block.text ?? '')}</code></pre>`
      case 'bullets': return `<ul>${(block.items ?? []).map((item) => `<li>${htmlInline(item)}</li>`).join('')}</ul>`
      case 'table': return `<table><thead><tr>${(block.headers ?? []).map((cell) => `<th>${htmlInline(cell)}</th>`).join('')}</tr></thead><tbody>${(block.rows ?? []).map((row) => `<tr>${row.map((cell) => `<td>${htmlInline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      default: return `<p>${htmlInline(block.text ?? '')}</p>`
    }
  }).join('\n')
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>\n<style>body{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:3rem auto;padding:0 1.25rem;color:#1a1a1a}h1,h2,h3{line-height:1.25}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d4d4d4;padding:.4rem .6rem;text-align:left;vertical-align:top}pre{background:#f4f4f4;padding:1rem;overflow:auto}img{max-width:100%}</style></head>\n<body>\n${body}\n</body></html>\n`
}

function docxOf(content: ArtifactContent): Buffer {
  const blocks = markdownBlocks(content.text.get('doc.md') ?? '')
  const sections: DocxSectionInput[] = []
  let current: DocxSectionInput = {}
  const push = (): void => {
    if (current.heading || current.paragraphs?.length || current.bullets?.length || current.table) sections.push(current)
    current = {}
  }
  let title = content.title
  let first = true
  for (const block of blocks) {
    if (block.kind === 'heading') {
      if (first && block.level === 1) {
        title = plainInline(block.text ?? title)
        first = false
        continue
      }
      push()
      current = { heading: plainInline(block.text ?? ''), level: Math.min(3, Math.max(1, block.level ?? 1)) as 1 | 2 | 3 }
    } else if (block.kind === 'bullets') {
      if (current.bullets || current.table) push()
      current.bullets = (block.items ?? []).map(plainInline)
    } else if (block.kind === 'table') {
      if (current.table) push()
      current.table = { headers: (block.headers ?? []).map(plainInline), rows: (block.rows ?? []).map((row) => row.map(plainInline)) }
    } else {
      if (current.bullets || current.table) push()
      current.paragraphs = [...(current.paragraphs ?? []), block.kind === 'code' ? block.text ?? '' : plainInline(block.text ?? '')]
    }
    first = false
  }
  push()
  return buildDocx({ title, sections: sections.length ? sections : [{ paragraphs: [''] }] })
}

const DOC: ArtifactTypeSpec = {
  type: 'doc',
  label: 'Docs',
  purpose: 'a written document: a report, plan, proposal, notes or worksheet',
  main: 'doc.md',
  format: 'One file, doc.md: GitHub-flavoured Markdown (headings, lists, task lists, tables, links, images). Images go in assets/ and are linked relatively.',
  template: (title) => [{ path: 'doc.md', text: `# ${title}\n\n` }],
  validate(content) {
    if (!content.text.has('doc.md')) throw invalid('A document needs a doc.md file.')
  },
  digest: (content) => content.text.get('doc.md') ?? '',
  exports: [
    { id: 'md', label: 'Markdown', extension: 'md', mimeType: 'text/markdown', build: (content) => Buffer.from(content.text.get('doc.md') ?? '', 'utf8') },
    { id: 'docx', label: 'Word', extension: 'docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', build: docxOf },
    { id: 'html', label: 'HTML', extension: 'html', mimeType: 'text/html', build: (content) => Buffer.from(markdownHtml(content.title, content.text.get('doc.md') ?? ''), 'utf8') }
  ]
}

// ---- Web ------------------------------------------------------------------------------------

function zipOf(content: ArtifactContent): Buffer {
  return createZipArchive([
    ...[...content.text].map(([name, data]) => ({ name, data })),
    ...[...content.assets].map(([name, data]) => ({ name, data }))
  ])
}

const WEB: ArtifactTypeSpec = {
  type: 'web',
  label: 'Web',
  purpose: 'a self-contained web page or small interactive app',
  main: 'index.html',
  format: 'index.html is the page. Keep CSS and JavaScript inline or in sibling files (styles.css, script.js) linked relatively; images go in assets/. The page is shown in a sandboxed frame with no network access to private data.',
  template: (title) => [{ path: 'index.html', text: `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(title)}</title>\n<style>\n  body { font: 16px/1.6 system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem; }\n</style>\n</head>\n<body>\n<h1>${escapeHtml(title)}</h1>\n<p></p>\n</body>\n</html>\n` }],
  validate(content) {
    if (!content.text.has('index.html')) throw invalid('A web artifact needs an index.html file.')
  },
  digest: (content) => htmlText(content.text.get('index.html') ?? ''),
  exports: [
    { id: 'html', label: 'HTML', extension: 'html', mimeType: 'text/html', build: (content) => Buffer.from(content.text.get('index.html') ?? '', 'utf8') },
    { id: 'zip', label: 'Zip archive', extension: 'zip', mimeType: 'application/zip', build: zipOf }
  ]
}

// ---- Data -----------------------------------------------------------------------------------

function cardOf(content: ArtifactContent) {
  const parsed = openUiSpecSchema.safeParse(json<unknown>(content, 'card.json', 'A data artifact'))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw invalid(`card.json is not a valid card (${issue?.path.join('.') || 'root'}): ${issue?.message ?? 'validation failed'}.`)
  }
  return parsed.data
}

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
const csvOf = (rows: readonly (readonly unknown[])[]): string => rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n'

const DATA: ArtifactTypeSpec = {
  type: 'data',
  label: 'Data',
  purpose: 'a dashboard card of metrics, charts and tables over a small data set',
  main: 'card.json',
  format: 'card.json: { "version": 1, "title", "subtitle"?, "blocks": [...] } with blocks of kind metrics, chart (bar, line or pie with a series of { label, value }), table (columns, rows), tabs, callout, timeline, form or actions. An optional data.csv holds the source rows.',
  template: (title) => [{ path: 'card.json', text: `${JSON.stringify({ version: 1, title, blocks: [{ kind: 'callout', tone: 'info', body: 'Ask the agent to add metrics, a chart or a table.' }] }, null, 2)}\n` }],
  validate(content) {
    cardOf(content)
  },
  digest: (content) => renderOpenUiAscii(cardOf(content)),
  exports: [
    { id: 'json', label: 'JSON', extension: 'json', mimeType: 'application/json', build: (content) => Buffer.from(content.text.get('card.json') ?? '', 'utf8') },
    {
      id: 'csv',
      label: 'CSV',
      extension: 'csv',
      mimeType: 'text/csv',
      build(content) {
        if (content.text.has('data.csv')) return Buffer.from(content.text.get('data.csv')!, 'utf8')
        const rows: unknown[][] = []
        for (const block of cardOf(content).blocks) {
          if (block.kind === 'table') rows.push(block.columns, ...block.rows, [])
          if (block.kind === 'chart') rows.push(['label', 'value'], ...block.series.map((point) => [point.label, point.value]), [])
          if (block.kind === 'metrics') rows.push(['metric', 'value'], ...block.items.map((item) => [item.label, item.value]), [])
        }
        return Buffer.from(csvOf(rows), 'utf8')
      }
    }
  ]
}

// ---- Slides ---------------------------------------------------------------------------------

export interface DeckFile {
  version: 1
  size?: { width: number; height: number }
  theme?: Record<string, string>
  slides: { id: string; file: string; notes?: string }[]
}

function deckOf(content: ArtifactContent): DeckFile {
  const deck = json<DeckFile>(content, 'deck.json', 'A deck')
  if (!deck || !Array.isArray(deck.slides)) throw invalid('deck.json needs a slides array.')
  for (const slide of deck.slides) {
    if (!slide || typeof slide.id !== 'string' || typeof slide.file !== 'string') throw invalid('Each slide in deck.json needs an id and a file.')
    if (!content.text.has(slide.file)) throw invalid(`deck.json names ${slide.file}, which is not in the artifact.`)
  }
  return deck
}

function structuredDeckOf(content: ArtifactContent): StructuredDeck | null {
  const value = json<unknown>(content, 'deck.json', 'A deck')
  if (value && typeof value === 'object' && Array.isArray((value as DeckFile).slides) && ((value as DeckFile).slides.some((slide) => slide && typeof slide === 'object' && 'file' in slide) || (typeof (value as { theme?: unknown }).theme !== 'string' && !(value as DeckFile).slides.length))) return null
  const parsed = structuredDeckSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw invalid(`deck.json is not a valid structured deck (${issue?.path.join('.') || 'root'}): ${issue?.message ?? 'validation failed'}.`)
  }
  const missing = missingSlideAssets(parsed.data, new Set([...content.text.keys(), ...content.assets.keys()]))
  if (missing.length) throw invalid(`Slide ${missing[0]!.slideId} references missing asset ${missing[0]!.asset}.`)
  return parsed.data
}

export const SLIDE_FORMAT = `deck.json is the canonical structured deck: { "version": 1, "theme": "midnight"|"paper"|"forest"|"blueprint", "slides": [{ "id": "s1", "layout": "cover", "title": "Title", "subtitle"?: "...", "notes"?: "..." }] }. Layouts: ${SLIDE_LAYOUTS.map((layout) => `${layout.id} (${layout.description})`).join('; ')}. points uses points: string[]; comparison uses columns: [{title, body}, {title, body}]; quote uses quote and optional attribution; image uses asset and alt; chart uses data: [{label, value}]; table uses headers and rows; custom uses elements with unique id, kind, x, y, width, height (percentages, inside the slide). Text elements use text and optional role (title, body, caption); shapes use shape (rectangle, ellipse) and optional tone (accent, muted); images use asset, alt and optional fit (contain, cover); charts use data and optional title; tables use headers and rows. Slides may include notes, source, and sources: [{label, reference}]. Images refer to existing files in assets/. No HTML or executable code. Structured decks export to PDF and editable PowerPoint; layout and typography can reflow. PDF honours image contain and cover; PowerPoint fits images inside their box, so cover is approximated. PowerPoint for legacy decks is text-only; use ZIP to include assets in HTML export. Existing decks with slide file paths remain legacy HTML decks.`

export function slideDiscovery() {
  return { version: 1, layouts: SLIDE_LAYOUTS, themes: SLIDE_THEMES, format: SLIDE_FORMAT }
}

function deckHtml(content: ArtifactContent): string {
  const structured = structuredDeckOf(content)
  if (structured) return renderStructuredDeck(structured, content.title)
  const deck = deckOf(content)
  const width = deck.size?.width ?? 1920
  const height = deck.size?.height ?? 1080
  const frames = deck.slides.map((slide) => `<div class="frame">${content.text.get(slide.file) ?? ''}</div>`).join('\n')
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(content.title)}</title>\n<style>${content.text.get('theme.css') ?? ''}\nbody{margin:0;background:#111}.frame{width:${width}px;height:${height}px;margin:24px auto;overflow:hidden;position:relative;background:#fff;page-break-after:always}@media print{body{background:none}.frame{margin:0}}@page{size:${width}px ${height}px;margin:0}</style></head>\n<body>\n${frames}\n</body></html>\n`
}

/** The deck theme a new deck starts with. Hosts offer others; the first line names the theme. */
export const DEFAULT_SLIDE_THEME = `/* theme: midnight */
.slide{box-sizing:border-box;width:1920px;height:1080px;padding:120px 140px;position:relative;overflow:hidden;font-family:Inter, system-ui, sans-serif;background:rgb(20, 23, 31);color:rgb(242, 239, 232);display:flex;flex-direction:column;justify-content:center;gap:36px}
.slide h1{font-size:96px;line-height:1.08;margin:0;font-weight:650}
.slide h2{font-size:60px;line-height:1.15;margin:0;font-weight:600}
.slide h3{font-size:44px;line-height:1.2;margin:0;font-weight:600}
.slide p,.slide li{font-size:38px;line-height:1.45;margin:0;color:rgb(185, 188, 198)}
.slide ul,.slide ol{margin:0;padding-left:1.2em;display:flex;flex-direction:column;gap:14px}
.slide .eyebrow{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:28px;letter-spacing:.14em;text-transform:uppercase;color:rgb(232, 176, 74)}
.slide table{border-collapse:collapse;font-size:30px;color:rgb(242, 239, 232)}
.slide th,.slide td{border:1px solid rgb(58, 63, 77);padding:14px 20px;text-align:left}
.slide img{max-width:100%;max-height:100%}
.slide .shape{background:rgb(232, 176, 74)}
`

const SLIDES: ArtifactTypeSpec = {
  type: 'slides',
  label: 'Slides',
  purpose: 'a slide deck for presenting',
  main: 'deck.json',
  format: SLIDE_FORMAT,
  template: (title) => [{ path: 'deck.json', text: `${JSON.stringify({ version: 1, theme: 'midnight', slides: [{ id: 's1', layout: 'cover', title }] }, null, 2)}\n` }],
  validate(content) {
    if (!structuredDeckOf(content)) deckOf(content)
  },
  digest(content) {
    const structured = structuredDeckOf(content)
    if (structured) return structured.slides.map((slide, index) => `--- Slide ${index + 1} (${slide.id}, ${slide.layout}) ---\n${htmlText(renderStructuredSlide(slide))}${slide.notes ? `\nNotes: ${slide.notes}` : ''}`).join('\n\n')
    const deck = deckOf(content)
    return deck.slides.map((slide, index) => `--- Slide ${index + 1} (${slide.file}) ---\n${htmlText(content.text.get(slide.file) ?? '')}${slide.notes ? `\nNotes: ${slide.notes}` : ''}`).join('\n\n')
  },
  exports: [
    { id: 'html', label: 'HTML (assets separate)', extension: 'html', mimeType: 'text/html', build: (content) => Buffer.from(deckHtml(content), 'utf8') },
    { id: 'zip', label: 'HTML with assets', extension: 'zip', mimeType: 'application/zip', build: (content) => createZipArchive([{ name: 'index.html', data: deckHtml(content) }, ...[...content.text].filter(([path]) => path.startsWith('assets/')).map(([name, data]) => ({ name, data })), ...[...content.assets].filter(([path]) => path.startsWith('assets/')).map(([name, data]) => ({ name, data }))]) },
    { id: 'pdf', label: 'PDF (structured slides)', extension: 'pdf', mimeType: 'application/pdf', async build(content) {
      const deck = structuredDeckOf(content)
      if (!deck) throw invalid('PDF export requires a structured deck. Convert the legacy deck first.')
      return buildSlidePdf(deck, content.title, new Map([...content.assets, ...[...content.text].filter(([path]) => path.startsWith('assets/')).map(([path, text]) => [path, Buffer.from(text)] as const)]))
    } },
    {
      id: 'pptx',
      label: 'PowerPoint (editable; legacy text only)',
      extension: 'pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      build(content) {
        const structured = structuredDeckOf(content)
        if (structured) return buildSlidePptx(structured, new Map([...content.assets, ...[...content.text].filter(([path]) => path.startsWith('assets/')).map(([path, text]) => [path, Buffer.from(text)] as const)]))
        const deck = deckOf(content)
        return buildPptx({
          title: content.title,
          slides: deck.slides.map((slide, index) => {
            const lines = htmlText(content.text.get(slide.file) ?? '').split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).filter(Boolean)
            return { title: lines[0] ?? `Slide ${index + 1}`, bullets: lines.slice(1), ...(slide.notes ? { notes: slide.notes } : {}) }
          })
        })
      }
    }
  ]
}

// ---- Sheets ---------------------------------------------------------------------------------

export interface WorkbookCell {
  /** The typed value, or the last computed value of a formula. */
  v?: string | number | boolean | null
  /** A formula, starting with `=`. */
  f?: string
  /** Presentation only: bold, italic, align, format, fill, color. */
  s?: Record<string, unknown>
}
export interface WorkbookSheet {
  id: string
  name: string
  rows: number
  cols: number
  /** Cells by A1 address. */
  cells: Record<string, WorkbookCell>
  colWidths?: Record<string, number>
}
export interface WorkbookFile {
  version: 1
  sheets: WorkbookSheet[]
}

const A1 = /^([A-Z]{1,3})([1-9]\d{0,6})$/

export function columnIndex(letters: string): number {
  let value = 0
  for (const letter of letters) value = value * 26 + (letter.charCodeAt(0) - 64)
  return value - 1
}

function workbookOf(content: ArtifactContent): WorkbookFile {
  const workbook = json<WorkbookFile>(content, 'workbook.json', 'A sheet')
  if (!workbook || !Array.isArray(workbook.sheets) || !workbook.sheets.length) throw invalid('workbook.json needs at least one sheet.')
  for (const sheet of workbook.sheets) {
    if (!sheet || typeof sheet.id !== 'string' || typeof sheet.name !== 'string' || typeof sheet.cells !== 'object' || sheet.cells === null) throw invalid('Each sheet needs an id, a name and a cells object.')
    for (const address of Object.keys(sheet.cells)) {
      if (!A1.test(address)) throw invalid(`${address} is not a cell address. Use A1 notation such as B2.`)
    }
  }
  return workbook
}

function sheetRows(sheet: WorkbookSheet): (string | number | boolean | null)[][] {
  let lastRow = 0
  let lastCol = 0
  const placed: { row: number; col: number; value: string | number | boolean | null }[] = []
  for (const [address, cell] of Object.entries(sheet.cells)) {
    const match = A1.exec(address)!
    const row = Number(match[2]) - 1
    const col = columnIndex(match[1]!)
    const value = cell.v ?? (cell.f ?? null)
    if (value === null || value === '') continue
    placed.push({ row, col, value })
    lastRow = Math.max(lastRow, row + 1)
    lastCol = Math.max(lastCol, col + 1)
  }
  const rows: (string | number | boolean | null)[][] = Array.from({ length: lastRow }, () => Array.from({ length: lastCol }, () => null))
  for (const cell of placed) rows[cell.row]![cell.col] = cell.value
  return rows
}

function textTable(rows: readonly (readonly unknown[])[], limit = 60): string {
  const shown = rows.slice(0, limit).map((row) => row.map((value) => (value === null || value === undefined ? '' : String(value)).replace(/\s+/g, ' ').slice(0, 28)))
  const widths: number[] = []
  for (const row of shown) row.forEach((value, index) => { widths[index] = Math.max(widths[index] ?? 1, value.length) })
  const lines = shown.map((row) => row.map((value, index) => value.padEnd(widths[index] ?? 1)).join(' │ ').trimEnd())
  if (rows.length > limit) lines.push(`… ${rows.length - limit} more rows`)
  return lines.join('\n')
}

const SHEET: ArtifactTypeSpec = {
  type: 'sheet',
  label: 'Sheets',
  purpose: 'a spreadsheet of cells and formulas',
  main: 'workbook.json',
  format: 'workbook.json: { "version": 1, "sheets": [{ "id", "name", "rows", "cols", "cells": { "A1": { "v": value, "f"?: "=SUM(B2:B9)", "s"?: { "bold": true } } } }] }. Addresses are A1 notation; a formula starts with = and its v is recomputed by the editor, so write v as your best value. Formulas may use + - * / ^ &, comparisons, ranges (B2:B9), other sheets (Rates!A1) and SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, COUNTIF, SUMIF, IF, AND, OR, NOT, IFERROR, ROUND, ROUNDUP, ROUNDDOWN, INT, ABS, SQRT, POWER, MOD, MEDIAN, PRODUCT, VLOOKUP, LEN, UPPER, LOWER, TRIM, LEFT, RIGHT, MID, CONCAT, TODAY. Style s may hold bold, italic, align (left, center, right), format (number, percent, currency, text).',
  template: () => [{ path: 'workbook.json', text: `${JSON.stringify({ version: 1, sheets: [{ id: 'sheet1', name: 'Sheet 1', rows: 100, cols: 26, cells: {} }] }, null, 2)}\n` }],
  validate(content) {
    workbookOf(content)
  },
  digest(content) {
    return workbookOf(content).sheets.map((sheet) => `--- ${sheet.name} ---\n${textTable(sheetRows(sheet)) || '(empty)'}`).join('\n\n')
  },
  exports: [
    { id: 'csv', label: 'CSV (first sheet)', extension: 'csv', mimeType: 'text/csv', build: (content) => Buffer.from(csvOf(sheetRows(workbookOf(content).sheets[0]!)), 'utf8') },
    {
      id: 'xlsx',
      label: 'Excel (values)',
      extension: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      build: (content) => buildXlsx({ sheets: workbookOf(content).sheets.map((sheet) => ({ name: sheet.name.slice(0, 31) || 'Sheet', rows: sheetRows(sheet) })) })
    },
    { id: 'json', label: 'JSON', extension: 'json', mimeType: 'application/json', build: (content) => Buffer.from(content.text.get('workbook.json') ?? '', 'utf8') }
  ]
}

// ---- Design ---------------------------------------------------------------------------------

/** A design's document: OpenPencil's `.fig`, opened and changed only through the design engine. */
export const DESIGN_FILE = 'design.fig'

export type { CanvasFile, CanvasItem } from './design/engine'

/** Content saved in the earlier format: pages of items, each frame's screen in its own HTML file. */
const isEarlierDesign = (content: ArtifactContent): boolean => !content.assets.has(DESIGN_FILE) && content.text.has('canvas.json')

function canvasOf(content: ArtifactContent): CanvasFile {
  const canvas = json<CanvasFile>(content, 'canvas.json', 'A design')
  if (!canvas || !Array.isArray(canvas.pages) || !canvas.pages.length) throw invalid('canvas.json needs at least one page.')
  for (const page of canvas.pages) {
    if (!page || typeof page.id !== 'string' || !Array.isArray(page.items)) throw invalid('Each page in canvas.json needs an id and an items array.')
    for (const item of page.items) {
      if (!item || typeof item.id !== 'string' || typeof item.kind !== 'string' || ![item.x, item.y, item.w, item.h].every((value) => typeof value === 'number' && Number.isFinite(value))) throw invalid('Each canvas item needs an id, a kind and numeric x, y, w and h.')
      if (item.kind === 'frame' && (!item.file || !content.text.has(item.file))) throw invalid(`The frame ${item.id} names ${item.file ?? 'no file'}, which is not in the artifact.`)
    }
  }
  return canvas
}

function earlierDigest(content: ArtifactContent): string {
  return canvasOf(content).pages.map((page) => `--- ${page.name} ---\n${page.items.map((item) => {
    const head = `${item.kind} ${item.id}${item.name ? ` "${item.name}"` : ''} at ${Math.round(item.x)},${Math.round(item.y)} ${Math.round(item.w)}×${Math.round(item.h)}`
    const body = item.kind === 'frame' && item.file ? htmlText(content.text.get(item.file) ?? '').split('\n').slice(0, 12).join(' / ') : (item.text ?? '')
    return body ? `${head}\n  ${body.replace(/\s+/g, ' ').slice(0, 600)}` : head
  }).join('\n') || '(empty)'}`).join('\n\n')
}

/** The design's document, converted in memory when it is saved in the earlier format. */
async function designDocument(content: ArtifactContent): Promise<Buffer> {
  const fig = content.assets.get(DESIGN_FILE)
  if (fig) return fig
  if (isEarlierDesign(content)) return migrateCanvas(canvasOf(content), content.text, content.assets)
  throw invalid(`A design needs a ${DESIGN_FILE} file.`)
}

/** The longest side of a design's card picture, in pixels. */
const PREVIEW_SIDE = 640

export const DESIGN_TOOLS_HINT = 'Change it only with design_import_html (an HTML screen becomes a frame of editable layers), design_run (a Figma Plugin API script) and design_render (a PNG to check the result).'

const DESIGN: ArtifactTypeSpec = {
  type: 'design',
  label: 'Design',
  purpose: 'a design document of screens and components on pages, with layers, auto layout, vectors and styles, edited like Figma',
  main: DESIGN_FILE,
  format: `${DESIGN_FILE}: an OpenPencil (Figma-compatible) document, which is binary. Never write it with artifact_create or artifact_update: create the design without files, then ${DESIGN_TOOLS_HINT} Lay screens out side by side on a page, 80px or more apart.`,
  template: async () => [{ path: DESIGN_FILE, data: (await newDesign()).toString('base64') }],
  async validate(content) {
    const fig = content.assets.get(DESIGN_FILE)
    if (!fig) {
      // A revision from before the current format, as a restore writes it again.
      if (isEarlierDesign(content)) return void canvasOf(content)
      throw invalid(`A design needs a ${DESIGN_FILE} file. ${DESIGN_TOOLS_HINT}`)
    }
    try {
      await outlineDesign(fig)
    } catch (error) {
      if (error instanceof HarnessError && error.code !== 'invalid_request') throw error
      throw invalid(`${DESIGN_FILE} is not a design this editor can open (${error instanceof Error ? error.message : String(error)}). ${DESIGN_TOOLS_HINT}`)
    }
  },
  async digest(content) {
    const fig = content.assets.get(DESIGN_FILE)
    if (fig) return (await outlineDesign(fig)).text
    return earlierDigest(content)
  },
  async preview(content) {
    const drawn = await renderDesignFit(await designDocument(content), {}, { scale: 1, maxSide: PREVIEW_SIDE })
    return drawn ? { mimeType: 'image/png', bytes: drawn.png } : null
  },
  async upgrade(content) {
    if (!isEarlierDesign(content)) return null
    const fig = await migrateCanvas(canvasOf(content), content.text, content.assets)
    return [{ path: DESIGN_FILE, data: fig.toString('base64') }]
  },
  exports: [
    { id: 'fig', label: 'Figma document', extension: 'fig', mimeType: 'application/octet-stream', build: designDocument },
    { id: 'png', label: 'PNG image of the first page', extension: 'png', mimeType: 'image/png', build: async (content) => {
      const drawn = await renderDesignFit(await designDocument(content), {}, { scale: 2, maxSide: 8192 })
      if (!drawn) throw invalid('The first page is empty.')
      return drawn.png
    } },
    { id: 'svg', label: 'SVG image of the first page', extension: 'svg', mimeType: 'image/svg+xml', build: async (content) => Buffer.from(await renderDesignSVG(await designDocument(content)), 'utf8') },
    { id: 'zip', label: 'Zip archive', extension: 'zip', mimeType: 'application/zip', build: zipOf }
  ]
}

// ---- Whiteboard -----------------------------------------------------------------------------

interface SceneFile {
  type?: string
  elements: { id?: string; type?: string; text?: string; points?: unknown; isDeleted?: boolean }[]
}

export const WHITEBOARD_SCENE = 'scene.excalidraw'

function sceneOf(content: ArtifactContent): SceneFile {
  const scene = json<SceneFile>(content, WHITEBOARD_SCENE, 'A whiteboard')
  if (!scene || !Array.isArray(scene.elements)) throw invalid(`${WHITEBOARD_SCENE} needs an elements array.`)
  return scene
}

/** Arrow characters, or ASCII arrows, written alone as a text element's whole content. */
const ARROW_TEXT = /^\s*(?:[←→↑↓↔↕⇐⇒⇑⇓⇔⟵⟶⟸⟹➔➜➝➞➡⬅⬆⬇↗↘↙↖↩↪]|<-+>?|-+>|=>)+\s*$/u

/**
 * A mistake an agent makes when it writes a scene, named so the model can fix it. The agent's writes
 * alone are checked, so a person's own edits (even a label that is only an arrow character) still save.
 * Null when the scene is sound or cannot be read; `validate` reports an unreadable scene.
 */
export function sceneMistake(text: string): string | null {
  let scene: SceneFile
  try { scene = JSON.parse(text) as SceneFile } catch { return null }
  if (!scene || !Array.isArray(scene.elements)) return null
  for (const element of scene.elements) {
    if (element.isDeleted) continue
    if (element.type === 'arrow' && !(Array.isArray(element.points) && element.points.length >= 2)) {
      return `Arrow ${element.id ?? ''} has no points. Give it points: [[0, 0], [dx, dy]], relative to its x and y, and bind it to its shapes with startBinding and endBinding.`
    }
    if (element.type === 'text' && typeof element.text === 'string' && ARROW_TEXT.test(element.text)) {
      return `Text "${element.text.trim()}" is only an arrow character. Draw an arrow element between the shapes instead, as the excalidraw-authoring skill describes.`
    }
  }
  return null
}

const WHITEBOARD: ArtifactTypeSpec = {
  type: 'whiteboard',
  label: 'Whiteboard',
  purpose: 'a freeform whiteboard for diagrams, sketches and sticky notes',
  main: WHITEBOARD_SCENE,
  format: 'scene.excalidraw: an Excalidraw scene, { "type": "excalidraw", "version": 2, "elements": [...], "appState": {}, "files": {} }. Elements are rectangle, ellipse, diamond, arrow, line, text and freedraw, each with id, x, y, width, height and the usual Excalidraw fields. Draw connections as arrow elements with points and startBinding/endBinding, never as an arrow character in text. Load the excalidraw-authoring skill before drawing a diagram.',
  template: () => [{ path: 'scene.excalidraw', text: `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'xingular', elements: [], appState: {}, files: {} }, null, 2)}\n` }],
  validate(content) {
    sceneOf(content)
  },
  digest(content) {
    const elements = sceneOf(content).elements.filter((element) => !element.isDeleted)
    const counts = new Map<string, number>()
    for (const element of elements) counts.set(element.type ?? 'element', (counts.get(element.type ?? 'element') ?? 0) + 1)
    const texts = elements.filter((element) => typeof element.text === 'string' && element.text.trim()).map((element) => `- ${element.text!.replace(/\s+/g, ' ')}`)
    return [`${elements.length} element${elements.length === 1 ? '' : 's'}${counts.size ? `: ${[...counts].map(([type, count]) => `${count} ${type}`).join(', ')}` : ''}`, ...texts].join('\n')
  },
  exports: [
    { id: 'excalidraw', label: 'Excalidraw', extension: 'excalidraw', mimeType: 'application/vnd.excalidraw+json', build: (content) => Buffer.from(content.text.get('scene.excalidraw') ?? '', 'utf8') }
  ]
}

export const ARTIFACT_TYPES: Readonly<Record<ArtifactType, ArtifactTypeSpec>> = { doc: DOC, slides: SLIDES, sheet: SHEET, design: DESIGN, data: DATA, whiteboard: WHITEBOARD, web: WEB }

export function artifactType(type: string): ArtifactTypeSpec {
  const spec = (ARTIFACT_TYPES as Record<string, ArtifactTypeSpec | undefined>)[type]
  if (!spec) throw invalid(`${type} is not an artifact type. Use one of: ${Object.keys(ARTIFACT_TYPES).join(', ')}.`)
  return spec
}

/** The first lines of a digest, for a card and a list row. */
export function previewOf(digest: string, max = 600): string {
  const text = digest.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim()).slice(0, 14).join('\n')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
