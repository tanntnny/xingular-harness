// A folder of reviewable objects: typed content kept as immutable, content-addressed revisions,
// with anchored comment threads. The artifact store and the plan-draft store are both built on it;
// it names neither and holds no rule about who may change what.
//
// Layout of one object, under `<base>/<id>/`:
//   <recordFile>           the record: type, title, head revision, preview, counts
//   revisions/<rev>.json   one immutable manifest per revision: its files by content hash
//   blobs/<sha256>         file contents, shared by every revision that holds them
//   comments.json          the comment threads
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { z } from 'zod'

import { HarnessError, invalid, notFound } from '../core/errors'
import { atomicWrite, isDir, newId, now, readJson, safeId, safeRelative, writeJson } from '../core/fs'
import {
  ARTIFACT_ASSET_MAX, ARTIFACT_COMMENT_MAX, ARTIFACT_FILES_MAX, ARTIFACT_REVISIONS_KEPT, ARTIFACT_TEXT_MAX, ARTIFACT_TITLE_MAX, ARTIFACT_TOTAL_MAX,
  artifactAnchorSchema, artifactCommentSchema, artifactRevisionSchema,
  type ArtifactAnchor, type ArtifactAuthor, type ArtifactComment, type ArtifactCommit, type ArtifactExport, type ArtifactFile, type ArtifactFileEntry, type ArtifactFileInput,
  type ArtifactRevision, type ArtifactType
} from '../artifacts/contracts'
import { artifactType, isTextPath, previewOf, type ArtifactContent } from '../artifacts/types'

/** The fields every reviewable record has; a store adds its own. */
export interface ReviewableRecord {
  id: string
  type: ArtifactType
  title: string
  createdAt: string
  updatedAt: string
  revision: string
  revisions: number
  bytes: number
  preview: string
  sessionIds: string[]
  openComments: number
}

export interface ReviewableRead<R> {
  record: R
  revision: string
  files: ArtifactFile[]
}

export interface ReviewableCommentInput {
  text: string
  author: ArtifactAuthor
  anchor?: ArtifactAnchor | null
  /** Reply to this comment's thread. */
  threadId?: string | null
}

export interface ReviewableFolderOptions<R extends ReviewableRecord> {
  /** The folder that holds one sub-folder per object. */
  base: () => string
  /** The record's file name inside an object's folder. */
  recordFile: string
  schema: z.ZodType<R>
  /** How messages name one object: `{ a: 'An artifact', the: 'this artifact', label: 'Artifact' }`. */
  words: { a: string; the: string; label: string }
  onChange?: (id: string) => void
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export const BLANK_REVISION = '0'.repeat(64)

export function revisionId(files: readonly ArtifactFileEntry[]): string {
  return sha256(Buffer.from(files.map((file) => `${file.path}\0${file.sha256}\n`).join(''), 'utf8'))
}

export function cleanTitle(title: string, a: string): string {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) throw invalid(`${a} needs a title.`)
  return clean.slice(0, ARTIFACT_TITLE_MAX)
}

function cleanPath(path: string): string {
  const clean = safeRelative(String(path ?? '').trim())
  if (clean.length > 240 || !/^[A-Za-z0-9._\-/ ]+$/.test(clean) || clean.split('/').some((part) => part.startsWith('.'))) {
    throw invalid(`${path} is not a usable file path. Use letters, digits, dots, dashes and / only.`)
  }
  return clean
}

function bytesOf(input: ArtifactFileInput, path: string): { bytes: Buffer; text: boolean } {
  const text = isTextPath(path)
  if (text) {
    if (typeof input.text !== 'string') throw invalid(`${path} is a text file; pass its content as text.`)
    const bytes = Buffer.from(input.text, 'utf8')
    if (bytes.length > ARTIFACT_TEXT_MAX) throw invalid(`${path} is larger than ${ARTIFACT_TEXT_MAX / (1024 * 1024)} MiB.`)
    return { bytes, text }
  }
  if (typeof input.data !== 'string') throw invalid(`${path} is a binary asset; pass its content as base64 data. Text content uses .md, .html, .css, .js, .json, .csv, .txt, .svg or .excalidraw.`)
  const bytes = Buffer.from(input.data, 'base64')
  if (bytes.length > ARTIFACT_ASSET_MAX) throw invalid(`${path} is larger than ${ARTIFACT_ASSET_MAX / (1024 * 1024)} MiB.`)
  return { bytes, text }
}

