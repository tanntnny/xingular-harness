import { describe, expect, it, vi } from 'vitest'

import type { UpdateStatus } from './check'
import { runUpdateCli, updateStatusText } from './cli'

const available: UpdateStatus = { state: 'available', current: '2.3.6-unstable', latest: '2.3.7-unstable', channel: 'unstable', installCommand: 'npm install -g @xingular/harness@unstable' }

function run(status: UpdateStatus, argv: string[] = [], answer?: string) {
  let output = ''
  const install = vi.fn(async () => ({ ok: true, version: status.latest, output: '' }))
  const result = runUpdateCli(argv, {
    stateDir: '/unused', write: text => { output += text }, check: async () => status, install,
    ...(answer === undefined ? {} : { ask: async () => answer })
  })
  return result.then(code => ({ code, output, install }))
}

describe('xagent update', () => {
  it('installs after the person agrees', async () => {
    const { code, output, install } = await run(available, [], 'y')
    expect(code).toBe(0)
    expect(install).toHaveBeenCalledOnce()
    expect(output).toContain('Installed 2.3.7-unstable. Quit and reopen xagent to use it.')
  })

  it('installs nothing when declined, with --check, or without a terminal to ask', async () => {
    expect((await run(available, [], 'n')).install).not.toHaveBeenCalled()
    expect((await run(available, ['--check'], 'y')).install).not.toHaveBeenCalled()
    const unattended = await run(available)
    expect(unattended.install).not.toHaveBeenCalled()
    expect(unattended.output).toContain('npm install -g @xingular/harness@2.3.7-unstable')
  })

  it('describes every state', () => {
    expect(updateStatusText({ ...available, state: 'current', latest: '2.3.6-unstable' })).toBe('You have the newest unstable version, 2.3.6-unstable.')
    expect(updateStatusText({ ...available, state: 'disabled', reason: 'Off.' })).toBe('Update check skipped: Off.')
    expect(updateStatusText({ ...available, state: 'unknown', reason: 'offline' })).toContain('npm install -g @xingular/harness@unstable')
  })
})
