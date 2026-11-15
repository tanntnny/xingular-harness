import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { connect } from 'node:net'
import { createInterface } from 'node:readline/promises'

import {
  PROFILE_DIRECTORY, readInteractiveProfile, replaceInteractiveProfile,
  type InteractiveProfile
} from '../core/interactiveProfile'
import { daemonFiles, daemonRecord } from '../server/daemonClient'

/** The shared profile folder before it was renamed to `PROFILE_DIRECTORY`. It is never selected. */
export const RETIRED_PROFILE_DIRECTORY = '.xingular-harness'

export interface LegacyProfile {
  /** The retired folder that still holds a person's profile, data and state. */
  from: string
  /** Where the profile lives now. It does not exist yet. */
  to: string
}

export interface MigrationDependencies {
  home?: string
  /** Asks a question and returns the answer; absent when nobody can be asked. */
  ask?: (question: string) => Promise<string>
  write?: (text: string) => void
  /** Moves a folder. Injected so a failing or cross-device move can be tested. */
  rename?: (from: string, to: string) => void
  /** The pid of a Harness that still uses `stateDir`, `'unknown'` when a socket answers, or null. */
  liveOwner?: (stateDir: string) => Promise<number | 'unknown' | null>
}

export type MigrationOffer = 'none' | 'migrated' | 'declined'

const isRealDirectory = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

const PROFILE_ENTRIES = ['data', 'state', 'profile.json']

/**
 * The retired profile folder, when it holds something and the new one has not been started. A new folder
 * that holds a profile, data or state means the person already started on it, so nothing is offered and
 * nothing is merged. One that holds only other files (another tool's locks or caches) does not count.
 */
export function findLegacyProfile(home: string = homedir()): LegacyProfile | null {
  if (!isAbsolute(home)) return null
  const from = join(home, RETIRED_PROFILE_DIRECTORY)
  const to = join(home, PROFILE_DIRECTORY)
  if (!isRealDirectory(from)) return null
  try {
    lstatSync(to)
    if (!isRealDirectory(to) || readdirSync(to).some((name) => PROFILE_ENTRIES.includes(name))) return null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
  }
  return readdirSync(from).some((name) => PROFILE_ENTRIES.includes(name)) ? { from, to } : null
}

/** A launch that names its folders does not use the shared profile folder, so it is never asked. */
export function namesItsFolders(argv: readonly string[]): boolean {
  return argv.includes('--data') || argv.includes('--state')
}

export function legacyProfileMessage(found: LegacyProfile): string {
  return [
    `Your Harness profile is still in ${found.from}. It now lives in ${found.to}.`,
    'Close other xagent windows and any application that uses this profile, then run `xagent profile migrate` to move it.',
    `To keep using the old folder as it is, start with --data ${join(found.from, 'data')} --state ${join(found.from, 'state')}.`
  ].join('\n')
}

const reroot = (path: string, found: LegacyProfile): string =>
  path === found.from ? found.to : path.startsWith(found.from + sep) ? found.to + path.slice(found.from.length) : path

/** The profile with every path inside the retired folder pointed at the new one; paths elsewhere stay. */
export function rerootProfile(profile: InteractiveProfile, found: LegacyProfile): InteractiveProfile {
  return {
    ...profile,
    dataRoot: reroot(profile.dataRoot, found),
    stateDir: reroot(profile.stateDir, found),
    secretBackend: profile.secretBackend.kind === 'file' ? { ...profile.secretBackend, path: reroot(profile.secretBackend.path, found) } : profile.secretBackend
  }
}

