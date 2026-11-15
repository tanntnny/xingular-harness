import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { neverAllowed, parseApps, resolveApp } from './apps'
import { binaryAvailability, DESKTOP_VERSION, resolveDesktopBinary } from './binary'
import { approveApp, readDesktopConfig, recordPermissions, revokeApp, setAlwaysAllow } from './config'
import { desktopServerMethods } from './serverMethods'

/** A package folder shaped like the real one, with files whose digests we choose. */
function packageWith(contents: { binary: string; helper: string }, version = DESKTOP_VERSION): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-pkg-'))
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'agent-desktop', version }))
  writeFileSync(join(dir, 'bin', 'agent-desktop-darwin-arm64'), contents.binary)
  writeFileSync(join(dir, 'bin', 'agent-desktop-macos-helper-darwin-arm64'), contents.helper)
  chmodSync(join(dir, 'bin', 'agent-desktop-darwin-arm64'), 0o755)
  chmodSync(join(dir, 'bin', 'agent-desktop-macos-helper-darwin-arm64'), 0o755)
  return dir
}

describe('finding agent-desktop', () => {
  it('runs nothing on a platform it has not been checked on', () => {
    expect(resolveDesktopBinary({ platformKey: 'linux-x64' })).toMatchObject({ ok: false, reason: expect.stringContaining('macOS only') })
    expect(binaryAvailability({ platformKey: 'win32-x64' }).state).toBe('unavailable')
  })

  it('reports a missing package and how to fix it', () => {
    expect(resolveDesktopBinary({ platformKey: 'darwin-arm64', packageDir: null })).toMatchObject({ ok: false, reason: 'The agent-desktop package is not installed.' })
  })

  it('refuses files that are not the checked release, even in a package with the right name', () => {
    const result = resolveDesktopBinary({ platformKey: 'darwin-arm64', packageDir: packageWith({ binary: 'tampered', helper: 'tampered' }) })
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('do not match') })
  })

  it('refuses another version of the package, and an incomplete one', () => {
    expect(resolveDesktopBinary({ platformKey: 'darwin-arm64', packageDir: packageWith({ binary: 'a', helper: 'b' }, '9.9.9') })).toMatchObject({ ok: false, reason: expect.stringContaining('9.9.9') })
    const dir = mkdtempSync(join(tmpdir(), 'desktop-pkg-'))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'agent-desktop', version: DESKTOP_VERSION }))
    expect(resolveDesktopBinary({ platformKey: 'darwin-arm64', packageDir: dir })).toMatchObject({ ok: false, reason: expect.stringContaining('incomplete') })
  })

  it('accepts the package installed beside this Harness (macOS)', () => {
    const result = resolveDesktopBinary()
    if (process.platform !== 'darwin' || !result.ok) return
    expect(result.value.version).toBe(DESKTOP_VERSION)
    expect(binaryAvailability()).toEqual({ state: 'ready' })
  })
})

describe('the approved apps on this device', () => {
  it('starts empty and keeps only valid bundle ids', () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-config-'))
    expect(readDesktopConfig(dir)).toEqual({ approvedApps: [], seen: null, alwaysAllow: false })
    writeFileSync(join(dir, 'desktop.json'), JSON.stringify({ approvedApps: [{ bundleId: 'com.apple.TextEdit', name: 'TextEdit' }, { bundleId: 'not a bundle id', name: 'x' }, { name: 'no id' }, 7], seen: { at: 'now', accessibility: 'yes' } }))
    expect(readDesktopConfig(dir).approvedApps.map((app) => app.bundleId)).toEqual(['com.apple.TextEdit'])
    expect(readDesktopConfig(dir).seen).toEqual({ at: 'now', accessibility: 'unknown', screenRecording: 'unknown' })
  })

  it('toggles always allow across all apps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-config-'))
    expect(readDesktopConfig(dir).alwaysAllow).toBe(false)
    expect(setAlwaysAllow(dir, true).alwaysAllow).toBe(true)
    expect(readDesktopConfig(dir).alwaysAllow).toBe(true)
    expect(setAlwaysAllow(dir, false).alwaysAllow).toBe(false)
    expect(readDesktopConfig(dir).alwaysAllow).toBe(false)
  })

  it('approves once, revokes, and remembers what the last check saw', () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-config-'))
    approveApp(dir, { bundleId: 'com.apple.TextEdit', name: 'TextEdit' })
    approveApp(dir, { bundleId: 'com.apple.TextEdit', name: 'TextEdit' })
    expect(readDesktopConfig(dir).approvedApps).toHaveLength(1)
    expect(() => approveApp(dir, { bundleId: 'bad id', name: 'x' })).toThrow(/bundle id/)
    recordPermissions(dir, { at: 't', accessibility: 'granted', screenRecording: 'denied' })
    expect(revokeApp(dir, 'com.apple.TextEdit').approvedApps).toEqual([])
    expect(readDesktopConfig(dir).seen).toMatchObject({ accessibility: 'granted', screenRecording: 'denied' })
  })
})

