// A bounded extractor for the .tar.gz archive GitHub builds for one commit. It copies one folder
// of the archive into a fresh directory, writes only plain files, and refuses everything that
// could escape the destination or make two files collide. It never runs or follows anything.
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'

import { invalid } from '../core/errors'
import { digestRecords, type TreeRecord } from './snapshotTree'

export interface TarLimits {
  compressedBytes: number
  expandedBytes: number
  files: number
  depth: number
  fileBytes: number
  selectedBytes: number
  pathBytes: number
  timeoutMs: number
}

export const DEFAULT_TAR_LIMITS: TarLimits = {
  compressedBytes: 64 * 1024 * 1024,
  expandedBytes: 256 * 1024 * 1024,
  files: 5000,
  depth: 12,
  fileBytes: 16 * 1024 * 1024,
  selectedBytes: 64 * 1024 * 1024,
  pathBytes: 400,
  timeoutMs: 120_000
}

export interface ExtractResult {
  /** The commit GitHub records in the archive's global header, or null when it has none. */
  commit: string | null
  files: number
  bytes: number
  digest: string
}

export interface ExtractOptions {
  /** A folder inside the repository, or '.' for all of it. */
  subPath: string
  /** An existing, empty directory. */
  destination: string
  limits?: Partial<TarLimits>
  signal?: AbortSignal
}

const BLOCK = 512
const META_LIMIT = 64 * 1024

const text = (buffer: Buffer, start: number, end: number): string => {
  const slice = buffer.subarray(start, end)
  const stop = slice.indexOf(0)
  return slice.subarray(0, stop < 0 ? slice.length : stop).toString('utf8')
}

function octal(buffer: Buffer, start: number, end: number): number {
  if (buffer[start] & 0x80) throw invalid('The archive uses a size encoding that is not supported.')
  const value = text(buffer, start, end).trim()
  if (!value) return 0
  if (!/^[0-7]+$/.test(value)) throw invalid('The archive has a damaged header.')
  return parseInt(value, 8)
}

function parsePax(data: Buffer): Map<string, string> {
  const records = new Map<string, string>()
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space < 0) throw invalid('The archive has a damaged extended header.')
    const length = Number(data.subarray(offset, space).toString('utf8'))
    if (!Number.isSafeInteger(length) || length <= space - offset + 1 || offset + length > data.length) throw invalid('The archive has a damaged extended header.')
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals < 1) throw invalid('The archive has a damaged extended header.')
    records.set(record.slice(0, equals), record.slice(equals + 1))
    offset += length
  }
  return records
}

/** Splits an archive path into segments, refusing anything that is not a plain relative path. */
function segmentsOf(path: string, limits: TarLimits): string[] {
  if (!path || /[\x00-\x1f\x7f\\]/.test(path) || path.startsWith('/') || /^[A-Za-z]:/.test(path)) throw invalid('The archive contains an unsafe path.')
  if (Buffer.byteLength(path) > limits.pathBytes) throw invalid('The archive contains a path that is too long.')
  const segments = path.replace(/\/+$/, '').split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || Buffer.byteLength(segment) > 255) throw invalid('The archive contains an unsafe path.')
  }
  return segments
}

function selectionOf(subPath: string): string[] {
  if (subPath === '.') return []
  const segments = subPath.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) throw invalid('The plugin folder path is not safe.')
  return segments
}

type State =
  | { kind: 'header' }
  | { kind: 'skip'; remaining: number; padding: number }
  | { kind: 'meta'; type: 'x' | 'g' | 'L' | 'ignore'; remaining: number; padding: number; chunks: Buffer[] }
  | { kind: 'file'; remaining: number; padding: number; descriptor: number; hash: ReturnType<typeof createHash>; record: Omit<TreeRecord, 'sha256'> }

