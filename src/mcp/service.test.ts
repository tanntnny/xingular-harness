import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness, type HarnessOptions } from '../harness'
import type { RunEvent } from '../sessions/contracts'
import type { ToolPolicy } from '../sessions/policy'
import type { PiSessionLike } from '../sessions/runner'
import { allowed, redactJsonField, scrubSensitive, scrubWith, setAgentScope, validateScopeIds, webUrl } from './connections'
import type { BrokerSession } from './service'
import { compactTools, pageTools } from './service'
import { connectionSchema, type Connection } from './types'
import type { McpManager } from './manager'
import * as builtin from './builtinConnections'
import { load as loadAttachments, save as saveAttachments, set as setAttachment } from '../plugins/attachments'

const fixture = join(dirname(fileURLToPath(import.meta.url)), '../../tests/mcp-fixture.mjs')
const connection = (fields: Partial<Connection>): Connection => connectionSchema.parse(fields)
const scope = { agentId: 'agent-test', projectId: 'project-test' }

describe('who may reach a connection', () => {
  it('global access applies to future agents and honors overrides', () => {
    const item = connection({ enabled: true, global: true })
    expect(allowed(item, scope)).toBe(true)
    expect(allowed({ ...item, excludedAgentIds: ['agent-test'] }, scope)).toBe(false)
    expect(allowed({ ...item, excludedProjectIds: ['project-test'] }, scope)).toBe(false)
    expect(allowed({ ...item, enabled: false }, scope)).toBe(false)
  })

  it('local access requires an explicit agent or project', () => {
    const item = connection({ enabled: true })
    expect(allowed(item, scope)).toBe(false)
    expect(allowed({ ...item, agentIds: ['agent-test'] }, scope)).toBe(true)
    expect(allowed({ ...item, projectIds: ['project-test'] }, scope)).toBe(true)
  })

  it('giving an agent its connections is exact and preserves other scopes', () => {
    const creator = { agentId: 'creator' }
    const all = [
      connection({ id: 'global', name: 'Global', enabled: true, global: true, agentIds: ['existing'] }),
      connection({ id: 'scoped', name: 'Scoped', enabled: true, agentIds: ['creator', 'existing'] }),
      connection({ id: 'private', name: 'Private', enabled: true, agentIds: ['existing'] })
    ]
    expect(() => validateScopeIds(all, creator, ['scoped'])).not.toThrow()
    expect(() => validateScopeIds(all, creator, ['private'])).toThrow('outside your connection scope')
    expect(() => validateScopeIds(all, creator, ['missing'])).toThrow()
    setAgentScope(all, 'helper', ['scoped'])
    const helper = { agentId: 'helper' }
    expect(all.map((item) => allowed(item, helper))).toEqual([false, true, false])
    expect(all.every((item) => item.agentIds.includes('existing'))).toBe(true)
    expect([allowed(all[0], creator), allowed(all[1], creator)]).toEqual([true, true])
    all[1].enabled = false
    expect(() => validateScopeIds(all, creator, ['scoped'])).toThrow()
    setAgentScope(all, 'helper', [])
    expect(all.some((item) => allowed(item, helper))).toBe(false)
  })

  it('remote servers and sign-in pages must use TLS unless local', () => {
    for (const accepted of ['https://mcp.linear.app/mcp', 'http://127.0.0.1:8080/mcp', 'http://localhost:8080/mcp']) expect(webUrl(accepted)).not.toBeNull()
    for (const rejected of ['http://mcp.example.com/mcp', 'file:///etc/passwd', 'javascript:alert(1)', 'mcp.linear.app']) expect(webUrl(rejected)).toBeNull()
  })

  it('connections saved before remote servers still load', () => {
    const saved = connection(JSON.parse('{"id":"old","name":"Old","kind":"local","command":"server","args":[],"envKeys":["KEY"],"enabled":true}'))
    expect([saved.url, saved.authState, saved.catalogId, saved.headerKeys.length, saved.auth, saved.envKeys, saved.callTimeoutSeconds]).toEqual([null, null, null, 0, '', ['KEY'], 60])
  })
})

describe('what is never persisted', () => {
  it('drops tokens and stored secrets, including from JSON carried as text', () => {
    const result = JSON.stringify(scrubWith({ structuredContent: { approvalToken: 'preview-secret', data: 'fixture-secret' }, content: [{ text: '{"approvalToken":"preview-secret","data":"fixture-secret"}' }] }, ['fixture-secret']))
    expect(result).not.toContain('preview-secret')
    expect(result).not.toContain('fixture-secret')
    expect(result).toContain('[redacted]')
    expect(JSON.stringify(scrubWith('{"approvalToken":"truncated-preview', []))).not.toContain('truncated-preview')
    const evidence = JSON.stringify(scrubSensitive({ apiKey: 'top-secret', Authorization: 'Bearer private', nested: { password: 'not saved', query: 'keep this' } }))
    for (const leaked of ['top-secret', 'private', 'not saved']) expect(evidence).not.toContain(leaked)
    expect(evidence).toContain('keep this')
    expect(JSON.stringify(scrubSensitive('{"password":"cut-off-secret'))).not.toContain('cut-off-secret')
    expect(redactJsonField('{"token" : "abc", "other": "token"}', 'token')).toBe('{"token" : "[redacted]", "other": "token"}')
  })

  it('lists tools as names and summaries, a page at a time', () => {
    const tools = Array.from({ length: 45 }, (_, index) => ({ name: `tool_${index}`, description: index === 3 ? 'x'.repeat(300) : `Tool ${index}`, inputSchema: { type: 'object' } }))
    expect(compactTools(tools, 'tool_3')).toEqual([tools[3]])
    const page = pageTools(tools)
    expect([page.tools.length, page.total, page.more, page.nextOffset]).toEqual([40, 45, 5, 40])
    expect(page.tools[0]).not.toHaveProperty('inputSchema')
    expect((page.tools[3].description ?? '').length).toBeLessThanOrEqual(161)
    expect(pageTools(tools, { query: 'TOOL_44' }).tools.map((tool) => tool.name)).toEqual(['tool_44'])
  })
})