type Files = Map<string, { bytes: Buffer; text: boolean }>

export class ReviewableFolder<R extends ReviewableRecord> {
  /** The change each object is making; the next waits for it, so a revision is read and written whole. */
  private readonly changing = new Map<string, Promise<unknown>>()

  constructor(private readonly options: ReviewableFolderOptions<R>) {}

  /** Runs `change` after the object's earlier changes, as validating a revision may wait on its type's engine. */
  changeOf<T>(id: string, change: () => Promise<T>): Promise<T> {
    const key = safeId(id)
    const previous = this.changing.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(change)
    const tail = next.catch(() => undefined)
    this.changing.set(key, tail)
    void tail.then(() => {
      if (this.changing.get(key) === tail) this.changing.delete(key)
    })
    return next
  }

  base(): string {
    return this.options.base()
  }

  dir(id: string): string {
    return join(this.base(), safeId(id))
  }

  /** The paths one object's data occupies, for a caller that checks where it is written. */
  paths(id?: string): string[] {
    if (!id) return [this.base()]
    return [this.base(), this.dir(id), ...[this.options.recordFile, 'revisions', 'blobs', 'comments.json'].map((part) => join(this.dir(id), part))]
  }

  private changed(id: string): void {
    this.options.onChange?.(id)
  }

