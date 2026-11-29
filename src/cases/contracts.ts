// A case is a person's note about one conversation, the settled runs behind it, and a frozen
// digest of what the agent was told and what it did. The run records stay canonical; a case is
// evidence for a later sweep, never an instruction to an agent.
import { z } from 'zod'

/** A note longer than this is refused; a case is a judgement, not a transcript pasted in. */
export const CASE_NOTE_MAX = 20_000
/** The rendered transcript and context kept with one case. The full run record stays in runs/. */
export const CASE_TRANSCRIPT_MAX = 120_000
/** A page of a transcript for one model tool reply. */
export const CASE_READ_PAGE = 40_000
/** The most cases one list returns. */
export const CASE_LIST_MAX = 200
/** The most runs one case keeps. Older runs stay in the run store. */
export const CASE_RUN_MAX = 100

export const caseSectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  size: z.number().int().nonnegative(),
  cut: z.boolean()
})
export type CaseSection = z.infer<typeof caseSectionSchema>

export const caseRefusalSchema = z.object({
  type: z.string(),
  code: z.string().nullable(),
  reason: z.string(),
  at: z.string(),
  sequence: z.number().int()
})
export type CaseRefusal = z.infer<typeof caseRefusalSchema>

export const caseRunSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: z.string(),
  stop: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  variantScope: z.string().nullable(),
  variantVersion: z.string().nullable(),
  workingDirectory: z.string().nullable(),
  trigger: z.string().nullable(),
  sections: z.array(caseSectionSchema),
  tools: z.array(z.string()).nullable(),
  contributions: z.array(z.string()).nullable(),
  request: z.string(),
  lastReply: z.string(),
  refusals: z.array(caseRefusalSchema),
  chars: z.number().int().nonnegative()
})
export type CaseRun = z.infer<typeof caseRunSchema>

const checkName = z.string().trim().min(1).max(120)
const checkText = z.string().trim().min(1).max(4_000)
export const caseChecksSchema = z.array(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('command'), name: checkName, command: checkText }),
  z.object({ kind: z.literal('file'), name: checkName, path: checkText, pattern: checkText.optional() }),
  z.object({ kind: z.literal('rubric'), name: checkName, question: checkText })
])).max(30)
export type CaseCheck = z.infer<typeof caseChecksSchema>[number]

export const caseRevisionSchema = z.object({
  caseId: z.string(), version: z.number().int().positive(), createdAt: z.string(), checks: caseChecksSchema,
  replay: z.object({
    runId: z.string(), request: z.string(), attachmentCount: z.number().int().nonnegative(),
    snapshot: z.object({ kind: z.literal('git-snapshot'), repo: z.string(), commit: z.string().regex(/^[0-9a-f]{40,64}$/), omitted: z.number().int().nonnegative().optional() }).nullable()
  }).nullable()
})
export type CaseRevision = z.infer<typeof caseRevisionSchema>

export const caseRecordSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  title: z.string(),
  note: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  projectId: z.string().nullable(),
  projectSlug: z.string().nullable(),
  projectName: z.string().nullable(),
  workingDirectory: z.string().nullable(),
  sessionId: z.string().nullable(),
  nativeSessionId: z.string().nullable(),
  runs: z.array(caseRunSchema),
  /** A reply was still running when the case was saved; it is not part of the digest. */
  runningExcluded: z.boolean(),
  /** The transcript or context was cut to the case budget. */
  truncated: z.boolean(),
  chars: z.number().int().nonnegative()
})
export type CaseRecord = z.infer<typeof caseRecordSchema>

export const caseSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  note: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
  projectId: z.string().nullable(),
  projectSlug: z.string().nullable(),
  projectName: z.string().nullable(),
  workingDirectory: z.string().nullable(),
  sessionId: z.string().nullable(),
  nativeSessionId: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  lastStatus: z.string().nullable(),
  lastStop: z.string().nullable(),
  chars: z.number().int().nonnegative()
})
export type CaseSummary = z.infer<typeof caseSummarySchema>

export const caseReadSchema = z.object({
  case: caseRecordSchema,
  transcript: z.string(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable()
})
export type CaseRead = z.infer<typeof caseReadSchema>

export const caseSaveInputSchema = z.object({
  note: z.string(),
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  nativeSessionId: z.string().optional()
})
export type CaseSaveInput = z.infer<typeof caseSaveInputSchema>

export interface CaseSaveResult {
  case: CaseRecord
  /** A reply was still running and is not part of the case. */
  runningExcluded: boolean
}
