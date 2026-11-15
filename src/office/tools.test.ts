import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OFFICE_READ, OFFICE_WRITE_DOCX, OFFICE_WRITE_PPTX, OFFICE_WRITE_XLSX, officeTools } from './tools'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-office-test-'))
  tempDirs.push(dir)
  return dir
}

describe('office-suite tools (.docx, .xlsx, .pptx round-trip and vault persistence)', () => {
  it('generates and reads back .docx, .xlsx, and .pptx documents and saves vault records', async () => {
    const dataRoot = makeTempDir()
    const cwd = makeTempDir()
    const emit = vi.fn()
    const tools = officeTools({
      dataRoot,
      cwd,
      caller: { sessionId: 'office-session-1', projectId: 'proj-office' },
      run: { emit },
      runId: 'run-office-1'
    })

    const writeDocx = tools.find((t) => t.name === OFFICE_WRITE_DOCX)!
    const writeXlsx = tools.find((t) => t.name === OFFICE_WRITE_XLSX)!
    const writePptx = tools.find((t) => t.name === OFFICE_WRITE_PPTX)!
    const readOffice = tools.find((t) => t.name === OFFICE_READ)!

    const docxResult = await writeDocx.execute({
      fileName: 'Q3-Report.docx',
      title: 'Q3 Executive Report',
      subtitle: 'Confidential',
      sections: [
        {
          heading: '1. Summary',
          paragraphs: ['Revenue grew 18% year-over-year.'],
          bullets: ['Expanded enterprise tier', 'Launched Office Suite preset']
        }
      ]
    })
    expect(typeof docxResult).toBe('object')
    expect(existsSync(join(cwd, 'Q3-Report.docx'))).toBe(true)

    const readDocx = await readOffice.execute({ path: join(cwd, 'Q3-Report.docx') })
    expect(typeof readDocx).toBe('object')
    if (typeof readDocx === 'object') {
      expect(readDocx.text).toContain('Q3 Executive Report')
      expect(readDocx.text).toContain('Revenue grew 18% year-over-year.')
    }

    const xlsxResult = await writeXlsx.execute({
      fileName: 'Budget.xlsx',
      sheets: [
        {
          name: 'Summary',
          columns: ['Department', 'Q1', 'Q2', 'Total'],
          rows: [
            ['Engineering', 120, 140, '=SUM(B2:C2)'],
            ['Design', 60, 75, '=SUM(B3:C3)']
          ]
        }
      ]
    })
    expect(typeof xlsxResult).toBe('object')
    expect(existsSync(join(cwd, 'Budget.xlsx'))).toBe(true)

    const readXlsx = await readOffice.execute({ path: join(cwd, 'Budget.xlsx') })
    expect(typeof readXlsx).toBe('object')
    if (typeof readXlsx === 'object') {
      expect(readXlsx.text).toContain('### Summary')
      expect(readXlsx.text).toContain('Engineering | 120 | 140 | =SUM(B2:C2)')
    }

    const pptxResult = await writePptx.execute({
      fileName: 'Deck.pptx',
      title: 'Strategy Deck',
      slides: [
        {
          title: 'Vision 2027',
          subtitle: 'Unified Harness Architecture',
          bullets: ['Chat + OpenUI', 'Office Studio', 'Code Engineering'],
          notes: 'Emphasize that one Harness powers all three presets.'
        }
      ]
    })
    expect(typeof pptxResult).toBe('object')
    expect(existsSync(join(cwd, 'Deck.pptx'))).toBe(true)

    const readPptx = await readOffice.execute({ path: join(cwd, 'Deck.pptx') })
    expect(typeof readPptx).toBe('object')
    if (typeof readPptx === 'object') {
      expect(readPptx.text).toContain('Slide 1: Vision 2027')
      expect(readPptx.text).toContain('Notes: Emphasize that one Harness powers all three presets.')
    }

    expect(emit).toHaveBeenCalledTimes(3)
    expect(emit.mock.calls.map((c) => c[1].kind)).toEqual(['word', 'workbook', 'presentation'])
  })
})
