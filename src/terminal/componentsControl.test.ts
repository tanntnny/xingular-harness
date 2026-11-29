import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { headVariant, lineage, seed, versionRecord } from '../variant/store'
import { rootWithProject, writeFile } from '../../tests/helpers'
import { SOCKET_ENV, TOKEN_ENV, socketCall, type SocketConnection } from './client'

const open: Harness[] = []
afterEach(async () => { for (const harness of open.splice(0)) await harness.close() })

async function setup(scope: string | null = 'components-scope') {
  const root = rootWithProject()
  const stateDir = mkdtempSync(join(tmpdir(), 'terminal-components-'))
  writeFile(join(root, 'registry/skills/review/SKILL.md'), '---\nname: review\ndescription: Review a change.\n---\nCheck the diff.\n')
  writeFile(join(root, 'registry/prompts/outline.md'), '---\nname: Outline\ndescription: Draft an outline.\n---\nWrite headings.\n')
  writeFile(join(root, 'registry/rules/testing.md'), '---\nname: Testing\ndescription: Run tests.\n---\nRun the focused tests before shipping.\n')
  if (scope) seed(root, scope, { 'systemprompt.md': 'Review changes.\n', 'guardrails.md': '', 'memory.md': '', 'tool_guidance.md': '' })
  const harness = createHarness({ dataRoot: root, stateDir, secrets: memorySecretStore(), assets: { node: '/opt/node', cli: '/opt/harness/cli.js', piExtension: '/opt/harness/terminal-pi.js', openTui: '/opt/harness/terminal-opentui.js' } })
  open.push(harness)
  const account = harness.accounts.create('Main', 'apiKey').accounts[0]
  const launch = await harness.terminals.prepare({
    sessionId: 'component-terminal', accountId: account.id, cwd: root,
    sessionFolder: join(root, 'sessions', 'component-terminal'),
    ...(scope ? { variant: { scope } } : {})
  })
  const connection: SocketConnection = { socket: String(launch.env[SOCKET_ENV]), token: String(launch.env[TOKEN_ENV]) }
  const { key } = await socketCall<{ key: string }>(connection, 'control.claim')
  const call = <T>(method: string, params?: Record<string, unknown>) => socketCall<T>(connection, method, params ?? {}, 5_000, key)
  return { root, scope, connection, call }
}


describe('person-controlled components in a terminal', () => {
  it('lists the library, adds skills and rules as new versions, rejects prompts, and is idempotent', async () => {
    const { root, scope, connection, call } = await setup()
    await expect(socketCall(connection, 'terminal.components.list')).rejects.toMatchObject({ code: 'unauthorized' })
    const listed = await call<{ items: Array<{ id: string }>; addedIds: string[]; writable: boolean; fingerprint: string }>('terminal.components.list')
    expect(listed.items.map(item => item.id)).toEqual(['prompts/outline', 'rules/testing', 'skills/review'])
    expect(listed).toMatchObject({ addedIds: [], writable: true })

    const first = await call<{ fingerprint: string; alreadyPresent: boolean }>('terminal.components.add', { id: 'skills/review' })
    expect(first.alreadyPresent).toBe(false)
    expect(first.fingerprint).not.toBe(listed.fingerprint)
    expect(headVariant(root, scope!)?.variant['skills/review/SKILL.md']).toContain('Check the diff.')
    expect(versionRecord(root, scope!, first.fingerprint)?.source).toMatchObject({ kind: 'edit', components: ['skills/review'] })

    const duplicate = await call<{ fingerprint: string; alreadyPresent: boolean }>('terminal.components.add', { id: 'skills/review' })
    expect(duplicate).toEqual({ fingerprint: first.fingerprint, alreadyPresent: true })
    const second = await call<{ fingerprint: string; alreadyPresent: boolean }>('terminal.components.add', { id: 'rules/testing' })
    expect(second.alreadyPresent).toBe(false)
    expect(headVariant(root, scope!)?.variant['guardrails.md']).toContain('Run the focused tests before shipping.')
    expect(lineage(root, scope!).map(item => item.source.kind)).toEqual(['edit', 'edit', 'seed'])
    await expect(call('terminal.components.add', { id: 'prompts/outline' })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(call('terminal.components.add', { id: 'skills/missing' })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('keeps a terminal without an attached Harness scope browse-only', async () => {
    const { call } = await setup(null)
    const listed = await call<{ writable: boolean; addedIds: string[] }>('terminal.components.list')
    expect(listed).toEqual(expect.objectContaining({ writable: false, addedIds: [] }))
    await expect(call('terminal.components.add', { id: 'skills/review' })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('shows the plugin-owned REA connector through the protected browser and follows its switch', async () => {
    const { call } = await setup()
    const row = async () => (await call<{ items: Array<{ id: string; status: string; connectionId?: string }> }>('terminal.browser.snapshot')).items.find(item => item.id === 'contribution:rea/connection/builtin-rea')
    expect(await row()).toMatchObject({ status: 'Disabled for this scope' })
    await call('plugins.attach', { id: 'rea', everywhere: true })
    expect(await row()).toMatchObject({ status: 'Enabled for this scope' })
    expect((await row())?.connectionId).toBeUndefined()
    await call('plugins.detach', { id: 'rea', everywhere: true })
    expect(await row()).toMatchObject({ status: 'Disabled for this scope' })
  })

  it('creates and imports inert library items through the protected terminal', async () => {
    const { root, call } = await setup()
    const file = join(root, 'checklist.md')
    writeFile(file, 'Check every item.\n')
    await call('terminal.browser.createComponent', { kind: 'skills', name: 'Audit' })
    await call('terminal.browser.importDocument', { kind: 'rules', path: file })
    const listed = await call<{ items: Array<{ id: string }> }>('terminal.components.list')
    expect(listed.items.map(item => item.id)).toContain('skills/audit')
    expect(listed.items.map(item => item.id)).toContain('rules/checklist')
    await expect(call('terminal.browser.importDocument', { kind: '../outside', path: file })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('requires the private control key for browser reads, imports and connection mutations', async () => {
    const { connection, call } = await setup()
    for (const method of ['terminal.browser.snapshot', 'terminal.browser.read', 'terminal.browser.importSkill', 'terminal.browser.importDocument', 'terminal.browser.createComponent', 'terminal.browser.removeComponent', 'terminal.browser.validateComponent', 'terminal.browser.connections.save']) {
      await expect(socketCall(connection, method, { id: 'variant:systemprompt.md', path: '/tmp', input: {} })).rejects.toMatchObject({ code: 'unauthorized' })
    }
    const snapshot = await call<{ variant: { pinned: string; latest: string }; items: { id: string }[] }>('terminal.browser.snapshot')
    expect(snapshot.variant.pinned).toBe(snapshot.variant.latest)
    expect(snapshot.items.some(item => item.id.startsWith('foundation:'))).toBe(true)
    await expect(call('terminal.browser.read', { id: 'variant:../../secrets.json' })).rejects.toMatchObject({ code: 'invalid_request' })
  })
})
