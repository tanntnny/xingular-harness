import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences, visibleWidth, type TUI } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserRuntime, BrowserSnapshot } from '../../browser'
import { createHarnessTheme } from '../theme'
import { PageOverlay } from '../pageOverlay'
import { BrowserPage, type BrowserPageOptions } from './browserPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
function setup(overrides: Partial<BrowserPageOptions> = {}) {
  const snapshot: BrowserSnapshot = { items: [
    { id: 'review', section: 'skills', name: 'Review', description: 'Inspect the diff.', owner: 'Project', origin: 'project', path: '/p/review/SKILL.md', status: 'Enabled for future sessions', read: true },
    { id: 'library', section: 'skills', name: 'Library skill', description: 'Reusable workflow.', owner: 'Library', origin: 'local', status: 'Library only', componentId: 'skills/local' }
  ], plugins: [], connections: [], variant: { scope: 'scope', pinned: 'old', latest: 'new', writable: true },
  hub: { entries: [{ id: 'example/community', title: 'Community review', description: 'From community', publisher: 'Someone', channel: 'community', category: 'skill', version: '1.0.0', license: 'MIT', tags: [], requires: {}, sourceUrl: 'https://example.com/source', delivery: { kind: 'registry', registryKind: 'skills', url: 'https://example.com/payload', sha256: 'a'.repeat(64) } }],
    installed: [], origin: 'bundled', error: null, refreshedAt: null, dataRoot: '/data', stateDir: '/state' } }
  const runtime: BrowserRuntime = { skills: [{ name: 'review', description: 'Inspect the diff.', filePath: '/p/review/SKILL.md' }], tools: [], activeTools: [], skillCommands: true }
  const call = vi.fn(async (method: string) => method === 'terminal.browser.snapshot' ? snapshot : method === 'terminal.browser.read' ? { content: 'FIRST\nSECOND' } : {})
  const ui = { select: vi.fn(), confirm: vi.fn(async () => true), input: vi.fn(), secretInput: vi.fn(), notify: vi.fn() }
  const useSkill = vi.fn()
  const page = new BrowserPage({ theme: () => theme, call: call as BrowserPageOptions['call'], runtime: () => runtime,
    permissions: async () => ({ full: false, globalTools: [] }), setGlobalTool: async () => {}, useSkill, ui, changed: vi.fn(), section: 'skills', ...overrides })
  page.activate()
  return { page, snapshot, runtime, call, ui, useSkill }
}
function addRea(snapshot: BrowserSnapshot, enabled: boolean) {
  const attachment = { global: enabled, on: { agentIds: [], projectIds: [] }, off: { agentIds: [], projectIds: [] } }
  snapshot.plugins.push({ id: 'rea', title: 'REA', description: 'Reverse engineering', source: 'builtin', ownership: 'builtin', version: '6.8.0', path: null, runsCode: false,
    trust: 'none', code: null, install: null, extends: [], required: null, manage: 'connections', connectorTemplates: [], attachment,
    settings: [{ key: 'callTimeoutSeconds', label: 'Tool call timeout', description: 'Deadline in seconds', default: 450, min: 1, max: 1800, value: 450 }],
    contributions: [{ id: 'rea/connection/REA', kind: 'connection', name: 'REA', description: 'Reverse engineering tools', path: null,
      state: enabled ? 'on' : 'off', scope: null, attachment: null, registered: null, problem: null, background: false }] })
  snapshot.items.push({ id: 'virtual:rea', section: 'connections', name: 'REA', description: 'Reverse engineering tools', owner: 'REA', origin: 'builtin',
    status: enabled ? 'Enabled' : 'Disabled', pluginId: 'rea', contributionId: 'rea/connection/REA' })
}
const plain = (page: BrowserPage, width = 80, rows = 24) => page.render(width, rows).map(stripTerminalSequences).join('\n')
function clickAction(page: BrowserPage, label: string) {
  const lines = page.render(116, 36).map(stripTerminalSequences)
  const y = lines.findIndex(line => line.includes(label))
  expect(y).toBeGreaterThanOrEqual(0)
  const x = lines[y]!.indexOf(label)
  page.handleMouse({ type: 'click', button: 'left', x, y, screenX: x, screenY: y, width: 116, height: 36, shift: false, alt: false, ctrl: false })
}
async function ready(overrides: Partial<BrowserPageOptions> = {}) {
  const result = setup(overrides)
  await vi.waitFor(() => expect(plain(result.page)).toContain('Review'))
  return result
}

