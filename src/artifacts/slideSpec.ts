import { z } from 'zod'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const text = z.string().trim().min(1).max(4000)
const shortText = z.string().trim().min(1).max(300)
const assetPath = z.string().max(500).regex(/^assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/).refine((value) => !value.split('/').some((part) => part === '.' || part === '..'), 'Asset path must stay in assets/')
const sourceSchema = z.object({ label: shortText, reference: z.string().trim().min(1).max(2000) }).strict()
const base = { id, notes: z.string().max(16000).optional(), source: z.string().max(2000).optional(), sources: z.array(sourceSchema).max(30).optional() }
const chartData = z.array(z.object({ label: shortText, value: z.number().finite().min(0).max(1e12) }).strict()).min(1).max(12)
const tableData = { headers: z.array(shortText).min(1).max(6), rows: z.array(z.array(text).min(1).max(6)).min(1).max(12) }
const frame = { id, x: z.number().finite().min(0).max(100), y: z.number().finite().min(0).max(100), width: z.number().finite().positive().max(100), height: z.number().finite().positive().max(100) }

export const slideElementSchema = z.discriminatedUnion('kind', [
  z.object({ ...frame, kind: z.literal('text'), text, role: z.enum(['title', 'body', 'caption']).optional() }).strict(),
  z.object({ ...frame, kind: z.literal('shape'), shape: z.enum(['rectangle', 'ellipse']), tone: z.enum(['accent', 'muted']).optional() }).strict(),
  z.object({ ...frame, kind: z.literal('image'), asset: assetPath, alt: shortText, fit: z.enum(['contain', 'cover']).optional() }).strict(),
  z.object({ ...frame, kind: z.literal('chart'), title: shortText.optional(), data: chartData }).strict(),
  z.object({ ...frame, kind: z.literal('table'), ...tableData }).strict()
])

export const slideSpecSchema = z.discriminatedUnion('layout', [
  z.object({ ...base, layout: z.literal('cover'), title: text, subtitle: text.optional() }).strict(),
  z.object({ ...base, layout: z.literal('section'), title: text, subtitle: text.optional() }).strict(),
  z.object({ ...base, layout: z.literal('points'), title: text, points: z.array(text).min(1).max(6) }).strict(),
  z.object({ ...base, layout: z.literal('comparison'), title: text, columns: z.array(z.object({ title: text, body: text }).strict()).length(2) }).strict(),
  z.object({ ...base, layout: z.literal('quote'), quote: text, attribution: text.optional() }).strict(),
  z.object({ ...base, layout: z.literal('closing'), title: text, subtitle: text.optional() }).strict(),
  z.object({ ...base, layout: z.literal('image'), title: text, asset: assetPath, alt: shortText, caption: text.optional() }).strict(),
  z.object({ ...base, layout: z.literal('chart'), title: text, data: chartData }).strict(),
  z.object({ ...base, layout: z.literal('table'), title: text, ...tableData }).strict(),
  z.object({ ...base, layout: z.literal('custom'), elements: z.array(slideElementSchema).max(50) }).strict()
])

export const structuredDeckSchema = z.object({
  version: z.literal(1),
  theme: z.enum(['midnight', 'paper', 'forest', 'blueprint']),
  slides: z.array(slideSpecSchema).min(1).max(200)
}).strict().superRefine((deck, context) => {
  const ids = new Set<string>()
  deck.slides.forEach((slide, index) => {
    if (ids.has(slide.id)) context.addIssue({ code: 'custom', path: ['slides', index, 'id'], message: 'Slide IDs must be unique' })
    ids.add(slide.id)
    const checkTable = (headers: string[], rows: string[][], path: (string | number)[]): void => {
      rows.forEach((row, rowIndex) => {
        if (row.length !== headers.length) context.addIssue({ code: 'custom', path: [...path, 'rows', rowIndex], message: 'Row must have one cell per header' })
      })
    }
    if (slide.layout === 'table') checkTable(slide.headers, slide.rows, ['slides', index])
    if (slide.layout === 'custom') {
      const elementIds = new Set<string>()
      slide.elements.forEach((element, elementIndex) => {
        const path = ['slides', index, 'elements', elementIndex]
        if (elementIds.has(element.id)) context.addIssue({ code: 'custom', path: [...path, 'id'], message: 'Element IDs must be unique within a slide' })
        elementIds.add(element.id)
        if (element.x + element.width > 100 || element.y + element.height > 100) context.addIssue({ code: 'custom', path, message: 'Element must fit within the slide' })
        if (element.kind === 'table') checkTable(element.headers, element.rows, path)
      })
    }
  })
})

