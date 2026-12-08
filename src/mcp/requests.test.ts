import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { NOT_NOW } from '../tools/requestCapability'
import { CONNECT, requestConnectionTool, type ConnectionProposal } from '../tools/requestConnection'
import { connectionInputFor, connectionScopeFor, createConnectionRequests } from './requests'

const fixture = join(dirname(fileURLToPath(import.meta.url)), '../../tests/mcp-fixture.mjs')
const open: Harness[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
})

function fresh(): Harness {
  const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'harness-request-data-')), stateDir: mkdtempSync(join(tmpdir(), 'harness-request-state-')), secrets: memorySecretStore() })
  open.push(harness)
  return harness
}

const proposal = (fields: Partial<ConnectionProposal> = {}): ConnectionProposal => ({
  name: 'Fixture', kind: 'local', command: process.execPath, args: [fixture], url: null, auth: 'none', envKeys: [], headerKeys: [], ...fields
})

describe('where a requested connection is switched on', () => {
  it('takes the narrowest scope the caller works in', () => {
    expect(connectionScopeFor({ projectId: 'project-1', agentId: 'agent-1' })).toBe('project')
    expect(connectionScopeFor({ agentId: 'agent-1' })).toBe('agent')
    expect(connectionScopeFor({})).toBe('global')
  })

  it('writes exactly that scope, and never a credential', () => {
    const agent = connectionInputFor(proposal(), { agentId: 'agent-1' })
    expect([agent.global, agent.agentIds, agent.projectIds]).toEqual([false, ['agent-1'], []])
    const project = connectionInputFor(proposal(), { projectId: 'project-1', agentId: 'agent-1' })
    expect([project.global, project.agentIds, project.projectIds]).toEqual([false, [], ['project-1']])
    const everyone = connectionInputFor(proposal({ kind: 'remote', command: '', args: [], url: 'https://mcp.example.com/mcp', auth: 'oauth' }), {})
    expect([everyone.global, everyone.url, everyone.auth, everyone.command]).toEqual([true, 'https://mcp.example.com/mcp', 'oauth', ''])
    // A proposal carries names, never values, so there is nothing to write into the secret store.
    for (const input of [agent, project, everyone]) expect(Object.keys(input)).not.toContain('env')
    expect(Object.keys(agent)).not.toContain('headers')
  })
})

describe('whether a proposal can be connected', () => {
  it('refuses a name that is taken, an executable that is not installed, and plain http elsewhere', async () => {
    const harness = fresh()
    const requests = createConnectionRequests({ apps: harness.apps, caller: { agentId: 'agent-1' } })
    expect(requests.problem(proposal())).toBeNull()
    await harness.apps.save({ ...connectionInputFor(proposal(), { agentId: 'agent-1' }), env: {} })
    expect(requests.problem(proposal({ name: 'fixture' }))).toContain('A connection named "Fixture" already exists')
    expect(requests.problem(proposal({ name: 'Other', command: '/missing/fixture' }))).toContain('is not on this computer')
    expect(requests.problem(proposal({ name: 'Web', kind: 'remote', command: '', args: [], url: 'http://mcp.example.com/mcp' }))).toContain('https:// address')
  })
})

describe('connecting for real', () => {
  it('adds a server, connects once, and reaches it for the agent that asked', async () => {
    const harness = fresh()
    const caller = { agentId: 'agent-1', actor: 'Chat' as const }
    const requests = createConnectionRequests({ apps: harness.apps, caller })
    expect(requests.scope).toBe('agent')

    const result = await requests.connect(proposal())
    expect(result).toEqual({ tools: 2, error: null })

    const saved = harness.apps.connections.list()
    expect(saved).toHaveLength(1)
    expect([saved[0].name, saved[0].kind, saved[0].enabled, saved[0].agentIds, saved[0].projectIds, saved[0].global]).toEqual(['Fixture', 'local', true, ['agent-1'], [], false])
    expect(saved[0].tools.map((tool) => (tool as { name: string }).name).sort()).toEqual(['change_record', 'read_record'])
    expect(harness.apps.connections.forScope({ agentId: 'agent-1' }).map((item) => item.id)).toEqual([saved[0].id])
    expect(harness.apps.connections.forScope({ agentId: 'someone-else' })).toEqual([])
    // The record carries no secret value: the fixture server needs none, and none was written.
    expect(readFileSync(join(harness.stateDir, 'connections.json'), 'utf8')).not.toContain('MCP_FIXTURE_VALUE')
  })

  it('keeps a server that was added but could not start, and says so', async () => {
    const harness = fresh()
    const requests = createConnectionRequests({ apps: harness.apps, caller: { agentId: 'agent-1' } })
    const result = await requests.connect(proposal({ command: process.execPath, args: ['/missing/fixture.mjs'] }))
    expect(result.tools).toBe(0)
    expect(result.error).toBeTruthy()
    expect(harness.apps.connections.list().map((item) => item.name)).toEqual(['Fixture'])
  })

  it('turns the model\'s request and the person\'s Connect into a working connection', async () => {
    const harness = fresh()
    const caller = { agentId: 'agent-1', actor: 'Chat' as const }
    const questions: string[] = []
    const tool = requestConnectionTool({
      run: { requestAnswer: async (input) => { questions.push(input.question); return { selected: [CONNECT] } } },
      port: createConnectionRequests({ apps: harness.apps, caller })
    })
    const answer = await tool.execute({ name: 'Roblox Studio', kind: 'local', command: process.execPath, args: [fixture], reason: 'Read the open place.' }) as string
    expect(questions[0]).toContain(`It runs on this computer: "${process.execPath} ${fixture}".`)
    expect(answer).toContain('Roblox Studio is connected and offers 2 tools')
    expect(harness.apps.connections.list().map((item) => [item.name, item.agentIds])).toEqual([['Roblox Studio', ['agent-1']]])
  })

  it('adds nothing when the person chooses Not now', async () => {
    const harness = fresh()
    const tool = requestConnectionTool({
      run: { requestAnswer: async () => ({ selected: [NOT_NOW] }) },
      port: createConnectionRequests({ apps: harness.apps, caller: { agentId: 'agent-1' } })
    })
    await tool.execute({ name: 'Roblox Studio', kind: 'local', command: process.execPath, args: [fixture], reason: 'x' })
    expect(harness.apps.connections.list()).toEqual([])
  })
})
