import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { rootWithProject } from '../../tests/helpers'
import { SOCKET_ENV, TOKEN_ENV, socketCall, type SocketConnection } from './client'

const open: Harness[] = []
afterEach(async () => { for (const harness of open.splice(0)) await harness.close() })

async function setup() {
  const root = rootWithProject()
  const stateDir = mkdtempSync(join(tmpdir(), 'terminal-work-slice-settings-'))
  const harness = createHarness({
    dataRoot: root,
    stateDir,
    secrets: memorySecretStore(),
    assets: { node: '/opt/node', cli: '/opt/harness/cli.js', piExtension: '/opt/harness/terminal-pi.js', openTui: '/opt/harness/terminal-opentui.js' }
  })
  open.push(harness)
  const account = harness.accounts.create('Main', 'apiKey').accounts[0]!
  const launch = await harness.terminals.prepare({
    sessionId: 'work-slice-settings-terminal', accountId: account.id, cwd: root,
    sessionFolder: join(root, 'sessions', 'work-slice-settings-terminal')
  })
  const connection: SocketConnection = { socket: String(launch.env[SOCKET_ENV]), token: String(launch.env[TOKEN_ENV]) }
  const { key } = await socketCall<{ key: string }>(connection, 'control.claim')
  const call = <T>(method: string, params: Record<string, unknown> = {}) => socketCall<T>(connection, method, params, 5_000, key)
  return { connection, call, harness }
}

describe('shared compaction settings in a terminal', () => {
  it('requires terminal control and shares validated updates with the Harness', async () => {
    const { connection, call, harness } = await setup()

    await expect(socketCall(connection, 'terminal.workSlice.settings.get')).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(call('terminal.workSlice.settings.get')).resolves.toEqual({ maxCompactions: 4 })
    await expect(call('terminal.workSlice.settings.update', { maxCompactions: 0 })).resolves.toEqual({ maxCompactions: 0 })
    expect(harness.workSliceSettings.read()).toEqual({ maxCompactions: 0 })
    await expect(call('terminal.workSlice.settings.update', { maxCompactions: 1.5 })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(harness.workSliceSettings.read()).toEqual({ maxCompactions: 0 })
  })
})