export type StructuredDeck = z.infer<typeof structuredDeckSchema>
export type StructuredSlide = StructuredDeck['slides'][number]
export type SlideElement = z.infer<typeof slideElementSchema>
export type SlideTheme = StructuredDeck['theme']

/** Discovery metadata describes built-in layouts; structured data remains the source of truth. */
export const SLIDE_LAYOUTS = [
  { id: 'cover', description: 'Opening title and optional subtitle' },
  { id: 'section', description: 'Introduce a section' },
  { id: 'points', description: 'Title and up to six points' },
  { id: 'comparison', description: 'Compare two ideas' },
  { id: 'quote', description: 'Quote and attribution' },
  { id: 'closing', description: 'Closing title and optional subtitle' },
  { id: 'image', description: 'Title and image with alternative text' },
  { id: 'chart', description: 'Title and labelled non-negative bar values' },
  { id: 'table', description: 'Title and tabular data' },
  { id: 'custom', description: 'Positioned text, shapes, images, charts and tables; coordinates are percentages' }
] as const

export const SLIDE_THEMES: Readonly<Record<SlideTheme, { label: string; background: string; foreground: string; muted: string; accent: string; surface: string }>> = {
  midnight: { label: 'Midnight', background: '#14171f', foreground: '#f2efe8', muted: '#c5c7d0', accent: '#e8b04a', surface: '#292e3b' },
  paper: { label: 'Paper', background: '#f8f5ef', foreground: '#252522', muted: '#55554f', accent: '#b34d36', surface: '#e9e3d8' },
  forest: { label: 'Forest', background: '#102c29', foreground: '#f1f5e9', muted: '#bed0c2', accent: '#b6dc83', surface: '#23473e' },
  blueprint: { label: 'Blueprint', background: '#10294c', foreground: '#f4f8ff', muted: '#c4d4eb', accent: '#75cdf3', surface: '#20436c' }
}

/** Call with artifact asset paths before accepting a revision; syntax validation cannot check existence. */
export function missingSlideAssets(deck: StructuredDeck, assets: ReadonlySet<string>): { slideId: string; elementId?: string; asset: string }[] {
  const missing: { slideId: string; elementId?: string; asset: string }[] = []
  for (const slide of deck.slides) {
    if (slide.layout === 'image' && !assets.has(slide.asset)) missing.push({ slideId: slide.id, asset: slide.asset })
    if (slide.layout === 'custom') for (const element of slide.elements) {
      if (element.kind === 'image' && !assets.has(element.asset)) missing.push({ slideId: slide.id, elementId: element.id, asset: element.asset })
    }
  }
  return missing
}

