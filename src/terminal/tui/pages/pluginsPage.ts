/**
 * The Plugins page: what this session loads, switched on or off, with trust for plugin code.
 * Enter opens what can be done with a row; nothing changes without a choice made here. A plugin
 * with settings has a Settings row that opens them as a subpage; Esc goes back to the list.
 */
import { describePlugin, optionalBadge, surfaceBadge } from '../../../plugins/surfaces'
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

import type { ContributionKind, Plugin, PluginSetting, PluginSource } from '../../../plugins/types'
import type { Proposal } from '../../../plugins/proposals'
import { receiptPackageSource } from '../../../hub/receipts'
import type { HubOverview } from '../../../hub/schema'
import { HubPage } from './hubPage'
import { BACK, applyPluginAction, menuRows, rowActions, type MenuCall, type MenuRow, type MenuUi } from '../../pluginMenu'
import { inspectorListWidth, safeText, splitColumns } from '../chrome'
import type { TabInfo } from '../chrome'
import type { TerminalPage } from '../page'
import { FilterList, type ListRow } from '../list'
import type { TerminalMouseInput } from '../mouse'
import { statusMark } from '../glyphs'
import { lineDiff } from '../variantCommands'

const SECTIONS = [
  { id: 'discovery', title: 'Discover' },
  { id: 'installed', title: 'Installed' },
  { id: 'marketplaces', title: 'Marketplaces' },
  { id: 'errors', title: 'Errors' },
  { id: 'stats', title: 'Stats' }
] as const
type PluginSection = typeof SECTIONS[number]['id'] | 'trust' | 'proposals'

export interface PluginsPageOptions {
  theme: () => Theme
  call: MenuCall
  ui: MenuUi & { input(title: string, placeholder?: string): Promise<string | undefined> }
  changed(): void
  initialTab?: PluginSection
  navigate?(page: 'plugins' | 'components' | 'connections'): void
}

type Setting = PluginSetting & { value: number }

const INSTALL_PACKAGE = 'action:install-package'
const PLUGIN_SETTINGS = 'Settings…'
const HUB_RECEIPT = 'receipt:'
const isSwitch = (setting: PluginSetting): boolean => setting.min === 0 && setting.max === 1
const settingValueText = (setting: Setting): string => isSwitch(setting)
  ? setting.value === 1 ? 'on' : 'off'
  : `${setting.value.toLocaleString('en-US')}${setting.value === setting.default ? ' · default' : ''}`
const settingsOf = (plugin: Plugin): Setting[] => plugin.settings ?? []
// Where a plugin came from, in a word a person reads in the Source column.
const SOURCE_WORD: Record<PluginSource, string> = { builtin: 'built-in', application: 'app', pi: 'Pi', yours: 'yours', shared: 'shared', package: 'package', project: 'project', home: 'home' }
const TYPE_WORD: Record<ContributionKind, string> = { instruction: 'Instruction', skill: 'Skill', command: 'Command', agent: 'Agent', tool: 'Tool', connection: 'MCP', code: 'Extension', theme: 'Theme' }
// Never execute or silently hide terminal controls in code being reviewed.
const reviewText = (line: string): string => line.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

const proposalName = (proposal: Proposal): string => `${proposal.target === 'skill' ? '$' : ''}${proposal.name}`
const skillEdit = (proposal: Proposal) => proposal.target === 'skill' ? proposal.edit : undefined

function proposalReview(proposal: Proposal): string[] {
  const skill = proposal.target === 'skill'
  const edit = skillEdit(proposal)
  const skillDir = `skills/${proposal.name}/`
  const skillFile = `${skillDir}SKILL.md`
  const files = Object.entries(proposal.files).sort(([a], [b]) => a === skillFile ? -1 : b === skillFile ? 1 : a < b ? -1 : a > b ? 1 : 0)
  const scripts = skill && files.some(([path]) => path.startsWith(`${skillDir}scripts/`))
  const kind = edit ? 'skill edit (Yours)' : skill ? 'new skill (Yours)' : 'plugin package'
  const header = [`Name: ${proposalName(proposal)}`, `Description: ${proposal.description}`, `Kind: ${kind}`, `Status: ${proposal.status}`, `SHA-256: ${proposal.hash}`]
  if (edit) header.push(`Base SHA-256: ${edit.baseHash}`)
  if (skill) header.push(`${edit ? 'Changed files' : 'Files'}: ${files.length} in ${skillDir}`)
  if (scripts) header.push('Includes scripts the agent can run; each run still passes through approvals.')
  const body = files.flatMap(([path, after]) => {
    if (!edit) return ['', `--- ${path} ---`, ...after.split('\n')]
    const before = edit.before[path]
    if (before === null) return ['', `--- ${path} (Added) ---`, ...(after ? after.split('\n').map(line => `+ ${line}`) : [])]
    if (before === undefined) return ['', `--- ${path} (Previous contents unavailable) ---`, ...after.split('\n')]
    return ['', `--- ${path} (Modified) ---`, ...lineDiff(before, after)]
  })
  return [...header.flatMap(line => line.split('\n')), '', ...(skill ? [] : ['--- package.json ---', ...proposal.manifest.split('\n')]), ...body].map(reviewText)
}

