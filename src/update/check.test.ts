import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { checkForUpdate, compareVersions, findPackageRoot, installCommand, updateChannel } from './check'

const tags = (value: Record<string, string>) => vi.fn(async () => new Response(JSON.stringify(value), { status: 200 })) as unknown as typeof fetch
const folder = () => mkdtempSync(join(tmpdir(), 'update-check-'))
const now = () => new Date('2026-11-09T12:00:00.000Z')
const options = (version: string, fetchFn: typeof fetch, stateDir = folder()) => ({ version, stateDir, packageRoot: null, env: {}, fetch: fetchFn, now })

describe('update channels and versions', () => {
  it('follows unstable for unstable previews and latest otherwise', () => {
    expect(updateChannel('2.3.6-unstable')).toBe('unstable')
    expect(updateChannel('2.3.6-unstable.2')).toBe('unstable')
    expect(updateChannel('1.2.0')).toBe('latest')
    expect(installCommand('unstable')).toBe('npm install -g @xingular/harness@unstable')
  })

  it('orders versions by semantic version rules', () => {
    expect(compareVersions('2.3.7-unstable', '2.3.6-unstable')).toBe(1)
    expect(compareVersions('2.3.6-unstable.2', '2.3.6-unstable')).toBe(1)
    expect(compareVersions('2.3.6-unstable.10', '2.3.6-unstable.9')).toBe(1)
    expect(compareVersions('2.3.6', '2.3.6-unstable')).toBe(1)
    expect(compareVersions('1.2.0', '1.10.0')).toBe(-1)
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0)
    expect(compareVersions('nope', '1.2.0')).toBeNull()
  })
})

describe('checkForUpdate', () => {
  it('reports a newer version on the same channel only', async () => {
    const fetchFn = tags({ latest: '9.0.0', unstable: '2.3.7-unstable' })
    expect(await checkForUpdate(options('2.3.6-unstable', fetchFn))).toMatchObject({ state: 'available', latest: '2.3.7-unstable', channel: 'unstable' })
    expect(await checkForUpdate(options('9.0.0', fetchFn))).toMatchObject({ state: 'current', latest: '9.0.0', channel: 'latest' })
    expect(await checkForUpdate(options('2.3.8-unstable', fetchFn))).toMatchObject({ state: 'current' })
  })

  it('asks the dist-tags document of the configured registry', async () => {
    const fetchFn = tags({ unstable: '2.3.7-unstable' })
    await checkForUpdate({ ...options('2.3.6-unstable', fetchFn), env: { XINGULAR_HARNESS_UPDATE_REGISTRY: 'http://127.0.0.1:9/' } })
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('http://127.0.0.1:9/-/package/@xingular%2fharness/dist-tags')
  })

  it('reuses a check from the last day and asks again after it or when fresh', async () => {
    const stateDir = folder()
    const first = tags({ unstable: '2.3.7-unstable' })
    await checkForUpdate(options('2.3.6-unstable', first, stateDir))
    expect(JSON.parse(readFileSync(join(stateDir, 'update-check.json'), 'utf8'))).toMatchObject({ channel: 'unstable', latest: '2.3.7-unstable' })

    const second = tags({ unstable: '2.3.8-unstable' })
    expect(await checkForUpdate(options('2.3.6-unstable', second, stateDir))).toMatchObject({ latest: '2.3.7-unstable' })
    expect(second).not.toHaveBeenCalled()

    expect(await checkForUpdate({ ...options('2.3.6-unstable', second, stateDir), fresh: true })).toMatchObject({ latest: '2.3.8-unstable' })
    const later = () => new Date('2026-11-10T12:00:01.000Z')
    const third = tags({ unstable: '2.3.9-unstable' })
    expect(await checkForUpdate({ ...options('2.3.6-unstable', third, stateDir), now: later })).toMatchObject({ latest: '2.3.9-unstable' })
  })

  it('ignores a cached check for the other channel', async () => {
    const stateDir = folder()
    writeFileSync(join(stateDir, 'update-check.json'), JSON.stringify({ checkedAt: now().toISOString(), channel: 'latest', latest: '9.0.0' }))
    const fetchFn = tags({ unstable: '2.3.7-unstable' })
    expect(await checkForUpdate(options('2.3.6-unstable', fetchFn, stateDir))).toMatchObject({ latest: '2.3.7-unstable' })
  })

  it('is unknown when the registry fails or answers nonsense', async () => {
    const down = vi.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
    expect(await checkForUpdate(options('2.3.6-unstable', down))).toMatchObject({ state: 'unknown', reason: 'offline' })
    const missing = vi.fn(async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    expect(await checkForUpdate(options('2.3.6-unstable', missing))).toMatchObject({ state: 'unknown', reason: 'The registry answered 404.' })
    expect(await checkForUpdate(options('2.3.6-unstable', tags({ latest: '1.2.0' })))).toMatchObject({ state: 'unknown' })
    expect(await checkForUpdate(options('2.3.6-unstable', tags({ unstable: 'garbage' })))).toMatchObject({ state: 'unknown' })
  })

  it('is disabled by the opt-out, in CI, and in a source checkout', async () => {
    const fetchFn = tags({ unstable: '2.3.7-unstable' })
    expect(await checkForUpdate({ ...options('2.3.6-unstable', fetchFn), env: { XINGULAR_HARNESS_NO_UPDATE_CHECK: '1' } })).toMatchObject({ state: 'disabled' })
    expect(await checkForUpdate({ ...options('2.3.6-unstable', fetchFn), env: { CI: 'true' } })).toMatchObject({ state: 'disabled' })
    const checkout = folder()
    mkdirSync(join(checkout, '.git'))
    expect(await checkForUpdate({ ...options('2.3.6-unstable', fetchFn), packageRoot: checkout })).toMatchObject({ state: 'disabled' })
    expect(fetchFn).not.toHaveBeenCalled()
    expect(await checkForUpdate({ ...options('2.3.6-unstable', fetchFn), packageRoot: checkout, env: { XINGULAR_HARNESS_UPDATE_REGISTRY: 'http://127.0.0.1:9' } })).toMatchObject({ state: 'available' })
  })

  it('finds this package folder', () => {
    expect(findPackageRoot()).toBe(join(__dirname, '..', '..'))
  })
})
