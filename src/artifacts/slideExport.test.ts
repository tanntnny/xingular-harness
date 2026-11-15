import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { readZipArchive } from '../office/ooxml'
import { buildSlidePdf, buildSlidePptx } from './slideExport'
import { structuredDeckSchema } from './slideSpec'

describe('structured PowerPoint export', () => {
  it.skipIf(!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') || !existsSync('/opt/homebrew/bin/pdfinfo'))('prints one PDF page per slide', async () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [{ id: 's1', layout: 'cover', title: 'First' }, { id: 's2', layout: 'points', title: 'Second', points: ['Details'] }] })
    const dir = mkdtempSync(join(tmpdir(), 'slide-pdf-'))
    try {
      const path = join(dir, 'deck.pdf')
      writeFileSync(path, await buildSlidePdf(deck, 'Deck', new Map()))
      expect(execFileSync('/opt/homebrew/bin/pdfinfo', [path], { encoding: 'utf8' })).toMatch(/Pages:\s+2/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30000)

  it.skipIf(!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') || !existsSync('/opt/homebrew/bin/pdfimages'))('embeds local slide images in PDF output', async () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [{ id: 's1', layout: 'image', title: 'Picture', asset: 'assets/dot.png', alt: 'Dot' }] })
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
    const dir = mkdtempSync(join(tmpdir(), 'slide-image-pdf-'))
    try {
      const path = join(dir, 'deck.pdf')
      writeFileSync(path, await buildSlidePdf(deck, 'Deck', new Map([['assets/dot.png', image]])))
      const output = execFileSync('/opt/homebrew/bin/pdfimages', ['-list', path], { encoding: 'utf8' })
      expect(output).toMatch(/\bimage\b.*\b1\s+1\b/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30000)

  it.skipIf(!existsSync('/opt/homebrew/bin/soffice') || !existsSync('/opt/homebrew/bin/pdftotext'))('opens an exported deck in LibreOffice and renders its content', async () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [
      { id: 's1', layout: 'cover', title: 'Independent viewer', subtitle: 'Cover subtitle' },
      { id: 's2', layout: 'table', title: 'Data table', headers: ['Product', 'Count'], rows: [['Apples', '42']] },
      { id: 's3', layout: 'chart', title: 'Results chart', data: [{ label: 'North', value: 5 }, { label: 'South', value: 8 }] }
    ] })
    const dir = mkdtempSync(join(tmpdir(), 'slide-viewer-'))
    try {
      const path = join(dir, 'deck.pptx')
      writeFileSync(path, await buildSlidePptx(deck, new Map()))
      execFileSync('/opt/homebrew/bin/soffice', [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--convert-to', 'pdf', '--outdir', dir, path], { timeout: 30000 })
      const output = execFileSync('/opt/homebrew/bin/pdftotext', [join(dir, 'deck.pdf'), '-'], { encoding: 'utf8' })
      expect(output).toContain('Independent viewer')
      expect(output).toContain('Apples')
      expect(output).toContain('Results chart')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 45000)

  it('approximates a cover image without cropping it in PowerPoint, and says so', async () => {
    // A 2×1 image in a square box. PowerPoint receives the whole image, fitted inside the box;
    // the PDF path honours `cover` because it prints the HTML renderer. This test records the limit.
    const wide = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGO4Iycnt8AGAAgTAhMGkFMNAAAAAElFTkSuQmCC', 'base64')
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [{ id: 's1', layout: 'custom', elements: [
      { id: 'a', kind: 'image', x: 10, y: 10, width: 80, height: 80, asset: 'assets/wide.png', alt: 'Wide', fit: 'cover' }
    ] }] })
    const files = readZipArchive(await buildSlidePptx(deck, new Map([['assets/wide.png', wide]])))
    const slide = files.get('ppt/slides/slide1.xml')!.toString()
    expect(slide).toContain('<a:srcRect l="0" r="0" t="0" b="0"/>')
  })

  it.skipIf(!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') || !existsSync('/opt/homebrew/bin/pdftoppm'))('honours cover in PDF by filling the image box', async () => {
    const wide = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGO4Iycnt8AGAAgTAhMGkFMNAAAAAElFTkSuQmCC', 'base64')
    const slide = (fit: 'cover' | 'contain'): Record<string, unknown> => ({ version: 1, theme: 'paper', slides: [{ id: 's1', layout: 'custom', elements: [
      { id: 'a', kind: 'image', x: 10, y: 10, width: 80, height: 80, asset: 'assets/wide.png', alt: 'Wide', fit }
    ] }] })
    const dir = mkdtempSync(join(tmpdir(), 'slide-cover-'))
    const sample = async (fit: 'cover' | 'contain'): Promise<string> => {
      const deck = structuredDeckSchema.parse(slide(fit))
      const pdf = join(dir, `${fit}.pdf`)
      writeFileSync(pdf, await buildSlidePdf(deck, 'Deck', new Map([['assets/wide.png', wide]])))
      execFileSync('/opt/homebrew/bin/pdftoppm', ['-r', '24', '-png', '-f', '1', '-l', '1', pdf, join(dir, fit)])
      return execFileSync('python3', ['-c', `from PIL import Image; import sys; im=Image.open(sys.argv[1]).convert('RGB'); print('%d,%d,%d' % im.getpixel((int(im.width*0.25), int(im.height*0.12))))`, join(dir, `${fit}-1.png`)], { encoding: 'utf8' }).trim()
    }
    try {
      const [r, g] = (await sample('cover')).split(',').map(Number) as [number, number, number]
      const [cr, cg, cb] = (await sample('contain')).split(',').map(Number) as [number, number, number]
      expect(r, 'cover lets the image reach the top edge of its box').toBeGreaterThan(120)
      expect(g).toBeLessThan(80)
      expect(Math.abs(cr - 248) + Math.abs(cg - 245) + Math.abs(cb - 239), 'contain leaves the page background there').toBeLessThan(40)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 60000)

  it('embeds a slide image as a media part PowerPoint can reference', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGO4Iycnt8AGAAgTAhMGkFMNAAAAAElFTkSuQmCC', 'base64')
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [{ id: 's', layout: 'image', title: 'Picture', asset: 'assets/a.png', alt: 'A' }] })
    const files = readZipArchive(await buildSlidePptx(deck, new Map([['assets/a.png', png]])))
    const media = [...files.keys()].filter((name) => /^ppt\/media\/.+\.png$/.test(name))
    expect(media).toHaveLength(1)
    expect(files.get('ppt/slides/slide1.xml')!.toString()).toMatch(/r:embed="rId\d+"/)
  })

  it('writes editable text, shapes, tables, charts and notes', async () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [
      { id: 's1', layout: 'custom', notes: 'Speaker notes', elements: [
        { id: 'a', kind: 'text', x: 5, y: 5, width: 30, height: 20, text: 'Editable title' },
        { id: 'b', kind: 'shape', x: 40, y: 5, width: 20, height: 20, shape: 'ellipse' },
        { id: 'c', kind: 'table', x: 5, y: 30, width: 35, height: 30, headers: ['Name', 'Value'], rows: [['First', '2']] },
        { id: 'd', kind: 'chart', x: 45, y: 30, width: 40, height: 30, data: [{ label: 'First', value: 2 }] }
      ] }
    ] })
    const files = readZipArchive(await buildSlidePptx(deck, new Map()))
    const slide = files.get('ppt/slides/slide1.xml')!.toString()
    expect(slide).toContain('Editable title')
    expect(slide).toContain('graphicFrame')
    expect([...files.keys()].some((name) => name.startsWith('ppt/charts/chart'))).toBe(true)
    expect(files.get('ppt/notesSlides/notesSlide1.xml')!.toString()).toContain('Speaker notes')
    expect(files.get('ppt/slides/_rels/slide1.xml.rels')!.toString()).toContain('notesSlide')
  })
})