export class PluginsPage implements TerminalPage {
  readonly presentation = 'fullscreen'
  private plugins: Plugin[] | undefined
  private proposals: Proposal[] = []
  private proposalError: string | undefined
  private preview: { proposal: Proposal; lines: string[] } | undefined
  private previewOffset = 0
  private previewRows = 1
  private section: PluginSection
  private projectId: string | null = null
  private hubManagedIds = new Set<string>()
  private hubOverview?: HubOverview
  private readonly discoveryPage: HubPage
  private error: string | undefined
  private restart = false
  private busy = false
  private disposed = false
  private readonly list: FilterList<string>
  private pointerLayout?: { list: FilterList<string>; width: number; top: number; rows: number }
  /** The plugin whose settings are open, or null on the list. */
  private settingsFor: string | null = null
  private saved = false
  private readonly settingsList: FilterList<string>

  constructor(private readonly options: PluginsPageOptions) {
    this.section = options.initialTab ?? 'discovery'
    this.discoveryPage = new HubPage({
      theme: options.theme, call: options.call, ui: options.ui, changed: options.changed,
      tabsEnabled: false, onInstalled: () => { void this.reload() },
      navigate: page => options.navigate?.(page)
    })
    this.list = new FilterList<string>({
      theme: options.theme, search: 'always', empty: 'There is nothing to switch or trust here yet.',
      onActivate: row => { void this.open(row.id) }
    })
    this.settingsList = new FilterList<string>({
      theme: options.theme, search: 'always', empty: 'This plugin has no settings.',
      onActivate: row => { void this.change(row.id) },
      onCancel: () => this.back()
    })
  }

  get focused(): boolean { return this.section === 'discovery' ? this.discoveryPage.focused : this.list.focused }
  set focused(value: boolean) {
    this.list.focused = value
    this.settingsList.focused = value
    this.discoveryPage.focused = value
  }

  activate(): void { void this.reload(); this.discoveryPage.activate() }
  dispose(): void { this.disposed = true; this.discoveryPage.dispose() }
  selectTab(id: string): void {
    if (this.settingsPlugin() || (!SECTIONS.some(section => section.id === id) && id !== 'trust' && id !== 'proposals')) return
    this.section = id as PluginSection
    if (this.section === 'discovery') this.discoveryPage.activate()
    this.fill()
    this.options.changed()
  }
  tabs(): readonly TabInfo[] {
    const plugin = this.settingsPlugin()
    if (plugin) return [{ id: 'settings', title: `Plugins › ${safeText(plugin.title)}` }]
    if (this.section === 'trust' || this.section === 'proposals') return [{ id: this.section, title: this.section === 'trust' ? 'Installed › Trust' : 'Installed › Proposals' }]
    return SECTIONS
  }

  activeTab(): string { return this.settingsPlugin() ? 'settings' : this.section }
  title(): string { return 'Plugins' }

  hint(): string {
    if (this.preview) return this.preview.proposal.status === 'pending' ? '↑↓ scroll · PgUp/PgDn page · Enter decide · Esc back' : '↑↓ scroll · PgUp/PgDn page · Esc back'
    if (this.settingsPlugin()) return this.settingsList.query ? 'Enter change · Esc clear' : 'Enter change · Esc back'
    if (this.section === 'discovery') return this.discoveryPage.hint()
    if (this.section === 'marketplaces') return 'Enter manage marketplace sources · type to search'
    if (this.section === 'errors') return this.list.query ? 'Enter open what failed · Esc clear' : 'Enter open what failed · type to search'
    if (this.section === 'stats') return 'Tab sections · read-only counts'
    return this.list.query ? 'Enter actions · Esc clear' : 'Enter actions · type to search'
  }

  private settingsPlugin(): Plugin | undefined {
    return this.settingsFor ? this.plugins?.find(plugin => plugin.id === this.settingsFor) : undefined
  }

  private async reload(): Promise<void> {
    try {
      const { call } = this.options
      this.projectId = (await call<{ projectId: string | null }>('plugins.session').catch(() => ({ projectId: null }))).projectId
      this.plugins = await call<Plugin[]>('plugins.list')
      this.error = undefined
      try {
        this.proposals = await call<Proposal[]>('plugins.proposals.list')
        this.proposalError = undefined
      } catch (error) {
        this.proposals = []
        this.proposalError = error instanceof Error ? error.message : String(error)
      }
      this.hubManagedIds = new Set()
      try {
        const overview = await call<HubOverview>('hub.list')
        this.hubOverview = overview
        const sources = new Set(overview.installed.flatMap(receipt => receiptPackageSource(overview.dataRoot, receipt) ?? []))
        this.hubManagedIds = new Set(this.plugins.filter(plugin => plugin.install && sources.has(plugin.install.source)).map(plugin => plugin.id))
      } catch { this.hubOverview = undefined /* Package actions still go through the receipt-aware Harness service. */ }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    }
    if (this.disposed) return
    this.fill()
    this.options.changed()
  }

  private fill(): void {
    if (this.settingsFor && !this.settingsPlugin()) this.settingsFor = null
    this.list.setRows(this.rows())
    const plugin = this.settingsPlugin()
    if (plugin) this.settingsList.setRows(settingsOf(plugin).map(setting => ({
      id: setting.key, label: safeText(setting.label), detail: settingValueText(setting),
      tone: isSwitch(setting) ? (setting.value === 1 ? 'success' : 'dim') : 'muted',
      searchText: `${setting.label} ${setting.description}`
    })))
  }