function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(path)) return resolve(false)
    const socket = connect(path)
    const done = (answered: boolean): void => { socket.destroy(); resolve(answered) }
    socket.setTimeout(500, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function liveOwner(stateDir: string): Promise<number | 'unknown' | null> {
  const record = daemonRecord(stateDir)
  if (record) return record.pid
  return (await socketAnswers(daemonFiles(stateDir).socket)) ? 'unknown' : null
}

/**
 * Moves the retired folder to the new name. It only renames: nothing is copied or deleted, and a move that
 * cannot be made leaves the folder where it was. A profile file inside is rewritten so the paths
 * it names inside the moved folder follow it.
 */
export async function migrateProfile(found: LegacyProfile, dependencies: MigrationDependencies = {}): Promise<void> {
  const rename = dependencies.rename ?? renameSync
  const stateDir = join(found.from, 'state')
  const owner = await (dependencies.liveOwner ?? liveOwner)(stateDir)
  if (owner !== null) {
    throw new Error(`A Harness is still using ${found.from}${owner === 'unknown' ? '' : ` (process ${owner})`}. Close it, then run \`xagent profile migrate\` again. Nothing was moved.`)
  }
  // Nobody owns them, so they are leftovers of a process that ended.
  const { lock, socket } = daemonFiles(stateDir)
  rmSync(lock, { force: true })
  rmSync(socket, { force: true })

  const undo = moveFolder(found, rename)
  try {
    const moved = readInteractiveProfile({ home: dependencies.home ?? homedir() })
    if (moved) replaceInteractiveProfile(rerootProfile(moved, found), { home: dependencies.home ?? homedir() })
  } catch (error) {
    // Leave the person where they were rather than with a profile that names a folder that is gone.
    try { undo() } catch { /* reported below */ }
    throw new Error(`The profile file in ${found.from} could not be updated: ${(error as Error).message}. The folder was put back.`)
  }
}

/**
 * Puts the retired folder's contents at the new name and returns a function that puts them back. When the
 * new folder does not exist the folder itself is renamed; when it exists (holding only another tool's
 * files) each entry is moved into it, and a name that both have stops the move before anything is touched.
 */
function moveFolder(found: LegacyProfile, rename: (from: string, to: string) => void): () => void {
  const fail = (error: unknown): never => {
    throw new Error(`${found.from} could not be moved to ${found.to}: ${(error as Error).message}. Nothing was changed.`)
  }
  if (!existsSync(found.to)) {
    try { rename(found.from, found.to) } catch (error) { return fail(error) }
    return () => rename(found.to, found.from)
  }
  const entries = readdirSync(found.from)
  const clash = entries.filter((name) => existsSync(join(found.to, name)))
  if (clash.length > 0) throw new Error(`${found.to} already has ${clash.join(', ')}, which ${found.from} also has. Nothing was moved.`)
  const done: string[] = []
  const undo = (): void => {
    for (const name of done.splice(0).reverse()) rename(join(found.to, name), join(found.from, name))
  }
  try {
    for (const name of entries) {
      rename(join(found.from, name), join(found.to, name))
      done.push(name)
    }
    rmdirSync(found.from)
  } catch (error) {
    try { undo() } catch { /* the entries that could not return stay where they are, named above */ }
    return fail(error)
  }
  return () => {
    mkdirSync(found.from, { mode: 0o700 })
    undo()
  }
}

/** Asks on the terminal's own input and output; only call it when both are a TTY. */
export function terminalQuestion(): (question: string) => Promise<string> {
  return async (question) => {
    const reader = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return await reader.question(question)
    } finally {
      reader.close()
    }
  }
}

/**
 * Before a terminal launch opens anything: when the retired folder is still there and the new one is not,
 * ask to move it. Declining stops the launch, so nobody ends up on an empty profile by accident.
 */
export async function offerProfileMigration(argv: readonly string[], dependencies: MigrationDependencies = {}): Promise<MigrationOffer> {
  const home = dependencies.home ?? homedir()
  const found = namesItsFolders(argv) ? null : findLegacyProfile(home)
  if (!found) return 'none'
  const write = dependencies.write ?? ((text: string) => void process.stdout.write(text))
  if (!dependencies.ask) throw new Error(legacyProfileMessage(found))
  write([
    `Your Harness profile is in ${found.from}. This version keeps it in ${found.to}.`,
    'Moving renames the folder; nothing is copied or deleted. Close other xagent windows and any application that uses this profile first.',
    ''
  ].join('\n'))
  const answer = (await dependencies.ask('Move it now? [y/N] ')).trim().toLowerCase()
  if (answer !== 'y' && answer !== 'yes') {
    write(`Not moved.\n${legacyProfileMessage(found)}\n`)
    return 'declined'
  }
  await migrateProfile(found, dependencies)
  write(`Moved ${found.from} to ${found.to}.\n`)
  return 'migrated'
}