/** Extracts one folder of a GitHub commit archive. Throws, leaving cleanup of the destination to the caller. */
export async function extractTarGz(chunks: AsyncIterable<Uint8Array>, options: ExtractOptions): Promise<ExtractResult> {
  const limits: TarLimits = { ...DEFAULT_TAR_LIMITS, ...options.limits }
  const selection = selectionOf(options.subPath)
  const deadline = Date.now() + limits.timeoutMs
  const checkTime = (): void => {
    if (options.signal?.aborted) throw invalid('The download was cancelled.')
    if (Date.now() > deadline) throw invalid('The archive took too long to download.')
  }

  let compressed = 0
  const source = Readable.from((async function* () {
    for await (const chunk of chunks) {
      compressed += chunk.byteLength
      if (compressed > limits.compressedBytes) throw invalid('The archive is larger than the download limit.')
      checkTime()
      yield chunk
    }
  })())
  const gunzip = createGunzip()
  source.on('error', (error) => gunzip.destroy(error))
  source.pipe(gunzip)

  let buffer: Buffer = Buffer.alloc(0)
  let state: State = { kind: 'header' }
  let expanded = 0
  let finished = false
  let top: string | null = null
  let commit: string | null = null
  let pendingPath: string | null = null
  let pendingSize: number | null = null
  const records: TreeRecord[] = []
  const files = new Set<string>()
  const folders = new Set<string>()
  let selectedBytes = 0

  const claimFile = (relative: string[]): void => {
    const key = relative.join('/').normalize('NFC').toLowerCase()
    if (files.has(key) || folders.has(key)) throw invalid(`The archive lists ${relative.join('/')} more than once or in conflict with another path.`)
    for (let index = 1; index < relative.length; index += 1) {
      const parent = relative.slice(0, index).join('/').normalize('NFC').toLowerCase()
      if (files.has(parent)) throw invalid(`The archive uses ${relative.slice(0, index).join('/')} as both a file and a folder.`)
      folders.add(parent)
    }
    files.add(key)
  }
  const claimFolder = (relative: string[]): void => {
    for (let index = 1; index <= relative.length; index += 1) {
      const key = relative.slice(0, index).join('/').normalize('NFC').toLowerCase()
      if (files.has(key)) throw invalid(`The archive uses ${relative.slice(0, index).join('/')} as both a file and a folder.`)
      folders.add(key)
    }
  }

  const header = (block: Buffer): void => {
    if (block.every((byte) => byte === 0)) { finished = true; return }
    const stored = octal(block, 148, 156)
    let sum = 0
    for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : block[index]
    if (sum !== stored) throw invalid('The archive has a damaged header.')
    const type = String.fromCharCode(block[156] || 0x30)
    let size = octal(block, 124, 136)
    const padding = (BLOCK - (size % BLOCK)) % BLOCK
    if (type === 'x' || type === 'g' || type === 'L' || type === 'K') {
      if (size > META_LIMIT) throw invalid('The archive has an oversized extended header.')
      state = { kind: 'meta', type: type === 'K' ? 'ignore' : type, remaining: size, padding, chunks: [] }
      return
    }
    let path = text(block, 0, 100)
    if (text(block, 257, 262) === 'ustar') {
      const prefix = text(block, 345, 500)
      if (prefix) path = `${prefix}/${path}`
    }
    if (pendingPath !== null) { path = pendingPath; pendingPath = null }
    if (pendingSize !== null) { size = pendingSize; pendingSize = null }
    const entryPadding = (BLOCK - (size % BLOCK)) % BLOCK
    const segments = segmentsOf(path, limits)
    if (top === null) top = segments[0]
    else if (segments[0] !== top) throw invalid('The archive does not have a single top-level folder.')
    const inside = segments.slice(1)
    const selected = selection.every((part, index) => inside[index] === part) && inside.length >= selection.length
    const relative = inside.slice(selection.length)
    const mode = octal(block, 100, 108)
    const skip = (): void => { state = { kind: 'skip', remaining: size, padding: entryPadding } }
    if (type === '5') {
      // A folder that holds the selection but is not inside it is ignored; so is one outside it.
      if (selected && relative.length) {
        if (relative.length > limits.depth) throw invalid('The archive nests folders too deeply.')
        claimFolder(relative)
        mkdirSync(join(options.destination, ...relative), { recursive: true, mode: 0o755 })
      }
      skip()
      return
    }
    if (type !== '0') {
      // Links, devices, pipes and anything unknown are harmless outside the selection and fatal inside it.
      if (selected) throw invalid(`The archive contains something other than a file or folder: ${inside.join('/')}.`)
      skip()
      return
    }
    if (!selected) { skip(); return }
    if (!relative.length) throw invalid('The plugin folder is a file in the archive.')
    if (relative.length > limits.depth) throw invalid('The archive nests folders too deeply.')
    if (size > limits.fileBytes) throw invalid(`The archive file ${inside.join('/')} is larger than the file limit.`)
    selectedBytes += size
    if (selectedBytes > limits.selectedBytes) throw invalid('The plugin folder is larger than the size limit.')
    if (records.length + 1 > limits.files) throw invalid('The plugin folder has too many files.')
    claimFile(relative)
    const executable = (mode & 0o111) !== 0
    const target = join(options.destination, ...relative)
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 })
    // 'wx' never reuses an existing path or follows a link at it.
    const descriptor = openSync(target, 'wx', executable ? 0o755 : 0o644)
    chmodSync(target, executable ? 0o755 : 0o644)
    state = { kind: 'file', remaining: size, padding: entryPadding, descriptor, hash: createHash('sha256'), record: { path: relative.join('/'), size, executable } }
    if (!size) endFile()
  }

  const endFile = (): void => {
    if (state.kind !== 'file') return
    closeSync(state.descriptor)
    records.push({ ...state.record, sha256: state.hash.digest('hex') })
    state = state.padding ? { kind: 'skip', remaining: 0, padding: state.padding } : { kind: 'header' }
  }

  const endMeta = (): void => {
    if (state.kind !== 'meta') return
    const data = Buffer.concat(state.chunks)
    if (state.type === 'L') pendingPath = text(data, 0, data.length)
    else if (state.type === 'x') {
      const records = parsePax(data)
      const path = records.get('path')
      if (path !== undefined) pendingPath = path
      const size = records.get('size')
      if (size !== undefined) {
        const value = Number(size)
        if (!Number.isSafeInteger(value) || value < 0) throw invalid('The archive has a damaged extended header.')
        pendingSize = value
      }
    } else if (state.type === 'g') {
      const value = parsePax(data).get('comment')
      if (value && /^[a-f0-9]{40}$/.test(value)) commit = value
    }
    state = state.padding ? { kind: 'skip', remaining: 0, padding: state.padding } : { kind: 'header' }
  }

  let openFile: number | null = null
  try {
    try {
      for await (const chunk of gunzip as AsyncIterable<Buffer>) {
        expanded += chunk.length
        if (expanded > limits.expandedBytes) throw invalid('The archive expands beyond the size limit.')
        checkTime()
        if (finished) continue
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
        for (;;) {
          if (finished) break
          // `state` is changed by the helpers above, which the compiler cannot see across calls.
          const current = state as State
          if (current.kind === 'header') {
            if (buffer.length < BLOCK) break
            const block = buffer.subarray(0, BLOCK)
            buffer = buffer.subarray(BLOCK)
            header(block)
            const next = state as State
            openFile = next.kind === 'file' ? next.descriptor : null
          } else if (current.kind === 'file') {
            const take = Math.min(current.remaining, buffer.length)
            if (take) {
              const part = buffer.subarray(0, take)
              writeSync(current.descriptor, part)
              current.hash.update(part)
              current.remaining -= take
              buffer = buffer.subarray(take)
            }
            if (current.remaining) break
            endFile()
            openFile = null
          } else if (current.kind === 'meta') {
            const take = Math.min(current.remaining, buffer.length)
            if (take) { current.chunks.push(Buffer.from(buffer.subarray(0, take))); current.remaining -= take; buffer = buffer.subarray(take) }
            if (current.remaining) break
            endMeta()
          } else {
            const take = Math.min(current.remaining + current.padding, buffer.length)
            const data = Math.min(current.remaining, take)
            current.remaining -= data
            current.padding -= take - data
            buffer = buffer.subarray(take)
            if (current.remaining || current.padding) break
            state = { kind: 'header' }
          }
        }
      }
    } catch (error) {
      if ((error as { code?: string }).code?.startsWith('Z_')) throw invalid('The download is not a valid gzip archive.')
      throw error
    }
    if (!finished && ((state as State).kind !== 'header' || buffer.length)) throw invalid('The archive ended before it was complete.')
  } finally {
    if (openFile !== null) try { closeSync(openFile) } catch { /* already closed */ }
    gunzip.destroy()
    source.destroy()
  }
  if (!records.length) throw invalid('The plugin folder is empty or missing in the archive.')
  const summary = digestRecords(records)
  return { commit, ...summary }
}
