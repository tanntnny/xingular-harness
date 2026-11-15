import { existsSync } from 'node:fs'
import PptxGenJS from 'pptxgenjs'
import { chromium } from 'playwright-core'
import { invalid } from '../core/errors'
import { renderStructuredDeck, SLIDE_THEMES, type StructuredDeck } from './slideSpec'

const mime = (path: string): string => /\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : /\.gif$/i.test(path) ? 'image/gif' : /\.webp$/i.test(path) ? 'image/webp' : /\.svg$/i.test(path) ? 'image/svg+xml' : 'application/octet-stream'

/** A local browser prints the same inert HTML renderer. Requests cannot reach the network. */
export async function buildSlidePdf(deck: StructuredDeck, title: string, assets: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const candidate = process.env.XINGULAR_CHROMIUM_PATH || (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined)
  let browser
  try { browser = await chromium.launch({ headless: true, ...(candidate ? { executablePath: candidate } : {}) }) }
  catch { throw invalid('Slide PDF export needs a local Chromium browser. Set XINGULAR_CHROMIUM_PATH to its executable.') }
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      const path = decodeURIComponent(url.pathname.replace(/^\//, ''))
      const asset = url.origin === 'https://slides.invalid' ? assets.get(path) : undefined
      if (asset) await route.fulfill({ status: 200, contentType: mime(path), body: asset })
      else await route.abort()
    })
    const html = renderStructuredDeck(deck, title).replace('<head>', '<head><base href="https://slides.invalid/">')
    await page.setContent(html, { waitUntil: 'load' })
    await page.evaluate('document.fonts.ready')
    return Buffer.from(await page.pdf({ width: '1920px', height: '1080px', printBackground: true, preferCSSPageSize: true }))
  } finally { await browser.close() }
}

/** Writes editable PowerPoint objects from the model. Geometry and text may reflow in other viewers. */
export async function buildSlidePptx(deck: StructuredDeck, assets: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  const t = SLIDE_THEMES[deck.theme]
  const color = (value: string): string => value.replace('#', '')
  for (const source of deck.slides) {
    const page = pptx.addSlide()
    page.background = { color: color(t.background) }
    const addText = (text: string, x: number, y: number, w: number, h: number, size = 24, bold = false): void => {
      page.addText(text, { x, y, w, h, fontFace: 'Arial', fontSize: size, bold, color: color(t.foreground), margin: 0.06, breakLine: false, valign: 'middle', fit: 'shrink' })
    }
    const addImage = (path: string, x: number, y: number, w: number, h: number, _fit: 'contain' | 'cover' = 'contain'): void => {
      const bytes = assets.get(path)
      if (!bytes) throw invalid(`Missing slide asset ${path}.`)
      if (!/^image\/(png|jpeg|gif|svg\+xml)$/.test(mime(path))) throw invalid(`PowerPoint export does not support image ${path}. Convert it to PNG or JPEG.`)
      // PowerPoint sizes an image inside its box; `cover` is approximated rather than cropped.
      page.addImage({ data: `data:${mime(path)};base64,${bytes.toString('base64')}`, x, y, w, h, sizing: { type: 'contain', w, h } })
    }
    const addChart = (data: { label: string; value: number }[], x: number, y: number, w: number, h: number): void => {
      page.addChart(pptx.ChartType.bar, [{ name: 'Series', labels: data.map((d) => d.label), values: data.map((d) => d.value) }], { x, y, w, h, showLegend: false, showTitle: false, showValue: true, chartColors: [color(t.accent)] })
    }
    const addTable = (headers: string[], rows: string[][], x: number, y: number, w: number, h: number): void => {
      page.addTable([headers, ...rows].map((row) => row.map((text) => ({ text }))), { x, y, w, h, fontFace: 'Arial', fontSize: 16, color: color(t.foreground), border: { color: color(t.muted), pt: 1 }, fill: { color: color(t.surface) }, margin: 0.06 })
    }
    const title = 'title' in source ? source.title : undefined
    if (title) addText(title, 1, 0.6, 11.3, 1.2, 36, true)
    switch (source.layout) {
      case 'cover': case 'section': case 'closing': if (source.subtitle) addText(source.subtitle, 1, 2.4, 11, 1, 24); break
      case 'points': source.points.forEach((point, i) => addText(`• ${point}`, 1.1, 2 + i * 0.7, 11, 0.6, 24)); break
      case 'comparison': source.columns.forEach((column, i) => { addText(column.title, 1 + i * 6, 2, 5.2, 0.7, 28, true); addText(column.body, 1 + i * 6, 2.8, 5.2, 3, 22) }); break
      case 'quote': addText(source.quote, 1.2, 1.7, 11, 3, 36); if (source.attribution) addText(source.attribution, 1.2, 5.1, 10, 0.6, 18); break
      case 'image': addImage(source.asset, 1.1, 1.9, 11, 4.8); if (source.caption) addText(source.caption, 1, 6.7, 11, 0.4, 14); break
      case 'chart': addChart(source.data, 1, 1.9, 11, 4.8); break
      case 'table': addTable(source.headers, source.rows, 1, 2, 11, 4.5); break
      case 'custom': for (const el of source.elements) {
        const x = el.x * 13.333 / 100; const y = el.y * 7.5 / 100; const w = el.width * 13.333 / 100; const h = el.height * 7.5 / 100
        switch (el.kind) {
          case 'text': addText(el.text, x, y, w, h, el.role === 'title' ? 32 : el.role === 'caption' ? 14 : 22, el.role === 'title'); break
          case 'shape': page.addShape(el.shape === 'ellipse' ? pptx.ShapeType.ellipse : pptx.ShapeType.rect, { x, y, w, h, line: { color: color(el.tone === 'muted' ? t.surface : t.accent) }, fill: { color: color(el.tone === 'muted' ? t.surface : t.accent) } }); break
          case 'image': addImage(el.asset, x, y, w, h, el.fit === 'cover' ? 'cover' : 'contain'); break
          case 'chart': addChart(el.data, x, y, w, h); break
          case 'table': addTable(el.headers, el.rows, x, y, w, h); break
        }
      }
    }
    const citations = [source.source, ...(source.sources ?? []).map((entry) => `${entry.label}: ${entry.reference}`)].filter(Boolean).join(' · ')
    if (citations) addText(citations, 1, 7.1, 11, 0.3, 10)
    if (source.notes) page.addNotes(source.notes)
  }
  const output = await pptx.write({ outputType: 'nodebuffer' })
  return Buffer.from(output as Uint8Array)
}
