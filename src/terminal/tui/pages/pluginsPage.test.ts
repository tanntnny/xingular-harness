import { outsideSearchBox } from '../search'
import type { Theme } from '@earendil-works/pi-coding-agent'
import type { TUI } from '@earendil-works/pi-tui'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import type { HubOverview } from '../../../hub/schema'
import type { Plugin } from '../../../plugins/types'
import { PageOverlay } from '../pageOverlay'
import type { TerminalMouseInput } from '../mouse'
import { createHarnessTheme } from '../theme'
import { PluginsPage } from './pluginsPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const attachment = (global: boolean) => ({ global, on: { agentIds: [], projectIds: [] }, off: { agentIds: [], projectIds: [] } })
const notes = {
  id: 'notes', title: 'Notes', description: 'Keeps short notes for the session.', trust: 'untrusted', runsCode: true,
  code: { files: ['index.js'], hash: 'abcdef0123456789abcdef' }, attachment: null,
  contributions: [{ id: 'notes/skill/summarize', kind: 'skill', name: 'summarize', state: 'on', attachment: attachment(true) }]
} as unknown as Plugin
const web = {
  id: 'web', title: 'Web', description: 'Searches the web.', trust: 'none', runsCode: false, code: null,
  attachment: attachment(true), contributions: [],
  settings: [
    { key: 'keylessSearch', label: 'Search without a key', description: 'Reads a public results page when no key is saved.', default: 0, min: 0, max: 1, value: 0 },
    { key: 'maxCalls', label: 'Most searches', description: 'Searches in one reply.', default: 20, min: 1, max: 200, value: 20 }
  ]
} as unknown as Plugin

const emptyHub = () => ({ entries: [], installed: [], origin: 'bundled', refreshedAt: null, error: null, dataRoot: null, stateDir: '/tmp' }) as unknown as HubOverview
const packagePlugin = {
  id: 'package:review-kit', title: 'Review Kit', description: 'Review helpers.', source: 'package', version: '1.0.0', trust: 'trusted', runsCode: true,
  code: { files: ['index.js'], hash: 'abcdef0123456789abcdef' }, attachment: null, contributions: [], install: { kind: 'settings', source: 'npm:review-kit@1.0.0' }
} as unknown as Plugin

function setup(plugins: Plugin[] = [notes], projectId: string | null = null, hub = emptyHub()) {
  const calls: Array<[string, unknown]> = []
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push([method, params])
    if (method === 'plugins.session') return { projectId }
    if (method === 'plugins.list') return structuredClone(plugins)
    if (method === 'plugins.proposals.list') return []
    if (method === 'hub.list') return structuredClone(hub)
    if (method === 'plugins.install' || method === 'plugins.update' || method === 'plugins.remove') return structuredClone(plugins)
    if (method === 'plugins.configure') {
      const { pluginId, settings } = params as { pluginId: string; settings: Record<string, number> }
      for (const setting of plugins.find(plugin => plugin.id === pluginId)!.settings) if (setting.key in settings) setting.value = settings[setting.key]!
      return structuredClone(plugins)
    }
    return undefined
  }) as unknown as ConstructorParameters<typeof PluginsPage>[0]['call']
  const ui = { select: vi.fn(async (_title: string, _options: string[]) => undefined as string | undefined), confirm: vi.fn(async () => true), notify: vi.fn(), input: vi.fn(async (_title: string, _placeholder?: string) => undefined as string | undefined) }
  const page = new PluginsPage({ theme: () => theme, call, ui, changed: vi.fn(), initialTab: 'installed' })
  page.focused = true
  return { page, calls, ui }
}
const plain = (page: PluginsPage, rows = 24, width = 80) => page.render(width, rows).map(stripTerminalSequences)
async function ready(...args: Parameters<typeof setup>) {
  const made = setup(...args)
  made.page.activate()
  await vi.waitFor(() => expect(plain(made.page).some(row => row.includes('Search…'))).toBe(true))
  return made
}

