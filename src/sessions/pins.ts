// Session pins: a person's bookmark on one saved session in one catalog (specs/session-pins).
// The store is keyed by an opaque catalog id, never by a path or a title, and a turn never reads it.
import { createHash } from 'node:crypto'

import { readJson, writeJson } from '../core/fs'
import { invalid } from '../core/errors'

export interface SessionPin {
  sessionId: string
  /** When the session was pinned, which is also the order pins are listed in. */
  pinnedAt: string
}

interface PinFile {
  version: 1
  catalog: string
  pins: SessionPin[]
}

export interface PinStoreOptions {
  /** The data root that holds the pins. */
  root: string
  /** The clock a test controls; ISO strings, so two pins in one millisecond still sort stably. */
  now?: () => string
}

const MAX_ID = 200
const CONTROL = /[\u0000-\u001f\u007f]/u

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_ID || CONTROL.test(value)) throw invalid(`A ${field} with 1 to ${MAX_ID} printable characters is required.`)
  return value
}

/** A catalog id is an opaque bucket name: it may not be a path, so it cannot carry a caller's folder. */
function catalogKey(catalogId: string): string {
  if (catalogId.includes('/') || catalogId.includes('\\') || catalogId === '.' || catalogId === '..') throw invalid('A catalog id cannot look like a path.')
  return createHash('sha256').update(catalogId).digest('hex').slice(0, 32)
}

function fileOf(options: PinStoreOptions, catalogId: string): string {
  return `${options.root}/sessions/pins/${catalogKey(catalogId)}.json`
}

/** The catalog id the terminal uses for one history folder: a hash, so the store never holds a path. */
export function terminalPinCatalog(sessionDir: string): string {
  return `terminal:${createHash('sha256').update(sessionDir).digest('hex').slice(0, 24)}`
}

/** Where one catalog's pins are kept, for a test or a diagnostic; the store is keyed by a hash, never by the id. */
export function pinStoreFile(options: Pick<PinStoreOptions, 'root'>, catalogId: string): string {
  return fileOf({ root: options.root }, catalogId)
}

/** Newest pin first, then by id, so a list never depends on the file's order. */
export function orderPins(pins: readonly SessionPin[]): SessionPin[] {
  return [...pins].sort((left, right) => right.pinnedAt.localeCompare(left.pinnedAt) || left.sessionId.localeCompare(right.sessionId))
}

/** The stored pins of one catalog. A missing file is an empty list; an unreadable one is an error, never an empty list. */
export function readPins(options: PinStoreOptions, catalogId: string): SessionPin[] {
  const key = text(catalogId, 'catalog id')
  const file = fileOf(options, key)
  let saved: PinFile | null
  try {
    saved = readJson<PinFile>(file)
  } catch (error) {
    throw invalid(`The pins of this catalog could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!saved) return []
  const pins = Array.isArray(saved?.pins) ? saved.pins : []
  return orderPins(pins.filter((pin): pin is SessionPin => Boolean(pin) && typeof pin.sessionId === 'string' && typeof pin.pinnedAt === 'string'))
}

/** The pins among the ids a catalog lists now; a pin whose session is gone is ignored, not repaired. */
export function pinsAmong(options: PinStoreOptions, catalogId: string, sessionIds: unknown): SessionPin[] {
  if (!Array.isArray(sessionIds) || !sessionIds.every(id => typeof id === 'string')) throw invalid('sessionIds must be an array of strings.')
  const listed = new Set(sessionIds as string[])
  return readPins(options, catalogId).filter(pin => listed.has(pin.sessionId))
}

/** One catalog's pins, serialized so two writes in this process never interleave. */
const writing = new Map<string, Promise<unknown>>()

async function serialized<T>(file: string, work: () => T): Promise<T> {
  const previous = writing.get(file) ?? Promise.resolve()
  const next = previous.then(() => work(), () => work())
  writing.set(file, next.catch(() => undefined))
  try {
    return await next
  } finally {
    if (writing.get(file) === next) writing.delete(file)
  }
}

export interface SetPinInput {
  catalogId: unknown
  sessionId: unknown
  pinned: unknown
  /** Every session the calling catalog lists now; a pin outside it is refused. */
  catalog: unknown
}

/**
 * Pins or unpins one session and answers the confirmed state. Pinning a pinned session keeps its
 * place; unpinning an unpinned one changes nothing, so a retry is safe.
 */
export async function setPin(options: PinStoreOptions, input: SetPinInput, clock: () => string = options.now ?? (() => new Date().toISOString())): Promise<SessionPin | null> {
  const catalogId = text(input.catalogId, 'catalog id')
  const sessionId = text(input.sessionId, 'session id')
  if (typeof input.pinned !== 'boolean') throw invalid('A boolean `pinned` is required.')
  if (!Array.isArray(input.catalog) || !(input.catalog as unknown[]).every(id => typeof id === 'string')) throw invalid('catalog must be an array of session ids.')
  if (!(input.catalog as string[]).includes(sessionId)) throw invalid('That session is not in this catalog.')
  const file = fileOf(options, catalogId)
  return serialized(file, () => {
    const current = readPins(options, catalogId)
    const existing = current.find(pin => pin.sessionId === sessionId) ?? null
    if (!input.pinned) {
      if (!existing) return null
      writeJson(file, { version: 1, catalog: catalogId, pins: current.filter(pin => pin.sessionId !== sessionId) } satisfies PinFile)
      return null
    }
    if (existing) return existing
    const pin = { sessionId, pinnedAt: clock() }
    writeJson(file, { version: 1, catalog: catalogId, pins: orderPins([...current, pin]) } satisfies PinFile)
    return pin
  })
}

/** Forgets every pin of one session across catalogs: what removing the session does. */
export async function forgetSession(root: string, sessionId: string, catalogIds: readonly string[]): Promise<void> {
  for (const catalogId of catalogIds) {
    const file = fileOf({ root }, catalogId)
    await serialized(file, () => {
      const current = readPins({ root }, catalogId)
      if (!current.some(pin => pin.sessionId === sessionId)) return
      writeJson(file, { version: 1, catalog: catalogId, pins: current.filter(pin => pin.sessionId !== sessionId) } satisfies PinFile)
    })
  }
}
