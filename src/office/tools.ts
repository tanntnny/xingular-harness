// Office Suite tools: read and generate Word (.docx), Excel (.xlsx), and PowerPoint (.pptx)
// documents, saving generated artifacts in the vault and emitting `artifact.added` run events.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import type { CallerContext } from '../core/caller'
import type { ActiveRun } from '../sessions/registry'
import type { ToolSpec } from '../tools/types'
import { buildDocx, buildPptx, buildXlsx, readOoxmlBuffer, type DocxSectionInput, type PptxSlideInput, type XlsxSheetInput } from './ooxml'
import { saveVaultArtifact } from './vault'

export const OFFICE_READ = 'office_read'
export const OFFICE_WRITE_DOCX = 'office_write_docx'
export const OFFICE_WRITE_XLSX = 'office_write_xlsx'
export const OFFICE_WRITE_PPTX = 'office_write_pptx'

export const OFFICE_TOOL_NAMES = [
  OFFICE_READ,
  OFFICE_WRITE_DOCX,
  OFFICE_WRITE_XLSX,
  OFFICE_WRITE_PPTX
] as const

export interface OfficeToolsContext {
  dataRoot: string
  cwd?: string
  caller: CallerContext
  run?: Pick<ActiveRun, 'emit'> | null
  runId?: string | null
}

