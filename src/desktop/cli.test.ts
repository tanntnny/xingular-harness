import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { runDesktopCli } from './cli'
import { readDesktopConfig } from './config'

function cli() {
  const home = mkdtempSync(join(tmpdir(), 'desktop-cli-'))
  const out: string[] = []
  const stateDir = join(home, '.xagent', 'state')
  const run = (...args: string[]) => runDesktopCli(args, { home, write: (text) => void out.push(text), status: async (dir) => ({ available: true, version: '1.2.0', reason: null, permissions: { at: 't', accessibility: 'denied', screenRecording: 'granted' }, approvedApps: readDesktopConfig(dir).approvedApps, alwaysAllow: readDesktopConfig(dir).alwaysAllow }) })
  return { run, out, text: () => out.join(''), stateDir }
}

describe('xagent desktop', () => {
  it('reports status and how to fix a denied permission', async () => {
    const { run, text } = cli()
    expect(await run('status')).toBe(0)
    expect(text()).toContain('1.2.0 runs')
    expect(text()).toContain('Accessibility:   denied')
    expect(text()).toContain('Always allow:    disabled')
    expect(text()).toContain('System Settings')
    expect(text()).toContain('none')
  })

  it('approves and revokes an app by bundle id, on this device only', async () => {
    const { run, text, stateDir } = cli()
    expect(await run('approve', 'com.apple.TextEdit', '--name', 'TextEdit')).toBe(0)
    expect(readDesktopConfig(stateDir).approvedApps.map((app) => app.bundleId)).toEqual(['com.apple.TextEdit'])
    expect(text()).toContain('com.apple.TextEdit  TextEdit')
    expect(await run('revoke', 'com.apple.TextEdit')).toBe(0)
    expect(readDesktopConfig(stateDir).approvedApps).toEqual([])
  })

  it('refuses an app that can never be approved, and a name that is not a bundle id', async () => {
    const { run, text, stateDir } = cli()
    expect(await run('approve', 'com.apple.Terminal')).toBe(2)
    expect(text()).toContain('terminal runs commands')
    expect(await run('approve', 'not a bundle id')).toBe(2)
    expect(readDesktopConfig(stateDir).approvedApps).toEqual([])
  })

  it('toggles always allow across all apps', async () => {
    const { run, text, stateDir } = cli()
    expect(await run('always-allow')).toBe(0)
    expect(text()).toContain('Always allow:    disabled')
    expect(await run('always-allow', 'on')).toBe(0)
    expect(readDesktopConfig(stateDir).alwaysAllow).toBe(true)
    expect(await run('always-allow', 'off')).toBe(0)
    expect(readDesktopConfig(stateDir).alwaysAllow).toBe(false)
    expect(await run('always-allow', 'invalid')).toBe(2)
  })

  it('prints usage for an unknown command', async () => {
    const { run, text } = cli()
    expect(await run('frobnicate')).toBe(2)
    expect(text()).toContain('Usage: xagent desktop')
    expect(await run('help')).toBe(0)
  })
})