describe('unified Harness browser', () => {
  it('shows a per-file diff for a pinned Variant file', async () => {
    let snapshot: BrowserSnapshot
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'terminal.browser.snapshot') { await Promise.resolve(); return snapshot }
      if (method === 'terminal.browser.read') return { content: params?.latest ? 'after' : 'before' }
      return {}
    })
    const result = setup({ section: 'variant', call: call as BrowserPageOptions['call'] })
    snapshot = result.snapshot
    snapshot.items.push({ id: 'variant:systemprompt.md', section: 'variant', name: 'systemprompt.md', description: 'c1 · System prompt: role', owner: 'Variant', origin: 'Variant', status: 'Changed in latest', read: true })
    await vi.waitFor(() => expect(plain(result.page, 116, 36)).toContain('systemprompt.md'))
    result.page.handleInput('systemprompt.md')
    clickAction(result.page, 'Compare pinned and latest')
    await vi.waitFor(() => expect(plain(result.page, 116, 36)).toContain('- before'))
    expect(plain(result.page, 116, 36)).toContain('+ after')
  })

  it('shows actual skills, inspects before acting and inserts an invocation only when Use is chosen', async () => {
    const { page, useSkill } = await ready()
    expect(plain(page)).toContain('Available now')
    page.handleInput('\r')
    expect(plain(page)).toContain('Use $review in draft')
    expect(useSkill).not.toHaveBeenCalled()
    page.handleInput('\r')
    await vi.waitFor(() => expect(useSkill).toHaveBeenCalledWith('review'))
  })

  it('keeps skills inspectable with shortcuts off', async () => {
    const { page, runtime, useSkill } = await ready()
    runtime.skillCommands = false
    page.handleInput('\r')
    expect(plain(page)).not.toContain('Use $review')
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page)).toContain('FIRST'))
    expect(useSkill).not.toHaveBeenCalled()
  })

  it('does not offer an unsupported JSON preview for a Hub Pi package', async () => {
    const { page, snapshot } = setup({ section: 'plugins', source: 'discover' })
    snapshot.hub!.entries.push({ id: 'community/package-review', title: 'Package review', description: 'A Pi package.', publisher: 'Someone', channel: 'community', category: 'plugin', version: '1.0.0', license: 'MIT', tags: [], requires: {}, sourceUrl: 'https://example.com/source', delivery: { kind: 'pi-package', source: 'npm:package-review@1.0.0' } })
    page.activate()
    await vi.waitFor(() => expect(plain(page)).toContain('Package review'))
    page.handleInput('\r')
    expect(plain(page)).not.toContain('Preview reviewed content')
  })

  it('preserves search across Installed / Discover and shows real community entries', async () => {
    const { page } = await ready()
    page.handleInput('review')
    page.handleInput('\t')
    page.handleInput('\t')
    page.handleInput('\x1b[C')
    expect(plain(page)).toContain('Community review')
    expect(plain(page)).toContain('review')
    page.handleInput('\x1b[D')
    expect(plain(page)).toContain('Available now')
    expect(plain(page)).not.toContain('Library skill')
  })

  it('offers keyboard access to importing and cancels without mutation', async () => {
    const { page, call, ui } = await ready()
    ui.select.mockResolvedValueOnce('Import skill')
    ui.input.mockResolvedValueOnce(undefined)
    page.handleInput('\x1b[Z')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.input).toHaveBeenCalled())
    expect(call.mock.calls.some(([method]) => method === 'terminal.browser.importSkill')).toBe(false)
  })

  it('creates a skill only after confirmation', async () => {
    const { page, call, ui } = await ready()
    ui.input.mockResolvedValueOnce('Review kit')
    ui.confirm.mockResolvedValueOnce(false)
    clickAction(page, 'Create library item')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalled())
    expect(call.mock.calls.some(([method]) => method === 'terminal.browser.createComponent')).toBe(false)
    ui.input.mockResolvedValueOnce('Review kit')
    ui.confirm.mockResolvedValueOnce(true)
    clickAction(page, 'Create library item')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('terminal.browser.createComponent', { kind: 'skills', name: 'Review kit' }))
  })

  it.each([[24, 10], [56, 13], [92, 26]])('bounds its layout at %s columns and %s rows', async (width, rows) => {
    const { page } = await ready()
    const rendered = page.render(width, rows)
    expect(rendered.length).toBeLessThanOrEqual(rows)
    expect(rendered.every(line => visibleWidth(line) <= width)).toBe(true)
    page.handleInput('\r')
    expect(page.render(width, rows).every(line => visibleWidth(line) <= width)).toBe(true)
    page.handleInput('\x1b')
    expect(page.activeTab()).toBe('skills')
    expect(plain(page, width, rows)).toContain('Available now')
  })

  it('does not label saved connections as live or start them during browsing', async () => {
    const { page, snapshot, call } = await ready()
    snapshot.items.push({ id: 'mcp', section: 'connections', name: 'Local server', description: 'Last checked yesterday', owner: 'Connected apps', origin: 'Local', status: 'Last check passed' })
    page.handleInput('\t')
    page.handleInput('\x1b[C')
    expect(plain(page)).toContain('Local server')
    expect(plain(page)).not.toContain('Connected ✓')
    expect(call.mock.calls.every(([method]) => method === 'terminal.browser.snapshot')).toBe(true)
  })

  it('shows plugin MCP recipes in the MCP list and saves them only as reviewed disabled setup', async () => {
    const { page, snapshot, call, ui } = setup({ section: 'connections' })
    snapshot.plugins.push({ id: 'package:docs', title: 'Docs plugin', description: 'Remote docs tools.', source: 'package', ownership: 'third-party', version: '1.0.0', path: null, runsCode: false,
      trust: 'none', code: null, install: null, extends: [], required: null, manage: 'files', settings: [], connectorTemplates: [{ id: 'docs', name: 'Docs MCP', description: 'Documentation search.',
        url: 'https://mcp.example.com/mcp', auth: 'none', oauthClient: null, oauthScopes: [], docsUrl: null, fields: [], setup: [], notice: 'Review before saving. No connection or approval is created automatically.' }],
      attachment: null, contributions: [] })
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('Docs MCP'))
    expect(plain(page, 116, 36)).toContain('inert setup')
    expect(call.mock.calls.every(([method]) => method === 'terminal.browser.snapshot')).toBe(true)
    page.handleInput('\r')
    expect(plain(page, 116, 36)).toContain('Set up Docs MCP server')
    ui.input.mockResolvedValueOnce('Docs MCP').mockResolvedValueOnce('https://mcp.example.com/mcp').mockResolvedValueOnce('60')
    ui.select.mockResolvedValueOnce('None').mockResolvedValueOnce('Everywhere')
    clickAction(page, 'Set up Docs MCP server')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('terminal.browser.connections.save', {
      input: expect.objectContaining({ name: 'Docs MCP', kind: 'remote', enabled: false, url: 'https://mcp.example.com/mcp', auth: 'none', global: true, catalogId: 'plugin:package:docs/docs' })
    }))
    expect(ui.confirm).toHaveBeenCalledWith('Save Docs MCP?', expect.stringContaining('No connection or approval is created automatically.'))
    expect(call.mock.calls.some(([method]) => method === 'terminal.browser.connections.test')).toBe(false)
  })

  it.each([false, true])('shows the %s REA virtual connection without saved connection actions or calls', async enabled => {
    const { page, snapshot, call } = setup({ section: 'connections' })
    addRea(snapshot, enabled)
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('REA'))
    const screen = plain(page, 116, 36)
    expect(screen).toContain(enabled ? 'Enabled' : 'Disabled')
    expect(screen).toContain('Manage attachment and code trust')
    expect(screen).toContain('Configure plugin settings')
    expect(screen).not.toContain('Edit MCP server configuration')
    expect(screen).not.toContain('Test MCP server and list its tools')
    expect(screen).not.toContain('Remove MCP server')
    expect(screen).not.toContain('Enable MCP server')
    expect(screen).not.toContain('Disable MCP server')
    page.handleInput('\r')
    for (const [width, rows] of [[36, 16], [116, 36]]) {
      const rendered = page.render(width!, rows!)
      expect(rendered.length).toBeLessThanOrEqual(rows!)
      expect(rendered.every(line => visibleWidth(line) <= width!)).toBe(true)
    }
    expect(call.mock.calls.every(([method]) => method === 'terminal.browser.snapshot')).toBe(true)
  })

  it('includes virtual connections in Built-in filtering and excludes local connections', async () => {
    const { page, snapshot } = setup({ section: 'connections' })
    addRea(snapshot, false)
    snapshot.items.push({ id: 'local', section: 'connections', name: 'Local server', description: '', owner: 'Connected apps', origin: 'Local', status: 'Disabled' })
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('Local server'))
    page.handleInput('\x06')
    page.handleInput('\x1b[Z')
    page.handleInput('\x1b[Z')
    page.handleInput('\x1b[D')
    const screen = plain(page, 116, 36)
    expect(screen).toContain('Filter: built-in')
    expect(screen).toContain('REA')
    expect(screen).not.toContain('Local server')
  })

  it.each([false, true])('manages the whole REA plugin from its connection when enabled is %s', async enabled => {
    let snapshot: BrowserSnapshot
    const call = vi.fn(async (method: string) => {
      if (method === 'terminal.browser.snapshot') { await Promise.resolve(); return snapshot }
      if (method === 'plugins.session') return { projectId: null }
      return {}
    })
    const result = setup({ section: 'connections', call: call as BrowserPageOptions['call'] })
    snapshot = result.snapshot
    const { page, ui } = result
    addRea(snapshot, enabled)
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('REA'))
    ui.select.mockResolvedValueOnce(enabled ? 'Switch off everywhere' : 'Switch on everywhere')
    clickAction(page, 'Manage attachment and code trust')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith(enabled ? 'plugins.detach' : 'plugins.attach', { id: 'rea', everywhere: true }))
    expect(ui.select).toHaveBeenCalledWith('REA', [enabled ? 'Switch off everywhere' : 'Switch on everywhere', 'Back'])
    expect(ui.select).not.toHaveBeenCalledWith('Choose contribution', expect.anything())
    expect(call.mock.calls.some(([method]) => method.startsWith('terminal.browser.connections.'))).toBe(false)
  })

  it('configures the virtual connection timeout through its owning plugin', async () => {
    const { page, snapshot, call, ui } = setup({ section: 'connections' })
    addRea(snapshot, false)
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('REA'))
    ui.select.mockResolvedValueOnce('Tool call timeout: 450')
    ui.input.mockResolvedValueOnce('900')
    clickAction(page, 'Configure plugin settings')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('plugins.configure', { pluginId: 'rea', settings: { callTimeoutSeconds: 900 } }))
    expect(ui.input).toHaveBeenCalledWith('Tool call timeout (1–1800)', '450')
    expect(call.mock.calls.some(([method]) => method.startsWith('terminal.browser.connections.'))).toBe(false)
  })

  it('groups inspector actions by task and keeps removal actions separate', async () => {
    const { page } = await ready()
    page.handleInput('\x1b[B')
    const rows = plain(page, 116, 36).split('\n')
    const inspect = rows.findIndex(row => row.includes('Inspect'))
    const manage = rows.findIndex(row => row.includes('Manage'))
    expect(inspect).toBeGreaterThanOrEqual(0)
    expect(manage).toBeGreaterThan(inspect)
  })

  it('keeps inventory beside inspection and content on wide terminals and survives resizing', async () => {
    const { page } = await ready()
    expect(plain(page, 116, 36)).toContain('Read content')
    page.handleInput('\r')
    expect(plain(page, 116, 36)).toContain('Library skill')
    page.handleInput('\x1b[B')
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('FIRST'))
    expect(plain(page, 116, 36)).toContain('Library skill')
    expect(plain(page, 36, 16)).toContain('FIRST')
    expect(plain(page, 36, 16)).not.toContain('Library skill')
    expect(plain(page, 116, 36)).toContain('FIRST')
    page.handleInput('\x1b')
    expect(plain(page, 116, 36)).toContain('Read content')
    page.handleInput('\x1b')
    expect(page.handleInput('\x1b')).toBe(false)
  })

  it('switches tabs directly from content and restores each section search and selection', async () => {
    const { page } = await ready()
    page.handleInput('library')
    page.selectTab('tools')
    expect(page.activeTab()).toBe('tools')
    page.selectTab('skills')
    expect(plain(page)).toContain('library')
    expect(plain(page)).toContain('Library skill')
    page.handleInput('\r')
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page)).toContain('Owner: Library'))
    page.selectTab('foundation')
    expect(page.activeTab()).toBe('foundation')
    expect(plain(page)).not.toContain('Content ·')
    page.selectTab('skills')
    expect(plain(page)).toContain('library')
    page.selectTab('invalid')
    expect(page.activeTab()).toBe('skills')
  })

  it('changes focused tabs with arrows while Tab continues through controls', async () => {
    const { page } = await ready()
    page.handleInput('\t')
    page.handleInput('\x1b[C')
    expect(page.activeTab()).toBe('connections')
    page.handleInput('\x1b[D')
    expect(page.activeTab()).toBe('skills')
    page.handleInput('\t')
    page.handleInput('\x1b[C')
    expect(page.activeTab()).toBe('skills')
    expect(plain(page)).toContain('[Discover]')
  })

  it('uses inspector mouse coordinates to read content without losing the inventory', async () => {
    const { page } = await ready()
    const lines = page.render(116, 36).map(stripTerminalSequences)
    const y = lines.findIndex(line => line.includes('Read content'))
    const x = lines[y]!.indexOf('Read content')
    page.handleMouse({ type: 'click', button: 'left', x, y, screenX: x, screenY: y, width: 116, height: 36, shift: false, alt: false, ctrl: false })
    await vi.waitFor(() => expect(plain(page, 116, 36)).toContain('FIRST'))
    expect(plain(page, 116, 36)).toContain('Library skill')
  })

  it('retains full-screen tabs through inspection, content, and compact resizing', async () => {
    const { page } = await ready()
    const terminal = { columns: 120, rows: 40 }
    const tui = { terminal, centeredDialogs: true } as unknown as TUI
    const overlay = new PageOverlay({ page, tui, theme: () => theme, close: vi.fn(), changed: vi.fn() })
    const render = () => overlay.render(terminal.columns).map(stripTerminalSequences)
    expect(render()).toHaveLength(40)
    expect(render()[1]).toContain('Foundation')
    page.handleInput('\r')
    page.handleInput('\x1b[B')
    page.handleInput('\r')
    await vi.waitFor(() => expect(render().join('\n')).toContain('FIRST'))
    expect(render()[1]).toContain('Skills')
    expect(render().join('\n')).toContain('Library skill')
    terminal.columns = 40
    terminal.rows = 20
    expect(render()).toHaveLength(20)
    expect(render()[1]).toContain('Skills 6/8')
    expect(render().at(-1)).toContain('Esc back/close')
    expect(render().join('\n')).toContain('FIRST')
    overlay.handleMouse({ type: 'click', button: 'left', x: 30, y: 1, screenX: 30, screenY: 1, width: 40, height: 20, shift: false, alt: false, ctrl: false })
    expect(page.activeTab()).toBe('connections')
    expect(render().join('\n')).not.toContain('FIRST')
    overlay.dispose()
  })

  it('keeps tabs usable while the initial snapshot is pending', () => {
    const { page } = setup({ call: () => new Promise(() => {}) })
    page.handleInput('\t')
    page.handleInput('\x1b[C')
    expect(page.activeTab()).toBe('connections')
    expect(plain(page)).toContain('Reading Harness resources')
    page.selectTab('foundation')
    expect(page.activeTab()).toBe('foundation')
    page.dispose()
  })

  it('saves a local MCP definition disabled with masked environment input and no test call', async () => {
    const { page, ui, call } = setup({ section: 'connections' })
    await vi.waitFor(() => expect(plain(page)).toContain('Add MCP server'))
    ui.select.mockResolvedValueOnce('Add MCP server').mockResolvedValueOnce('Local command (stdio)').mockResolvedValueOnce('Everywhere')
    ui.input.mockResolvedValueOnce('Local fixture').mockResolvedValueOnce('node').mockResolvedValueOnce('["server.mjs"]')
      .mockResolvedValueOnce('').mockResolvedValueOnce('ACCESS_KEY').mockResolvedValueOnce('60')
    ui.secretInput.mockResolvedValueOnce('private-value')
    page.handleInput('\x1b[Z')
    page.handleInput('\r')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('terminal.browser.connections.save', {
      input: expect.objectContaining({ name: 'Local fixture', kind: 'local', enabled: false, command: 'node', args: ['server.mjs'], global: true, env: { ACCESS_KEY: 'private-value' }, callTimeoutSeconds: 60 })
    }))
    expect(ui.secretInput).toHaveBeenCalledWith('Value for ACCESS_KEY')
    expect(call.mock.calls.some(([method]) => method === 'terminal.browser.connections.test')).toBe(false)
  })

  it('cancels local MCP setup when the transport selection is dismissed', async () => {
    const { page, ui, call } = setup({ section: 'connections' })
    await vi.waitFor(() => expect(plain(page)).toContain('Add MCP server'))
    ui.select.mockResolvedValueOnce('Add MCP server').mockResolvedValueOnce(undefined)
    page.handleInput('\x1b[Z')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.select).toHaveBeenCalledTimes(2))
    expect(ui.input).not.toHaveBeenCalled()
    expect(call.mock.calls.some(([method]) => method === 'terminal.browser.connections.save')).toBe(false)
  })

  it('does not detach a plugin when Back is selected in its management menu', async () => {
    const { page, snapshot, ui, call } = setup({ section: 'plugins' })
    snapshot.plugins.push({ id: 'example', title: 'Example plugin', description: '', source: 'package', ownership: 'third-party', version: '1.0.0', path: '/example', runsCode: false,
      trust: 'none', code: null, install: null, extends: [], required: null, manage: 'files', settings: [], connectorTemplates: [], contributions: [],
      attachment: { global: true, on: { agentIds: [], projectIds: [] }, off: { agentIds: [], projectIds: [] } } })
    snapshot.items.push({ id: 'plugin:example', section: 'plugins', name: 'Example plugin', description: '', owner: 'Example plugin', origin: 'package', status: 'Saved configuration', pluginId: 'example' })
    await vi.waitFor(() => expect(plain(page)).toContain('Example plugin'))
    ui.select.mockResolvedValueOnce('Back')
    page.handleInput('\r')
    page.handleInput('\x1b[B')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.select).toHaveBeenCalledWith('Example plugin', ['Switch off everywhere', 'Back']))
    expect(call.mock.calls.some(([method]) => ['plugins.attach', 'plugins.detach', 'plugins.trust'].includes(method))).toBe(false)
  })
})