describe('choosing an app', () => {
  const apps = parseApps({ apps: [
    { bundle_id: 'com.apple.TextEdit', name: 'TextEdit', pid: 1 },
    { bundle_id: 'com.brave.Browser', name: 'Brave Browser', pid: 2 },
    { bundle_id: 'com.brave.Browser.beta', name: 'Brave Browser', pid: 3 },
    { name: 'ControlStrip', pid: 4 },
    { bundle_id: 5, name: 'bad' }
  ] })

  it('drops apps that have no bundle id, because nothing could approve them', () => {
    expect(apps.map((app) => app.bundleId)).toEqual(['com.apple.TextEdit', 'com.brave.Browser', 'com.brave.Browser.beta'])
    expect(parseApps(null)).toEqual([])
  })

  it('takes an exact bundle id or an exact name, and never guesses', () => {
    expect(resolveApp(apps, 'com.apple.TextEdit')).toMatchObject({ ok: true, app: { name: 'TextEdit' } })
    expect(resolveApp(apps, 'textedit')).toMatchObject({ ok: true, app: { bundleId: 'com.apple.TextEdit' } })
    expect(resolveApp(apps, 'Text')).toMatchObject({ ok: false })
    expect(resolveApp(apps, '')).toMatchObject({ ok: false })
  })

  it('refuses a name that two apps share', () => {
    expect(resolveApp(apps, 'Brave Browser')).toMatchObject({ ok: false, reason: expect.stringContaining('several apps') })
    expect(resolveApp(apps, 'com.brave.Browser')).toMatchObject({ ok: true })
  })

  it('never allows terminals, system settings, or the keychain', () => {
    for (const id of ['com.apple.Terminal', 'com.googlecode.iterm2', 'dev.warp.Warp-Stable', 'com.mitchellh.ghostty', 'com.apple.systempreferences', 'com.apple.keychainaccess', 'com.apple.SecurityAgent', 'com.apple.ScriptEditor2']) {
      expect(neverAllowed(id), id).toEqual(expect.any(String))
    }
    expect(neverAllowed('com.apple.TextEdit')).toBeNull()
  })
})

describe('desktop server methods', () => {
  it('reads config, approves, revokes, and toggles always allow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-server-'))
    const harness = { stateDir: dir } as never
    const methods = desktopServerMethods(harness)

    const initial = await methods['desktop.config']({}) as { approvedApps: unknown[]; alwaysAllow: boolean }
    expect(initial).toEqual({ approvedApps: [], alwaysAllow: false })

    const updated = await methods['desktop.setAlwaysAllow']({ enabled: true }) as { approvedApps: unknown[]; alwaysAllow: boolean }
    expect(updated.alwaysAllow).toBe(true)
    expect((await methods['desktop.config']({}) as { alwaysAllow: boolean }).alwaysAllow).toBe(true)

    expect(() => methods['desktop.setAlwaysAllow']({ enabled: 'yes' as never })).toThrow(/boolean/)

    const approved = await methods['desktop.approve']({ bundleId: 'com.apple.TextEdit', name: 'TextEdit' }) as { approvedApps: { bundleId: string }[] }
    expect(approved.approvedApps.map((app) => app.bundleId)).toEqual(['com.apple.TextEdit'])

    const revoked = await methods['desktop.revoke']({ bundleId: 'com.apple.TextEdit' }) as { approvedApps: unknown[] }
    expect(revoked.approvedApps).toEqual([])
  })
})
