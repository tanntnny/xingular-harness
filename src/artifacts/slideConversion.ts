import { invalid } from '../core/errors'
import type { ArtifactRead } from './contracts'
import { structuredDeckSchema, type StructuredDeck } from './slideSpec'
import { htmlText } from './types'

/** A deliberately lossy proposal. The caller must show the warnings before saving it. */
export function previewSlideConversion(read: ArtifactRead): { revision: string; deck: StructuredDeck; remove: string[]; warnings: string[] } {
  if (read.artifact.type !== 'slides') throw invalid('Only a slide deck can be converted.')
  const files = new Map(read.files.map((file) => [file.path, file.text]))
  let source: any
  try { source = JSON.parse(files.get('deck.json') ?? '') } catch { throw invalid('deck.json is not valid JSON.') }
  if (!Array.isArray(source?.slides) || !source.slides.length || source.slides.some((slide: any) => typeof slide?.file !== 'string')) throw invalid('This is not a non-empty legacy HTML deck.')
  const slides = source.slides.map((slide: any, index: number) => {
    const html = files.get(slide.file)
    if (typeof html !== 'string') throw invalid(`Missing slide file ${slide.file}.`)
    const text = htmlText(html).trim()
    if (!text || text.length > 4000) throw invalid(`Slide ${index + 1} has no readable text or exceeds 4,000 characters; convert it manually.`)
    return { id: `s${index + 1}`, layout: 'custom' as const, elements: [{ id: 'text', kind: 'text' as const, x: 8, y: 8, width: 84, height: 84, text }], ...(typeof slide.notes === 'string' ? { notes: slide.notes } : {}) }
  })
  const parsed = structuredDeckSchema.safeParse({ version: 1, theme: 'midnight', slides })
  if (!parsed.success) throw invalid(`Cannot convert deck: ${parsed.error.issues[0]?.message ?? 'invalid content'}`)
  return {
    revision: read.revision,
    deck: parsed.data,
    remove: [...new Set<string>([...source.slides.map((slide: any) => slide.file as string), ...(files.has('theme.css') ? ['theme.css'] : [])])].filter((path) => path === 'theme.css' || /^slides\/[A-Za-z0-9_./ -]+\.html?$/i.test(path)),
    warnings: ['Text-only approximation: layout, styling, images, charts, links and other HTML content may be lost. Review every slide before saving.', 'Slide and element IDs change; existing comment anchors may no longer point to their original content.', 'The original remains available in revision history, subject to the store retention limit.']
  }
}