  /** Every folder name under the base; not every one need hold a readable record. */
  ids(): string[] {
    try {
      return readdirSync(this.base(), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
  }

  /** The readable records, newest first. */
  records(): R[] {
    const found: R[] = []
    for (const id of this.ids()) {
      try {
        found.push(this.record(id))
      } catch {
        // A folder without a readable record is not an object.
      }
    }
    return found.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
  }

  record(id: string): R {
    let value: unknown
    try {
      value = readJson<unknown>(join(this.dir(id), this.options.recordFile))
    } catch {
      value = null
    }
    const parsed = this.options.schema.safeParse(value)
    if (!parsed.success) throw notFound(this.options.words.label)
    return parsed.data
  }

  saveRecord(record: R): void {
    writeJson(join(this.dir(record.id), this.options.recordFile), record)
  }

  private manifest(id: string, revision: string): ArtifactRevision {
    if (!/^[a-f0-9]{64}$/.test(revision)) throw invalid('Invalid revision.')
    const parsed = artifactRevisionSchema.safeParse(readJson<unknown>(join(this.dir(id), 'revisions', `${revision}.json`)))
    if (!parsed.success) throw notFound('Revision')
    return parsed.data
  }

  private blob(id: string, hash: string): Buffer {
    return readFileSync(join(this.dir(id), 'blobs', hash))
  }

  private content(record: R, manifest: ArtifactRevision): ArtifactContent {
    const text = new Map<string, string>()
    const assets = new Map<string, Buffer>()
    for (const file of manifest.files) {
      const bytes = this.blob(record.id, file.sha256)
      if (file.text) text.set(file.path, bytes.toString('utf8'))
      else assets.set(file.path, bytes)
    }
    return { title: record.title, text, assets }
  }

  private allManifests(id: string): ArtifactRevision[] {
    let names: string[]
    try {
      names = readdirSync(join(this.dir(id), 'revisions')).filter((name) => name.endsWith('.json'))
    } catch {
      return []
    }
    const found: ArtifactRevision[] = []
    for (const name of names) {
      try {
        found.push(this.manifest(id, name.slice(0, -5)))
      } catch {
        // A malformed manifest is skipped; the head is still readable through the record.
      }
    }
    return found.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  /** Drops revisions past the kept count and the blobs nothing references any more. */
  private prune(id: string, head: string): number {
    const manifests = this.allManifests(id)
    const kept = manifests.filter((manifest, index) => index < ARTIFACT_REVISIONS_KEPT || manifest.revision === head)
    if (kept.length === manifests.length) return manifests.length
    const live = new Set(kept.flatMap((manifest) => manifest.files.map((file) => file.sha256)))
    for (const manifest of manifests) {
      if (!kept.includes(manifest)) rmSync(join(this.dir(id), 'revisions', `${manifest.revision}.json`), { force: true })
    }
    try {
      for (const name of readdirSync(join(this.dir(id), 'blobs'))) {
        if (!live.has(name)) rmSync(join(this.dir(id), 'blobs', name), { force: true })
      }
    } catch {
      // Unreferenced blobs only cost space; the next prune removes them.
    }
    return kept.length
  }

  /** Validates and writes one revision, then moves the head to it. */
  private async write(record: R, files: Files, author: ArtifactAuthor, message: string | null, sessionId: string | null): Promise<R> {
    const { a } = this.options.words
    if (!files.size) throw invalid(`${a} needs at least one file.`)
    if (files.size > ARTIFACT_FILES_MAX) throw invalid(`${a} may hold at most ${ARTIFACT_FILES_MAX} files.`)
    const total = [...files.values()].reduce((sum, file) => sum + file.bytes.length, 0)
    if (total > ARTIFACT_TOTAL_MAX) throw invalid(`${a} may hold at most ${ARTIFACT_TOTAL_MAX / (1024 * 1024)} MiB.`)
    const spec = artifactType(record.type)
    const content: ArtifactContent = {
      title: record.title,
      text: new Map([...files].filter(([, file]) => file.text).map(([path, file]) => [path, file.bytes.toString('utf8')])),
      assets: new Map([...files].filter(([, file]) => !file.text).map(([path, file]) => [path, file.bytes]))
    }
    await spec.validate(content)
    const entries: ArtifactFileEntry[] = [...files].map(([path, file]) => ({ path, sha256: sha256(file.bytes), bytes: file.bytes.length, text: file.text })).sort((left, right) => left.path.localeCompare(right.path))
    const revision = revisionId(entries)
    const stamp = now()
    const sessionIds = sessionId && !record.sessionIds.includes(sessionId) ? [...record.sessionIds, sessionId] : record.sessionIds
    if (revision === record.revision && existsSync(join(this.dir(record.id), 'revisions', `${revision}.json`))) {
      if (sessionIds === record.sessionIds) return record
      const same = { ...record, sessionIds }
      this.saveRecord(same)
      return same
    }
    const directory = this.dir(record.id)
    mkdirSync(join(directory, 'blobs'), { recursive: true })
    mkdirSync(join(directory, 'revisions'), { recursive: true })
    for (const [path, file] of files) {
      const hash = entries.find((entry) => entry.path === path)!.sha256
      const target = join(directory, 'blobs', hash)
      if (!existsSync(target)) atomicWrite(target, file.bytes)
    }
    const parent = existsSync(join(directory, 'revisions', `${record.revision}.json`)) ? record.revision : null
    const manifest: ArtifactRevision = { revision, parent, createdAt: stamp, author, message, files: entries }
    writeJson(join(directory, 'revisions', `${revision}.json`), manifest)
    const next: R = { ...record, revision, updatedAt: stamp, bytes: total, preview: previewOf(await spec.digest(content)), sessionIds, revisions: 1 }
    this.saveRecord(next)
    const count = this.prune(record.id, revision)
    if (count !== next.revisions) {
      next.revisions = count
      this.saveRecord(next)
    }
    this.changed(record.id)
    return next
  }

  async read(id: string, options: { revision?: string | null; paths?: readonly string[] | null } = {}): Promise<ReviewableRead<R>> {
    const record = this.record(id)
    const manifest = this.manifest(id, options.revision ?? record.revision)
    const wanted = options.paths?.length ? new Set(options.paths) : null
    const files: ArtifactFile[] = manifest.files.filter((file) => !wanted || wanted.has(file.path)).map((file) => {
      const bytes = this.blob(id, file.sha256)
      return { path: file.path, bytes: file.bytes, text: file.text ? bytes.toString('utf8') : null, data: file.text ? null : bytes.toString('base64') }
    })
    if (wanted && files.length !== wanted.size) {
      const missing = [...wanted].find((path) => !files.some((file) => file.path === path))
      throw new HarnessError('not_found', `${missing} is not in ${this.options.words.the}. Its files are: ${manifest.files.map((file) => file.path).join(', ')}.`)
    }
    return { record, revision: manifest.revision, files }
  }

  /**
   * Writes a new object from `blank` (a record at {@link BLANK_REVISION}) and its first files, on
   * top of its type's template. Nothing is left behind when the content is refused.
   */
  async create(blank: R, input: readonly ArtifactFileInput[] | undefined, author: ArtifactAuthor, sessionId: string | null): Promise<R> {
    const spec = artifactType(blank.type)
    const files: Files = new Map()
    // A caller that gives some files still gets the template's supporting files (a deck's theme, for example).
    for (const file of [...(await spec.template(blank.title)), ...(input ?? [])]) {
      const path = cleanPath(file.path)
      files.set(path, bytesOf(file, path))
    }
    try {
      return await this.write(blank, files, author, 'Created', sessionId)
    } catch (error) {
      rmSync(this.dir(blank.id), { recursive: true, force: true })
      throw error
    }
  }

  async commit(id: string, change: ArtifactCommit): Promise<R> {
    return this.changeOf(id, () => this.commitNow(id, change))
  }

  /** {@link commit} for a caller already inside {@link changeOf}. */
  async commitNow(id: string, change: ArtifactCommit): Promise<R> {
    const record = this.record(id)
    if (change.expectedRevision && change.expectedRevision !== record.revision) {
      throw new HarnessError('conflict', `${this.options.words.the[0]!.toUpperCase()}${this.options.words.the.slice(1)} changed since it was read. Read it again and reapply the change.`)
    }
    const head = this.manifest(id, record.revision)
    const files: Files = new Map()
    if (!change.replace) {
      for (const file of head.files) files.set(file.path, { bytes: this.blob(id, file.sha256), text: file.text })
    }
    for (const path of change.remove ?? []) files.delete(cleanPath(path))
    for (const file of change.files ?? []) {
      const path = cleanPath(file.path)
      files.set(path, bytesOf(file, path))
    }
    return this.write(record, files, change.author, change.message?.trim().slice(0, 300) || null, change.sessionId ?? null)
  }

  async rename(id: string, title: string): Promise<R> {
    return this.changeOf(id, async () => {
      const record = this.record(id)
      const next = { ...record, title: cleanTitle(title, this.options.words.a), updatedAt: now() }
      this.saveRecord(next)
      this.changed(id)
      return next
    })
  }

  async revisions(id: string): Promise<ArtifactRevision[]> {
    this.record(id)
    return this.allManifests(id)
  }

  async restore(id: string, revision: string, author: ArtifactAuthor): Promise<R> {
    return this.changeOf(id, async () => {
      const record = this.record(id)
      const manifest = this.manifest(id, revision)
      const files: Files = new Map(manifest.files.map((file) => [file.path, { bytes: this.blob(id, file.sha256), text: file.text }] as const))
      return this.write(record, files, author, `Restored the version of ${manifest.createdAt}`, null)
    })
  }

  async digest(id: string, revision?: string | null): Promise<{ record: R; text: string }> {
    const record = this.record(id)
    return { record, text: await artifactType(record.type).digest(this.content(record, this.manifest(id, revision ?? record.revision))) }
  }

  async preview(id: string, revision?: string | null): Promise<{ revision: string; mimeType: string; data: string } | null> {
    const record = this.record(id)
    const spec = artifactType(record.type)
    if (!spec.preview) return null
    const manifest = this.manifest(id, revision ?? record.revision)
    const picture = await spec.preview(this.content(record, manifest))
    return picture ? { revision: manifest.revision, mimeType: picture.mimeType, data: picture.bytes.toString('base64') } : null
  }

  async upgrade(id: string, author: ArtifactAuthor): Promise<R> {
    return this.changeOf(id, async () => {
      const record = this.record(id)
      const spec = artifactType(record.type)
      if (!spec.upgrade) return record
      const files = await spec.upgrade(this.content(record, this.manifest(id, record.revision)))
      if (!files) return record
      return this.commitNow(id, { files, replace: true, expectedRevision: record.revision, author, message: 'Converted to the current format' })
    })
  }

  async export(id: string, format: string, destination?: string | null): Promise<ArtifactExport> {
    const record = this.record(id)
    const spec = artifactType(record.type)
    const exporter = spec.exports.find((entry) => entry.id === format)
    if (!exporter) throw invalid(`${spec.label} cannot be exported as ${format}. Use one of: ${spec.exports.map((entry) => entry.id).join(', ')}.`)
    const bytes = await exporter.build(this.content(record, this.manifest(id, record.revision)))
    const name = `${record.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'artifact'}.${exporter.extension}`
    if (!destination) return { name, mimeType: exporter.mimeType, bytes: bytes.length, data: bytes.toString('base64'), path: null }
    if (!isAbsolute(destination)) throw invalid('The export destination must be an absolute path.')
    // A folder receives the object's own file name; anything else is the file to write.
    let target = resolve(destination)
    if (isDir(target)) target = join(target, name)
    if (!existsSync(dirname(target))) throw invalid(`The folder ${dirname(target)} does not exist.`)
    atomicWrite(target, bytes)
    return { name: basename(target), mimeType: exporter.mimeType, bytes: bytes.length, data: null, path: target }
  }

  private readComments(id: string): ArtifactComment[] {
    let value: unknown
    try {
      value = readJson<unknown>(join(this.dir(id), 'comments.json'))
    } catch {
      value = null
    }
    if (!Array.isArray(value)) return []
    return value.map((entry) => artifactCommentSchema.safeParse(entry)).filter((parsed) => parsed.success).map((parsed) => parsed.data!)
  }

  private writeComments(record: R, comments: ArtifactComment[]): void {
    writeJson(join(this.dir(record.id), 'comments.json'), comments)
    const openComments = comments.filter((comment) => comment.threadId === null && !comment.resolved).length
    if (openComments !== record.openComments) this.saveRecord({ ...record, openComments })
    this.changed(record.id)
  }

  async comments(id: string): Promise<ArtifactComment[]> {
    this.record(id)
    return this.readComments(id)
  }

  async comment(id: string, input: ReviewableCommentInput): Promise<ArtifactComment> {
    return this.changeOf(id, async () => {
      const record = this.record(id)
      const text = String(input.text ?? '').trim()
      if (!text) throw invalid('A comment needs text.')
      if (text.length > ARTIFACT_COMMENT_MAX) throw invalid(`A comment may hold at most ${ARTIFACT_COMMENT_MAX.toLocaleString('en-US')} characters.`)
      const comments = this.readComments(id)
      let threadId: string | null = null
      if (input.threadId) {
        const parent = comments.find((comment) => comment.id === input.threadId)
        if (!parent) throw notFound('Comment')
        threadId = parent.threadId ?? parent.id
      }
      const anchor = input.anchor ? artifactAnchorSchema.parse(input.anchor) : null
      const comment: ArtifactComment = { id: newId(), threadId, createdAt: now(), author: input.author, text, anchor: threadId ? null : anchor, revision: record.revision, resolved: false }
      this.writeComments(record, [...comments, comment])
      return comment
    })
  }

  async resolveComment(id: string, commentId: string, resolved: boolean): Promise<ArtifactComment> {
    return this.changeOf(id, async () => {
      const record = this.record(id)
      const comments = this.readComments(id)
      const found = comments.find((comment) => comment.id === commentId)
      if (!found) throw notFound('Comment')
      const root = found.threadId ?? found.id
      const next = comments.map((comment) => (comment.id === root ? { ...comment, resolved } : comment))
      this.writeComments(record, next)
      return next.find((comment) => comment.id === root)!
    })
  }
}