describe('the Plugins page', () => {
  it('previews proposal contents and submits only the preview hash after confirmation', async () => {
    const proposal = { id: 'p1', name: 'review-kit', description: 'Review me', status: 'pending', hash: 'a'.repeat(64), manifest: '{"name":"review-kit"}', files: { 'README.md': 'inspect this content\n\x1b[31mvisible' }, createdAt: 'now' }
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push([method, params])
      if (method === 'plugins.session') return { projectId: null }
      if (method === 'plugins.list') return []
      if (method === 'plugins.proposals.list') return [proposal]
      if (method === 'plugins.proposals.preview') return proposal
      if (method === 'hub.list') return emptyHub()
      return undefined
    }) as unknown as ConstructorParameters<typeof PluginsPage>[0]['call']
    const ui = { select: vi.fn(async () => 'Accept proposal'), confirm: vi.fn(async () => true), notify: vi.fn(), input: vi.fn(async () => undefined) }
    const page = new PluginsPage({ theme: () => theme, call, ui, changed: vi.fn(), initialTab: 'proposals' })
    page.focused = true
    page.activate()
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'plugins.proposals.list')).toBe(true))
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page).join('\n')).toContain('inspect this content'))
    expect(plain(page).join('\n')).toContain(proposal.hash)
    expect(plain(page).join('\n')).toContain('\\u001b[31mvisible')
    ui.confirm.mockResolvedValueOnce(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledTimes(1))
    expect(calls.some(([method]) => method === 'plugins.proposals.accept')).toBe(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls).toContainEqual(['plugins.proposals.accept', { id: proposal.id, hash: proposal.hash }]))
  })
  it('previews a skill proposal as a folder: SKILL.md first, every file, and a note about scripts', async () => {
    const proposal = { id: 'p2', target: 'skill', name: 'api-check', description: 'Check the API', status: 'pending', hash: 'b'.repeat(64), manifest: '{}', files: { 'skills/api-check/scripts/check.py': 'print(1)', 'skills/api-check/SKILL.md': 'Run the check', 'skills/api-check/references/api.md': 'API notes' }, createdAt: 'now' }
    const call = vi.fn(async (method: string) => {
      if (method === 'plugins.session') return { projectId: null }
      if (method === 'plugins.list') return []
      if (method === 'plugins.proposals.list') return [proposal]
      if (method === 'plugins.proposals.preview') return proposal
      if (method === 'hub.list') return emptyHub()
      return undefined
    }) as unknown as ConstructorParameters<typeof PluginsPage>[0]['call']
    const ui = { select: vi.fn(async () => 'Add skill'), confirm: vi.fn(async () => false), notify: vi.fn(), input: vi.fn(async () => undefined) }
    const page = new PluginsPage({ theme: () => theme, call, ui, changed: vi.fn(), initialTab: 'proposals' })
    page.focused = true
    page.activate()
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('plugins.proposals.list'))
    expect(plain(page).join('\n')).toMatch(/\$api-check\s+New skill · pending/)
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page).join('\n')).toContain('Run the check'))
    const text = plain(page).join('\n')
    expect(text).toContain('Name: $api-check')
    expect(text).toContain('Files: 3 in skills/api-check/')
    expect(text).toContain('Includes scripts the agent can run')
    expect(text.indexOf('--- skills/api-check/SKILL.md ---')).toBeLessThan(text.indexOf('--- skills/api-check/references/api.md ---'))
    expect(text).not.toContain('--- package.json ---')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Add skill?', expect.stringContaining('Add $api-check to your library')))
  })
  it('reviews only the listed skill changes, confirms the edit and preserves the conflict message', async () => {
    const reference = 'skills/api-check/references/api.md'
    const script = 'skills/api-check/scripts/check.py'
    const proposal = {
      id: 'p3', target: 'skill', name: 'api-check', description: 'Update the API notes', status: 'pending',
      hash: 'c'.repeat(64), manifest: '{}', createdAt: 'now',
      files: { [script]: 'print(2)', [reference]: 'same\nnew notes\nend' },
      edit: { baseHash: 'd'.repeat(64), before: { [reference]: 'same\nold\x1b notes\nend', [script]: null } }
    }
    const conflict = 'The skill changed since this edit was proposed. Request a fresh edit.'
    const call = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
      if (method === 'plugins.session') return { projectId: null }
      if (method === 'plugins.list') return []
      if (method === 'plugins.proposals.list') return [proposal]
      if (method === 'plugins.proposals.preview') return proposal
      if (method === 'hub.list') return emptyHub()
      if (method === 'plugins.proposals.accept') throw new Error(conflict)
      return undefined
    })
    const ui = { select: vi.fn(async () => 'Apply skill edit'), confirm: vi.fn(async () => true), notify: vi.fn(), input: vi.fn(async () => undefined) }
    const page = new PluginsPage({ theme: () => theme, call: call as unknown as ConstructorParameters<typeof PluginsPage>[0]['call'], ui, changed: vi.fn(), initialTab: 'proposals' })
    page.focused = true
    page.activate()
    await vi.waitFor(() => expect(plain(page).join('\n')).toMatch(/\$api-check\s+Skill edit · pending/))
    page.handleInput('\r')
    await vi.waitFor(() => expect(plain(page).join('\n')).toContain('Name: $api-check'))
    const text = plain(page).join('\n')
    expect(text).toContain(`Base SHA-256: ${proposal.edit.baseHash}`)
    expect(text).toContain('Changed files: 2 in skills/api-check/')
    expect(text).toContain(`--- ${reference} (Modified) ---\n  same\n- old\\u001b notes\n+ new notes\n  end`)
    expect(text).toContain(`--- ${script} (Added) ---\n+ print(2)`)
    expect(text).not.toContain('SKILL.md')
    expect(text).not.toContain('package.json')

    const compact = plain(page, 7, 38)
    expect(compact.join('\n')).toContain('Name: $api-check')
    page.handleInput('\x1b[6~') // Page Down
    expect(plain(page, 7, 38)).not.toEqual(compact)
    page.handleInput('\x1b[F') // End
    const end = plain(page, 7, 38)
    expect(end.join('\n')).toContain('+ print(2)')
    expect(end.every(line => visibleWidth(line) <= 38)).toBe(true)

    ui.confirm.mockResolvedValueOnce(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Apply skill edit?', expect.stringContaining('Only the listed files will change.')))
    expect(ui.select).toHaveBeenCalledWith(expect.stringContaining('Proposal $api-check'), expect.arrayContaining(['Apply skill edit', 'Reject skill edit']))
    expect(call.mock.calls.some(([method]) => method === 'plugins.proposals.accept')).toBe(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.notify).toHaveBeenCalledWith(conflict, 'error'))
    expect(call).toHaveBeenCalledWith('plugins.proposals.accept', { id: proposal.id, hash: proposal.hash })
  })
  it('lists each plugin and its parts under the plugin, with on or off and trust at the right', async () => {
    const { page } = await ready()
    const rows = plain(page)
    expect(page.tabs().map(tab => tab.title)).toEqual(['Discover', 'Installed', 'Marketplaces', 'Errors', 'Stats'])
    expect(rows.some(row => row.includes('summarize') && row.includes('in Notes'))).toBe(true)
    expect(rows.some(row => /✓ summarize\s+Skill\s+in Notes/.test(row))).toBe(true)
    expect(rows.join('\n')).toContain('Keeps short notes for the session.')
    page.selectTab('trust')
    const trust = plain(page)
    expect(trust.some(row => row.startsWith('❯ Whole plugin') && row.endsWith('off · code not trusted'))).toBe(true)
    expect(outsideSearchBox(rows).join('\n')).not.toMatch(/[╭╮╰╯│├┤]/)
  })

  it('combines installed plugins and package installation in one tab, with an empty Trust tab', async () => {
    const { page } = await ready([])
    expect(plain(page).join('\n')).toContain('Install package…')
    page.selectTab('trust')
    expect(plain(page).join('\n')).toContain('There is nothing to switch or trust here yet.')
  })

  it('does not move the plugin list when the pointer passes over another row', async () => {
    const plugins = Array.from({ length: 8 }, (_, index) => ({
      ...notes,
      id: `notes-${index}`,
      title: `Notes ${index}`,
      contributions: [{ ...notes.contributions[0]!, id: `notes-${index}/skill/summarize`, name: `summarize-${index}` }]
    })) as unknown as Plugin[]
    const { page } = await ready(plugins)
    const before = plain(page, 40, 120)
    const row = before.findIndex(line => line.includes('Notes 6'))
    expect(row).toBeGreaterThan(0)
    const mouse = (type: 'move' | 'click'): TerminalMouseInput => ({
      type, button: type === 'click' ? 'left' : 'none', x: 3, y: row, screenX: 3, screenY: row,
      width: 120, height: 40, shift: false, alt: false, ctrl: false
    })

    expect(page.handleMouse(mouse('move'))).toBeUndefined()
    expect(plain(page, 40, 120)).toEqual(before)
    expect(page.handleMouse(mouse('click'))).toMatchObject({ handled: true, render: true })
    page.dispose()
  })

  it('fills the terminal with a responsive inventory and inspector', async () => {
    const { page } = await ready()
    expect(page.presentation).toBe('fullscreen')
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
    expect(wide[1]).toContain('Installed')
    expect(wide.at(-1)).toContain('Esc close')
    const description = wide.find(line => line.includes('Keeps short notes for the session.'))
    expect(description).toBeDefined()
    expect(wide.every(line => visibleWidth(line) <= 120)).toBe(true)
    page.selectTab('trust')
    expect(render().join('\n')).toContain('Code not trusted')
    page.selectTab('installed')
    expect(render()[1]).toContain('Installed')

    terminal.columns = 40
    terminal.rows = 20
    const compact = render()
    expect(compact).toHaveLength(20)
    expect(compact[1]).toContain('Installed')
    expect(compact.join('\n')).toContain('Keeps short notes for the session.')
    expect(compact.at(-1)).toContain('Esc close')
    expect(compact.every(line => visibleWidth(line) <= 40)).toBe(true)
    overlay.dispose()
  })

  it('opens the actions for a row and switches it off everywhere, then says changes wait for a restart', async () => {
    const { page, ui, calls } = await ready()
    page.handleInput('summarize')
    ui.select.mockResolvedValueOnce('Switch off everywhere')
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'plugins.detach')).toBe(true))
    expect(ui.select.mock.calls[0]![1]).toEqual(['Switch off everywhere', 'Back'])
    expect(calls.find(([method]) => method === 'plugins.detach')![1]).toEqual({ id: 'notes/skill/summarize', everywhere: true })
    await vi.waitFor(() => expect(plain(page).join('\n')).toContain('Saved. Changes apply when this session restarts.'))
  })

  it('installs a local package only after confirmation', async () => {
    const { page, ui, calls } = await ready()
    ui.input.mockResolvedValueOnce('npm:review-kit@1.0.0')
    page.handleInput('Install package')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Install package?', expect.stringContaining('switched off')))
    await vi.waitFor(() => expect(calls.some(([method, params]) => method === 'plugins.install' && JSON.stringify(params) === JSON.stringify({ source: 'npm:review-kit@1.0.0' }))).toBe(true))
  })

  it('offers update and removal for local packages, but keeps Hub packages pinned to receipts', async () => {
    const local = await ready([packagePlugin])
    local.ui.select.mockResolvedValueOnce('Update package')
    local.page.handleInput('\r')
    await vi.waitFor(() => expect(local.calls.some(([method]) => method === 'plugins.update')).toBe(true))
    expect(local.ui.select.mock.calls[0]![1]).toEqual(expect.arrayContaining(['Update package', 'Remove package']))
    expect(local.ui.select.mock.calls[0]![1].at(-1)).toBe('Back')

    const entry = { id: 'community/review-kit', title: 'Review Kit', description: 'Review helpers.', publisher: 'Community', license: 'MIT', version: '1.0.0', category: 'plugin', channel: 'community', tags: [], requires: {}, sourceUrl: 'https://example.com/source', delivery: { kind: 'pi-package', source: 'npm:review-kit@1.0.0' } }
    const hub = { ...emptyHub(), entries: [entry], installed: [{ entry, installedAt: '2026-10-20T08:00:00.000Z', resourceIds: [packagePlugin.id], document: null, state: 'installed' }] } as unknown as HubOverview
    const managed = await ready([packagePlugin], null, hub)
    managed.ui.select.mockResolvedValueOnce('Uninstall Marketplace version')
    managed.page.handleInput('\r')
    await vi.waitFor(() => expect(managed.calls.some(([method]) => method === 'plugins.remove')).toBe(true))
    expect(managed.ui.select.mock.calls[0]![1]).toEqual(expect.arrayContaining(['Uninstall Marketplace version']))
    expect(managed.ui.select.mock.calls[0]![1].at(-1)).toBe('Back')
    expect(managed.calls.some(([method]) => method === 'plugins.update')).toBe(false)
  })

  it('offers the project switch only when there is a project', async () => {
    const { page, ui } = await ready([notes], 'project-1')
    page.handleInput('summarize')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.select).toHaveBeenCalled())
    expect(ui.select.mock.calls[0]![1]).toEqual(['Switch off for this project', 'Switch off everywhere', 'Back'])
  })

  it('asks with the files in view before trusting code', async () => {
    const { page, ui, calls } = await ready()
    page.selectTab('trust')
    ui.select.mockResolvedValueOnce('Trust its code')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalledWith('Trust this code?', expect.stringContaining('index.js')))
    expect(ui.select.mock.calls[0]![1]).toEqual(['Trust its code', 'Back'])
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'plugins.trust')).toBe(true))
    expect(calls.find(([method]) => method === 'plugins.trust')![1]).toEqual({ hash: 'abcdef0123456789abcdef' })
  })

  it('changes nothing when the person declines trust or backs out', async () => {
    const { page, ui, calls } = await ready()
    page.selectTab('trust')
    ui.select.mockResolvedValueOnce('Trust its code')
    ui.confirm.mockResolvedValueOnce(false)
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalled())
    ui.select.mockResolvedValueOnce('Back')
    page.handleInput('\r')
    await vi.waitFor(() => expect(ui.select).toHaveBeenCalledTimes(2))
    expect(calls.some(([method]) => /plugins\.(trust|attach|detach)/.test(method))).toBe(false)
  })

  it('searches, clears with Escape first, and reports a plugin list that cannot be read', async () => {
    const { page } = await ready()
    page.handleInput('summ')
    expect(plain(page).some(row => row.includes('1 of 4'))).toBe(true)
    expect(page.handleInput('\x1b')).toBe(true)
    expect(page.handleInput('\x1b')).toBe(false)
    const broken = setup()
    ;(broken.page as unknown as { options: { call: ReturnType<typeof vi.fn> } }).options.call.mockRejectedValue(new Error('socket closed'))
    broken.page.activate()
    await vi.waitFor(() => expect(plain(broken.page).join('\n')).toContain('Could not read plugins: socket closed'))
  })

  it('never writes past the width', async () => {
    const { page } = await ready()
    for (const rows of [0, 1, 4, 9, 24]) for (let width = 0; width <= 90; width++) {
      const lines = page.render(width, rows)
      expect(lines.length).toBeLessThanOrEqual(rows)
      for (const line of lines) expect(visibleWidth(line), `${width}x${rows}`).toBeLessThanOrEqual(width)
    }
  })

  describe('settings', () => {
    const withWeb = () => ready([notes, structuredClone(web)])
    // Settings is an action of the plugin's own menu, not a row of its own.
    const openWebSettings = async (page: PluginsPage, select: ReturnType<typeof vi.fn>) => {
      select.mockResolvedValueOnce('Settings…')
      page.handleInput('Web')
      page.handleInput('\r')
      await vi.waitFor(() => expect(page.activeTab()).toBe('settings'))
    }

    it('keeps settings in the plugin menu rather than as a row, and never on the Trust tab', async () => {
      const { page, ui } = await withWeb()
      const rows = plain(page)
      expect(page.tabs().map(tab => tab.title)).toEqual(['Discover', 'Installed', 'Marketplaces', 'Errors', 'Stats'])
      expect(rows.some(row => row.includes('Web'))).toBe(true)
      expect(rows.some(row => row.includes('Settings'))).toBe(false)
      ui.select.mockResolvedValueOnce(undefined)
      page.handleInput('Web')
      page.handleInput('\r')
      await vi.waitFor(() => expect(ui.select).toHaveBeenCalled())
      expect(ui.select.mock.calls[0]![1]).toContain('Settings…')
      page.selectTab('trust')
      expect(plain(page).some(row => row.includes('Settings'))).toBe(false)
    })

    it('opens the settings as a subpage and flips a switch', async () => {
      const { page, calls, ui } = await withWeb()
      await openWebSettings(page, ui.select)
      expect(page.tabs().map(tab => tab.title)).toEqual(['Plugins › Web'])
      expect(page.hint()).toBe('Enter change · Esc back')
      const rows = plain(page)
      expect(rows.some(row => row.startsWith('❯ Search without a key') && row.endsWith('off'))).toBe(true)
      expect(rows.some(row => row.includes('Most searches') && row.endsWith('20 · default'))).toBe(true)
      page.handleInput('\r')
      await vi.waitFor(() => expect(calls.some(([method]) => method === 'plugins.configure')).toBe(true))
      expect(calls.find(([method]) => method === 'plugins.configure')![1]).toEqual({ pluginId: 'web', settings: { keylessSearch: 1 } })
      await vi.waitFor(() => expect(plain(page).some(row => row.startsWith('❯ Search without a key') && row.endsWith('on'))).toBe(true))
      expect(plain(page).join('\n')).toContain('Saved.')
    })

    it('shows Escape as back on the full-screen settings subpage', async () => {
      const { page, ui } = await withWeb()
      await openWebSettings(page, ui.select)
      const terminal = { columns: 80, rows: 24 }
      const overlay = new PageOverlay({
        page,
        tui: { terminal, centeredDialogs: true } as unknown as TUI,
        theme: () => theme,
        close: vi.fn(),
        changed: vi.fn()
      })
      const footer = overlay.render(terminal.columns).map(stripTerminalSequences).at(-1)!
      expect(footer).toContain('Esc back')
      expect(footer).not.toContain('Esc close')
      overlay.dispose()
    })

    it('asks for a number, refuses one outside the range, and saves one inside it', async () => {
      const { page, ui, calls } = await withWeb()
      await openWebSettings(page, ui.select)
      page.handleInput('\x1b[B')
      expect(plain(page).join('\n')).toContain('From 1 to 200 · default 20')
      ui.input.mockResolvedValueOnce('500')
      page.handleInput('\r')
      await vi.waitFor(() => expect(ui.notify).toHaveBeenCalledWith('Most searches must be a whole number from 1 to 200.', 'error'))
      expect(ui.input.mock.calls[0]).toEqual(['Most searches (1–200)', '20'])
      expect(calls.some(([method]) => method === 'plugins.configure')).toBe(false)
      ui.input.mockResolvedValueOnce('50')
      page.handleInput('\r')
      await vi.waitFor(() => expect(calls.some(([method]) => method === 'plugins.configure')).toBe(true))
      expect(calls.find(([method]) => method === 'plugins.configure')![1]).toEqual({ pluginId: 'web', settings: { maxCalls: 50 } })
      await vi.waitFor(() => expect(plain(page).some(row => row.includes('Most searches') && row.endsWith('50'))).toBe(true))
    })

    it('goes back to the list on Escape without closing the page, and reports a refused save', async () => {
      const { page, ui } = await withWeb()
      await openWebSettings(page, ui.select)
      ;(page as unknown as { options: { call: ReturnType<typeof vi.fn> } }).options.call.mockRejectedValueOnce(new Error('Search without a key must be a number from 0 to 1.'))
      page.handleInput('\r')
      await vi.waitFor(() => expect(ui.notify).toHaveBeenCalledWith('Search without a key must be a number from 0 to 1.', 'error'))
      expect(page.handleInput('\x1b')).toBe(true)
      expect(page.activeTab()).toBe('installed')
      expect(page.tabs().map(tab => tab.title)).toEqual(['Discover', 'Installed', 'Marketplaces', 'Errors', 'Stats'])
    })

    it('never writes past the width in the subpage', async () => {
      const { page, ui } = await withWeb()
      await openWebSettings(page, ui.select)
      for (const rows of [0, 1, 4, 9, 24]) for (let width = 0; width <= 90; width++) {
        const lines = page.render(width, rows)
        expect(lines.length).toBeLessThanOrEqual(rows)
        for (const line of lines) expect(visibleWidth(line), `${width}x${rows}`).toBeLessThanOrEqual(width)
      }
    })
  })
})