  /** Switch, trust, settings and package actions stay grouped under their owning plugin. */
  private rows(): ListRow<string>[] {
    if (this.section === 'stats') return []
    if (this.section === 'errors') {
      const errors = this.errorRows()
      return errors.length ? errors : [{ id: 'action:none', label: 'No plugin errors: every part loaded.', disabled: true, searchText: '' }]
    }
    if (this.section === 'proposals') return this.proposals.map(proposal => {
      const name = proposalName(proposal)
      const kind = skillEdit(proposal) ? 'Skill edit' : proposal.target === 'skill' ? 'New skill' : ''
      const detail = kind ? `${kind} · ${proposal.status}` : proposal.status
      return {
        id: `proposal:${proposal.id}`, label: safeText(name), detail,
        tone: proposal.status === 'pending' ? 'warning' as const : 'muted' as const,
        searchText: `${name} ${proposal.description} ${detail}`
      }
    })
    if (this.section === 'discovery') return []
    if (this.section === 'marketplaces') {
      const state = (marketplace: NonNullable<HubOverview['marketplaces']>[number]): string => marketplace.error ? 'Needs attention' : marketplace.refreshedAt ? `${marketplace.pluginCount} plugins` : 'Not refreshed yet'
      const row = (marketplace: NonNullable<HubOverview['marketplaces']>[number]): ListRow<string> => ({
        id: `marketplace:${marketplace.id}`, group: marketplace.builtin ? 'Built-in' : 'Imported', label: safeText(marketplace.name), detail: state(marketplace),
        tone: marketplace.error ? 'warning' as const : 'muted' as const, searchText: `${marketplace.name} ${marketplace.source} Claude Code`
      })
      const marketplaces = this.hubOverview?.marketplaces ?? []
      const hidden = this.hubOverview?.hiddenDefaults ?? []
      return [
        { id: 'marketplace:hub', group: 'Built-in', label: 'Xingular Hub', detail: 'Refresh in Discover', tone: 'muted', searchText: 'Xingular Hub official community catalog' },
        ...marketplaces.filter(item => item.builtin).map(row),
        ...marketplaces.filter(item => !item.builtin).map(row),
        ...(hidden.length ? [{ id: 'marketplace:restore', group: 'Actions', label: 'Restore built-in marketplaces…', detail: hidden.join(', '), tone: 'accent' as const, searchText: 'restore built-in default marketplaces' }] : []),
        { id: 'marketplace:add', group: 'Actions', label: 'Add marketplace…', detail: 'Claude Code', tone: 'accent' as const }
      ]
    }
    if (this.section === 'trust') return this.menu().map(row => this.toRow(row))
    return this.installedRows()
  }

  /**
   * Installed, in four groups: what needs attention first, then the person's own plugins, then
   * third-party ones, then the built-in parts. A row is a whole plugin or one switchable part.
   */
  private installedRows(): ListRow<string>[] {
    const attention: ListRow<string>[] = []
    const yours: ListRow<string>[] = []
    const thirdParty: ListRow<string>[] = []
    const builtin: ListRow<string>[] = []
    for (const row of this.menu()) {
      const plugin = row.plugin
      const part = row.whole ? undefined : plugin.contributions.find(entry => entry.id === row.id)
      const failed = Boolean(part?.problem)
      const unsafe = row.whole ? plugin.trust === 'untrusted' || (plugin.source === 'package' && plugin.path === null) : part?.state === 'untrusted'
      const item: ListRow<string> = {
        id: this.key(row),
        label: row.whole ? safeText(plugin.title) : safeText(row.name),
        glyph: failed ? statusMark('failed') : unsafe ? statusMark('attention') : statusMark(row.on ? 'on' : 'off'),
        cells: [
          { text: row.whole ? 'Plugin' : TYPE_WORD[part?.kind ?? 'instruction'], tone: 'muted' },
          { text: row.whole ? this.sourceWord(plugin) : `in ${safeText(plugin.title)}` }
        ],
        searchText: `${row.name} ${plugin.title} ${row.note}`
      }
      if (failed || unsafe) attention.push({ ...item, group: 'Needs attention', groupTone: 'warning' })
      else if (plugin.ownership === 'builtin') builtin.push({ ...item, group: 'Built-in' })
      else if (plugin.ownership === 'yours') yours.push({ ...item, group: 'Yours' })
      else thirdParty.push({ ...item, group: 'Third-party' })
    }
    for (const receipt of this.hubOverview?.installed ?? []) {
      if (receiptPackageSource(this.hubOverview?.dataRoot ?? null, receipt)) continue
      thirdParty.push({
        id: `${HUB_RECEIPT}${receipt.entry.id}@${receipt.entry.version}`, group: 'Third-party', label: safeText(receipt.entry.title),
        glyph: receipt.state === 'installed' ? statusMark('on') : statusMark('attention'),
        cells: [{ text: 'Plugin', tone: 'muted' }, { text: `${safeText(receipt.entry.channel)} · ${receipt.entry.version}` }],
        searchText: `${receipt.entry.title} ${receipt.entry.id} ${receipt.entry.category} ${receipt.entry.channel} receipt ${receipt.state ?? ''}`
      })
    }
    const actions: ListRow<string>[] = [
      { id: INSTALL_PACKAGE, group: 'Actions', label: 'Install package…', cells: [{ text: '' }, { text: 'Folder, npm or Git' }], tone: 'muted', searchText: 'install add package plugin npm Git folder' },
      { id: 'action:trust', group: 'Actions', label: 'Review code trust…', tone: 'muted', searchText: 'review trust code' },
      { id: 'action:proposals', group: 'Actions', label: 'Review proposals…', cells: [{ text: '' }, { text: `${this.proposals.filter(proposal => proposal.status === 'pending').length} pending` }], tone: 'muted', searchText: 'review proposals' }
    ]
    return [...attention, ...yours, ...thirdParty, ...builtin, ...actions]
  }

