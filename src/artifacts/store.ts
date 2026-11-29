// The shared artifact store. Every caller (server methods, model tools, the terminal) goes through
// the `ArtifactStore` interface, so a remote store can replace the local one without changing them.
//
// Local layout, all under `<data root>/artifact-store/<id>/` (see `../reviewable/folder`):
//   artifact.json          the record: type, title, head revision, origin, preview
//   revisions/<rev>.json   one immutable manifest per revision: its files by content hash
//   blobs/<sha256>         file contents, shared by every revision that holds them
//   comments.json          the comment threads
import { mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import { invalid, notFound } from '../core/errors'
import { newId, now } from '../core/fs'
import { BLANK_REVISION, cleanTitle, ReviewableFolder } from '../reviewable/folder'
import {
  ARTIFACT_TITLE_MAX, artifactRecordSchema,
  type ArtifactAnchor, type ArtifactAuthor, type ArtifactComment, type ArtifactCommit, type ArtifactExport, type ArtifactFileInput,
  type ArtifactListQuery, type ArtifactOrigin, type ArtifactRead, type ArtifactRecord, type ArtifactRevision, type ArtifactType
} from './contracts'

export interface ArtifactCreate {
  type: ArtifactType
  title: string
  /** Initial content; the type's empty template when omitted. */
  files?: readonly ArtifactFileInput[]
  author: ArtifactAuthor
  origin?: Partial<ArtifactOrigin>
}

export interface ArtifactCommentInput {
  text: string
  author: ArtifactAuthor
  anchor?: ArtifactAnchor | null
  /** Reply to this comment's thread. */
  threadId?: string | null
}

export interface ArtifactStore {
  list(query?: ArtifactListQuery): Promise<ArtifactRecord[]>
  get(id: string): Promise<ArtifactRecord>
  /** The files of a revision (the head by default); `paths` narrows them. */
  read(id: string, options?: { revision?: string | null; paths?: readonly string[] | null }): Promise<ArtifactRead>
  create(input: ArtifactCreate): Promise<ArtifactRecord>
  commit(id: string, change: ArtifactCommit): Promise<ArtifactRecord>
  rename(id: string, title: string): Promise<ArtifactRecord>
  duplicate(id: string, author: ArtifactAuthor): Promise<ArtifactRecord>
  remove(id: string): Promise<{ id: string }>
  revisions(id: string): Promise<ArtifactRevision[]>
  restore(id: string, revision: string, author: ArtifactAuthor): Promise<ArtifactRecord>
  /**
   * Saves content kept in an earlier format of its type in the current one, as a new revision; the
   * earlier revisions stay. The record as it is when there is nothing to convert.
   */
  upgrade(id: string, author: ArtifactAuthor): Promise<ArtifactRecord>
  /** The whole artifact as plain text, for a terminal or a model. */
  digest(id: string, revision?: string | null): Promise<{ artifact: ArtifactRecord; text: string }>
  /** A small picture of a revision (the head by default), for a card; null for a type that has none. */
  preview(id: string, revision?: string | null): Promise<{ revision: string; mimeType: string; data: string } | null>
  export(id: string, format: string, destination?: string | null): Promise<ArtifactExport>
  comments(id: string): Promise<ArtifactComment[]>
  comment(id: string, input: ArtifactCommentInput): Promise<ArtifactComment>
  resolveComment(id: string, commentId: string, resolved: boolean): Promise<ArtifactComment>
  /**
   * Sets the record's `sharedWith` mirror of its share links. Only the share service writes it; it
   * makes no revision and keeps `updatedAt`.
   */
  setSharedWith(id: string, sharedWith: readonly string[]): Promise<ArtifactRecord>
}

const WORDS = { a: 'An artifact', the: 'this artifact', label: 'Artifact' }

export class LocalArtifactStore implements ArtifactStore {
  private readonly folder: ReviewableFolder<ArtifactRecord>

  constructor(private readonly rootOf: () => string, private readonly onChange: (id: string) => void = () => undefined) {
    this.folder = new ReviewableFolder({ base: () => join(this.rootOf(), 'artifact-store'), recordFile: 'artifact.json', schema: artifactRecordSchema, words: WORDS, onChange })
  }

  async list(query: ArtifactListQuery = {}): Promise<ArtifactRecord[]> {
    const wanted = query.query?.trim().toLowerCase() || null
    const limit = Math.max(1, Math.min(1000, Math.floor(query.limit ?? 1000)))
    return this.folder.records()
      .filter((record) => !query.type || record.type === query.type)
      .filter((record) => !query.sessionId || record.sessionIds.includes(query.sessionId))
      .filter((record) => !wanted || record.title.toLowerCase().includes(wanted) || record.preview.toLowerCase().includes(wanted))
      .slice(0, limit)
  }

  async get(id: string): Promise<ArtifactRecord> {
    return this.folder.record(id)
  }

  async read(id: string, options: { revision?: string | null; paths?: readonly string[] | null } = {}): Promise<ArtifactRead> {
    const read = await this.folder.read(id, options)
    return { artifact: read.record, revision: read.revision, files: read.files }
  }

  async create(input: ArtifactCreate): Promise<ArtifactRecord> {
    const stamp = now()
    const origin: ArtifactOrigin = { sessionId: input.origin?.sessionId ?? null, runId: input.origin?.runId ?? null, agentId: input.origin?.agentId ?? null, projectId: input.origin?.projectId ?? null }
    const blank: ArtifactRecord = { version: 1, id: newId(), type: input.type, title: cleanTitle(input.title, WORDS.a), createdAt: stamp, updatedAt: stamp, revision: BLANK_REVISION, revisions: 1, bytes: 0, preview: '', origin, sessionIds: [], owner: 'local', sharedWith: [], openComments: 0 }
    return this.folder.create(blank, input.files, input.author, origin.sessionId)
  }

  async commit(id: string, change: ArtifactCommit): Promise<ArtifactRecord> {
    return this.folder.commit(id, change)
  }

  async rename(id: string, title: string): Promise<ArtifactRecord> {
    return this.folder.rename(id, title)
  }

  async duplicate(id: string, author: ArtifactAuthor): Promise<ArtifactRecord> {
    const source = await this.read(id)
    return this.create({
      type: source.artifact.type,
      title: `${source.artifact.title} (Copy)`.slice(0, ARTIFACT_TITLE_MAX),
      files: source.files.map((file) => (file.text !== null ? { path: file.path, text: file.text } : { path: file.path, data: file.data ?? '' })),
      author,
      origin: { projectId: source.artifact.origin.projectId }
    })
  }

  async remove(id: string): Promise<{ id: string }> {
    const record = this.folder.record(id)
    const trash = join(this.rootOf(), 'trash', 'artifacts')
    mkdirSync(trash, { recursive: true })
    renameSync(this.folder.dir(record.id), join(trash, `${record.id}-${now().replace(/[:.]/g, '-')}`))
    this.onChange(record.id)
    return { id: record.id }
  }

  async revisions(id: string): Promise<ArtifactRevision[]> {
    return this.folder.revisions(id)
  }

  async restore(id: string, revision: string, author: ArtifactAuthor): Promise<ArtifactRecord> {
    return this.folder.restore(id, revision, author)
  }

  async digest(id: string, revision?: string | null): Promise<{ artifact: ArtifactRecord; text: string }> {
    const digest = await this.folder.digest(id, revision)
    return { artifact: digest.record, text: digest.text }
  }

  async preview(id: string, revision?: string | null): Promise<{ revision: string; mimeType: string; data: string } | null> {
    return this.folder.preview(id, revision)
  }

  async upgrade(id: string, author: ArtifactAuthor): Promise<ArtifactRecord> {
    return this.folder.upgrade(id, author)
  }

  async export(id: string, format: string, destination?: string | null): Promise<ArtifactExport> {
    return this.folder.export(id, format, destination)
  }

  async comments(id: string): Promise<ArtifactComment[]> {
    return this.folder.comments(id)
  }

  async comment(id: string, input: ArtifactCommentInput): Promise<ArtifactComment> {
    return this.folder.comment(id, input)
  }

  async resolveComment(id: string, commentId: string, resolved: boolean): Promise<ArtifactComment> {
    return this.folder.resolveComment(id, commentId, resolved)
  }

  async setSharedWith(id: string, sharedWith: readonly string[]): Promise<ArtifactRecord> {
    return this.folder.changeOf(id, async () => {
      const record = this.folder.record(id)
      const next = [...new Set(sharedWith)].sort()
      if (next.length === record.sharedWith.length && next.every((entry, index) => entry === record.sharedWith[index])) return record
      const updated = { ...record, sharedWith: next }
      this.folder.saveRecord(updated)
      this.onChange(record.id)
      return updated
    })
  }
}

/** Resolves an exact id or an unambiguous prefix, for a terminal command. */
export async function findArtifact(store: ArtifactStore, idOrPrefix: string): Promise<ArtifactRecord> {
  const wanted = idOrPrefix.trim()
  if (!wanted) throw invalid('Give an artifact id. /artifacts shows them.')
  try {
    return await store.get(wanted)
  } catch {
    const matches = (await store.list()).filter((record) => record.id.startsWith(wanted))
    if (!matches.length) throw notFound('Artifact')
    if (matches.length > 1) throw invalid(`The prefix ${wanted} matches ${matches.length} artifacts. Use more of the id.`)
    return matches[0]!
  }
}