describe('the Marketplaces tab', () => {
  const marketplace = (id: string, name: string, builtin: boolean, extra: Record<string, unknown> = {}) => ({ id, name, format: 'claude-code', source: `github.com/${name}`, pluginCount: 0, refreshedAt: null, error: null, ...(builtin ? { builtin: true } : {}), ...extra })
  const withMarketplaces = (marketplaces: unknown[], hiddenDefaults: string[] = []) => ({ ...emptyHub(), marketplaces, hiddenDefaults }) as unknown as HubOverview
  async function open(hub: HubOverview) {
    const made = setup([notes], null, hub)
    ;(made.page as unknown as { section: string }).section = 'marketplaces'
    made.page.activate()
    await vi.waitFor(() => expect(plain(made.page).some(row => row.includes('Add marketplace'))).toBe(true))
    return made
  }

  it('lists the built-in Claude Code marketplaces before the ones a person added', async () => {
    const { page } = await open(withMarketplaces([marketplace('b'.repeat(24), 'mine', false, { pluginCount: 3, refreshedAt: '2026-11-09T00:00:00.000Z' }), marketplace('a'.repeat(24), 'claude-plugins-official', true), marketplace('c'.repeat(24), 'anthropic-agent-skills', true, { pluginCount: 12, refreshedAt: '2026-11-09T00:00:00.000Z' })]))
    const rows = plain(page, 30)
    const at = (text: string) => rows.findIndex(row => row.includes(text))
    expect(at('Xingular Hub')).toBeGreaterThan(-1)
    expect(at('claude-plugins-official')).toBeGreaterThan(at('Xingular Hub'))
    expect(at('claude-plugins-official')).toBeLessThan(at('mine'))
    expect(rows.find(row => row.includes('claude-plugins-official'))).toContain('Not refreshed yet')
    expect(rows.find(row => row.includes('anthropic-agent-skills'))).toContain('12 plugins')
    expect(rows.filter(row => row.trim() === 'Built-in')).toHaveLength(1)
    expect(rows.map(row => row.trim())).toContain('Imported')
    expect(rows.join('\n')).not.toContain('Restore built-in')
  })

  it('offers to restore a hidden built-in marketplace and does so after asking', async () => {
    const { page, calls, ui } = await open(withMarketplaces([marketplace('a'.repeat(24), 'claude-plugins-official', true)], ['anthropic-agent-skills']))
    const rows = plain(page, 30)
    expect(rows.find(row => row.includes('Restore built-in marketplaces'))).toContain('anthropic-agent-skills')
    for (const char of 'restore built') page.handleInput(char)
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'hub.marketplaces.restoreDefaults')).toBe(true))
    expect(ui.confirm).toHaveBeenCalledWith('Restore built-in marketplaces?', expect.stringContaining('anthropic-agent-skills'))
  })

  it('hides a built-in marketplace instead of removing it, and says installed plugins remain', async () => {
    const { page, calls, ui } = await open(withMarketplaces([marketplace('a'.repeat(24), 'claude-plugins-official', true)]))
    ui.select.mockResolvedValueOnce('Hide marketplace')
    for (const char of 'claude-plugins') page.handleInput(char)
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'hub.marketplaces.remove')).toBe(true))
    expect(ui.select.mock.calls[0]![1]).toEqual(['Refresh marketplace', 'Hide marketplace', 'Back'])
    expect(ui.confirm).toHaveBeenCalledWith('Hide claude-plugins-official?', expect.stringContaining('Installed plugins and their records remain'))
    expect(calls.find(([method]) => method === 'hub.marketplaces.remove')![1]).toEqual({ id: 'a'.repeat(24) })
  })

  it('removes a marketplace the person added', async () => {
    const { page, calls, ui } = await open(withMarketplaces([marketplace('b'.repeat(24), 'mine', false)]))
    ui.select.mockResolvedValueOnce('Remove marketplace')
    for (const char of 'mine') page.handleInput(char)
    page.handleInput('\r')
    await vi.waitFor(() => expect(calls.some(([method]) => method === 'hub.marketplaces.remove')).toBe(true))
    expect(ui.select.mock.calls[0]![1]).toEqual(['Refresh marketplace', 'Remove marketplace', 'Back'])
  })
})