  private sourceWord(plugin: Plugin): string {
    const word = this.hubManagedIds.has(plugin.id) ? 'marketplace' : (SOURCE_WORD[plugin.source] ?? '')
    return plugin.version ? `${word} · ${plugin.version}` : word
  }

  /** Everything that failed to load: plugin parts, the catalog, marketplaces and proposals. */
  private errorRows(): ListRow<string>[] {
    const rows: ListRow<string>[] = []
    for (const plugin of this.plugins ?? []) {
      for (const part of plugin.contributions) {
        if (!part.problem) continue
        const labelParts = [
          { text: safeText(plugin.title) },
          { text: ` · ${safeText(part.name)}`, tone: 'muted' as const },
          { text: ` · ${TYPE_WORD[part.kind]}`, tone: 'muted' as const }
        ]
        rows.push({
          id: `error:part:${part.id}`, label: labelParts.map(part => part.text).join(''), labelParts,
          subtitle: `  ${safeText(part.problem)}`, glyph: statusMark('failed'),
          searchText: `${plugin.title} ${part.name} ${TYPE_WORD[part.kind]} ${part.problem}`
        })
      }
    }
    if (this.hubOverview?.error) rows.push({ id: 'error:catalog', label: 'Xingular Hub', labelParts: [{ text: 'Xingular Hub', tone: 'muted' as const }], subtitle: `  ${safeText(this.hubOverview.error)}`, glyph: statusMark('attention'), searchText: `catalog ${this.hubOverview.error}` })
    for (const marketplace of this.hubOverview?.marketplaces ?? []) {
      if (!marketplace.error) continue
      rows.push({ id: `error:marketplace:${marketplace.id}`, label: safeText(marketplace.name), subtitle: `  ${safeText(marketplace.error)}`, glyph: statusMark('attention'), searchText: `${marketplace.name} ${marketplace.error}` })
    }
    if (this.proposalError) rows.push({ id: 'error:proposals', label: 'Proposals', subtitle: `  ${safeText(this.proposalError)}`, glyph: statusMark('attention'), searchText: `proposals ${this.proposalError}` })
    return rows
  }

  /** The plugin manager's inventory, as read-only counts. */
  private renderStats(width: number, rows: number): string[] {
    const theme = this.options.theme()
    const plugins = this.plugins ?? []
    const parts = plugins.flatMap(plugin => plugin.contributions)
    const line = (label: string, value: string): string => {
      const room = Math.max(1, width - 2)
      const name = truncateToWidth(safeText(label), Math.max(1, room - visibleWidth(value) - 2), '…')
      const gap = ' '.repeat(Math.max(2, room - visibleWidth(name) - visibleWidth(value)))
      return `  ${name}${gap}${theme.fg('muted', safeText(value))}`
    }
    const kindCounts = (['instruction', 'skill', 'command', 'agent', 'tool', 'connection', 'code', 'theme'] as const)
      .map(kind => [kind, parts.filter(part => part.kind === kind)] as const)
      .filter(([, items]) => items.length > 0)
    const sources = [...new Set(plugins.map(plugin => plugin.source))]
    const lines: string[] = []
    const section = (title: string, entries: [string, string][]): void => {
      if (lines.length) lines.push('')
      lines.push(theme.bold(theme.fg('muted', title)))
      for (const [label, value] of entries) lines.push(line(label, value))
    }
    section('Overview', [
      ['Plugins', plugins.length.toLocaleString('en-US')],
      ['Parts', parts.length.toLocaleString('en-US')],
      ['Parts on', `${parts.filter(part => part.state === 'on').length.toLocaleString('en-US')} of ${parts.length.toLocaleString('en-US')}`],
      ['Untrusted code', plugins.filter(plugin => plugin.trust === 'untrusted').length.toLocaleString('en-US')],
      ['Packages', plugins.filter(plugin => plugin.install).length.toLocaleString('en-US')]
    ])
    if (kindCounts.length) section('Parts by kind', kindCounts.map(([kind, items]) => [TYPE_WORD[kind], `${items.filter(part => part.state === 'on').length} on · ${items.length}`]))
    if (sources.length) section('Sources', sources.map(source => [SOURCE_WORD[source] ?? String(source ?? 'unknown'), `${plugins.filter(plugin => plugin.source === source).length} plugins`]))
    section('Marketplace', [
      ['Catalog entries', (this.hubOverview?.entries.length ?? 0).toLocaleString('en-US')],
      ['Marketplaces', (this.hubOverview?.marketplaces?.length ?? 0).toLocaleString('en-US')],
      ['Receipts', (this.hubOverview?.installed.length ?? 0).toLocaleString('en-US')],
      ['Catalog status', this.hubOverview?.error ? 'refresh failed' : this.hubOverview?.refreshedAt ? `refreshed ${this.hubOverview.refreshedAt}` : 'not refreshed']
    ])
    return lines.slice(0, rows).map(text => truncateToWidth(text, width, ''))
  }

