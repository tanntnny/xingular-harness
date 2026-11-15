// Deterministic zero-dependency OOXML (.docx, .xlsx, .pptx) reader and writer using Node's
// built-in `node:zlib` so Office tools work identically in the standalone terminal and the App.
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function createZipArchive(entries: ReadonlyArray<{ name: string; data: string | Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawData = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data
    const compressed = deflateRawSync(rawData)
    const crc = crc32(rawData)

    const localHeader = Buffer.alloc(30 + nameBuf.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(8, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0x21, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(rawData.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    nameBuf.copy(localHeader, 30)

    const centralHeader = Buffer.alloc(46 + nameBuf.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0x21, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(rawData.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)
    nameBuf.copy(centralHeader, 46)

    localParts.push(localHeader, compressed)
    centralParts.push(centralHeader)
    offset += localHeader.length + compressed.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

export function readZipArchive(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  let eocdOffset = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('Not a valid ZIP/OOXML archive.')
  const entryCount = zip.readUInt16LE(eocdOffset + 10)
  let cdOffset = zip.readUInt32LE(eocdOffset + 16)

  for (let i = 0; i < entryCount; i++) {
    if (cdOffset + 46 > zip.length || zip.readUInt32LE(cdOffset) !== 0x02014b50) break
    const method = zip.readUInt16LE(cdOffset + 10)
    const compressedSize = zip.readUInt32LE(cdOffset + 20)
    const nameLen = zip.readUInt16LE(cdOffset + 28)
    const extraLen = zip.readUInt16LE(cdOffset + 30)
    const commentLen = zip.readUInt16LE(cdOffset + 32)
    const localOffset = zip.readUInt32LE(cdOffset + 42)
    const name = zip.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8')

    const localNameLen = zip.readUInt16LE(localOffset + 26)
    const localExtraLen = zip.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const raw = zip.subarray(dataStart, dataStart + compressedSize)
    if (method === 0) files.set(name, Buffer.from(raw))
    else if (method === 8) files.set(name, inflateRawSync(raw))
    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export interface DocxSectionInput {
  heading?: string
  level?: 1 | 2 | 3
  paragraphs?: string[]
  bullets?: string[]
  table?: { headers: string[]; rows: string[][] }
}

export interface DocxSpec {
  title: string
  subtitle?: string
  sections: DocxSectionInput[]
}

export function buildDocx(spec: DocxSpec): Buffer {
  const bodyParts: string[] = []
  const paragraph = (text: string, style?: string, bold = false) => {
    const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
    const rPr = bold ? '<w:rPr><w:b/></w:rPr>' : ''
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  }

  bodyParts.push(paragraph(spec.title, 'Title', true))
  if (spec.subtitle) bodyParts.push(paragraph(spec.subtitle, 'Subtitle'))

  for (const section of spec.sections) {
    if (section.heading) {
      const level = section.level ?? 1
      bodyParts.push(paragraph(section.heading, `Heading${level}`, true))
    }
    for (const p of section.paragraphs ?? []) {
      bodyParts.push(paragraph(p))
    }
    for (const b of section.bullets ?? []) {
      bodyParts.push(paragraph(`• ${b}`))
    }
    if (section.table && section.table.headers.length > 0) {
      const renderRow = (cells: string[], header = false) =>
        `<w:tr>${cells.map((cell) => `<w:tc><w:p><w:r>${header ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`
      const rowsXml = [
        renderRow(section.table.headers, true),
        ...section.table.rows.map((r) => renderRow(r, false))
      ].join('')
      bodyParts.push(`<w:tbl>${rowsXml}</w:tbl>`)
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyParts.join('')}</w:body>
</w:document>`

  return createZipArchive([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
    },
    {
      name: 'word/document.xml',
      data: documentXml
    }
  ])
}

export interface XlsxSheetInput {
  name: string
  columns?: string[]
  rows: Array<Array<string | number | boolean | null>>
}

export interface XlsxSpec {
  sheets: XlsxSheetInput[]
}

function columnLetter(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

export function buildXlsx(spec: XlsxSpec): Buffer {
  const sheets = spec.sheets.length > 0 ? spec.sheets : [{ name: 'Sheet1', rows: [] }]
  const entries: Array<{ name: string; data: string }> = []

  const overrides = sheets
    .map((_, idx) => `  <Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('\n')

  entries.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${overrides}
</Types>`
  })

  entries.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  })

  const sheetNodes = sheets
    .map((sheet, idx) => `    <sheet name="${escapeXml((sheet.name || `Sheet${idx + 1}`).slice(0, 31))}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join('\n')

  entries.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetNodes}
  </sheets>
</workbook>`
  })

  const wbRels = sheets
    .map((_, idx) => `  <Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
    .join('\n')

  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${wbRels}
</Relationships>`
  })

  sheets.forEach((sheet, idx) => {
    const allRows: Array<Array<string | number | boolean | null>> = [
      ...(sheet.columns?.length ? [sheet.columns] : []),
      ...sheet.rows
    ]
    const rowXml = allRows
      .map((row, rIdx) => {
        const rowNum = rIdx + 1
        const cells = row
          .map((cell, cIdx) => {
            const ref = `${columnLetter(cIdx)}${rowNum}`
            if (cell === null || cell === undefined || cell === '') return ''
            if (typeof cell === 'number' && Number.isFinite(cell)) {
              return `<c r="${ref}"><v>${cell}</v></c>`
            }
            if (typeof cell === 'boolean') {
              return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`
            }
            const str = String(cell)
            if (str.startsWith('=') && str.length > 1) {
              return `<c r="${ref}"><f>${escapeXml(str.slice(1))}</f></c>`
            }
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`
          })
          .filter(Boolean)
          .join('')
        return `    <row r="${rowNum}">${cells}</row>`
      })
      .join('\n')

    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
${rowXml}
  </sheetData>
</worksheet>`
    })
  })

  return createZipArchive(entries)
}

export interface PptxSlideInput {
  title: string
  subtitle?: string
  bullets?: string[]
  notes?: string
}

export interface PptxSpec {
  title?: string
  slides: PptxSlideInput[]
}

export function buildPptx(spec: PptxSpec): Buffer {
  const slides = spec.slides.length > 0 ? spec.slides : [{ title: spec.title ?? 'Slide 1', bullets: [] }]
  const entries: Array<{ name: string; data: string }> = []

  const slideOverrides = slides
    .map((_, idx) => [
      `  <Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      slides[idx]?.notes
        ? `  <Override PartName="/ppt/notesSlides/notesSlide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        : ''
    ].filter(Boolean).join('\n'))
    .join('\n')

  entries.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
${slideOverrides}
</Types>`
  })

  entries.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  })

  const slideIdLst = slides
    .map((_, idx) => `    <p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`)
    .join('\n')

  entries.push({
    name: 'ppt/presentation.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
${slideIdLst}
  </p:sldIdLst>
</p:presentation>`
  })

  const presRels = slides
    .map((_, idx) => `  <Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`)
    .join('\n')

  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${presRels}
</Relationships>`
  })

  slides.forEach((slide, idx) => {
    const lines = [
      ...(slide.subtitle ? [slide.subtitle] : []),
      ...(slide.bullets ?? [])
    ]
    const bodyParagraphs = lines
      .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join('')

    entries.push({
      name: `ppt/slides/slide${idx + 1}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:txBody>
          <a:p><a:r><a:t>${escapeXml(slide.title)}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:txBody>
          ${bodyParagraphs || '<a:p><a:r><a:t></a:t></a:r></a:p>'}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`
    })

    if (slide.notes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${idx + 1}.xml`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:txBody>
          <a:p><a:r><a:t>${escapeXml(slide.notes)}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`
      })
    }
  })

  return createZipArchive(entries)
}

export interface OfficeReadResult {
  kind: 'word' | 'workbook' | 'presentation'
  summary: string
  details: Record<string, unknown>
}

export function readOoxmlBuffer(buf: Buffer, ext: string): OfficeReadResult {
  const archive = readZipArchive(buf)
  const lower = ext.toLowerCase().replace(/^\./, '')
  if (lower === 'docx') {
    const docXml = archive.get('word/document.xml')?.toString('utf8') ?? ''
    if (!docXml) throw new Error('word/document.xml is missing from this .docx file.')
    const paragraphs: string[] = []
    for (const pMatch of docXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
      const inner = pMatch[1] ?? ''
      const texts = [...inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => unescapeXml(m[1] ?? '')).join('')
      if (texts.trim()) paragraphs.push(texts.trim())
    }
    return {
      kind: 'word',
      summary: paragraphs.join('\n\n') || '(Empty Word document)',
      details: { paragraphs }
    }
  }
  if (lower === 'xlsx') {
    const wbXml = archive.get('xl/workbook.xml')?.toString('utf8') ?? ''
    if (!wbXml) throw new Error('xl/workbook.xml is missing from this .xlsx file.')
    const sheetNames = [...wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"/g)].map((m) => unescapeXml(m[1] ?? ''))
    const sharedStringsXml = archive.get('xl/sharedStrings.xml')?.toString('utf8') ?? ''
    const sharedStrings = [...sharedStringsXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((si) =>
      [...(si[1] ?? '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1] ?? '')).join('')
    )
    const sheets: Array<{ name: string; rows: string[][] }> = []
    const summaryParts: string[] = []
    const sheetKeys = [...archive.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()
    sheetKeys.forEach((key, idx) => {
      const xml = archive.get(key)?.toString('utf8') ?? ''
      const name = sheetNames[idx] ?? `Sheet${idx + 1}`
      const rows: string[][] = []
      for (const rMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const rowCells: string[] = []
        for (const cMatch of (rMatch[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
          const attrs = cMatch[1] ?? ''
          const inner = cMatch[2] ?? ''
          const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''
          const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)?.[1]
          if (type === 'inlineStr') {
            const t = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1] ?? '')).join('')
            rowCells.push(t)
          } else if (type === 's') {
            const vIdx = Number(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? -1)
            rowCells.push(sharedStrings[vIdx] ?? '')
          } else {
            const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1]
            if (formula && v) rowCells.push(`${unescapeXml(v)} (=${unescapeXml(formula)})`)
            else if (formula) rowCells.push(`=${unescapeXml(formula)}`)
            else rowCells.push(v ? unescapeXml(v) : '')
          }
        }
        if (rowCells.length > 0) rows.push(rowCells)
      }
      sheets.push({ name, rows })
      summaryParts.push(`### ${name}\n${rows.map((r) => r.join(' | ')).join('\n')}`)
    })
    return {
      kind: 'workbook',
      summary: summaryParts.join('\n\n') || '(Empty workbook)',
      details: { sheets }
    }
  }
  if (lower === 'pptx') {
    const presXml = archive.get('ppt/presentation.xml')?.toString('utf8') ?? ''
    if (!presXml) throw new Error('ppt/presentation.xml is missing from this .pptx file.')
    const slideKeys = [...archive.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(/\d+/.exec(a)?.[0] ?? 0) - Number(/\d+/.exec(b)?.[0] ?? 0))
    const slides: Array<{ number: number; title: string; body: string[]; notes: string | null }> = []
    const summaryParts: string[] = []
    slideKeys.forEach((key, idx) => {
      const num = idx + 1
      const xml = archive.get(key)?.toString('utf8') ?? ''
      const paragraphs: string[] = []
      for (const pMatch of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
        const text = [...(pMatch[1] ?? '').matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => unescapeXml(m[1] ?? '')).join('')
        if (text.trim()) paragraphs.push(text.trim())
      }
      const notesXml = archive.get(`ppt/notesSlides/notesSlide${num}.xml`)?.toString('utf8') ?? ''
      const notesLines: string[] = []
      if (notesXml) {
        for (const pMatch of notesXml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
          const text = [...(pMatch[1] ?? '').matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => unescapeXml(m[1] ?? '')).join('')
          if (text.trim()) notesLines.push(text.trim())
        }
      }
      const title = paragraphs[0] ?? `Slide ${num}`
      const body = paragraphs.slice(1)
      const notes = notesLines.length > 0 ? notesLines.join('\n') : null
      slides.push({ number: num, title, body, notes })
      summaryParts.push(`### Slide ${num}: ${title}\n${body.map((b) => `- ${b}`).join('\n')}${notes ? `\nNotes: ${notes}` : ''}`)
    })
    return {
      kind: 'presentation',
      summary: summaryParts.join('\n\n') || '(Empty presentation)',
      details: { slides }
    }
  }
  throw new Error(`Unsupported Office extension: ${ext}`)
}
