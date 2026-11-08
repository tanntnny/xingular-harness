// The agent-desktop program, taken from the pinned npm package that ships beside the Harness.
// Installing the package runs no script (INV-PLG-3): its tarball already holds the native binary
// and the macOS helper, and this module does what the package's own launcher does, after checking
// both files against the digests pinned here. Nothing is downloaded and nothing is copied.
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, platform } from 'node:os'
import { dirname, join } from 'node:path'

import type { Availability } from '../plugins/types'

/** The release the digests below belong to. A different version is refused, not tried. */
export const DESKTOP_VERSION = '1.2.0'
export const DESKTOP_PACKAGE = 'agent-desktop'

interface Pinned {
  binary: string
  sha256: string
  helper: string
  helperSha256: string
}

/** SHA-256 of the files in the 1.2.0 tarball (npm integrity sha512-sp8hHs8J…yTqag==). Windows and Linux are not verified yet. */
const PINNED: Readonly<Record<string, Pinned>> = {
  'darwin-arm64': {
    binary: 'agent-desktop-darwin-arm64', sha256: 'dec75e0bba0d1f9b589bdb88188770ad1a199cde9e02cf0a5b94175491f738e9',
    helper: 'agent-desktop-macos-helper-darwin-arm64', helperSha256: '4a795a40ba7fc93b726b0834342f0225779c30d83e28f1f219db479860c38a78'
  },
  'darwin-x64': {
    binary: 'agent-desktop-darwin-x64', sha256: '5dae755fee4af37d1a245f058139b262d358352cce15aeb49d0100ff46b12156',
    helper: 'agent-desktop-macos-helper-darwin-x64', helperSha256: 'bdf060658b93f326efa06ac24d521e88025bf88109cecc257fa7fa40e65801cd'
  }
}

export interface DesktopBinary {
  binary: string
  helper: string
  version: string
}

export type DesktopBinaryResult = { ok: true; value: DesktopBinary } | { ok: false; reason: string; action?: string }

export interface ResolveOptions {
  platformKey?: string
  /** Where the package is found; tests point it at a fake package. */
  packageDir?: string | null
}

const REINSTALL = 'Reinstall the Harness with its optional dependencies (npm install, scripts may stay off).'

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

/** Digests of files already checked, by path, size and modified time, so a list of plugins does not rehash them. */
const verified = new Map<string, string>()

function matches(path: string, expected: string): boolean {
  const stat = statSync(path)
  const key = `${path}:${stat.size}:${stat.mtimeMs}`
  if (verified.get(key) === expected) return true
  if (sha256(path) !== expected) return false
  verified.set(key, expected)
  return true
}

function packageDir(): string | null {
  try {
    const require = createRequire(import.meta.url)
    return dirname(require.resolve(`${DESKTOP_PACKAGE}/package.json`))
  } catch {
    return null
  }
}

export function resolveDesktopBinary(options: ResolveOptions = {}): DesktopBinaryResult {
  const key = options.platformKey ?? `${platform()}-${arch()}`
  const pinned = PINNED[key]
  if (!pinned) return { ok: false, reason: `Desktop control is verified on macOS only so far; this is ${key}.` }
  const dir = options.packageDir === undefined ? packageDir() : options.packageDir
  if (!dir) return { ok: false, reason: 'The agent-desktop package is not installed.', action: REINSTALL }
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    if (manifest.name !== DESKTOP_PACKAGE || manifest.version !== DESKTOP_VERSION) {
      return { ok: false, reason: `This Harness is checked against agent-desktop ${DESKTOP_VERSION}; ${String(manifest.version)} is installed.`, action: REINSTALL }
    }
    const binary = join(dir, 'bin', pinned.binary)
    const helper = join(dir, 'bin', pinned.helper)
    for (const path of [binary, helper]) {
      if (!existsSync(path) || !statSync(path).isFile()) return { ok: false, reason: `The agent-desktop package is incomplete: ${path} is missing.`, action: REINSTALL }
    }
    if (!matches(binary, pinned.sha256) || !matches(helper, pinned.helperSha256)) {
      return { ok: false, reason: 'The agent-desktop files do not match the release this Harness was checked against, so they are not run.', action: REINSTALL }
    }
    for (const path of [binary, helper]) accessSync(path, constants.X_OK)
    return { ok: true, value: { binary, helper, version: DESKTOP_VERSION } }
  } catch (error) {
    return { ok: false, reason: `The agent-desktop package could not be checked: ${error instanceof Error ? error.message : String(error)}`, action: REINSTALL }
  }
}

/** The binary's part of readiness. Reading files only: nothing is started. */
export function binaryAvailability(options: ResolveOptions = {}): Availability {
  const result = resolveDesktopBinary(options)
  if (result.ok) return { state: 'ready' }
  return { state: 'unavailable', reason: result.reason, ...(result.action ? { action: result.action } : {}) }
}