  private menu(): MenuRow[] {
    const rows = menuRows(this.plugins ?? [], this.projectId)
    if (this.section === 'trust') return rows.filter(row => row.whole && Boolean(row.plugin.code))
    if (this.section === 'installed') {
      const switchable = rows.filter(row => rowActions(row, this.projectId).some(action => action.startsWith('Switch ')))
      // A package or a plugin with settings is a row of its own, even when nothing in it can be switched.
      const placed = new Set(switchable.map(row => row.plugin.id))
      const own = (this.plugins ?? [])
        .filter(plugin => !placed.has(plugin.id) && (plugin.install || settingsOf(plugin).length))
        .map((plugin): MenuRow => ({ id: plugin.id, plugin, whole: true, on: false, name: plugin.title, note: plugin.install ? 'package' : '', label: plugin.title }))
      return [...switchable, ...own]
    }
    return []
  }

  private key(row: MenuRow): string { return `${row.whole ? 'plugin' : 'item'}:${row.id}` }

  private toRow(row: MenuRow): ListRow<string> {
    const kind = row.whole ? row.note : row.note.replace(/ in .*$/, '')
    return {
      id: this.key(row), group: safeText(row.plugin.title), label: row.whole ? 'Whole plugin' : safeText(row.name),
      detail: `${row.on ? 'on' : 'off'}${kind ? ` · ${kind}` : ''}${row.whole && surfaceBadge(row.plugin.surfaces) ? ` · ${surfaceBadge(row.plugin.surfaces)}` : ''}${row.whole && optionalBadge(row.plugin.optional) ? ` · ${optionalBadge(row.plugin.optional)}` : ''}`, tone: row.on ? 'success' : 'dim',
      searchText: `${row.name} ${row.plugin.title} ${row.note}`
    }
  }