const escape = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const table = (headers: string[], rows: string[][]): string => `<table><thead><tr>${headers.map((cell) => `<th scope="col">${escape(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
const chart = (data: { label: string; value: number }[]): string => {
  const max = Math.max(...data.map((item) => item.value), 1)
  return `<div class="slide-chart">${data.map((item) => `<div class="slide-chart-row"><span>${escape(item.label)}</span><span class="slide-chart-track"><span class="slide-chart-bar" style="width:${item.value / max * 100}%"></span></span><span>${item.value}</span></div>`).join('')}</div>`
}
const image = (asset: string, alt: string, fit: 'contain' | 'cover' = 'contain'): string => `<img src="${escape(asset)}" alt="${escape(alt)}" style="object-fit:${fit}">`

/** Renders inert markup using only built-in templates. Call structuredDeckSchema.parse on untrusted input first. */
export function renderStructuredSlide(slide: StructuredSlide): string {
  const heading = (value: string): string => `<h2>${escape(value)}</h2>`
  let body: string
  switch (slide.layout) {
    case 'cover': case 'section': case 'closing':
      body = `<h1>${escape(slide.title)}</h1>${slide.subtitle ? `<p>${escape(slide.subtitle)}</p>` : ''}`
      break
    case 'points': body = `${heading(slide.title)}<ul>${slide.points.map((point) => `<li>${escape(point)}</li>`).join('')}</ul>`; break
    case 'comparison': body = `${heading(slide.title)}<div class="slide-comparison">${slide.columns.map((column) => `<div><h3>${escape(column.title)}</h3><p>${escape(column.body)}</p></div>`).join('')}</div>`; break
    case 'quote': body = `<blockquote>${escape(slide.quote)}</blockquote>${slide.attribution ? `<p>${escape(slide.attribution)}</p>` : ''}`; break
    case 'image': body = `${heading(slide.title)}<figure>${image(slide.asset, slide.alt)}${slide.caption ? `<figcaption>${escape(slide.caption)}</figcaption>` : ''}</figure>`; break
    case 'chart': body = `${heading(slide.title)}${chart(slide.data)}`; break
    case 'table': body = `${heading(slide.title)}${table(slide.headers, slide.rows)}`; break
    case 'custom': body = slide.elements.map((element) => {
      let content: string
      switch (element.kind) {
        case 'text': content = `<div class="slide-text slide-text-${element.role ?? 'body'}">${escape(element.text)}</div>`; break
        case 'shape': content = `<div class="slide-shape slide-shape-${element.shape} slide-tone-${element.tone ?? 'accent'}"></div>`; break
        case 'image': content = image(element.asset, element.alt, element.fit); break
        case 'chart': content = `${element.title ? `<h3>${escape(element.title)}</h3>` : ''}${chart(element.data)}`; break
        case 'table': content = table(element.headers, element.rows); break
      }
      return `<div class="slide-element" data-element-id="${escape(element.id)}" style="left:${element.x}%;top:${element.y}%;width:${element.width}%;height:${element.height}%">${content}</div>`
    }).join(''); break
  }
  const sources = [slide.source, ...(slide.sources ?? []).map((source) => `${source.label}: ${source.reference}`)].filter((value): value is string => Boolean(value))
  return `<section class="slide slide-${slide.layout}" data-slide-id="${escape(slide.id)}">${body}${sources.length ? `<p class="slide-source">${sources.map(escape).join(' · ')}</p>` : ''}</section>`
}

/** Styles are fixed library code, never supplied by a deck. Embed once alongside rendered slides. */
export function structuredSlideCss(theme: SlideTheme): string {
  const t = SLIDE_THEMES[theme]
  return `.slide{box-sizing:border-box;width:1920px;height:1080px;padding:100px 140px;position:relative;overflow:hidden;background:${t.background};color:${t.foreground};font:38px/1.35 system-ui,sans-serif;display:flex;flex-direction:column;justify-content:center;gap:32px}.slide *{box-sizing:border-box}.slide h1,.slide h2,.slide h3,.slide p,.slide blockquote,.slide figure{margin:0}.slide h1{font-size:96px;line-height:1.08}.slide h2{font-size:64px;line-height:1.12}.slide h3{font-size:44px}.slide p,.slide li,.slide figcaption{color:${t.muted}}.slide ul{margin:0;padding-left:1.2em}.slide li+li{margin-top:16px}.slide-comparison{display:grid;grid-template-columns:1fr 1fr;gap:40px}.slide-comparison>div{background:${t.surface};padding:32px}.slide blockquote{font-size:72px;border-left:10px solid ${t.accent};padding-left:40px}.slide table{border-collapse:collapse;width:100%;font-size:30px}.slide th,.slide td{border:2px solid ${t.muted};padding:12px;text-align:left}.slide th{background:${t.surface}}.slide figure{min-height:0;display:flex;flex-direction:column;gap:12px}.slide img{max-width:100%;max-height:100%;width:100%;height:100%}.slide figure img{min-height:0}.slide figcaption,.slide-source{font-size:24px!important}.slide-source{position:absolute;bottom:30px;left:140px;right:140px}.slide-chart{display:flex;flex-direction:column;gap:10px;font-size:30px}.slide-chart-row{display:grid;grid-template-columns:25% 1fr 14%;gap:18px;align-items:center}.slide-chart-track{background:${t.surface};height:24px}.slide-chart-bar{display:block;background:${t.accent};height:100%}.slide-element{position:absolute;overflow:hidden}.slide-element img,.slide-shape{width:100%;height:100%}.slide-shape{background:${t.accent}}.slide-tone-muted{background:${t.surface}}.slide-shape-ellipse{border-radius:50%}.slide-text{white-space:pre-wrap}.slide-text-title{font-size:64px;font-weight:700}.slide-text-caption{font-size:24px;color:${t.muted}}`
}

/** Standalone HTML; referenced assets must be provided alongside it by the caller. */
export function renderStructuredDeck(deck: StructuredDeck, title = 'Slides'): string {
  const valid = structuredDeckSchema.parse(deck)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title><style>${structuredSlideCss(valid.theme)}body{margin:0;background:#222}.slide{margin:24px auto;page-break-after:always}@media print{.slide{margin:0}}@page{size:1920px 1080px;margin:0}</style></head><body>${valid.slides.map(renderStructuredSlide).join('\n')}</body></html>`
}