// ---- A real server, a real run -------------------------------------------------------------

const open: Harness[] = []
const servers: Array<() => void> = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
  for (const close of servers.splice(0)) close()
})

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

/** A harness with one live run whose session keeps going until the test releases it. */
async function live(policy: ToolPolicy = {}, extra: Partial<HarnessOptions> = {}) {
  let release: () => void = () => undefined
  const stateDir = mkdtempSync(join(tmpdir(), 'harness-mcp-state-'))
  const secrets = memorySecretStore()
  const session: PiSessionLike = { sessionId: 'native', subscribe: () => () => undefined, prompt: () => new Promise<void>((resolve) => (release = resolve)), sendCustomMessage: async () => undefined, abort: async () => release(), dispose: () => undefined }
  const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'harness-mcp-data-')), stateDir, secrets, policy, sessionFactory: async () => session, ...extra })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const events: RunEvent[] = []
  harness.runs.listen((event) => void events.push(event))
  await harness.sessions.run({ run: { id: 'run-1', sessionId: 'session-1' }, cwd: harness.env.root, sessionDir: join(harness.env.root, 'history'), text: 'go', caller: { agentId: 'agent-1', actor: 'Chat' }, tools: { allow: [] } })
  const granted: BrokerSession = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'agent-1', actor: 'Chat' }, readOnly: false, depth: 0 })
  return { harness, events, granted, secrets, release: () => release() }
}

const local = { name: 'Fixture', kind: 'local', command: process.execPath, args: [fixture], enabled: true, global: true, env: { MCP_FIXTURE_VALUE: 'personal task outside repo' } }

