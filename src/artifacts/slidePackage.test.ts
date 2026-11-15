import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { readZipArchive } from '../office/ooxml'
import { buildSlidePptx } from './slideExport'
import { structuredDeckSchema } from './slideSpec'

const DECK = structuredDeckSchema.parse({ version: 1, theme: 'forest', slides: [
  { id: 's1', layout: 'cover', title: 'Integrity cover', subtitle: 'Subtitle', notes: 'First note' },
  { id: 's2', layout: 'points', title: 'Points & <tags>', points: ['One "quoted"', 'Two'], notes: 'Second note' },
  { id: 's3', layout: 'table', title: 'Table', headers: ['A', 'B'], rows: [['1', '2']] },
  { id: 's4', layout: 'chart', title: 'Chart', data: [{ label: 'North', value: 3 }] },
  { id: 's5', layout: 'custom', elements: [
    { id: 't', kind: 'text', x: 5, y: 5, width: 40, height: 15, text: 'Text', role: 'title' },
    { id: 'sh', kind: 'shape', x: 50, y: 5, width: 20, height: 20, shape: 'ellipse' }
  ] }
] })

const XML_PART = /\.(xml|rels)$/

describe('PowerPoint package integrity', () => {
  it('keeps every part well-formed and every relationship resolvable', async () => {
    const files = readZipArchive(await buildSlidePptx(DECK, new Map()))
    const names = new Set(files.keys())
    expect(names.has('[Content_Types].xml')).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), 'pptx-parts-'))
    try {
      // libxml2 parses every part: this is independent of the writer and of our own reader.
      for (const [name, data] of files) {
        if (!XML_PART.test(name)) continue
        const path = join(dir, name.replace(/\//g, '_'))
        writeFileSync(path, data)
        const result = execFileSync('/usr/bin/xmllint', ['--noout', '--nonet', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        expect(result.trim(), `${name} is well-formed`).toBe('')
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }

    // Every relationship target exists beside its source part.
    for (const [name, data] of files) {
      if (!name.endsWith('.rels')) continue
      const base = name === '_rels/.rels' ? '' : name.replace(/_rels\/([^/]+)\.rels$/, '')
      for (const match of data.toString('utf8').matchAll(/Target="([^"]+)"/g)) {
        const target = match[1]!
        if (/^https?:|^mailto:/.test(target)) continue
        const parts = (target.startsWith('/') ? target.slice(1) : `${base}${target}`).split('/')
        const normalized: string[] = []
        for (const part of parts) {
          if (part === '..') normalized.pop()
          else if (part !== '.') normalized.push(part)
        }
        expect(names.has(normalized.join('/')), `${name} → ${normalized.join('/')}`).toBe(true)
      }
    }

    const presentation = files.get('ppt/presentation.xml')!.toString('utf8')
    expect([...presentation.matchAll(/<p:sldId\b/g)]).toHaveLength(DECK.slides.length)
    expect([...names].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toHaveLength(DECK.slides.length)
    expect([...names].filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))).toHaveLength(DECK.slides.length)
    const notes = [...names].filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)).map((name) => files.get(name)!.toString('utf8')).join('\n')
    expect(notes).toContain('First note')
    expect(notes).toContain('Second note')
    // Text with markup characters survives escaping and stays readable as a text run.
    expect(files.get('ppt/slides/slide2.xml')!.toString('utf8')).toContain('Points &amp; &lt;tags&gt;')
  })

  it.skipIf(!existsSync('/opt/homebrew/bin/soffice'))('converts to PDF with one page per slide', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-integrity-'))
    try {
      const path = join(dir, 'deck.pptx')
      writeFileSync(path, await buildSlidePptx(DECK, new Map()))
      execFileSync('/opt/homebrew/bin/soffice', [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--convert-to', 'pdf', '--outdir', dir, path], { encoding: 'utf8', timeout: 60000 })
      const pdf = join(dir, 'deck.pdf')
      expect(existsSync(pdf)).toBe(true)
      expect(execFileSync('/opt/homebrew/bin/pdfinfo', [pdf], { encoding: 'utf8' })).toMatch(/Pages:\s+5/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 60000)
})
