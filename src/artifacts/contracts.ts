// An artifact is a typed, versioned object a person and an agent both edit: a document, a deck, a
// sheet, a design canvas, a data card, a whiteboard or a web page. It lives in the shared artifact
// store, never in a project folder, and is not a file in the files vault.
import { z } from 'zod'

export const ARTIFACT_TYPE_NAMES = ['doc', 'slides', 'sheet', 'design', 'data', 'whiteboard', 'web'] as const
export const artifactTypeSchema = z.enum(ARTIFACT_TYPE_NAMES)
export type ArtifactType = z.infer<typeof artifactTypeSchema>

/** One text content file may hold at most this many bytes. */
export const ARTIFACT_TEXT_MAX = 5 * 1024 * 1024
/** One binary asset (an image in a document, for example) may hold at most this many bytes. */
export const ARTIFACT_ASSET_MAX = 20 * 1024 * 1024
/** All files of one revision together. */
export const ARTIFACT_TOTAL_MAX = 100 * 1024 * 1024
export const ARTIFACT_FILES_MAX = 500
export const ARTIFACT_TITLE_MAX = 200
/** Revisions kept per artifact; older ones are dropped and their unreferenced blobs removed. */
export const ARTIFACT_REVISIONS_KEPT = 200
export const ARTIFACT_COMMENT_MAX = 8_000
/** A page of one content file for a model tool reply. */
export const ARTIFACT_READ_PAGE = 40_000

export const artifactAuthorSchema = z.object({
  kind: z.enum(['person', 'agent']),
  /** The run that wrote it, for an agent. */
  runId: z.string().nullable().optional(),
  name: z.string().nullable().optional()
})
export type ArtifactAuthor = z.infer<typeof artifactAuthorSchema>

export const artifactFileEntrySchema = z.object({
  /** Relative path inside the artifact, with `/` separators. */
  path: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().nonnegative(),
  text: z.boolean()
})
export type ArtifactFileEntry = z.infer<typeof artifactFileEntrySchema>

export const artifactRevisionSchema = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  parent: z.string().nullable(),
  createdAt: z.string(),
  author: artifactAuthorSchema,
  message: z.string().nullable(),
  files: z.array(artifactFileEntrySchema)
})
export type ArtifactRevision = z.infer<typeof artifactRevisionSchema>

export const artifactOriginSchema = z.object({
  sessionId: z.string().nullable(),
  runId: z.string().nullable(),
  agentId: z.string().nullable(),
  projectId: z.string().nullable()
})
export type ArtifactOrigin = z.infer<typeof artifactOriginSchema>

export const artifactRecordSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  type: artifactTypeSchema,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The head revision. */
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  revisions: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  /** Plain text shown on a card and in a terminal list. Derived from the head revision. */
  preview: z.string(),
  origin: artifactOriginSchema,
  /** Sessions that created or changed it. */
  sessionIds: z.array(z.string()),
  /** Always `local` until a remote store exists; kept so records do not change shape then. */
  owner: z.string(),
  sharedWith: z.array(z.string()),
  openComments: z.number().int().nonnegative()
})
export type ArtifactRecord = z.infer<typeof artifactRecordSchema>

export const artifactFileSchema = z.object({
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  /** UTF-8 content of a text file; null for a binary asset. */
  text: z.string().nullable(),
  /** Base64 content of a binary asset; null for a text file. */
  data: z.string().nullable()
})
export type ArtifactFile = z.infer<typeof artifactFileSchema>

export const artifactReadSchema = z.object({
  artifact: artifactRecordSchema,
  revision: z.string(),
  files: z.array(artifactFileSchema)
})
export type ArtifactRead = z.infer<typeof artifactReadSchema>

/** Where a comment points. Every field is plain data a host or an agent can read. */
export const artifactAnchorSchema = z.object({
  /** The content file, such as `doc.md` or `slides/3.html`. */
  path: z.string().max(400).optional(),
  /** The text the person selected or the element's text. */
  quote: z.string().max(4_000).optional(),
  /** A type-specific locator: a CSS selector, a cell range such as `Sheet1!B2:C4`, a frame or shape id. */
  target: z.string().max(1_000).optional(),
  label: z.string().max(200).optional()
})
export type ArtifactAnchor = z.infer<typeof artifactAnchorSchema>

export const artifactCommentSchema = z.object({
  id: z.string(),
  /** The first comment of the thread; null on the first comment itself. */
  threadId: z.string().nullable(),
  createdAt: z.string(),
  author: artifactAuthorSchema,
  text: z.string(),
  anchor: artifactAnchorSchema.nullable(),
  revision: z.string().nullable(),
  resolved: z.boolean()
})
export type ArtifactComment = z.infer<typeof artifactCommentSchema>

export const artifactExportSchema = z.object({
  name: z.string(),
  mimeType: z.string(),
  bytes: z.number().int().nonnegative(),
  /** Base64 content, when no destination path was given. */
  data: z.string().nullable(),
  /** Where the export was written, when a destination path was given. */
  path: z.string().nullable()
})
export type ArtifactExport = z.infer<typeof artifactExportSchema>

/** What a caller passes to write a file: text, or base64 for a binary asset. */
export interface ArtifactFileInput {
  path: string
  text?: string
  data?: string
}

export interface ArtifactListQuery {
  type?: ArtifactType | null
  query?: string | null
  sessionId?: string | null
  limit?: number | null
}

export interface ArtifactCommit {
  /** Files to add or replace. */
  files?: readonly ArtifactFileInput[]
  /** Paths to delete. */
  remove?: readonly string[]
  /** When true, `files` is the complete content and every other file is dropped. */
  replace?: boolean
  /** The head the caller edited from. A different head is a conflict, never a silent overwrite. */
  expectedRevision?: string | null
  author: ArtifactAuthor
  message?: string | null
  sessionId?: string | null
}