function ensureExtension(name: string, ext: string): string {
  const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`
  return name.toLowerCase().endsWith(cleanExt) ? name : `${name}${cleanExt}`
}

export function officeTools(context: OfficeToolsContext): ToolSpec[] {
  const baseCwd = context.cwd ?? context.dataRoot

  const resolveOutputPath = (fileNameOrPath: string, defaultExt: string): string => {
    const withExt = ensureExtension(fileNameOrPath.trim() || `document.${defaultExt}`, defaultExt)
    return isAbsolute(withExt) ? withExt : resolve(baseCwd, withExt)
  }

  return [
    {
      name: OFFICE_READ,
      label: 'Read Office document (.docx, .xlsx, .pptx)',
      description:
        'Read the structured contents of a Word (.docx), Excel (.xlsx), or PowerPoint (.pptx) document: ' +
        'paragraphs and tables from .docx, sheets and cell values/formulas from .xlsx, or slide titles, bullets, and speaker notes from .pptx.',
      readOnly: true,
      planModeSafe: () => true,
      parameters: (Type) =>
        Type.Object({
          path: Type.String({ description: 'Path to the .docx, .xlsx, or .pptx file to read' })
        }),
      execute: async (input) => {
        const rawPath = typeof input.path === 'string' ? input.path.trim() : ''
        if (!rawPath) return 'Provide a path to a .docx, .xlsx, or .pptx file.'
        const target = isAbsolute(rawPath) ? rawPath : resolve(baseCwd, rawPath)
        if (!existsSync(target)) return `File not found: ${target}`
        const ext = extname(target).replace(/^\./, '').toLowerCase()
        if (!['docx', 'xlsx', 'pptx'].includes(ext)) {
          return `Unsupported file extension ".${ext}". office_read supports .docx, .xlsx, and .pptx.`
        }
        try {
          const parsed = readOoxmlBuffer(readFileSync(target), ext)
          return {
            text: parsed.summary,
            details: parsed.details
          }
        } catch (error) {
          return `Could not read ${target}: ${error instanceof Error ? error.message : String(error)}`
        }
      }
    },
    {
      name: OFFICE_WRITE_DOCX,
      label: 'Create Word document (.docx)',
      description:
        'Generate a formatted Word (.docx) document with a title, optional subtitle, and structured sections (headings, paragraphs, bullet lists, and tables). ' +
        'Saves the document in the working folder and the curated Artifacts vault.',
      parameters: (Type) =>
        Type.Object({
          fileName: Type.String({ description: 'File name or path for the .docx document (e.g. "Q3-Executive-Memo.docx")' }),
          title: Type.String({ description: 'Document title' }),
          subtitle: Type.Optional(Type.String({ description: 'Optional document subtitle' })),
          sections: Type.Array(
            Type.Object({
              heading: Type.Optional(Type.String({ description: 'Section heading' })),
              level: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)])),
              paragraphs: Type.Optional(Type.Array(Type.String())),
              bullets: Type.Optional(Type.Array(Type.String())),
              table: Type.Optional(
                Type.Object({
                  headers: Type.Array(Type.String()),
                  rows: Type.Array(Type.Array(Type.String()))
                })
              )
            })
          )
        }),
      execute: async (input) => {
        const fileName = ensureExtension(typeof input.fileName === 'string' ? input.fileName : 'Document.docx', 'docx')
        const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : fileName
        const subtitle = typeof input.subtitle === 'string' ? input.subtitle : undefined
        const sections = Array.isArray(input.sections) ? (input.sections as DocxSectionInput[]) : []
        const bytes = buildDocx({ title, subtitle, sections })
        const outPath = resolveOutputPath(fileName, 'docx')
        try {
          mkdirSync(dirname(outPath), { recursive: true })
          writeFileSync(outPath, bytes)
        } catch {
          // Vault storage below still succeeds even if cwd is read-only.
        }
        const vaultFile = saveVaultArtifact({
          dataRoot: context.dataRoot,
          name: fileName,
          kind: 'word',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          extension: 'docx',
          bytes,
          preset: 'office',
          sessionId: context.caller.sessionId ?? null,
          agentId: context.caller.agentId ?? null,
          projectId: context.caller.projectId ?? null,
          runId: context.runId ?? context.caller.runId ?? null
        })
        context.run?.emit('artifact.added', {
          artifactId: vaultFile.fileId,
          name: vaultFile.name,
          kind: 'word',
          preset: 'office',
          file: {
            fileId: vaultFile.fileId,
            revision: vaultFile.revision,
            name: vaultFile.name,
            kind: vaultFile.kind,
            sizeBytes: vaultFile.bytes
          }
        })
        return {
          text: `Created Word document "${vaultFile.name}" (${sections.length} section${sections.length === 1 ? '' : 's'}, ${bytes.length} bytes) at ${outPath}.`,
          details: { file: vaultFile, path: outPath }
        }
      }
    },
    {
      name: OFFICE_WRITE_XLSX,
      label: 'Create Excel workbook (.xlsx)',
      description:
        'Generate an Excel (.xlsx) workbook with one or more named worksheets, column headers, typed cell values (strings, numbers, booleans), and Excel formulas (cells starting with "=", such as "=SUM(B2:B10)"). ' +
        'Saves the workbook in the working folder and the curated Artifacts vault.',
      parameters: (Type) =>
        Type.Object({
          fileName: Type.String({ description: 'File name or path for the .xlsx workbook (e.g. "Financial-Model.xlsx")' }),
          sheets: Type.Array(
            Type.Object({
              name: Type.String({ description: 'Worksheet tab name (max 31 chars)' }),
              columns: Type.Optional(Type.Array(Type.String({ description: 'Header column names' }))),
              rows: Type.Array(
                Type.Array(
                  Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()])
                ),
                { description: 'Rows of cell values; prefix formulas with "=" (e.g. "=SUM(B2:B5)")' }
              )
            })
          )
        }),
      execute: async (input) => {
        const fileName = ensureExtension(typeof input.fileName === 'string' ? input.fileName : 'Workbook.xlsx', 'xlsx')
        const sheets = Array.isArray(input.sheets) ? (input.sheets as XlsxSheetInput[]) : []
        if (sheets.length === 0) return 'Provide at least one worksheet in sheets.'
        const bytes = buildXlsx({ sheets })
        const outPath = resolveOutputPath(fileName, 'xlsx')
        try {
          mkdirSync(dirname(outPath), { recursive: true })
          writeFileSync(outPath, bytes)
        } catch {
          // Vault storage below still succeeds.
        }
        const vaultFile = saveVaultArtifact({
          dataRoot: context.dataRoot,
          name: fileName,
          kind: 'workbook',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          extension: 'xlsx',
          bytes,
          preset: 'office',
          sessionId: context.caller.sessionId ?? null,
          agentId: context.caller.agentId ?? null,
          projectId: context.caller.projectId ?? null,
          runId: context.runId ?? context.caller.runId ?? null
        })
        context.run?.emit('artifact.added', {
          artifactId: vaultFile.fileId,
          name: vaultFile.name,
          kind: 'workbook',
          preset: 'office',
          file: {
            fileId: vaultFile.fileId,
            revision: vaultFile.revision,
            name: vaultFile.name,
            kind: vaultFile.kind,
            sizeBytes: vaultFile.bytes
          }
        })
        return {
          text: `Created Excel workbook "${vaultFile.name}" (${sheets.length} sheet${sheets.length === 1 ? '' : 's'}: ${sheets.map((s) => s.name).join(', ')}, ${bytes.length} bytes) at ${outPath}.`,
          details: { file: vaultFile, path: outPath }
        }
      }
    },
    {
      name: OFFICE_WRITE_PPTX,
      label: 'Create PowerPoint presentation (.pptx)',
      description:
        'Generate a PowerPoint (.pptx) presentation deck with structured slides (title, optional subtitle, bullet points, and speaker notes). ' +
        'Saves the presentation in the working folder and the curated Artifacts vault.',
      parameters: (Type) =>
        Type.Object({
          fileName: Type.String({ description: 'File name or path for the .pptx deck (e.g. "Board-Update.pptx")' }),
          title: Type.Optional(Type.String({ description: 'Presentation title' })),
          slides: Type.Array(
            Type.Object({
              title: Type.String({ description: 'Slide title' }),
              subtitle: Type.Optional(Type.String({ description: 'Optional slide subtitle' })),
              bullets: Type.Optional(Type.Array(Type.String({ description: 'Slide bullet points' }))),
              notes: Type.Optional(Type.String({ description: 'Speaker notes for this slide' }))
            })
          )
        }),
      execute: async (input) => {
        const fileName = ensureExtension(typeof input.fileName === 'string' ? input.fileName : 'Presentation.pptx', 'pptx')
        const slides = Array.isArray(input.slides) ? (input.slides as PptxSlideInput[]) : []
        if (slides.length === 0) return 'Provide at least one slide in slides.'
        const bytes = buildPptx({ title: typeof input.title === 'string' ? input.title : undefined, slides })
        const outPath = resolveOutputPath(fileName, 'pptx')
        try {
          mkdirSync(dirname(outPath), { recursive: true })
          writeFileSync(outPath, bytes)
        } catch {
          // Vault storage below still succeeds.
        }
        const vaultFile = saveVaultArtifact({
          dataRoot: context.dataRoot,
          name: fileName,
          kind: 'presentation',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          extension: 'pptx',
          bytes,
          preset: 'office',
          sessionId: context.caller.sessionId ?? null,
          agentId: context.caller.agentId ?? null,
          projectId: context.caller.projectId ?? null,
          runId: context.runId ?? context.caller.runId ?? null
        })
        context.run?.emit('artifact.added', {
          artifactId: vaultFile.fileId,
          name: vaultFile.name,
          kind: 'presentation',
          preset: 'office',
          file: {
            fileId: vaultFile.fileId,
            revision: vaultFile.revision,
            name: vaultFile.name,
            kind: vaultFile.kind,
            sizeBytes: vaultFile.bytes
          }
        })
        return {
          text: `Created PowerPoint presentation "${vaultFile.name}" (${slides.length} slide${slides.length === 1 ? '' : 's'}, ${bytes.length} bytes) at ${outPath}.`,
          details: { file: vaultFile, path: outPath }
        }
      }
    }
  ]
}
