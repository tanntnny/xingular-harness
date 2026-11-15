import { outsideSearchBox } from '../search'
import type { Theme } from '@earendil-works/pi-coding-agent'
import type { TUI } from '@earendil-works/pi-tui'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import type { HubEntry, HubOverview } from '../../../hub/schema'
import { PageOverlay } from '../pageOverlay'
import { createHarnessTheme } from '../theme'
import { HubPage } from './hubPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const entry = (id: string, title: string, category: string, kind: 'registry' | 'document' = 'registry', channel: 'community' | 'official' = 'community', extra: Partial<HubEntry> = {}): HubEntry => ({
  id, title, description: `${title} helps with ${category}.`, publisher: 'Xingular', license: 'MIT', version: '1.0.0', category, channel, tags: [], requires: {},
  sourceUrl: 'https://example.com/source', delivery: kind === 'document' ? { kind, url: 'https://example.com/a', sha256: 'a'.repeat(64) } : { kind, registryKind: 'skills', url: 'https://example.com/a', sha256: 'a'.repeat(64) },
  ...extra
})
const catalog = (entries = [entry('x/review', 'Code review', 'skills'), entry('x/notes', 'Meeting notes', 'documents', 'document')]) =>
  ({ entries, installed: [], origin: 'bundled', refreshedAt: null, error: null, dataRoot: null, stateDir: '/tmp' }) as unknown as HubOverview
const receipt = (entry: HubEntry) => ({ entry, installedAt: '2026-10-20T08:00:00.000Z', resourceIds: [], document: null, state: 'installed' as const })

function setup(overview = catalog(), remoteRefresh?: () => Promise<HubOverview>) {
  const calls: Array<[string, unknown]> = []
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push([method, params])
    if (method === 'hub.list') return structuredClone(params?.refresh ? remoteRefresh ? await remoteRefresh() : { ...overview, error: 'offline', origin: 'cached' } : overview)
    if (method === 'hub.install') return { entry: overview.entries[0], installedAt: 'now', resourceIds: [], document: null }
    if (method === 'terminal.browser.hubPreview') {
      const selected = overview.entries.find(entry => entry.id === params?.id && entry.version === params?.version) ?? overview.entries[0]
      const content = Array.from({ length: 30 }, (_, index) => `PREVIEW_ROW_${index + 1}`).join('\n')
      return { entry: selected, content, offset: 0, nextOffset: content.length, totalBytes: content.length, done: false }
    }
    if (method === 'hub.uninstall') {
      const { id, version } = params as { id: string; version: string }
      overview.installed = overview.installed.filter(receipt => receipt.entry.id !== id || receipt.entry.version !== version)
      return undefined
    }
    return undefined
  }) as unknown as ConstructorParameters<typeof HubPage>[0]['call']
  const ui = { select: vi.fn(async () => undefined as string | undefined), confirm: vi.fn(async () => true), notify: vi.fn() }
  const navigate = vi.fn((_page: 'plugins' | 'components' | 'connections') => undefined)
  const page = new HubPage({ theme: () => theme, call, ui, changed: vi.fn(), navigate })
  page.focused = true
  return { page, calls, ui, navigate }
}
const plain = (page: HubPage, rows = 24, width = 80) => page.render(width, rows).map(stripTerminalSequences)
async function ready(...args: Parameters<typeof setup>) {
  const made = setup(...args)
  made.page.activate()
  await vi.waitFor(() => expect(plain(made.page).some(row => row.includes('Search…'))).toBe(true))
  return made
}