describe('the Errors and Stats tabs', () => {
  const broken = {
    id: 'broken', title: 'Broken kit', description: 'A kit that failed.', trust: 'trusted', runsCode: true, code: null, attachment: null,
    contributions: [{ id: 'broken/tool/parse', kind: 'tool', name: 'parse', state: 'untrusted', attachment: null, problem: 'Cannot parse index.js: unexpected token' }]
  } as unknown as Plugin

  it('names the plugin page and its five sections', async () => {
    const { page } = await ready()
    expect(page.title()).toBe('Plugins')
    expect(page.tabs().map(tab => tab.title)).toEqual(['Discover', 'Installed', 'Marketplaces', 'Errors', 'Stats'])
  })

  it('lists every part that failed to load with its message, and catalog failures', async () => {
    const hub = { ...emptyHub(), error: 'offline' } as unknown as HubOverview
    const { page } = await ready([broken], null, hub)
    page.selectTab('errors')
    const rows = plain(page, 30)
    expect(rows.find(row => row.includes('Broken kit') && row.includes('parse'))).toContain('Tool')
    expect(rows.join('\n')).toContain('Cannot parse index.js: unexpected token')
    expect(rows.some(row => row.includes('Xingular Hub'))).toBe(true)
    expect(rows.join('\n')).toContain('offline')
    page.handleInput('\r')
    expect(page.activeTab()).toBe('installed')
  })

  it('says so when every part loaded', async () => {
    const { page } = await ready([notes])
    page.selectTab('errors')
    expect(plain(page).join('\n')).toContain('No plugin errors: every part loaded.')
  })

  it('counts plugins, parts, kinds, sources and marketplace entries', async () => {
    const hub = { ...emptyHub(), entries: [{ id: 'x/one', title: 'One', description: 'One entry.', publisher: 'Xingular', license: 'MIT', version: '1.0.0', category: 'skill', channel: 'community', tags: [], requires: {}, sourceUrl: 'https://example.com/one', delivery: { kind: 'pi-package', source: 'npm:one@1.0.0' } }] } as unknown as HubOverview
    const { page } = await ready([notes, web], null, hub)
    page.selectTab('stats')
    const rows = plain(page, 30)
    expect(page.activeTab()).toBe('stats')
    expect(page.hint()).toContain('read-only counts')
    expect(rows.join('\n')).toContain('Overview')
    expect(rows.some(row => row.includes('Plugins') && row.includes('2'))).toBe(true)
    expect(rows.some(row => row.includes('Parts on'))).toBe(true)
    expect(rows.join('\n')).toContain('Parts by kind')
    expect(rows.some(row => row.includes('Skill'))).toBe(true)
    expect(rows.join('\n')).toContain('Sources')
    expect(rows.some(row => row.includes('Catalog entries') && row.includes('1'))).toBe(true)
  })
})
