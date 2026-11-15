import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readJson, writeJson } from '../core/fs'

export const PACKAGE_NAME = '@xingular/harness'
export const DEFAULT_UPDATE_REGISTRY = 'https://registry.npmjs.org'
/** A cached check younger than this is reused instead of asking the registry again. */
export const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000
const UPDATE_CHECK_TIMEOUT_MS = 3_000
const CACHE_FILE = 'update-check.json'

/** The npm dist-tag a version follows: unstable previews follow `unstable`, everything else `latest`. */
export type UpdateChannel = 'latest' | 'unstable'

export interface UpdateStatus {
  state: 'available' | 'current' | 'unknown' | 'disabled'
  current: string
  channel: UpdateChannel
  /** The newest version on this channel, when the registry answered. */
  latest?: string
  checkedAt?: string
  /** Why the check was skipped or failed. */
  reason?: string
  /** What a person runs to install the newest version on this channel. */
  installCommand: string
}

export interface UpdateCheckOptions {
  version: string
  stateDir: string
  /** The installed package folder; a source checkout (a `.git` folder here) is not checked. */
  packageRoot?: string | null
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  now?: () => Date
  /** Ask the registry even when a recent check is cached. */
  fresh?: boolean
}

interface CachedCheck {
  checkedAt: string
  channel: UpdateChannel
  latest: string
}

export function updateChannel(version: string): UpdateChannel {
  return /-unstable(\.|$)/.test(version) ? 'unstable' : 'latest'
}

export function installCommand(channel: UpdateChannel): string {
  return `npm install -g ${PACKAGE_NAME}@${channel}`
}

type Identifier = number | string

function parseVersion(version: string): { main: number[]; pre: Identifier[] } | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim())
  if (!match) return null
  const pre = match[4] ? match[4].split('.').map(part => /^\d+$/.test(part) ? Number(part) : part) : []
  return { main: [Number(match[1]), Number(match[2]), Number(match[3])], pre }
}

/** Semantic-version order: negative when `a` is older, positive when newer, `null` when either is unreadable. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  for (let index = 0; index < 3; index++) {
    const difference = left.main[index]! - right.main[index]!
    if (difference) return Math.sign(difference)
  }
  // A release sorts after its own prereleases.
  if (!left.pre.length || !right.pre.length) return Math.sign(right.pre.length - left.pre.length)
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
    const x = left.pre[index]
    const y = right.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return Math.sign(x - y)
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

/** The folder holding this package's `package.json`, found by walking up from this module. */
export function findPackageRoot(start: string = dirname(fileURLToPath(import.meta.url))): string | null {
  let folder = start
  for (;;) {
    const manifest = join(folder, 'package.json')
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === PACKAGE_NAME) return folder
      } catch { /* keep walking */ }
    }
    const parent = dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
}

function skipReason(env: NodeJS.ProcessEnv, packageRoot: string | null | undefined): string | null {
  if (env.XINGULAR_HARNESS_NO_UPDATE_CHECK === '1') return 'Update checks are turned off by XINGULAR_HARNESS_NO_UPDATE_CHECK.'
  if (env.CI) return 'Update checks are skipped in CI.'
  // A test or mirror registry is an explicit request to check, even from a checkout.
  if (!env.XINGULAR_HARNESS_UPDATE_REGISTRY && packageRoot && existsSync(join(packageRoot, '.git'))) return 'This copy runs from a source checkout; update it with Git.'
  return null
}

function readCache(stateDir: string): CachedCheck | null {
  try {
    const cached = readJson<CachedCheck>(join(stateDir, CACHE_FILE))
    return cached && typeof cached.checkedAt === 'string' && typeof cached.latest === 'string' && typeof cached.channel === 'string' ? cached : null
  } catch {
    return null
  }
}

async function fetchDistTag(options: UpdateCheckOptions, channel: UpdateChannel): Promise<string> {
  const registry = (options.env?.XINGULAR_HARNESS_UPDATE_REGISTRY || DEFAULT_UPDATE_REGISTRY).replace(/\/+$/, '')
  const response = await (options.fetch ?? fetch)(`${registry}/-/package/${PACKAGE_NAME.replace('/', '%2f')}/dist-tags`, {
    headers: { accept: 'application/json', 'user-agent': 'xingular-harness-update-check' },
    signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`The registry answered ${response.status}.`)
  const tags = await response.json() as Record<string, unknown>
  const latest = tags?.[channel]
  if (typeof latest !== 'string' || !parseVersion(latest)) throw new Error(`The registry has no ${channel} version.`)
  return latest
}

/**
 * Compares the running version with the newest one on its own npm channel. It never throws: a skipped
 * check is `disabled` and a failed one is `unknown`. A check from the last day is reused unless `fresh`.
 */
export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateStatus> {
  const env = options.env ?? process.env
  const now = options.now ?? (() => new Date())
  const channel = updateChannel(options.version)
  const base = { current: options.version, channel, installCommand: installCommand(channel) }

  const skipped = skipReason(env, options.packageRoot)
  if (skipped) return { ...base, state: 'disabled', reason: skipped }

  let checked = options.fresh ? null : readCache(options.stateDir)
  if (checked && (checked.channel !== channel || now().getTime() - Date.parse(checked.checkedAt) >= UPDATE_CHECK_TTL_MS || !(Date.parse(checked.checkedAt) <= now().getTime()))) checked = null
  if (!checked) {
    try {
      checked = { checkedAt: now().toISOString(), channel, latest: await fetchDistTag({ ...options, env }, channel) }
    } catch (error) {
      return { ...base, state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
    }
    try { writeJson(join(options.stateDir, CACHE_FILE), checked) } catch { /* the next start checks again */ }
  }

  const order = compareVersions(checked.latest, options.version)
  if (order === null) return { ...base, state: 'unknown', latest: checked.latest, checkedAt: checked.checkedAt, reason: 'A version could not be read.' }
  return { ...base, state: order > 0 ? 'available' : 'current', latest: checked.latest, checkedAt: checked.checkedAt }
}