describe('the Marketplace page', () => {
  it('lists catalog entries as two-line rows with an install mark, a heading and marketplace counts', async () => {
    const data = catalog()
    data.entries.push(entry('official/tools', 'Official tool', 'skills', 'registry', 'official'))
    const { page } = await ready(data)
    const rows = plain(page)
    expect(rows[0]).toContain('Discover plugins (1/3)')
    const counts = rows.find(row => row.startsWith('All '))!
    expect(counts).toContain('All 3')
    expect(counts).toContain('Xingular Hub 3')
    expect(counts).toContain('ctrl+s to filter by marketplace')
    expect(rows.some(row => row.trim() === 'Skills')).toBe(false)
    const first = rows.find(row => row.startsWith('❯'))
    expect(first).toContain('○ Code review')
    expect(first).toContain('Code review · Xingular Hub · 1.0.0')
    expect(first).not.toContain('Code review helps')
    expect(rows.join('\n')).toContain('Code review helps with skills.')
    expect(rows.join('\n')).toContain('Meeting notes helps with documents.')
    expect(rows.some(row => row.startsWith('   ') && row.includes('Meeting notes helps'))).toBe(true)
    const atFirst = rows.findIndex(row => row.includes('Code review helps'))
    expect(rows[atFirst + 1]).toBe('')
    expect(rows[atFirst + 2]).toContain('Meeting notes')
    expect(outsideSearchBox(rows).join('\n')).not.toMatch(/[╭╮╰╯│├┤]/)
  })

  it('shows the catalog status at the header, and keeps the wide layout free of a side pane', async () => {
    const { page, ui } = await ready()
    expect(page.presentation).toBe('fullscreen')
    expect(plain(page)[0]).toContain('cached catalog · refresh failed: offline')
    const terminal = { columns: 120, rows: 40 }
    const overlay = new PageOverlay({
      page,
      tui: { terminal, centeredDialogs: true } as unknown as TUI,
      theme: () => theme,
      close: vi.fn(),
      changed: vi.fn()
    })
    const render = () => overlay.render(terminal.columns).map(stripTerminalSequences)
    const wide = render()
    expect(wide).toHaveLength(40)
    expect(wide[1]).toContain('Marketplace')
    expect(wide.join('\n')).toContain('refresh failed: offline')
    expect(wide.at(-1)).toContain('Esc close')
    expect(wide.join('\n')).toContain('Meeting notes helps with documents.')
    expect(wide.find(line => line.includes('Meeting notes helps'))).not.toContain(' │ ')
    expect(wide.every(line => visibleWidth(line) <= 120)).toBe(true)
    const headingClick = page.handleMouse({ type: 'click', button: 'left', x: 10, y: 0, screenX: 10, screenY: 3, width: 120, height: 40, shift: false, alt: false, ctrl: false })
    expect(headingClick).toEqual({ handled: true, render: false })
    expect(ui.select).not.toHaveBeenCalled()

    terminal.columns = 40
    terminal.rows = 20
    const compact = render()
    expect(compact).toHaveLength(20)
    expect(compact[1]).toContain('Marketplace')
    expect(compact.join('\n')).toContain('Meeting notes helps with')
    expect(compact.at(-1)).toContain('Esc close')
    expect(compact.every(line => visibleWidth(line) <= 40)).toBe(true)
    overlay.dispose()
  })

  it('shows cached entries while the automatic remote refresh is in flight', async () => {
    let finish!: (value: HubOverview) => void
    const remote = new Promise<HubOverview>(resolve => { finish = resolve })
    const initial = { ...catalog(), origin: 'cached' } as unknown as HubOverview
    const made = setup(initial, () => remote)
    made.page.activate()
    await vi.waitFor(() => expect(made.calls.some(([method, params]) => method === 'hub.list' && (params as { refresh?: boolean })?.refresh)).toBe(true))
    expect(plain(made.page).join('\n')).toContain('Code review')
    expect(plain(made.page)[0]).toContain('cached catalog · refreshing')
    finish({ ...catalog(), origin: 'remote', refreshedAt: '2026-10-27T12:00:00.000Z' } as unknown as HubOverview)
    await vi.waitFor(() => expect(plain(made.page)[0]).toContain('remote catalog · refreshed'))
  })

  it('shows a check for installed entries and the published install count when there is one', async () => {
    const counted = entry('x/counted', 'Counted kit', 'skills', 'registry', 'community', { stats: { installs: 1_100_000 } })
    const overview = { ...catalog([counted, entry('x/review', 'Code review', 'skills')]), installed: [receipt(counted)] } as unknown as HubOverview
    const { page } = await ready(overview)
    const rows = plain(page)
    const installed = rows.find(row => row.includes('Counted kit'))
    expect(installed).toContain('✓ Counted kit')
    expect(installed).toContain('Counted kit · Xingular Hub · 1.1M installs')
    expect(rows.find(row => row.includes('Code review'))).toContain('○ Code review')
  })

  it('opens entry details from Enter and returns to the catalog', async () => {
    const { page, ui } = await ready()
    ui.select.mockResolvedValueOnce('Details…')
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page).join('\n')).toContain('Details · Code review · 1.0.0'))
    const body = plain(page).join('\n')
    expect(body).toContain('Publisher: Xingular')
    expect(body).toContain('License: MIT')
    expect(body).toContain('Type: Skills')
    expect(body).toContain('https://example.com/source')
    expect(page.hint()).toContain('Esc back')
    page.handleInput('\x1b')
    expect(plain(page).join('\n')).toContain('Discover plugins')
  })

  it('shows all receipt channels in Installed with version details and exact uninstallation', async () => {
    const community = entry('x/review', 'Code review', 'skills')
    const official = entry('x/legacy', 'Legacy tool', 'skills', 'registry', 'official')
    const overview = {
      ...catalog(),
      installed: [
        { entry: community, installedAt: '2026-10-20T08:00:00.000Z', resourceIds: ['skills/review'], document: null, state: 'installed' as const },
        { entry: official, installedAt: '2026-10-21T08:00:00.000Z', resourceIds: ['skills/legacy'], document: null, state: 'installed' as const }
      ]
    } as unknown as HubOverview
    const { page, ui, calls } = await ready(overview)
    expect(page.tabs().map(tab => tab.title)).toEqual(['Marketplace', 'Installed'])
    page.handleInput('\t')
    const rows = plain(page)
    expect(rows[0]).toContain('Installed plugins (1/2)')
    expect(rows.some(row => row.startsWith('❯ Code review') && row.endsWith('community · installed · 1.0.0'))).toBe(true)
    expect(rows.some(row => row.startsWith('  Legacy tool') && row.endsWith('official · installed · 1.0.0'))).toBe(true)
    ui.select.mockResolvedValueOnce('Uninstall this version')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Uninstall Code review?', expect.stringContaining('x/review@1.0.0')))
    await vi.waitFor(() => expect(calls.some(([method, params]) => method === 'hub.uninstall' && JSON.stringify(params) === JSON.stringify({ id: 'x/review', version: '1.0.0' }))).toBe(true))
  })

  it('routes installed packages, registry items, and connector recipes to local management', async () => {
    const packageEntry = { ...entry('x/review-kit', 'Review Kit', 'plugin'), delivery: { kind: 'pi-package' as const, source: 'npm:review-kit@1.0.0' } }
    const skillEntry = entry('x/skill', 'Reusable skill', 'skill')
    const connectorEntry = entry('x/connector', 'Calendar server', 'connector', 'document')
    const cases = [
      [packageEntry, 'Manage plugin', 'plugins'],
      [skillEntry, 'Open component library', 'components'],
      [connectorEntry, 'Open MCP servers', 'connections']
    ] as const

    for (const [installedEntry, action, target] of cases) {
      const overview = { ...catalog([]), installed: [receipt(installedEntry)] } as unknown as HubOverview
      const { page, ui, calls, navigate } = await ready(overview)
      page.handleInput('\t')
      page.handleInput('\x1b[A')
      expect(page.activeTab()).toBe('installed')
      expect(plain(page).some(row => row.startsWith(`❯ ${installedEntry.title}`))).toBe(true)
      ui.select.mockResolvedValueOnce(action)
      page.handleInput('\r')
      await vi.waitFor(() => expect(ui.select).toHaveBeenCalled())
      expect(ui.select).toHaveBeenCalledWith(expect.stringContaining(installedEntry.title), [action, 'Uninstall this version', 'Back'])
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(target))
      expect(calls.some(([method]) => method === 'hub.uninstall')).toBe(false)
      page.dispose()
    }
  })

  it('previews reviewed payload content, scrolls it, and returns to the catalog', async () => {
    const { page, ui, calls } = await ready()
    ui.select.mockResolvedValueOnce('Preview reviewed content')
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method, params]) => method === 'terminal.browser.hubPreview' && JSON.stringify(params) === JSON.stringify({ id: 'x/review', version: '1.0.0' }))).toBe(true))
    expect(ui.select).toHaveBeenCalledWith('Code review · Xingular Hub · 1.0.0', ['Details…', 'Preview reviewed content', 'Install exact version 1.0.0', 'Back'])
    expect(plain(page).join('\n')).toContain('Preview · Code review · 1/32')
    expect(plain(page).join('\n')).toContain('PREVIEW_ROW_1')
    expect(page.hint()).toContain('Esc back')
    page.handleInput('\x1b[B')
    expect(plain(page).join('\n')).toContain('PREVIEW_ROW_2')
    for (let index = 0; index < 8; index += 1) page.handleInput('\x1b[B')
    expect(plain(page).join('\n')).toContain('[Preview limited to first page.]')
    page.handleInput('\x1b')
    expect(plain(page).join('\n')).toContain('Code review')
    expect(plain(page).join('\n')).not.toContain('PREVIEW_ROW_')
  })

  it('does not offer payload preview for Pi packages', async () => {
    const packageEntry = { ...entry('x/package', 'Package entry', 'packages'), delivery: { kind: 'pi-package' as const, source: 'npm:@xingular/test@1.0.0' } }
    const { page, ui, calls } = await ready(catalog([packageEntry]))
    ui.select.mockResolvedValueOnce('Back')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.select).toHaveBeenCalledWith('Package entry · Xingular Hub · 1.0.0', ['Details…', 'Install exact version 1.0.0', 'Back']))
    expect(calls.some(([method]) => method === 'terminal.browser.hubPreview')).toBe(false)
  })

  it('installs only the listed version, and only after asking with what installing does', async () => {
    const { page, ui, calls } = await ready()
    ui.select.mockResolvedValueOnce('Install exact version 1.0.0')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Install Code review 1.0.0?', expect.stringContaining('Saved as a reusable resource.')))
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'hub.install')).toBe(true))
    expect(calls.find(([method]) => method === 'hub.install')![1]).toEqual({ id: 'x/review', version: '1.0.0' })
  })

  it('does not install when the person declines', async () => {
    const { page, ui, calls } = await ready()
    ui.select.mockResolvedValueOnce('Install exact version 1.0.0')
    ui.confirm.mockResolvedValueOnce(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalled())
    expect(calls.some(([method]) => method === 'hub.install')).toBe(false)
  })

  it('refreshes the catalog from its row and from ctrl+r, and warns when it had to fall back', async () => {
    const { page, ui, calls } = await ready()
    page.handleInput('\x1b[B'); page.handleInput('\x1b[B')
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method, params]) => method === 'hub.list' && (params as { refresh?: boolean })?.refresh)).toBe(true))
    await vi.waitFor(() => expect(ui.notify).toHaveBeenCalledWith('offline Using cached content.', 'warning'))
    page.handleInput('\x12')
    expect(calls.filter(([method, params]) => method === 'hub.list' && (params as { refresh?: boolean })?.refresh).length).toBeGreaterThanOrEqual(2)
  })

  it('narrows to one marketplace with ctrl+s and keeps searching inside it', async () => {
    const other = entry('x/other', 'Other tool', 'skills', 'registry', 'official', { marketplace: { id: 'a'.repeat(24), name: 'anthropic-agent-skills', format: 'claude-code' } })
    const { page } = await ready(catalog([entry('x/review', 'Code review', 'skills'), entry('x/notes', 'Meeting notes', 'documents', 'document'), other]))
    page.handleInput('\x13')
    let rows = plain(page)
    expect(rows[0]).toContain('Discover plugins (1/1)')
    expect(rows.some(row => row.includes('Other tool'))).toBe(true)
    expect(rows.some(row => row.includes('Code review'))).toBe(false)
    page.handleInput('\x13')
    rows = plain(page)
    expect(rows[0]).toContain('Discover plugins (1/2)')
    expect(rows.some(row => row.includes('Code review'))).toBe(true)
    expect(rows.some(row => row.includes('Other tool'))).toBe(false)
    page.handleInput('\x13')
    rows = plain(page)
    expect(rows[0]).toContain('Discover plugins (1/3)')
    page.handleInput('meeting')
    rows = plain(page)
    expect(rows.some(row => row.includes('Meeting notes'))).toBe(true)
    expect(rows.some(row => row.includes('Code review'))).toBe(false)
  })

  it('searches the catalog and clears with Escape first', async () => {
    const { page } = await ready()
    page.handleInput('meeting')
    expect(plain(page).some(row => row.includes('1 of 3'))).toBe(true)
    expect(page.handleInput('\x1b')).toBe(true)
    expect(page.handleInput('\x1b')).toBe(false)
  })

  it('says it is reading, and reports a catalog that cannot be read', async () => {
    const { page } = setup()
    expect(plain(page).join('\n')).toContain('Reading the catalog…')
    const broken = setup()
    ;(broken.page as unknown as { options: { call: ReturnType<typeof vi.fn> } }).options.call.mockRejectedValue(new Error('offline'))
    broken.page.activate()
    await vi.waitFor(() => expect(plain(broken.page).join('\n')).toContain('Could not read the catalog: offline'))
  })

  it('never writes past the width', async () => {
    const { page } = await ready()
    for (const rows of [0, 1, 4, 9, 24]) for (let width = 0; width <= 90; width++) {
      const lines = page.render(width, rows)
      expect(lines.length).toBeLessThanOrEqual(rows)
      for (const line of lines) expect(visibleWidth(line), `${width}x${rows}`).toBeLessThanOrEqual(width)
    }
  })
})

