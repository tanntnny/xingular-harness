// The model's artifact tools operate on the shared artifact store; imports copy source content
// into the store without making an artifact a file in the working folder.
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { TextDecoder } from 'node:util'

import type { CallerContext } from '../core/caller'
import type { ActiveRun } from '../sessions/registry'
import type { ToolSpec } from '../tools/types'
import { ARTIFACT_READ_PAGE, ARTIFACT_TEXT_MAX, ARTIFACT_TYPE_NAMES, type ArtifactAuthor, type ArtifactComment, type ArtifactFileInput, type ArtifactRecord } from './contracts'
import { DESIGN_TOOL_NAMES, designTools } from './design/tools'
import type { ArtifactStore } from './store'
import { ARTIFACT_TYPES, artifactType, DESIGN_TOOLS_HINT, SLIDE_FORMAT, sceneMistake, WHITEBOARD_SCENE } from './types'

export const ARTIFACT_LIST = 'artifact_list'
export const ARTIFACT_READ = 'artifact_read'
export const ARTIFACT_CREATE = 'artifact_create'
export const ARTIFACT_UPDATE = 'artifact_update'
export const ARTIFACT_COMMENT = 'artifact_comment'
export const ARTIFACT_IMPORT_WEB = 'artifact_import_web'
export const ARTIFACT_TOOL_NAMES = [ARTIFACT_LIST, ARTIFACT_READ, ARTIFACT_CREATE, ARTIFACT_UPDATE, ARTIFACT_COMMENT, ARTIFACT_IMPORT_WEB, ...DESIGN_TOOL_NAMES] as const
export { DESIGN_IMPORT_HTML, DESIGN_RENDER, DESIGN_RUN, DESIGN_TOOL_NAMES } from './design/tools'

export interface ArtifactToolsContext {
  store: ArtifactStore
  caller: CallerContext
  run?: Pick<ActiveRun, 'emit'> | null
  runId?: string | null
  /** The working folder, for design `file` targets. */
  cwd?: string
  /** A plan turn: design files only inside the planning folder. */
  planMode?: boolean
  /** A design file was written. */
  onFileSaved?: (path: string, created: boolean) => void | Promise<void>
}

const str = (input: Record<string, unknown>, key: string): string => (typeof input[key] === 'string' ? (input[key] as string) : '')

function line(record: ArtifactRecord): string {
  return `- ${record.id} · ${ARTIFACT_TYPES[record.type].label} · ${record.title} · updated ${record.updatedAt.slice(0, 16).replace('T', ' ')}${record.openComments ? ` · ${record.openComments} open comment${record.openComments === 1 ? '' : 's'}` : ''}`
}

/** One page of a long text, with how to read on with `tool`. */
export function page(text: string, offset: number, tool: string = ARTIFACT_READ): string {
  const start = Math.max(0, Math.min(text.length, Math.floor(offset)))
  const shown = text.slice(start, start + ARTIFACT_READ_PAGE)
  const next = start + shown.length
  return next < text.length ? `${shown}\n\n(Continues at offset ${next} of ${text.length}; call ${tool} again with that offset.)` : shown
}

export function replaceOnce(source: string, oldText: string, newText: string, all: boolean, path: string): string {
  if (!oldText) throw new Error(`An edit of ${path} needs old_text.`)
  const count = source.split(oldText).length - 1
  if (count === 0) throw new Error(`old_text was not found in ${path}. Read the file again and copy the text exactly.`)
  if (count > 1 && !all) throw new Error(`old_text occurs ${count} times in ${path}. Add surrounding text to make it unique, or set replace_all.`)
  return all ? source.split(oldText).join(newText) : source.replace(oldText, () => newText)
}

async function readImport(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0')) throw new Error('Give an absolute source file path.')
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('The source must be a regular file.')
    if (stat.size > ARTIFACT_TEXT_MAX) throw new Error('The source exceeds the 5 MiB artifact text limit.')
    const buffer = Buffer.alloc(ARTIFACT_TEXT_MAX + 1)
    let length = 0
    while (length < buffer.length) {
      const result = await file.read(buffer, length, buffer.length - length, length)
      if (!result.bytesRead) break
      length += result.bytesRead
    }
    if (length > ARTIFACT_TEXT_MAX) throw new Error('The source exceeds the 5 MiB artifact text limit.')
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)) }
    catch { throw new Error('The source must be UTF-8 text.') }
  } finally {
    await file.close()
  }
}