  private async open(id: string): Promise<void> {
    if (id.startsWith('error:')) {
      if (id.startsWith('error:part:')) {
        const partId = id.slice('error:part:'.length)
        const plugin = (this.plugins ?? []).find(candidate => candidate.contributions.some(part => part.id === partId))
        if (plugin) { this.selectTab('installed'); this.list.select(`plugin:${plugin.id}`) }
        return
      }
      if (id.startsWith('error:marketplace:')) { this.selectTab('marketplaces'); return }
      if (id === 'error:catalog') { this.selectTab('discovery'); return }
      if (id === 'error:proposals') { this.selectTab('proposals'); return }
      return
    }
    if (id === 'action:trust' || id === 'action:proposals') { this.selectTab(id === 'action:trust' ? 'trust' : 'proposals'); return }
    if (this.section === 'marketplaces' && id.startsWith('marketplace:')) {
      if (id === 'marketplace:hub') return
      try {
        if (id === 'marketplace:restore') {
          if (!await this.options.ui.confirm('Restore built-in marketplaces?', `Show ${(this.hubOverview?.hiddenDefaults ?? []).join(', ')} again and read their catalogs. No plugin will be installed.`)) return
          await this.options.call('hub.marketplaces.restoreDefaults', {})
        } else if (id === 'marketplace:add') {
          const source = await this.options.ui.input('Add Claude Code marketplace', 'GitHub owner/repo, marketplace URL, or local folder')
          if (!source?.trim()) return
          if (!await this.options.ui.confirm('Add marketplace?', `Import the catalog from ${source.trim()}? Its contents are untrusted and no plugin will be installed.`)) return
          await this.options.call('hub.marketplaces.add', { source: source.trim() })
        } else {
          const marketplaceId = id.slice('marketplace:'.length)
          const marketplace = this.hubOverview?.marketplaces?.find(item => item.id === marketplaceId)
          if (!marketplace) return
          const removeLabel = marketplace.builtin ? 'Hide marketplace' : 'Remove marketplace'
          const action = await this.options.ui.select(`${marketplace.name} · ${marketplace.source}`, ['Refresh marketplace', removeLabel, BACK])
          if (action === 'Refresh marketplace') await this.options.call('hub.marketplaces.refresh', { id: marketplaceId })
          else if (action === removeLabel && await this.options.ui.confirm(`${marketplace.builtin ? 'Hide' : 'Remove'} ${marketplace.name}?`, marketplace.builtin ? 'This hides the built-in marketplace until you restore it here. Installed plugins and their records remain.' : 'This removes the catalog source. Installed plugins and their records remain.')) await this.options.call('hub.marketplaces.remove', { id: marketplaceId })
          else return
        }
        await this.reload()
      } catch (error) { this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error') }
      return
    }
    if (id.startsWith(HUB_RECEIPT)) {
      const key = id.slice(HUB_RECEIPT.length)
      const at = key.lastIndexOf('@')
      if (at >= 0) await this.discoveryPage.manageReceiptEntry(key.slice(0, at), key.slice(at + 1))
      await this.reload()
      return
    }
    if (this.section === 'proposals' && id.startsWith('proposal:')) {
      if (this.busy) return
      this.busy = true
      try {
        const proposal = await this.options.call<Proposal>('plugins.proposals.preview', { id: id.slice('proposal:'.length) })
        this.preview = { proposal, lines: proposalReview(proposal) }
        this.previewOffset = 0
        this.pointerLayout = undefined
      } catch (error) { this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error') }
      finally { this.busy = false; this.options.changed() }
      return
    }
    if (id === INSTALL_PACKAGE) { await this.installPackage(); return }
    const row = this.menu().find(candidate => this.key(candidate) === id)
    if (!row || this.busy) return
    const plugin = row.plugin
    // A whole plugin's menu also carries its settings and its package actions, so one menu does everything.
    const hubManaged = this.hubManagedIds.has(plugin.id)
    const packageActions = row.whole && plugin.install ? [
      ...(hubManaged || plugin.install.kind === 'folder' ? [] : ['Update package']),
      hubManaged ? 'Uninstall Marketplace version' : 'Remove package'
    ] : []
    const extras = row.whole ? [...(settingsOf(plugin).length ? [PLUGIN_SETTINGS] : []), ...packageActions] : []
    const actions = [...rowActions(row, this.projectId).filter(action => action !== BACK), ...extras, BACK]
    let action: string | undefined
    this.busy = true
    try {
      action = await this.options.ui.select(`${plugin.title}: ${describePlugin(plugin)}`, actions)
      if (action && action !== BACK && action !== PLUGIN_SETTINGS && !packageActions.includes(action) && await applyPluginAction(this.options.ui, this.options.call, row, action)) this.restart = true
    } finally { this.busy = false }
    if (action === PLUGIN_SETTINGS) { this.openSettings(plugin.id); return }
    if (action && packageActions.includes(action)) { await this.managePackage(plugin, action); return }
    await this.reload()
  }

  private async decideProposal(): Promise<void> {
    const preview = this.preview?.proposal
    if (!preview || preview.status !== 'pending' || this.busy) return
    this.busy = true
    try {
      const skill = preview.target === 'skill'
      const edit = skillEdit(preview)
      const name = safeText(proposalName(preview))
      const acceptLabel = edit ? 'Apply skill edit' : skill ? 'Add skill' : 'Accept proposal'
      const rejectLabel = edit ? 'Reject skill edit' : 'Reject proposal'
      const action = await this.options.ui.select(`Proposal ${name} · ${preview.hash}`, [acceptLabel, rejectLabel, BACK])
      if (action !== acceptLabel && action !== rejectLabel) return
      const accept = action === acceptLabel
      let question = 'Reject this reviewed proposal?'
      if (edit) question = accept
        ? `Apply the reviewed changes to ${name} in your library (Yours)? Only the listed files will change. It loads on demand from the next reply.`
        : `Reject the reviewed changes to ${name}? The skill will stay as it is.`
      else if (accept) question = skill
        ? `Add ${name} to your library (Yours)? It loads on demand from the next reply, and you can edit or remove it under /skills.`
        : 'Install this reviewed proposal switched off and untrusted? Review and trust code separately.'
      if (!await this.options.ui.confirm(action + '?', question)) return
      await this.options.call(accept ? 'plugins.proposals.accept' : 'plugins.proposals.reject', { id: preview.id, hash: preview.hash })
      this.preview = undefined
      if (accept && !skill) this.restart = true
      let notice = edit ? 'Skill edit rejected.' : 'Proposal rejected.'
      if (accept) notice = edit ? `Updated ${name} in Yours.` : skill ? `Added ${name} to Yours. Edit or remove it under /skills.` : 'Accepted switched off and untrusted. Changes apply after restart.'
      this.options.ui.notify(notice, 'info')
      await this.reload()
    } catch (error) {
      this.preview = undefined
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
      await this.reload()
    } finally { this.busy = false; if (!this.disposed) this.options.changed() }
  }

  private async installPackage(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const source = await this.options.ui.input('Install local plugin package', 'npm:package@version, Git address, or absolute folder path')
      if (!source?.trim()) return
      const confirmed = await this.options.ui.confirm('Install package?', `${source.trim()} will be installed without running package code. It arrives switched off and code remains untrusted until reviewed.`)
      if (!confirmed) return
      await this.options.call('plugins.install', { source: source.trim() })
      this.restart = true
      this.options.ui.notify('Installed switched off. Changes apply when this session restarts.', 'info')
      await this.reload()
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.busy = false
      if (!this.disposed) this.options.changed()
    }
  }

  /** The package action the person chose from the plugin's menu, confirmed before anything changes. */
  private async managePackage(plugin: Plugin, action: string): Promise<void> {
    if (this.busy || !plugin.install) return
    const hubManaged = this.hubManagedIds.has(plugin.id)
    this.busy = true
    try {
      if (action === 'Update package') {
        const confirmed = await this.options.ui.confirm(`Update ${plugin.title}?`, 'Fetches a newer package version without running its scripts. Changed code remains subject to trust review.')
        if (!confirmed) return
        await this.options.call('plugins.update', { pluginId: plugin.id })
        this.options.ui.notify('Updated. Changes apply when this session restarts.', 'info')
      } else {
        const title = hubManaged ? `Uninstall ${plugin.title} from Marketplace?` : `Remove ${plugin.title}?`
        const message = hubManaged
          ? 'This removes the exact Marketplace receipt and only its recorded package resources.'
          : 'This removes the installed package. A local folder is moved to the Harness trash.'
        if (!await this.options.ui.confirm(title, message)) return
        await this.options.call('plugins.remove', { pluginId: plugin.id })
        this.options.ui.notify(hubManaged ? 'Marketplace package uninstalled.' : 'Package removed.', 'info')
      }
      this.restart = true
      await this.reload()
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.busy = false
      if (!this.disposed) this.options.changed()
    }
  }

  private openSettings(pluginId: string): void {
    this.settingsFor = pluginId
    this.saved = false
    this.fill()
    this.options.changed()
  }

  private back(): void {
    this.settingsFor = null
    this.saved = false
    this.fill()
  }

  /** Flips a switch, or asks for a number inside the setting's range, and saves it. */
  private async change(key: string): Promise<void> {
    const plugin = this.settingsPlugin()
    const setting = plugin && settingsOf(plugin).find(candidate => candidate.key === key)
    if (!plugin || !setting || this.busy) return
    this.busy = true
    try {
      let value: number
      if (isSwitch(setting)) value = setting.value === 1 ? 0 : 1
      else {
        const answer = await this.options.ui.input(`${setting.label} (${setting.min.toLocaleString('en-US')}–${setting.max.toLocaleString('en-US')})`, String(setting.value))
        if (answer === undefined || !answer.trim()) return
        const typed = answer.trim().replace(/[,_]/g, '')
        value = Number(typed)
        if (!/^-?\d+$/.test(typed) || value < setting.min || value > setting.max) {
          this.options.ui.notify(`${setting.label} must be a whole number from ${setting.min.toLocaleString('en-US')} to ${setting.max.toLocaleString('en-US')}.`, 'error')
          return
        }
      }
      const fresh = await this.options.call<Plugin[]>('plugins.configure', { pluginId: plugin.id, settings: { [setting.key]: value } })
      if (Array.isArray(fresh)) this.plugins = fresh
      else await this.reload()
      this.saved = true
      this.fill()
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.busy = false
      if (!this.disposed) this.options.changed()
    }
  }

  handleMouse(event: TerminalMouseInput) {
    if (this.section === 'discovery' && !this.preview) return this.discoveryPage.handleMouse(event)
    if (this.preview) return { handled: true, render: false }
    const layout = this.pointerLayout
    if (!layout) return undefined
    if (event.x < 0 || event.x >= layout.width || event.y < layout.top || event.y >= layout.top + layout.rows) return { handled: true, render: false }
    return layout.list.handleMouse({ ...event, y: event.y - layout.top })
  }

  handleInput(data: string): boolean {
    if (this.preview) {
      if (matchesKey(data, 'escape')) this.preview = undefined
      else if (matchesKey(data, 'enter')) void this.decideProposal()
      else if (matchesKey(data, 'home')) this.previewOffset = 0
      else if (matchesKey(data, 'end')) this.previewOffset = Number.MAX_SAFE_INTEGER
      else this.previewOffset = Math.max(0, this.previewOffset + (matchesKey(data, 'down') ? 1 : matchesKey(data, 'up') ? -1 : matchesKey(data, 'pageDown') ? this.previewRows : matchesKey(data, 'pageUp') ? -this.previewRows : 0))
      this.options.changed()
      return true
    }
    if (this.settingsPlugin()) {
      if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) return true
      return this.settingsList.handleInput(data)
    }
    if ((this.section === 'trust' || this.section === 'proposals') && matchesKey(data, 'escape') && !this.list.query) {
      this.selectTab('installed')
      return true
    }
    if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) {
      if (this.section === 'trust' || this.section === 'proposals') return true
      if (!this.list.query) {
        const direction = matchesKey(data, 'shift+tab') ? -1 : 1
        const current = SECTIONS.findIndex(section => section.id === this.section)
        this.selectTab(SECTIONS[(current + direction + SECTIONS.length) % SECTIONS.length]!.id)
      }
      return true
    }
    if (this.section === 'discovery') return this.discoveryPage.handleInput(data)
    return this.list.handleInput(data)
  }

  private selectedPlugin(): Plugin | undefined {
    const selectedId = this.list.selected?.id
    return this.menu().find(candidate => this.key(candidate) === selectedId)?.plugin
  }

  private pluginInspector(plugin: Plugin | undefined, width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (!plugin) {
      const action = this.list.selected?.id === INSTALL_PACKAGE
      return [theme.fg('muted', action ? 'Add a package from npm, Git, or a local folder.' : 'Select a plugin to inspect it.')].slice(0, rows).map(line => truncateToWidth(line, width, ''))
    }
    const selectedId = this.list.selected?.id
    const row = this.menu().find(candidate => this.key(candidate) === selectedId)
    const title = row ? row.whole ? row.plugin.title : row.name : plugin.title
    const lines = [theme.bold(safeText(title))]
    if (title !== plugin.title) lines.push(theme.fg('dim', `Part of ${safeText(plugin.title)}`))
    lines.push('', ...wrapTextWithAnsi(safeText(describePlugin(plugin)), width))
    if (row) {
      const status = this.section === 'trust' && row.whole
        ? plugin.trust === 'trusted' ? 'Code trusted' : 'Code not trusted'
        : row.on ? 'Enabled' : 'Disabled'
      lines.push('', theme.fg(row.on ? 'success' : 'dim', status))
    }
    if (plugin.code) {
      lines.push(theme.fg('muted', `Code trust: ${plugin.trust === 'trusted' ? 'trusted' : 'not trusted'}`))
      lines.push(theme.fg('muted', `Fingerprint: ${plugin.code.hash.slice(0, 12)}`))
    }
    if (plugin.install) {
      lines.push('', theme.fg('muted', `Package: ${this.hubManagedIds.has(plugin.id) ? 'Marketplace receipt' : 'local'}`))
      lines.push(...wrapTextWithAnsi(theme.fg('dim', safeText(plugin.install.source)), width))
    }
    if (settingsOf(plugin).length) lines.push('', theme.fg('muted', `${settingsOf(plugin).length} settings`))
    return lines.slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }

  render(width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (this.section === 'discovery' && !this.preview) return this.discoveryPage.render(width, rows)
    if (this.preview) {
      const content = this.preview.lines.flatMap(line => wrapTextWithAnsi(line, width))
      this.previewRows = Math.max(1, rows - 1)
      this.previewOffset = Math.min(this.previewOffset, Math.max(0, content.length - this.previewRows))
      return [theme.bold(`Proposal preview · ${this.previewOffset + 1}/${Math.max(1, content.length)}`), ...content.slice(this.previewOffset, this.previewOffset + this.previewRows)].slice(0, rows).map(line => truncateToWidth(line, width, ''))
    }
    if (this.section === 'stats') return this.renderStats(width, rows)
    if (this.section === 'proposals' && this.proposalError) return [theme.fg('error', `Could not read proposals: ${safeText(this.proposalError)}`)]
    if (!this.plugins) {
      this.pointerLayout = undefined
      return [theme.fg(this.error ? 'error' : 'dim', this.error ? `Could not read plugins: ${this.error}` : 'Reading plugins…')]
    }
    const plugin = this.settingsPlugin()
    if (plugin) return this.renderSettings(plugin, width, rows)
    const note = this.restart ? [theme.fg('warning', 'Saved. Changes apply when this session restarts.')] : []
    const paneWidth = this.section === 'installed' ? undefined : inspectorListWidth(width)
    if (paneWidth !== undefined) {
      const bodyRows = Math.max(0, rows - note.length)
      const rightWidth = Math.max(0, width - paneWidth - 3)
      const listLines = this.list.render(paneWidth, bodyRows)
      this.pointerLayout = { list: this.list, width: paneWidth, top: note.length, rows: listLines.length }
      return [...note, ...splitColumns(listLines, this.pluginInspector(this.selectedPlugin(), rightWidth, bodyRows), paneWidth, width, bodyRows, theme)]
        .slice(0, rows).map(line => truncateToWidth(line, width, ''))
    }
    const selected = this.selectedPlugin()
    const detail = selected && rows >= 8 ? wrapTextWithAnsi(safeText(describePlugin(selected)), width).slice(0, 3) : []
    const listRows = Math.max(2, rows - note.length - (detail.length ? detail.length + 1 : 0))
    const listLines = this.list.render(width, listRows)
    this.pointerLayout = { list: this.list, width, top: note.length, rows: Math.min(listLines.length, Math.max(0, rows - note.length)) }
    const lines = [...note, ...listLines]
    if (detail.length) lines.push('', ...detail.map(line => theme.fg('muted', line)))
    return lines.slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }

  private renderSettings(plugin: Plugin, width: number, rows: number): string[] {
    const theme = this.options.theme()
    const setting = settingsOf(plugin).find(candidate => candidate.key === this.settingsList.selected?.id)
    const range = setting && !isSwitch(setting) ? [`From ${setting.min.toLocaleString('en-US')} to ${setting.max.toLocaleString('en-US')} · default ${setting.default.toLocaleString('en-US')}`] : []
    const note = this.saved ? [theme.fg('success', 'Saved.')] : []
    const paneWidth = inspectorListWidth(width)
    if (paneWidth !== undefined) {
      const bodyRows = Math.max(0, rows - note.length)
      const rightWidth = Math.max(0, width - paneWidth - 3)
      const listLines = this.settingsList.render(paneWidth, bodyRows)
      const details = setting
        ? [theme.bold(safeText(setting.label)), '', ...wrapTextWithAnsi(safeText(setting.description), rightWidth), '', ...range.map(line => theme.fg('muted', line)), theme.fg('dim', `Current value: ${settingValueText(setting)}`)]
        : [theme.fg('muted', 'Select a setting to review its value and description.')]
      this.pointerLayout = { list: this.settingsList, width: paneWidth, top: note.length, rows: listLines.length }
      return [...note, ...splitColumns(listLines, details, paneWidth, width, bodyRows, theme)]
        .slice(0, rows).map(line => truncateToWidth(line, width, ''))
    }
    const detail = setting && rows >= 8 ? [...wrapTextWithAnsi(safeText(setting.description), width).slice(0, 3), ...range] : []
    const listRows = Math.max(2, rows - note.length - (detail.length ? detail.length + 1 : 0))
    const listLines = this.settingsList.render(width, listRows)
    this.pointerLayout = { list: this.settingsList, width, top: note.length, rows: Math.min(listLines.length, Math.max(0, rows - note.length)) }
    const lines = [...note, ...listLines]
    if (detail.length) lines.push('', ...detail.map(line => theme.fg('muted', line)))
    return lines.slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }
}