describe('Claude Code marketplaces in the Marketplace page', () => {
  const claude = (name: string, plugin: string, source: Record<string, unknown>, unsupported: string[] = []): HubEntry => ({
    id: `claude-code/${plugin.padEnd(24, '0').slice(0, 24)}`, title: plugin, description: `${plugin} for Claude Code.`, publisher: 'Anthropic', license: 'MIT', version: '0.0.0-claude.abc123', category: 'plugin', channel: 'official', tags: ['review'], requires: {},
    sourceUrl: 'https://github.com/anthropics/claude-plugins-official', marketplace: { id: 'a'.repeat(24), name, format: 'claude-code' }, compatibility: { supported: [], unsupported },
    delivery: { kind: 'claude-plugin', marketplaceId: 'a'.repeat(24), pluginName: plugin, source }
  }) as unknown as HubEntry
  const sha = 'd'.repeat(40)
  const pinned = { kind: 'relative', path: 'plugins/kit', pinnedRoot: { repo: 'anthropics/claude-plugins-official', sha } }
  const withClaude = () => {
    const data = catalog([entry('x/review', 'Code review', 'skills'), claude('claude-plugins-official', 'kit', pinned), claude('claude-plugins-official', 'lsp', pinned, ['Marketplace-declared LSP servers']), claude('claude-plugins-official', 'local', { kind: 'command', command: 'x', timeout: null, mode: 'copy' }), claude('anthropic-agent-skills', 'docs', pinned)])
    return { ...data, marketplaces: [{ id: 'a'.repeat(24), name: 'claude-plugins-official', format: 'claude-code', source: 's', pluginCount: 3, refreshedAt: 'now', error: null, builtin: true }, { id: 'b'.repeat(24), name: 'anthropic-agent-skills', format: 'claude-code', source: 's', pluginCount: 1, refreshedAt: 'now', error: null, builtin: true }] } as HubOverview
  }

  it('lists every marketplace in one flat list and marks those that cannot install', async () => {
    const { page } = await ready(withClaude())
    const rows = plain(page, 30)
    const counts = rows.find(row => row.startsWith('All '))!
    expect(counts).toContain('claude-plugins-official 3')
    expect(counts).toContain('anthropic-agent-skills 1')
    expect(rows.map(row => row.trim())).not.toContain('claude-plugins-official')
    expect(rows.find(row => /\bkit\b/.test(row))).toContain('kit · claude-plugins-official')
    expect(rows.find(row => /\blsp\b/.test(row))).toContain('partial')
    expect(rows.find(row => /\blocal\b/.test(row))).toContain('⚠ local')
    expect(rows.find(row => /\blocal\b/.test(row))).toContain('unavailable')
    expect(rows.join('\n')).not.toContain('0.0.0-claude.abc123')
  })

  it('finds a plugin by its marketplace and plugin name', async () => {
    const { page } = await ready(withClaude())
    for (const char of 'anthropic-agent-skills') page.handleInput(char)
    const rows = plain(page, 30)
    expect(rows.some(row => /\bdocs\b/.test(row))).toBe(true)
    expect(rows.some(row => /\bkit\b/.test(row))).toBe(false)
  })

  it('narrows the list to one marketplace with ctrl+s instead of a Source row', async () => {
    const { page } = await ready(withClaude())
    expect(plain(page, 30).some(row => row.includes('Source: All'))).toBe(false)
    page.handleInput('\x13')
    expect(plain(page, 30)[0]).toContain('Discover plugins (1/1)')
    let rows = plain(page, 30)
    expect(rows.some(row => /\bdocs\b/.test(row))).toBe(true)
    expect(rows.some(row => /\bkit\b/.test(row))).toBe(false)
    page.handleInput('\x13')
    expect(plain(page, 30)[0]).toContain('Discover plugins (1/3)')
    rows = plain(page, 30)
    expect(rows.some(row => /\blocal\b/.test(row))).toBe(true)
  })

  it('shows the exact commit a plugin will be fetched from before installing', async () => {
    const { page, ui } = await ready(withClaude())
    for (const char of 'kit') page.handleInput(char)
    ui.select.mockResolvedValueOnce('Install exact version 0.0.0-claude.abc123')
    ui.confirm.mockResolvedValueOnce(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalled())
    const [title, body] = (ui.confirm.mock.calls as unknown as string[][])[0]!
    expect(title).toBe('Install kit 0.0.0-claude.abc123?')
    expect(body).toContain(`immutable snapshot of anthropics/claude-plugins-official@${sha.slice(0, 7)} (plugins/kit)`)
  })
})