describe('connected apps for a session', () => {
  it.skipIf(!builtin.tldrawLauncher())('reads a saved drawing through the scoped tldraw connector after approval', async () => {
    const { harness, granted, events } = await live()
    const drawing = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'tldraw-valid.tldr')
    const records = JSON.parse(readFileSync(drawing, 'utf8')).records
    const choices = loadAttachments(harness.env.root)
    setAttachment(choices, ['tldraw'], { agentId: 'agent-1' }, true, false)
    saveAttachments(harness.env.root, choices)
    const frozen = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'agent-1' }, readOnly: false, depth: 0, capabilities: { version: 1, tools: [], connectors: [], contributions: [] } })
    expect((await harness.apps.list(frozen)).tools).toEqual([])
    const listed = await harness.apps.list(granted)
    expect(listed.errors).toEqual([])
    expect(listed.tools.map(item => item.tool).sort()).toEqual(['tldraw_get_shapes', 'tldraw_list', 'tldraw_read', 'tldraw_search'])
    const tool = listed.tools.find(item => item.tool === 'tldraw_read')!
    expect(tool).toBeDefined()
    const call = harness.apps.invoke(granted, tool.name, { path: drawing })
    await vi.waitFor(() => expect(events.some(event => event.type === 'approval.requested')).toBe(true))
    const approval = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string; target: string }
    expect(approval.target).toBe('tldraw')
    harness.runs.resolveApproval('run-1', approval.approvalId, 'approved')
    const result = await call as { content: Array<{ text: string }> }
    expect(JSON.parse(result.content[0]!.text).records).toEqual(records)
    setAttachment(choices, ['tldraw'], { agentId: 'agent-1' }, false, false)
    saveAttachments(harness.env.root, choices)
    harness.bus.emit({ type: 'plugins.changed' })
    await expect(harness.apps.invoke(granted, tool.name, { path: drawing })).rejects.toMatchObject({ code: 'mcp_tool_unavailable' })
  })
  it.skipIf(!builtin.tldrawLauncher())('refuses a tldraw call revoked while its client starts even if REA remains enabled', async () => {
    const { harness, granted, events } = await live()
    const choices = loadAttachments(harness.env.root)
    setAttachment(choices, ['tldraw', 'rea'], { agentId: 'agent-1' }, true, false)
    saveAttachments(harness.env.root, choices)
    const listed = await harness.apps.list(granted)
    const tool = listed.tools.find(item => item.tool === 'tldraw_read')!
    expect(tool).toBeDefined()
    const manager = (harness.apps as unknown as { manager: McpManager }).manager
    const original = manager.client.bind(manager)
    let proceed!: () => void
    let waiting!: () => void
    const blocked = new Promise<void>(resolve => { proceed = resolve })
    const started = new Promise<void>(resolve => { waiting = resolve })
    let calls = 0
    const client = vi.spyOn(manager, 'client').mockImplementation(async (...args) => {
      if (++calls === 2) { waiting(); await blocked }
      return original(...args)
    })
    const drawing = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'tldraw-valid.tldr')
    const call = harness.apps.invoke(granted, tool.name, { path: drawing })
    const rejected = expect(call).rejects.toMatchObject({ code: 'mcp_access_denied' })
    await vi.waitFor(() => expect(events.some(event => event.type === 'approval.requested')).toBe(true))
    const approval = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string }
    harness.runs.resolveApproval('run-1', approval.approvalId, 'approved')
    await started
    setAttachment(choices, ['tldraw'], { agentId: 'agent-1' }, false, false)
    saveAttachments(harness.env.root, choices)
    harness.bus.emit({ type: 'plugins.changed' })
    proceed()
    await rejected
    client.mockRestore()
    expect(harness.apps.runContext('run-1').at(-1)).toMatchObject({ tool: 'tldraw_read', ok: false })
  }, 60_000)

  it.skipIf(!builtin.reaRuntimeSupported() || !builtin.reaLauncher())('analyzes a JavaScript application through the bundled REA broker after approval', async () => {
    const target = mkdtempSync(join(tmpdir(), 'harness-rea-app-'))
    try {
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'broker-rea-fixture', version: '1.0.0', main: 'main.js' }))
      writeFileSync(join(target, 'main.js'), "const message = require('./message')\nconsole.log(message)\n")
      writeFileSync(join(target, 'message.js'), "module.exports = 'offline fixture'\n")
      const { harness, granted, events } = await live()
      const choices = loadAttachments(harness.env.root)
      setAttachment(choices, ['rea'], { agentId: 'agent-1' }, true, false)
      saveAttachments(harness.env.root, choices)
      const other = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'other' }, readOnly: false, depth: 0 })
      expect((await harness.apps.list(other)).tools).toEqual([])
      const listed = await harness.apps.list(granted)
      expect(listed.errors).toEqual([])
      const tool = listed.tools.find(item => item.tool === 'analyze_javascript_application')
      expect(tool).toBeDefined()
      const args = { input_path: target }
      const call = harness.apps.invoke(granted, tool!.name, args)
      await vi.waitFor(() => expect(events.some(event => event.type === 'approval.requested')).toBe(true))
      const approval = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string; target: string; action: string }
      expect(approval.target).toBe('REA')
      expect(approval.action).toContain('analyze_javascript_application')
      expect(approval.action).toContain(target)
      expect(harness.apps.runContext('run-1')).toEqual([])
      harness.runs.resolveApproval('run-1', approval.approvalId, 'approved')
      const result = await call as { isError?: boolean; structuredContent?: unknown; content?: unknown }
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      expect(result.structuredContent).toMatchObject({
        evidence_id: expect.stringMatching(/^ev_[0-9a-f]{64}$/),
        operation: 'analyze_javascript_application',
        subject: { format: 'directory', digest: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } },
        normalized_result: {
          graph: {
            nodes: expect.arrayContaining([
              expect.objectContaining({ kind: 'javascript-module', observations: expect.arrayContaining([expect.objectContaining({ label: 'main.js' })]) }),
              expect.objectContaining({ kind: 'javascript-module', observations: expect.arrayContaining([expect.objectContaining({ label: 'message.js' })]) })
            ]),
            edges: expect.arrayContaining([expect.objectContaining({
              relation: 'imports',
              properties: expect.objectContaining({ kind: 'require', specifier: './message', resolved_path: 'message.js', resolution_status: 'resolved' }),
              evidence: expect.objectContaining({ state: 'inferred', authority: 'static-relationship-inference' })
            })])
          }
        },
        limitations: expect.arrayContaining([expect.stringContaining('never executed')])
      })
      expect(harness.apps.runContext('run-1')).toEqual([expect.objectContaining({ connectionId: 'builtin-rea', tool: 'analyze_javascript_application', ok: true })])
    } finally {
      rmSync(target, { recursive: true, force: true })
    }
  }, 60_000)

  it.skipIf(!builtin.reaLauncher())('refuses an approved call when REA is disabled while its client starts', async () => {
    const runtime = vi.spyOn(builtin, 'reaRuntimeSupported').mockReturnValue(true)
    try {
      const { harness, granted, events } = await live()
      const choices = loadAttachments(harness.env.root)
      setAttachment(choices, ['rea'], { agentId: 'agent-1' }, true, false)
      saveAttachments(harness.env.root, choices)
      const tool = (await harness.apps.list(granted)).tools.find(item => item.tool === 'binary_session')!
      const manager = (harness.apps as unknown as { manager: McpManager }).manager
      const original = manager.client.bind(manager)
      let proceed!: () => void
      let waiting!: () => void
      const blocked = new Promise<void>(resolve => { proceed = resolve })
      const started = new Promise<void>(resolve => { waiting = resolve })
      let calls = 0
      const client = vi.spyOn(manager, 'client').mockImplementation(async (...args) => {
        if (++calls === 2) { waiting(); await blocked }
        return original(...args)
      })
      const operation = harness.apps.invoke(granted, tool.name, {})
      const rejected = expect(operation).rejects.toMatchObject({ code: 'mcp_access_denied' })
      await vi.waitFor(() => expect(events.some(event => event.type === 'approval.requested')).toBe(true))
      const approval = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string }
      harness.runs.resolveApproval('run-1', approval.approvalId, 'approved')
      await started
      setAttachment(choices, ['rea'], { agentId: 'agent-1' }, false, false)
      saveAttachments(harness.env.root, choices)
      harness.bus.emit({ type: 'plugins.changed' })
      proceed()
      await rejected
      client.mockRestore()
      expect(harness.apps.runContext('run-1').at(-1)).toMatchObject({ tool: 'binary_session', ok: false })
    } finally {
      runtime.mockRestore()
    }
  }, 60_000)

  it.skipIf(!builtin.reaLauncher())('keeps the bundled connector scoped and frozen, and revokes it when disabled', async () => {
    const runtime = vi.spyOn(builtin, 'reaRuntimeSupported').mockReturnValue(true)
    try {
      const { harness, granted, events } = await live()
      const frozen = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'agent-1' }, readOnly: false, depth: 0, capabilities: { version: 1, tools: [], connectors: [], contributions: [] } })
      const choices = loadAttachments(harness.env.root)
      setAttachment(choices, ['rea'], { agentId: 'agent-1' }, true, false)
      saveAttachments(harness.env.root, choices)
      expect((await harness.apps.list(frozen)).tools).toEqual([])
      const tools = (await harness.apps.list(granted)).tools
      const manager = (harness.apps as unknown as { manager: McpManager }).manager
      const close = vi.spyOn(manager, 'close')
      harness.bus.emit({ type: 'plugins.changed' })
      expect(close).not.toHaveBeenCalledWith('builtin-rea', 'session-1')
      const binarySession = tools.find(tool => tool.tool === 'binary_session')!
      expect(binarySession).toBeDefined()
      const call = harness.apps.invoke(granted, binarySession.name, {})
      await vi.waitFor(() => expect(events.some(event => event.type === 'approval.requested')).toBe(true))
      const approval = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string }
      harness.runs.resolveApproval('run-1', approval.approvalId, 'denied')
      await expect(call).rejects.toMatchObject({ code: 'mcp_denied' })
      const other = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'other' }, readOnly: false, depth: 0 })
      expect((await harness.apps.list(other)).tools).toEqual([])
      setAttachment(choices, ['rea'], { agentId: 'agent-1' }, false, false)
      saveAttachments(harness.env.root, choices)
      harness.bus.emit({ type: 'plugins.changed' })
      expect(close).toHaveBeenCalledWith('builtin-rea', 'session-1')
      await expect(harness.apps.invoke(granted, tools[0].name, {})).rejects.toMatchObject({ code: 'mcp_tool_unavailable' })
      expect(harness.apps.connections.list()).toEqual([])
    } finally {
      runtime.mockRestore()
    }
  })
  it('discovers and calls a real stdio server, asking before a change and recording a redacted trace', async () => {
    const { harness, events, granted, secrets } = await live()
    const saved = await harness.apps.save({ ...local, readTools: ['read_record'] })
    expect(saved.envKeys).toEqual(['MCP_FIXTURE_VALUE'])
    expect(JSON.stringify(harness.apps.connections.list())).not.toContain('personal task')
    expect([...secrets.values.keys()]).toEqual([`mcp--${saved.id}/MCP_FIXTURE_VALUE`])

    const tested = await harness.apps.test(saved.id)
    expect([tested.serverName, tested.error, tested.tools.length]).toEqual(['fixture', null, 2])

    const listed = await harness.apps.list(granted)
    expect(listed.errors).toEqual([])
    const read = listed.tools.find((tool) => tool.tool === 'read_record')!
    expect(read.name).toMatch(/^mcp_[0-9a-f]{12}_read_record$/)
    // A read runs without asking; its result is stored with the connection's secret value removed.
    expect(await harness.apps.invoke(granted, read.name, {})).toMatchObject({ content: [{ type: 'text', text: 'personal task outside repo' }] })
    const trace = harness.apps.runContext('run-1')
    expect(trace).toHaveLength(1)
    expect(trace[0]).toMatchObject({ connectionName: 'Fixture', tool: 'read_record', ok: true })
    expect(trace[0].result).toContain('[redacted]')
    expect(trace[0].result).not.toContain('personal task')
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(0)

    // A change waits for a person, and does not run when they say no.
    const change = listed.tools.find((tool) => tool.tool === 'change_record')!
    const denied = harness.apps.invoke(granted, change.name, {})
    await tick(200)
    const request = events.find((event) => event.type === 'approval.requested')!.payload as { approvalId: string; target: string; action: string }
    expect(request.approvalId.startsWith('mcp-')).toBe(true)
    expect([request.target, request.action]).toEqual(['Fixture', 'change_record\n{}'])
    harness.runs.resolveApproval('run-1', request.approvalId, 'denied')
    await expect(denied).rejects.toMatchObject({ code: 'mcp_denied' })
    expect(harness.apps.runContext('run-1')).toHaveLength(1)

    // "Always allow" for one tool keeps the connection as it was tested.
    expect(harness.apps.connections.allowTool(saved.id, 'change_record').readTools).toEqual(['read_record', 'change_record'])
    expect(await harness.apps.invoke(granted, change.name, {})).toMatchObject({ content: [{ type: 'text', text: 'changed' }] })
    expect(harness.apps.connections.find(saved.id).checkedAt).toBe(tested.checkedAt)
  })

  it('requires a fresh human decision for each workspace apply despite standing grants', async () => {
    const { harness, granted, events } = await live()
    const saved = await harness.apps.save({ ...local, name: 'Workspace fixture', kind: 'workspace', readTools: ['x_workspace_mutation_apply', 'x_workspace_mutation_preview'] })
    harness.approvals.setAuto('pi', true)
    harness.approvals.setAuto('chat', true)
    harness.approvals.allowTool('pi', saved.name)
    harness.approvals.remember('session-1', saved.name)
    harness.approvals.setOutsideWorkspace(true)
    let token = 0
    const callTool = vi.fn(async ({ name }: { name: string }) => name === 'x_workspace_mutation_preview'
      ? { structuredContent: { data: { approvalToken: `token-${++token}`, expiresAt: '2999-01-01T00:00:00.000Z', change: 'rename task' } } }
      : { content: [{ type: 'text', text: 'applied' }] })
    const client = { listTools: async () => ({ tools: ['x_workspace_mutation_preview', 'x_workspace_mutation_apply', 'x_workspace_status'].map(name => ({ name, inputSchema: { type: 'object' } })) }), getServerCapabilities: () => ({}), callTool }
    const manager = (harness.apps as unknown as { manager: McpManager }).manager
    vi.spyOn(manager, 'client').mockResolvedValue(client as never)
    const listed = (await harness.apps.list(granted)).tools
    const alias = (name: string) => listed.find(tool => tool.tool === name)!.name
    const preview = async () => {
      const result = await harness.apps.invoke(granted, alias('x_workspace_mutation_preview'), {}) as { structuredContent: { data: { approvalToken: string } } }
      return result.structuredContent.data.approvalToken
    }
    await harness.apps.invoke(granted, alias('x_workspace_status'), {})
    const first = await preview()
    const apply = harness.apps.invoke(granted, alias('x_workspace_mutation_apply'), { approvalToken: first })
    await vi.waitFor(() => expect(events.filter(event => event.type === 'approval.requested')).toHaveLength(1))
    const request = events.find(event => event.type === 'approval.requested')!.payload as { approvalId: string; action: string; automatic?: string }
    expect(request.automatic).toBeUndefined()
    expect(request.action).toContain('rename task')
    expect(callTool.mock.calls.filter(([input]) => input.name === 'x_workspace_mutation_apply')).toHaveLength(0)
    harness.runs.resolveApproval('run-1', request.approvalId, 'approved')
    await apply
    const second = await preview()
    const denied = harness.apps.invoke(granted, alias('x_workspace_mutation_apply'), { approvalToken: second })
    const rejection = expect(denied).rejects.toMatchObject({ code: 'mcp_denied' })
    await vi.waitFor(() => expect(events.filter(event => event.type === 'approval.requested')).toHaveLength(2))
    const next = events.filter(event => event.type === 'approval.requested')[1]!.payload as { approvalId: string; automatic?: string }
    expect(next.automatic).toBeUndefined()
    expect(next.approvalId).not.toBe(request.approvalId)
    harness.runs.resolveApproval('run-1', next.approvalId, 'denied')
    await rejection
    expect(callTool.mock.calls.filter(([input]) => input.name === 'x_workspace_mutation_apply')).toHaveLength(1)
    await expect(harness.apps.invoke(granted, alias('x_workspace_mutation_apply'), { approvalToken: second })).rejects.toMatchObject({ code: 'mcp_preview_required' })
  })

  it('keeps workspace previews bound to session, run and connection and refuses read-only mutations', async () => {
    const { harness, granted, events } = await live()
    await harness.apps.save({ ...local, name: 'Workspace one', kind: 'workspace', readTools: ['x_workspace_mutation_apply', 'x_workspace_mutation_preview'] })
    await harness.apps.save({ ...local, name: 'Workspace two', kind: 'workspace', readTools: ['x_workspace_mutation_apply', 'x_workspace_mutation_preview'] })
    let token = 0
    const callTool = vi.fn(async () => ({ structuredContent: { data: { approvalToken: `bound-${++token}`, expiresAt: '2999-01-01T00:00:00.000Z' } } }))
    const client = { listTools: async () => ({ tools: ['x_workspace_mutation_preview', 'x_workspace_mutation_apply', 'x_workspace_status'].map(name => ({ name, inputSchema: { type: 'object' } })) }), getServerCapabilities: () => ({}), callTool }
    vi.spyOn((harness.apps as unknown as { manager: McpManager }).manager, 'client').mockResolvedValue(client as never)
    const tools = (await harness.apps.list(granted)).tools
    const name = (connection: string, tool: string) => tools.find(item => item.description?.startsWith(connection + ':') && item.tool === tool)!.name
    const preview = async () => (await harness.apps.invoke(granted, name('Workspace one', 'x_workspace_mutation_preview'), {}) as { structuredContent: { data: { approvalToken: string } } }).structuredContent.data.approvalToken
    const readOnly = harness.apps.grant({ ...granted, readOnly: true })
    await harness.apps.invoke(readOnly, name('Workspace one', 'x_workspace_status'), {})
    await expect(harness.apps.invoke(readOnly, name('Workspace one', 'x_workspace_mutation_preview'), {})).rejects.toMatchObject({ code: 'mcp_read_only' })
    const readToken = await preview()
    await expect(harness.apps.invoke(readOnly, name('Workspace one', 'x_workspace_mutation_apply'), { approvalToken: readToken })).rejects.toMatchObject({ code: 'mcp_read_only' })
    const otherSession = harness.apps.grant({ ...granted, sessionId: 'session-2' })
    await expect(harness.apps.invoke(otherSession, name('Workspace one', 'x_workspace_mutation_apply'), { approvalToken: await preview() })).rejects.toMatchObject({ code: 'mcp_preview_required' })
    await expect(harness.apps.invoke(granted, name('Workspace two', 'x_workspace_mutation_apply'), { approvalToken: await preview() })).rejects.toMatchObject({ code: 'mcp_preview_required' })
    const revokedToken = await preview()
    harness.apps.revokeRun('run-1', 'session-1')
    const regranted = harness.apps.grant({ ...granted })
    await expect(harness.apps.invoke(regranted, name('Workspace one', 'x_workspace_mutation_apply'), { approvalToken: revokedToken })).rejects.toMatchObject({ code: 'mcp_preview_required' })
    expect(events.filter(event => event.type === 'approval.requested')).toHaveLength(0)
  })

  it('offers the two broker tools and the application\'s own tools through them', async () => {
    const { harness, granted } = await live()
    harness.apps.expose({ list: async () => [{ name: 'get_capabilities', description: 'What you can do', inputSchema: { type: 'object' } }], has: (name) => name === 'get_capabilities', call: async () => ({ tools: ['a'] }) })
    const [list, call] = harness.apps.brokerTools(granted)
    expect([list.name, call.name]).toEqual(['mcp_list_tools', 'mcp_call_tool'])
    const listed = JSON.parse((await list.execute({})) as string)
    expect(listed.tools).toEqual([{ name: 'get_capabilities', description: 'What you can do', origin: 'app', connectionId: '__app__', tool: 'get_capabilities' }])
    expect(listed.note).toContain('Names and summaries only')
    expect(JSON.parse((await list.execute({ tool: 'get_capabilities' })) as string).tools[0].inputSchema).toEqual({ type: 'object' })
    expect(JSON.parse((await call.execute({ name: 'get_capabilities', arguments: {} })) as string)).toEqual({ content: [{ type: 'text', text: '{"tools":["a"]}' }], structuredContent: { tools: ['a'] } })
  })

  it('reports an unavailable executable without exposing diagnostics, and marks the connection', async () => {
    const { harness, granted } = await live()
    const saved = await harness.apps.save({ ...local, command: '/missing/mcp-fixture' })
    const result = await harness.apps.list(granted)
    expect(result.tools).toEqual([])
    expect(result.errors[0].message).toContain('Capability → MCP servers')
    expect(harness.apps.connections.find(saved.id).error).toContain('executable and arguments')
  })

  it('lets the application narrow what a session reaches, and nothing is reachable once the run ends', async () => {
    let allow = true
    const { harness, granted, release } = await live({ connections: async ({ connectionIds }) => (allow ? connectionIds : []) })
    await harness.apps.save({ ...local, readTools: ['read_record'] })
    expect((await harness.apps.list(granted)).tools).toHaveLength(2)
    allow = false
    expect((await harness.apps.list(granted)).tools).toEqual([])
    allow = true
    const read = (await harness.apps.list(granted)).tools.find((tool) => tool.tool === 'read_record')!
    release()
    await tick()
    expect(() => harness.apps.session(granted.token)).toThrow('no longer authorized')
    await expect(harness.apps.invoke(granted, read.name, {})).rejects.toMatchObject({ code: 'run_not_active' })
  })

  it('a read-only session may only read', async () => {
    const { harness } = await live()
    await harness.apps.save({ ...local, readTools: ['read_record'] })
    const readOnly = harness.apps.grant({ sessionId: 'session-1', runId: 'run-1', caller: { agentId: 'agent-1', actor: 'Chat' }, readOnly: true, depth: 0 })
    const tools = (await harness.apps.list(readOnly)).tools
    await expect(harness.apps.invoke(readOnly, tools.find((tool) => tool.tool === 'change_record')!.name, {})).rejects.toMatchObject({ code: 'mcp_read_only' })
    expect(await harness.apps.invoke(readOnly, tools.find((tool) => tool.tool === 'read_record')!.name, {})).toMatchObject({ content: [{ type: 'text' }] })
  })
})