/** Refuses a scene the agent wrote with a mistake it can fix; the model reads the reason and retries. */
export function checkScene(files: readonly ArtifactFileInput[]): void {
  for (const file of files) {
    if (file.path !== WHITEBOARD_SCENE || typeof file.text !== 'string') continue
    const mistake = sceneMistake(file.text)
    if (mistake) throw new Error(mistake)
  }
}

export function artifactTools(context: ArtifactToolsContext): ToolSpec[] {
  const { store } = context
  const author: ArtifactAuthor = { kind: 'agent', runId: context.runId ?? context.caller.runId ?? null, name: context.caller.agentName ?? null }
  const sessionId = context.caller.sessionId ?? null
  const emit = (type: 'artifact.added' | 'artifact.updated', record: ArtifactRecord): void => {
    context.run?.emit(type, { artifactId: record.id, name: record.title, kind: record.type, type: record.type, revision: record.revision, artifact: record })
  }
  const guarded = (work: (input: Record<string, unknown>) => Promise<string>) => async (input: Record<string, unknown>): Promise<string> => {
    try {
      return await work(input)
    } catch (error) {
      // The model sees the reason and can adjust, rather than the run failing.
      return `That did not work: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  const formats = ARTIFACT_TYPE_NAMES.map((type) => `${type} (${ARTIFACT_TYPES[type].purpose})`).join('; ')

  return [
    {
      name: ARTIFACT_LIST,
      label: 'List artifacts',
      description: 'List the artifacts in the shared artifact store, newest first: documents, decks, sheets, designs, data cards, whiteboards and web pages. Artifacts are shared by every conversation and are not files in the working folder.',
      readOnly: true,
      planModeSafe: () => true,
      parameters: (Type) => Type.Object({
        type: Type.Optional(Type.String({ description: `Only this type: ${ARTIFACT_TYPE_NAMES.join(', ')}` })),
        query: Type.Optional(Type.String({ description: 'Only artifacts whose title or text contains this' }))
      }),
      execute: guarded(async (input) => {
        const type = str(input, 'type')
        const found = await store.list({ type: type ? artifactType(type).type : null, query: str(input, 'query') || null, limit: 100 })
        return found.length ? found.map(line).join('\n') : 'No artifacts match.'
      })
    },
    {
      name: ARTIFACT_READ,
      label: 'Read an artifact',
      description: 'Read one artifact. Without a path it returns the artifact\'s files, its content as plain text and its open comments. With a path it returns that content file exactly as stored, which is what you need before an edit.',
      readOnly: true,
      planModeSafe: () => true,
      parameters: (Type) => Type.Object({
        id: Type.String({ description: 'The artifact id' }),
        path: Type.Optional(Type.String({ description: 'A content file to read exactly, such as doc.md, deck.json or slides/s2.html' })),
        offset: Type.Optional(Type.Integer({ minimum: 0, description: 'Where to continue a long reply' }))
      }),
      execute: guarded(async (input) => {
        const id = str(input, 'id')
        const offset = typeof input.offset === 'number' ? input.offset : 0
        const path = str(input, 'path')
        if (path) {
          const read = await store.read(id, { paths: [path] })
          const file = read.files[0]!
          if (file.text === null) return `${path} is a binary asset of ${file.bytes} bytes.`
          return `revision ${read.revision}\n\n${page(file.text, offset)}`
        }
        const read = await store.read(id)
        const spec = ARTIFACT_TYPES[read.artifact.type]
        const digest = (await store.digest(id)).text
        const comments = (await store.comments(id))
        const threads = openThreads(comments)
        return [
          `${spec.label}: ${read.artifact.title}`,
          `id ${read.artifact.id} · revision ${read.revision}`,
          `Files: ${read.files.map((file) => `${file.path} (${file.bytes} B)`).join(', ')}`,
          `Format: ${spec.format}`,
          ...(threads.length ? ['', 'Open comments:', ...threads] : []),
          '',
          page(digest, offset)
        ].join('\n')
      })
    },
    {
      name: ARTIFACT_CREATE,
      label: 'Create an artifact',
      description: `Create an artifact in the shared artifact store and show it to the person, who can open, edit, comment on and export it. Use it for a deliverable the person will keep or edit, instead of writing a file in the working folder. Types: ${formats}. Pass the content as files; omit files to start from the type's empty template. For slides: ${SLIDE_FORMAT} Read other formats with ${ARTIFACT_READ} on the new artifact if unsure.`,
      parameters: (Type) => Type.Object({
        type: Type.String({ description: `One of: ${ARTIFACT_TYPE_NAMES.join(', ')}` }),
        title: Type.String({ description: 'A short title' }),
        files: Type.Optional(Type.Array(Type.Object({
          path: Type.String({ description: 'Relative path, such as doc.md, index.html or slides/s1.html' }),
          text: Type.Optional(Type.String({ description: 'The file\'s text content' })),
          data: Type.Optional(Type.String({ description: 'Base64 content of a binary asset such as an image' }))
        }), { description: 'The content files' }))
      }),
      execute: guarded(async (input) => {
        const spec = artifactType(str(input, 'type'))
        const files = Array.isArray(input.files) ? (input.files as ArtifactFileInput[]) : undefined
        if (spec.type === 'whiteboard') checkScene(files ?? [])
        if (spec.type === 'design' && files?.length) throw new Error(`Create a design without files. ${DESIGN_TOOLS_HINT}`)
        let record: ArtifactRecord
        try {
          record = await store.create({ type: spec.type, title: str(input, 'title'), files, author, origin: { sessionId, runId: author.runId ?? null, agentId: context.caller.agentId ?? null, projectId: context.caller.projectId ?? null } })
        } catch (error) {
          throw new Error(`${error instanceof Error ? error.message : String(error)} Format of ${spec.label}: ${spec.format}`)
        }
        emit('artifact.added', record)
        return `Created ${spec.label} artifact "${record.title}" (id ${record.id}, revision ${record.revision}). The person can open it now. Change it with ${ARTIFACT_UPDATE}.`
      })
    },
    {
      name: ARTIFACT_UPDATE,
      label: 'Update an artifact',
      description: `Change an artifact's content files in one new revision. Each change names a path and either gives the whole new text, or replaces old_text with new_text (old_text must match exactly once unless replace_all), or deletes the file. Read the file with ${ARTIFACT_READ} first; the person may have edited it. Pass the revision you read as expected_revision so their newer edits are never overwritten.`,
      parameters: (Type) => Type.Object({
        id: Type.String({ description: 'The artifact id' }),
        title: Type.Optional(Type.String({ description: 'A new title' })),
        expected_revision: Type.Optional(Type.String({ description: 'The revision you read' })),
        message: Type.Optional(Type.String({ description: 'One line on what changed' })),
        changes: Type.Optional(Type.Array(Type.Object({
          path: Type.String(),
          text: Type.Optional(Type.String({ description: 'The whole new content of the file' })),
          old_text: Type.Optional(Type.String({ description: 'Exact text to replace' })),
          new_text: Type.Optional(Type.String({ description: 'Its replacement' })),
          replace_all: Type.Optional(Type.Boolean()),
          data: Type.Optional(Type.String({ description: 'Base64 content of a binary asset' })),
          delete: Type.Optional(Type.Boolean())
        })))
      }),
      execute: guarded(async (input) => {
        const id = str(input, 'id')
        const changes = Array.isArray(input.changes) ? (input.changes as Record<string, unknown>[]) : []
        const title = str(input, 'title')
        if (!changes.length && !title) throw new Error('Give at least one change or a new title.')
        let record = await store.get(id)
        if (changes.length && record.type === 'design') throw new Error(`A design's files are not edited directly. ${DESIGN_TOOLS_HINT}`)
        if (changes.length) {
          if (record.type === 'slides' && !str(input, 'expected_revision')) throw new Error('Slide changes require expected_revision from artifact_read.')
          const edits = changes.filter((change) => typeof change.old_text === 'string')
          const current = edits.length ? await store.read(id, { paths: [...new Set(edits.map((change) => String(change.path)))] }) : null
          const working = new Map((current?.files ?? []).map((file) => [file.path, file.text ?? '']))
          const expected = str(input, 'expected_revision') || current?.revision || null
          const files = new Map<string, ArtifactFileInput>()
          const remove: string[] = []
          for (const change of changes) {
            const path = String(change.path ?? '')
            if (change.delete === true) {
              remove.push(path)
              files.delete(path)
            } else if (typeof change.old_text === 'string') {
              const next = replaceOnce(working.get(path) ?? '', change.old_text, typeof change.new_text === 'string' ? change.new_text : '', change.replace_all === true, path)
              working.set(path, next)
              files.set(path, { path, text: next })
            } else if (typeof change.data === 'string') {
              files.set(path, { path, data: change.data })
            } else {
              const text = typeof change.text === 'string' ? change.text : ''
              working.set(path, text)
              files.set(path, { path, text })
            }
          }
          if (record.type === 'whiteboard') checkScene([...files.values()])
          record = await store.commit(id, { files: [...files.values()], remove, expectedRevision: expected, author, message: str(input, 'message') || null, sessionId })
        }
        if (title && title !== record.title) record = await store.rename(id, title)
        emit('artifact.updated', record)
        return `Updated "${record.title}" (revision ${record.revision}).`
      })
    },
    {
      name: ARTIFACT_IMPORT_WEB,
      label: 'Import a web artifact',
      description: 'Copy one generated UTF-8 HTML file into the shared store as a web artifact, without sending its contents through the model. Give an absolute source_path. For a new artifact give title; to replace an existing web artifact give id and its expected_revision. The source is read once and is not changed. Updates replace the entire artifact content with index.html.',
      parameters: (Type) => Type.Object({
        source_path: Type.String({ description: 'Absolute path to the generated HTML file' }),
        title: Type.Optional(Type.String({ description: 'Title for a new artifact' })),
        id: Type.Optional(Type.String({ description: 'Existing web artifact to update' })),
        expected_revision: Type.Optional(Type.String({ description: 'Required current revision when updating' }))
      }),
      execute: guarded(async (input) => {
        const id = str(input, 'id')
        const title = str(input, 'title')
        const expected = str(input, 'expected_revision')
        if (id ? (!expected || !!title) : (!title || !!expected)) throw new Error('Give title for a new artifact, or id and expected_revision for an update.')
        if (id && (await store.get(id)).type !== 'web') throw new Error('Only web artifacts can be updated by this import.')
        const text = await readImport(str(input, 'source_path'))
        const files = [{ path: 'index.html', text }]
        const record = id
          ? await store.commit(id, { files, replace: true, expectedRevision: expected, author, sessionId, message: 'Import generated HTML' })
          : await store.create({ type: 'web', title, files, author, origin: { sessionId, runId: author.runId ?? null, agentId: context.caller.agentId ?? null, projectId: context.caller.projectId ?? null } })
        emit(id ? 'artifact.updated' : 'artifact.added', record)
        return `${id ? 'Updated' : 'Created'} web artifact "${record.title}" (id ${record.id}, revision ${record.revision}).`
      })
    },
    {
      name: ARTIFACT_COMMENT,
      label: 'Comment on an artifact',
      description: `Reply to a comment thread on an artifact, resolve it, or leave a new comment for the person. Open comments are listed by ${ARTIFACT_READ}. Resolve a thread once you have made the change it asks for.`,
      parameters: (Type) => Type.Object({
        id: Type.String({ description: 'The artifact id' }),
        comment_id: Type.Optional(Type.String({ description: 'The thread to reply to or resolve' })),
        text: Type.Optional(Type.String({ description: 'The comment or reply' })),
        resolve: Type.Optional(Type.Boolean({ description: 'Mark the thread resolved' }))
      }),
      execute: guarded(async (input) => {
        const id = str(input, 'id')
        const commentId = str(input, 'comment_id')
        const text = str(input, 'text')
        if (!text && !(commentId && input.resolve === true)) throw new Error('Give text, or a comment_id with resolve.')
        const done: string[] = []
        if (text) {
          await store.comment(id, { text, author, threadId: commentId || null })
          done.push(commentId ? 'Replied' : 'Commented')
        }
        if (commentId && input.resolve === true) {
          await store.resolveComment(id, commentId, true)
          done.push('resolved the thread')
        }
        return `${done.join(' and ')}.`
      })
    },
    ...designTools({ store, author, sessionId, emit: (record) => emit('artifact.updated', record), ...(context.cwd ? { files: { cwd: context.cwd, planMode: context.planMode === true, ...(context.onFileSaved ? { onSaved: context.onFileSaved } : {}) } } : {}) })
  ]
}

/** The open comment threads, one line each with their replies, for a model tool reply. */
export function openThreads(comments: readonly ArtifactComment[]): string[] {
  return comments.filter((comment) => comment.threadId === null && !comment.resolved).map((comment) => {
    const replies = comments.filter((reply) => reply.threadId === comment.id)
    const where = comment.anchor ? ` on ${[comment.anchor.path, comment.anchor.target, comment.anchor.quote ? `"${comment.anchor.quote.slice(0, 200)}"` : ''].filter(Boolean).join(' · ')}` : ''
    return [`- ${comment.id} (${comment.author.kind})${where}: ${comment.text}`, ...replies.map((reply) => `    ↳ (${reply.author.kind}) ${reply.text}`)].join('\n')
  })
}