/** A stateless Streamable HTTP server; `status` makes it refuse every request instead. */
async function remoteFixture(status?: number, delayMs = 0) {
  const requests: Array<Record<string, unknown>> = []
  let calls = 0
  const server = createServer(async (request, response) => {
    requests.push(request.headers)
    if (status || request.method !== 'POST') return void response.writeHead(status ?? 405).end()
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const mcp = new McpServer({ name: 'remote-fixture', version: '1' })
    mcp.registerTool('read_record', { description: 'Read remote record' }, async () => {
      calls += 1
      if (delayMs) await tick(delayMs)
      return { content: [{ type: 'text', text: 'remote record' }] }
    })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await mcp.connect(transport)
    const reply = await transport.handleRequest(new Request(`http://127.0.0.1${request.url}`, { method: 'POST', headers: request.headers as Record<string, string>, body: Buffer.concat(chunks) }))
    response.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(() => {
    server.close()
    server.closeAllConnections()
  })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, requests, calls: () => calls }
}

describe('remote connected apps', () => {
  const remote = { name: 'Remote', kind: 'remote', enabled: true, global: true, readTools: ['read_record'] }

  it('reaches a Streamable HTTP server with its saved headers, which stay out of the file', async () => {
    const server = await remoteFixture()
    const { harness, granted } = await live()
    const saved = await harness.apps.save({ ...remote, url: server.url, auth: 'headers', headers: { 'X-Api-Key': 'fixture-key' } })
    expect([saved.headerKeys, saved.command, saved.authState]).toEqual([['X-Api-Key'], '', null])
    const read = (await harness.apps.list(granted)).tools.find((tool) => tool.tool === 'read_record')!
    expect(await harness.apps.invoke(granted, read.name, {})).toMatchObject({ content: [{ type: 'text', text: 'remote record' }] })
    expect(server.requests.every((headers) => headers['x-api-key'] === 'fixture-key')).toBe(true)
    expect(JSON.stringify(harness.apps.connections.list())).not.toContain('fixture-key')
  })

  it('enforces and preserves per-connection timeout settings', async () => {
    const server = await remoteFixture(undefined, 1300)
    const { harness, granted } = await live()
    const saved = await harness.apps.save({ ...remote, url: server.url, auth: 'none', callTimeoutSeconds: 1 })
    expect(harness.apps.connections.find(saved.id).callTimeoutSeconds).toBe(1)
    const { callTimeoutSeconds: _timeout, ...withoutTimeout } = saved
    expect((await harness.apps.save(withoutTimeout)).callTimeoutSeconds).toBe(1)
    const read = (await harness.apps.list(granted)).tools.find((tool) => tool.tool === 'read_record')!
    await expect(harness.apps.invoke(granted, read.name, {})).rejects.toMatchObject({ code: 'mcp_timeout', message: expect.stringMatching(/outcome is unknown.*Do not retry automatically/) })
    expect(server.calls()).toBe(1)
    expect(harness.apps.runContext('run-1')).toMatchObject([{ ok: false, result: expect.stringContaining('outcome is unknown') }])
    await expect(harness.apps.callUnattended(saved.id, 'read_record')).rejects.toMatchObject({ code: 'mcp_timeout' })
    expect(server.calls()).toBe(2)
    await harness.apps.save({ ...saved, callTimeoutSeconds: 2 })
    expect(await harness.apps.invoke(granted, read.name, {})).toMatchObject({ content: [{ text: 'remote record' }] })
    expect(server.calls()).toBe(3)
  }, 10000)

  it('validates timeout bounds before saving', async () => {
    const { harness } = await live()
    for (const value of [0, 1801, 1.5, null, '60']) {
      await expect(harness.apps.save({ ...local, callTimeoutSeconds: value } as never)).rejects.toThrow('whole number from 1 to 1800')
    }
    expect((await harness.apps.save({ ...local, callTimeoutSeconds: 1 })).callTimeoutSeconds).toBe(1)
    expect((await harness.apps.save({ ...local, callTimeoutSeconds: 1800 })).callTimeoutSeconds).toBe(1800)
  })

  it('does not carry stored header secrets to a changed endpoint', async () => {
    const original = await remoteFixture()
    const replacement = await remoteFixture()
    const { harness, secrets } = await live()
    const saved = await harness.apps.save({ ...remote, url: original.url, auth: 'headers', headers: { 'X-Api-Key': 'old-endpoint-secret' } })

    const changed = await harness.apps.save({ ...saved, url: replacement.url })
    expect(changed.headerKeys).toEqual([])
    expect(secrets.values.has(`mcp--${saved.id}/header:X-Api-Key`)).toBe(false)
    await harness.apps.test(saved.id)
    expect(replacement.requests.length).toBeGreaterThan(0)
    expect(replacement.requests.every(headers => headers['x-api-key'] === undefined)).toBe(true)
  })

  it('clears stored headers when auth changes to none and never launches them', async () => {
    const server = await remoteFixture()
    const { harness, secrets } = await live()
    const saved = await harness.apps.save({ ...remote, url: server.url, auth: 'headers', headers: { 'X-Api-Key': 'auth-change-secret' } })

    const changed = await harness.apps.save({ ...saved, auth: 'none', headers: { 'X-Api-Key': 'unused-with-none-auth' } })
    expect(changed.headerKeys).toEqual([])
    expect(secrets.values.has(`mcp--${saved.id}/header:X-Api-Key`)).toBe(false)
    expect([...secrets.values.values()]).not.toContain('unused-with-none-auth')
    expect(await harness.apps.connections.launch(changed)).toMatchObject({ auth: 'none', headers: {} })
    await harness.apps.test(saved.id)
    expect(server.requests.length).toBeGreaterThan(0)
    expect(server.requests.every(headers => headers['x-api-key'] === undefined)).toBe(true)
  })

  it('reports an unreachable server without naming its credentials', async () => {
    const server = await remoteFixture(500)
    const { harness, granted } = await live()
    const saved = await harness.apps.save({ ...remote, url: server.url, auth: 'headers', headers: { Authorization: 'Bearer fixture-key' } })
    const result = await harness.apps.list(granted)
    expect(result.tools).toEqual([])
    expect(JSON.stringify(result)).not.toContain('fixture-key')
    expect(harness.apps.connections.find(saved.id).error).toContain('address and sign-in')
  })

  it('asks for sign-in instead of contacting an OAuth server without saved tokens, and never opens a browser from a run', async () => {
    const server = await remoteFixture()
    const { harness, granted } = await live()
    const opened: unknown[] = []
    harness.bus.on((notice) => void (notice.type === 'connections.openUrl' && opened.push(notice)))
    const saved = await harness.apps.save({ ...remote, url: server.url, auth: 'oauth' })
    expect(saved.authState).toBe('signed_out')
    const result = await harness.apps.list(granted)
    expect(result.errors[0].message).toContain('sign in again')
    expect(server.requests).toEqual([])
    expect(opened).toEqual([])
    expect(harness.apps.connections.find(saved.id).authState).toBe('expired')
  })

  it('rejects what a connection must not be', async () => {
    const { harness } = await live()
    await expect(harness.apps.save({ ...remote, url: 'http://mcp.example.com/mcp', auth: 'none' })).rejects.toThrow('https://')
    await expect(harness.apps.save({ name: '', kind: 'local', command: 'x' })).rejects.toThrow('A name, executable')
    await expect(harness.apps.save({ ...local, env: { 'BAD NAME': 'x' } })).rejects.toThrow('environment variable')
    await expect(harness.apps.save({ ...remote, url: 'https://x.example/mcp', auth: 'headers', headers: { 'X-Key': 'a\nb' } })).rejects.toThrow('header')
    await expect(harness.apps.save({ ...remote, url: 'https://x.example/mcp', auth: 'oauth', oauthClient: 'whoever' })).rejects.toThrow('Unsupported OAuth client')
    const workspace = await harness.apps.save({ name: 'Xingular Workspace', kind: 'workspace', command: process.execPath, enabled: true, global: true })
    expect(() => harness.apps.connections.allowTool(workspace.id, 'x_workspace_mutation_apply')).toThrow('one at a time')
    await harness.apps.remove(workspace.id)
    expect(harness.apps.connections.list()).toEqual([])
  })
})

/** A protected MCP server together with its authorization server, as hosted providers run them. */
async function oauthFixture() {
  const seen = { registered: 0, tokenRequests: [] as string[], authorizeUrls: [] as URL[] }
  const server = createServer(async (request, response) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const url = new URL(request.url ?? '/', base)
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'] })
    if (url.pathname === '/register') {
      seen.registered += 1
      return json(201, { ...JSON.parse(body.toString()), client_id: 'registered-client' })
    }
    if (url.pathname === '/authorize') {
      seen.authorizeUrls.push(url)
      return response.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=fixture-code&state=${url.searchParams.get('state')}` }).end()
    }
    if (url.pathname === '/token') {
      seen.tokenRequests.push(`${request.headers.authorization ?? ''} ${body.toString()}`)
      return json(200, { access_token: 'fixture-access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'fixture-refresh' })
    }
    if (url.pathname !== '/mcp' || request.method !== 'POST') return response.writeHead(404).end()
    if (request.headers.authorization !== 'Bearer fixture-access') return response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end()
    const mcp = new McpServer({ name: 'oauth-fixture', version: '1' })
    mcp.registerTool('read_record', { description: 'Read protected record' }, async () => ({ content: [{ type: 'text', text: 'protected record' }] }))
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await mcp.connect(transport)
    const reply = await transport.handleRequest(new Request(`${base}/mcp`, { method: 'POST', headers: request.headers as Record<string, string>, body }))
    response.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(() => {
    server.close()
    server.closeAllConnections()
  })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen }
}

describe('signing in to a remote connected app', () => {
  it('signs in through the browser with dynamic registration, then a session uses the saved tokens', async () => {
    const server = await oauthFixture()
    const { harness, granted, secrets } = await live()
    let opened = 0
    // Stands in for the application: a browser that approves at once.
    harness.bus.on((notice) => {
      if (notice.type !== 'connections.openUrl') return
      opened += 1
      void fetch(String(notice.url))
    })
    const saved = await harness.apps.save({ name: 'OAuth', kind: 'remote', enabled: true, global: true, url: server.url, auth: 'oauth', oauthScopes: ['read'], readTools: ['read_record'] })
    expect((await harness.apps.signIn(saved.id)).authState).toBe('signed_in')
    expect(JSON.parse(secrets.values.get(`mcp--${saved.id}/oauth`)!).tokens).toMatchObject({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' })
    expect(server.seen.registered).toBe(1)
    expect(server.seen.authorizeUrls[0].searchParams.get('scope')).toBe('read')
    expect(server.seen.authorizeUrls[0].searchParams.get('code_challenge_method')).toBe('S256')
    const listed = await harness.apps.list(granted)
    expect(listed.errors).toEqual([])
    const read = listed.tools.find((tool) => tool.tool === 'read_record')!
    await harness.apps.invoke(granted, read.name, {})
    expect(opened).toBe(1)
    // The tokens a result might quote are removed from what is stored.
    expect(harness.apps.connections.scrub({ content: [{ text: 'fixture-access fixture-refresh kept' }] }, saved.id)).toEqual({ content: [{ text: '[redacted] [redacted] kept' }] })
    expect((await harness.apps.signOut(saved.id)).authState).toBe('signed_out')
    expect(secrets.values.has(`mcp--${saved.id}/oauth`)).toBe(false)
  })

  it('uses a client the user registered, and ignores a callback that does not carry this sign-in\'s state', async () => {
    const server = await oauthFixture()
    const { harness } = await live()
    let forged = 0
    harness.bus.on((notice) => {
      if (notice.type !== 'connections.openUrl') return
      void (async () => {
        forged = (await fetch('http://127.0.0.1:47823/oauth/callback?code=stolen&state=wrong')).status
        await fetch(String(notice.url))
      })()
    })
    const saved = await harness.apps.save({ name: 'Own client', kind: 'remote', enabled: true, global: true, url: server.url, auth: 'oauth', oauthClient: 'user', oauthCredentials: { clientId: 'own-client', clientSecret: 'own-secret' } })
    await harness.apps.signIn(saved.id)
    expect(forged).toBe(400)
    expect(server.seen.registered).toBe(0)
    expect(server.seen.authorizeUrls[0].searchParams.get('client_id')).toBe('own-client')
    expect(server.seen.tokenRequests).toHaveLength(1)
    expect(server.seen.tokenRequests[0]).toContain('fixture-code')
    expect(server.seen.tokenRequests[0]).toMatch(/own-client|b3duLWNsaWVudDpvd24tc2VjcmV0/)
  })

  it('signs in with the application\'s own client, keeps it out of storage, and offers it only for that catalog entry', async () => {
    const server = await oauthFixture()
    const { harness, secrets } = await live({}, { oauthClients: { ids: () => ['fixture-app'], get: async (id) => (id === 'fixture-app' ? { clientId: 'app-client', clientSecret: 'app-secret' } : null) } })
    harness.bus.on((notice) => {
      if (notice.type === 'connections.openUrl') void fetch(String(notice.url))
    })
    expect(harness.apps.appClients()).toEqual({ catalogIds: ['fixture-app'] })
    const saved = await harness.apps.save({ name: 'App client', kind: 'remote', enabled: true, global: true, url: server.url, auth: 'oauth', oauthClient: 'app', catalogId: 'fixture-app', oauthScopes: ['read'] })
    expect((await harness.apps.signIn(saved.id)).authState).toBe('signed_in')
    // No client of its own is registered, and the application's client is what the provider sees.
    expect(server.seen.registered).toBe(0)
    expect(server.seen.authorizeUrls[0].searchParams.get('client_id')).toBe('app-client')
    // Neither the saved connection nor the secret store ever holds the application's client secret.
    expect(JSON.stringify(harness.apps.connections.list())).not.toContain('app-secret')
    expect(JSON.stringify([...secrets.values.entries()])).not.toContain('app-secret')
    expect(JSON.parse(secrets.values.get(`mcp--${saved.id}/oauth`)!).tokens).toMatchObject({ refresh_token: 'fixture-refresh' })
  })

  it('uses the application client and resets sign-in when switching from a saved user client', async () => {
    const server = await oauthFixture()
    const { harness, secrets } = await live({}, { oauthClients: { ids: () => ['fixture-app'], get: async (id) => (id === 'fixture-app' ? { clientId: 'app-client', clientSecret: 'app-secret' } : null) } })
    harness.bus.on((notice) => {
      if (notice.type === 'connections.openUrl') void fetch(String(notice.url))
    })
    const user = await harness.apps.save({ name: 'Switched client', kind: 'remote', enabled: true, global: true, url: server.url, auth: 'oauth', oauthClient: 'user', oauthCredentials: { clientId: 'user-client', clientSecret: 'user-secret' } })
    const signedInUser = await harness.apps.signIn(user.id)
    expect(signedInUser.authState).toBe('signed_in')

    const app = await harness.apps.save({ ...user, oauthClient: 'app', catalogId: 'fixture-app' })
    expect(app.authState).toBe('signed_out')
    expect(secrets.values.has(`mcp--${user.id}/oauth`)).toBe(false)
    await harness.apps.signIn(user.id)

    expect(server.seen.authorizeUrls.map((url) => url.searchParams.get('client_id'))).toEqual(['user-client', 'app-client'])
    expect(server.seen.tokenRequests[1]).toMatch(/app-client|YXBwLWNsaWVudDphcHAtc2VjcmV0/)
  })

  it('refuses an application sign-in this build has no client for, naming the reason', async () => {
    const { harness } = await live()
    const saved = await harness.apps.save({ name: 'No client', kind: 'remote', enabled: true, global: true, url: 'https://example.com/mcp', auth: 'oauth', oauthClient: 'app', catalogId: 'google-drive', oauthScopes: [] })
    expect(harness.apps.appClients()).toEqual({ catalogIds: [] })
    await expect(harness.apps.signIn(saved.id)).rejects.toThrow(/no app sign-in/)
    expect(harness.apps.connections.find(saved.id).authState).toBe('signed_out')
  })
})
