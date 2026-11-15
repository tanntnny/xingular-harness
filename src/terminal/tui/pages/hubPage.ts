/**
 * The Marketplace page: catalog discovery and installed receipts. Installing asks first,
 * installs exactly the listed version, and leaves code switched off and untrusted.
 *
 * Discover reads like a directory: a heading with the selection position, the search box, a
 * marketplace counts line that ctrl+s narrows, then one flat list of two-line rows. A row leads
 * with a check or circle for its install state, the name, muted marketplace and count or version,
 * and the description beneath. Enter opens the entry rather than a side pane.
 */
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

import type { HubOverview, HubPreviewPage } from '../../../hub/schema'
import { pluginSourceBlock, pluginSourceWarning } from '../../../hub/claudeSupport'
import { installHubEntry, marketplaceType } from '../../hubMenu'
import type { MenuCall, MenuUi } from '../../pluginMenu'
import { safeText, type TabInfo } from '../chrome'
import { compactCount } from '../counts'
import type { TerminalPage } from '../page'
import { FilterList, type ListRow } from '../list'
import type { TerminalMouseInput } from '../mouse'
import { statusMark } from '../glyphs'

export interface HubPageOptions {
  theme: () => Theme
  call: MenuCall
  ui: MenuUi
  changed(): void
  navigate?(page: 'plugins' | 'components' | 'connections'): void
  tabsEnabled?: boolean
  onInstalled?(): void
}

const SECTIONS = [
  { id: 'catalog', title: 'Marketplace' },
  { id: 'installed', title: 'Installed' }
] as const

const REFRESH = 'action:refresh'
const XINGULAR = 'Xingular Hub'
const DETAILS = 'Details…'
const PREVIEW = 'Preview reviewed content'
const installedId = (id: string, version: string): string => `installed:${id}@${version}`

type Entry = HubOverview['entries'][number]

export class HubPage implements TerminalPage {
  readonly presentation = 'fullscreen'
  private catalog: HubOverview | undefined
  private section: typeof SECTIONS[number]['id'] = 'catalog'
  private error: string | undefined
  private refreshError: string | undefined
  private refreshing = false
  private viewTitle: string | undefined
  private viewText: string | undefined
  private viewOffset = 0
  private viewRows = 1
  private busy = false
  private disposed = false
  /** Show one marketplace only; null shows all of them. */
  private sourceFilter: string | null = null
  private readonly list: FilterList<string>
  private pointerLayout?: { width: number; top: number; rows: number }

  constructor(private readonly options: HubPageOptions) {
    this.list = new FilterList<string>({
      theme: options.theme, search: 'always', rowGap: 1, empty: 'No catalog entries are available yet.',
      searchNote: width => this.countsNote(width),
      onActivate: row => { void this.activateRow(row.id) }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  activate(): void { void this.refreshOnOpen() }
  dispose(): void { this.disposed = true }
  tabs(): readonly TabInfo[] { return this.options.tabsEnabled === false ? [] : SECTIONS }
  activeTab(): string { return this.section }
  hint(): string {
    if (this.viewText !== undefined) return '↑↓ scroll · PgUp/PgDn page · Esc back'
    if (this.list.query) return 'Enter open · Esc clear'
    if (this.section === 'installed') return 'Enter manage receipt · type to search'
    return 'Enter view · ctrl+s marketplace · ctrl+r refresh'
  }


  private async refreshOnOpen(): Promise<void> {
    await this.load(false)
    if (!this.disposed) await this.load(true)
  }

  private async load(refresh: boolean): Promise<void> {
    if (refresh) {
      this.refreshing = true
      this.options.changed()
    }
    try {
      const catalog = await this.options.call<HubOverview>('hub.list', refresh ? { refresh: true } : {})
      this.catalog = catalog
      this.error = undefined
      if (refresh) {
        this.refreshError = catalog.error ?? undefined
        if (catalog.error) this.options.ui.notify(`${catalog.error} Using ${catalog.origin} content.`, 'warning')
      } else if (catalog.error) {
        this.refreshError = catalog.error
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (refresh) this.refreshError = message
      else if (!this.catalog) this.error = message
    } finally {
      this.refreshing = false
    }
    if (this.disposed) return
    this.fill()
    this.options.changed()
  }

  private fill(): void {
    this.list.setRows(this.rows())
  }

  private rows(): ListRow<string>[] {
    if (this.section === 'installed') {
      const receipts = this.catalog?.installed ?? []
      return [
        ...receipts.map(receipt => ({
          id: installedId(receipt.entry.id, receipt.entry.version),
          label: safeText(receipt.entry.title),
          group: marketplaceType(receipt.entry),
          detail: `${receipt.entry.channel} · ${receipt.state ?? 'installed'} · ${receipt.entry.version}`,
          tone: receipt.state === 'installed' ? 'success' as const : 'warning' as const,
          searchText: `${receipt.entry.title} ${receipt.entry.category} ${receipt.entry.id} ${receipt.entry.publisher} ${receipt.entry.channel} ${receipt.state ?? ''}`
        })),
        { id: REFRESH, label: '⟳ Refresh catalog', group: 'Actions', tone: 'accent' as const }
      ]
    }
    const installed = this.installedIds()
    const rows: ListRow<string>[] = this.shownEntries().map(entry => {
      const blocked = entry.delivery.kind === 'claude-plugin' && pluginSourceBlock(entry)
      const partial = entry.delivery.kind === 'claude-plugin' && !blocked && Boolean(entry.compatibility?.unsupported.length)
      const third = entry.stats?.installs === undefined ? (entry.delivery.kind === 'claude-plugin' ? null : entry.version) : `${compactCount(entry.stats.installs)} installs`
      const meta = [this.sourceName(entry), ...(blocked ? ['unavailable'] : partial ? ['partial'] : []), ...(third ? [third] : [])]
      const labelParts = [{ text: safeText(entry.title) }, ...meta.map(text => ({ text: ` · ${text}`, tone: 'muted' as const }))]
      return {
        id: entry.id + '@' + entry.version,
        label: labelParts.map(part => part.text).join(''),
        labelParts,
        subtitle: `  ${safeText(entry.description)}`,
        glyph: blocked ? statusMark('attention') : installed.has(entry.id) ? statusMark('on') : statusMark('off'),
        searchText: `${entry.title} ${entry.category} ${entry.id} ${entry.publisher} ${entry.tags.join(' ')} ${this.sourceName(entry)} ${entry.delivery.kind === 'claude-plugin' ? entry.delivery.pluginName : ''} ${entry.stats?.installs ?? ''} ${entry.description}`
      }
    })
    rows.push({ id: REFRESH, label: '⟳ Refresh catalog', tone: 'accent' as const, searchText: '' })
    return rows
  }

  /** The marketplace an entry came from, or the Xingular Hub for the first-party catalog. */
  private sourceName(entry: Entry): string {
    return entry.marketplace ? safeText(entry.marketplace.name) : XINGULAR
  }

  private installedIds(): Set<string> {
    return new Set((this.catalog?.installed ?? []).map(receipt => receipt.entry.id))
  }

  private sources(): string[] {
    return [...new Set((this.catalog?.entries ?? []).map(entry => this.sourceName(entry)))].sort((left, right) => left.localeCompare(right))
  }

  /** The entries shown, most-installed first, with unpublished counts after them. */
  private shownEntries(): Entry[] {
    const installs = (entry: Entry): number => entry.stats?.installs ?? -1
    return (this.catalog?.entries ?? [])
      .filter(entry => !this.sourceFilter || this.sourceName(entry) === this.sourceFilter)
      .sort((left, right) => installs(right) - installs(left) || this.sourceName(left).localeCompare(this.sourceName(right)) || left.title.localeCompare(right.title))
  }

  /** One narrowed marketplace per `ctrl+s`, wrapping back to all of them. */
  private cycleSource(): void {
    const options: (string | null)[] = [null, ...this.sources()]
    const at = options.indexOf(this.sourceFilter)
    this.sourceFilter = options[(at + 1) % options.length] ?? null
    this.fill()
    const first = this.shownEntries()[0]
    if (first) this.list.select(first.id + '@' + first.version)
    this.options.changed()
  }

  /** The marketplace totals under the search box, with the active filter in accent. */
  private countsNote(width: number): string {
    const theme = this.options.theme()
    const entries = this.catalog?.entries ?? []
    const counts = new Map<string, number>()
    for (const entry of entries) counts.set(this.sourceName(entry), (counts.get(this.sourceName(entry)) ?? 0) + 1)
    const items = [['All', entries.length] as const, ...[...counts].sort(([left], [right]) => left.localeCompare(right))]
    const active = this.sourceFilter ?? 'All'
    const style = ([name, count]: readonly [string, number]): string => {
      const text = `${name} ${count.toLocaleString('en-US')}`
      return name === active ? theme.bold(theme.fg('accent', text)) : theme.fg('muted', text)
    }
    const totals = items.map(style).join(theme.fg('dim', ' · '))
    const key = ' (ctrl+s to filter by marketplace)'
    return visibleWidth(totals) + visibleWidth(key) <= width ? totals + theme.fg('dim', key) : totals
  }

  /** The section and position, with the catalog's origin and freshness at the right. */
  private heading(width: number): string {
    const theme = this.options.theme()
    const name = this.section === 'installed' ? 'Installed plugins' : 'Discover plugins'
    const total = this.section === 'installed' ? (this.catalog?.installed.length ?? 0) : this.shownEntries().length
    const selected = this.list.selected?.id
    const at = this.section === 'installed'
      ? (this.catalog?.installed ?? []).findIndex(receipt => installedId(receipt.entry.id, receipt.entry.version) === selected)
      : this.shownEntries().findIndex(entry => entry.id + '@' + entry.version === selected)
    const position = total > 0 && at >= 0 ? at + 1 : 0
    const left = `${theme.bold(name)} ${theme.fg('muted', `(${position.toLocaleString('en-US')}/${total.toLocaleString('en-US')})`)}`
    const status = this.status()
    const note = status.tone === 'warning' ? `⚠ ${status.text}` : status.text
    const room = width - visibleWidth(left) - 2
    if (room < 12) return truncateToWidth(left, width, '')
    const noteText = truncateToWidth(note, room, '…')
    return truncateToWidth(left + ' '.repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(noteText))) + theme.fg(status.tone, noteText), width, '')
  }

  private async activateRow(id: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      if (id === REFRESH) { await this.load(true); return }
      if (id.startsWith('installed:')) {
        const receipt = this.catalog?.installed.find(candidate => installedId(candidate.entry.id, candidate.entry.version) === id)
        if (receipt) await this.manageReceipt(receipt)
        return
      }
      const entry = this.catalog?.entries.find(candidate => candidate.id + '@' + candidate.version === id)
      if (entry) {
        const installAction = `Install exact version ${entry.version}`
        const previewable = entry.delivery.kind !== 'pi-package' && entry.delivery.kind !== 'claude-plugin' && entry.delivery.kind !== 'snapshot'
        const actions = [DETAILS, ...(previewable ? [PREVIEW] : []), installAction, 'Back']
        const action = await this.options.ui.select(`${safeText(entry.title)} · ${this.sourceName(entry)} · ${entry.version}`, actions)
        if (action === DETAILS) this.showDetails(entry)
        else if (action === PREVIEW) await this.previewEntry(entry)
        else if (action === installAction) {
          await installHubEntry(this.options.ui, this.options.call, entry)
          this.options.onInstalled?.()
          await this.load(false)
        }
      }
    } finally { this.busy = false; this.options.changed() }
  }

  /** Everything the listing says about one entry, in a scrollable page. */
  private showDetails(entry: Entry): void {
    const installed = (this.catalog?.installed ?? []).find(receipt => receipt.entry.id === entry.id)
    const warning = entry.delivery.kind === 'claude-plugin' ? pluginSourceWarning(entry) : null
    const lines = [
      `Marketplace: ${this.sourceName(entry)}`,
      `Type: ${marketplaceType(entry)}`,
      `Category: ${safeText(entry.category)}`,
      `Publisher: ${safeText(entry.publisher)}`,
      `License: ${safeText(entry.license)}`,
      `Version: ${safeText(entry.version)}`,
      `Channel: ${safeText(entry.channel)}`,
      `ID: ${safeText(entry.id)}`
    ]
    if (entry.stats?.installs !== undefined) lines.push(`Installs: ${entry.stats.installs.toLocaleString('en-US')}`)
    lines.push(`Source: ${safeText(entry.sourceUrl)}`)
    if (installed) lines.push('', `Installed: ${safeText(installed.installedAt)}`, `Receipt: ${safeText(installed.state ?? 'installed')} · ${safeText(installed.entry.channel)}`)
    if (entry.delivery.kind === 'pi-package' || entry.delivery.kind === 'claude-plugin' || entry.delivery.kind === 'snapshot') lines.push('', 'Package code stays switched off and untrusted until reviewed.')
    if (warning) lines.push('', safeText(warning))
    this.viewTitle = `Details · ${safeText(entry.title)} · ${safeText(entry.version)}`
    this.viewText = `${safeText(entry.description)}\n\n${lines.join('\n')}`
    this.viewOffset = 0
    this.pointerLayout = undefined
    this.options.changed()
  }

  private async previewEntry(entry: Entry): Promise<void> {
    if (entry.delivery.kind === 'pi-package' || entry.delivery.kind === 'claude-plugin' || entry.delivery.kind === 'snapshot') return
    try {
      const page = await this.options.call<HubPreviewPage>('terminal.browser.hubPreview', { id: entry.id, version: entry.version })
      this.viewTitle = `Preview · ${safeText(entry.title)}`
      this.viewText = page.content + (page.done ? '' : '\n\n[Preview limited to first page.]')
      this.viewOffset = 0
      this.pointerLayout = undefined
      this.options.changed()
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  async manageReceiptEntry(id: string, version: string): Promise<void> {
    const receipt = this.catalog?.installed.find(candidate => candidate.entry.id === id && candidate.entry.version === version)
    if (receipt) await this.manageReceipt(receipt)
  }

  private async manageReceipt(receipt: HubOverview['installed'][number]): Promise<void> {
    const delivery = receipt.entry.delivery
    const target = delivery.kind === 'pi-package' || delivery.kind === 'snapshot' ? 'plugins' : delivery.kind === 'registry' ? 'components' : receipt.entry.category === 'connector' ? 'connections' : null
    const manage = target === 'plugins' ? 'Manage plugin' : target === 'components' ? 'Open component library' : target === 'connections' ? 'Open MCP servers' : null
    const action = await this.options.ui.select(`${receipt.entry.title} · ${receipt.entry.channel} · ${receipt.entry.version}`, [...(manage ? [manage] : []), 'Uninstall this version', 'Back'])
    if (action === manage && target) { this.options.navigate?.(target); return }
    if (action !== 'Uninstall this version') return
    const confirmed = await this.options.ui.confirm(`Uninstall ${receipt.entry.title}?`, `This removes only resources recorded by the ${receipt.entry.channel} receipt ${receipt.entry.id}@${receipt.entry.version} and revokes their attachment choices.`)
    if (!confirmed) return
    try {
      await this.options.call('hub.uninstall', { id: receipt.entry.id, version: receipt.entry.version })
      this.options.ui.notify(`Uninstalled ${receipt.entry.title} ${receipt.entry.version}.`, 'info')
      this.options.onInstalled?.()
      await this.load(false)
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  private status(): { text: string; tone: 'warning' | 'muted' | 'dim' } {
    const catalog = this.catalog!
    const error = this.refreshError ?? catalog.error
    const lastRefresh = catalog.refreshedAt ? ` · last refreshed ${catalog.refreshedAt}` : ''
    if (this.refreshing) return { text: `${catalog.origin} catalog · refreshing…${lastRefresh}`, tone: 'muted' }
    if (error) return { text: `${catalog.origin} catalog · refresh failed: ${error}${lastRefresh}`, tone: 'warning' }
    return { text: `${catalog.origin} catalog${catalog.refreshedAt ? ` · refreshed ${catalog.refreshedAt}` : ''}`, tone: 'dim' }
  }

  handleMouse(event: TerminalMouseInput) {
    if (this.viewText !== undefined) return { handled: true, render: false }
    const layout = this.pointerLayout
    if (!layout) return undefined
    if (event.x < 0 || event.x >= layout.width || event.y < layout.top || event.y >= layout.top + layout.rows) return { handled: true, render: false }
    return this.list.handleMouse({ ...event, y: event.y - layout.top })
  }

  handleInput(data: string): boolean {
    if (this.viewText !== undefined) {
      if (matchesKey(data, 'escape')) {
        this.viewTitle = undefined
        this.viewText = undefined
        this.viewOffset = 0
        this.options.changed()
        return true
      }
      const page = Math.max(1, this.viewRows)
      const delta = matchesKey(data, 'down') ? 1 : matchesKey(data, 'up') ? -1
        : matchesKey(data, 'pageDown') ? page : matchesKey(data, 'pageUp') ? -page : 0
      if (matchesKey(data, 'home')) this.viewOffset = 0
      else if (matchesKey(data, 'end')) this.viewOffset = Number.MAX_SAFE_INTEGER
      else this.viewOffset += delta
      this.options.changed()
      return true
    }
    if (matchesKey(data, 'ctrl+r')) { void this.load(true); return true }
    if (this.section === 'catalog' && matchesKey(data, 'ctrl+s')) { this.cycleSource(); return true }
    if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) {
      if (this.options.tabsEnabled === false) return false
      if (!this.list.query) {
        this.section = this.section === 'catalog' ? 'installed' : 'catalog'
        this.fill()
      }
      return true
    }
    return this.list.handleInput(data)
  }

  render(width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (this.viewText !== undefined) {
      const content = this.viewText.split('\n').flatMap(line => wrapTextWithAnsi(safeText(line), width))
      this.viewRows = Math.max(1, rows - 1)
      this.viewOffset = Math.min(this.viewOffset, Math.max(0, content.length - this.viewRows))
      const header = theme.bold(`${this.viewTitle ?? 'Marketplace entry'} · ${this.viewOffset + 1}/${Math.max(1, content.length)}`)
      return [header, ...content.slice(this.viewOffset, this.viewOffset + this.viewRows)]
        .slice(0, rows).map(line => truncateToWidth(line, width, ''))
    }
    if (!this.catalog) {
      this.pointerLayout = undefined
      return [theme.fg(this.error ? 'error' : 'dim', this.error ? 'Could not read the catalog: ' + safeText(this.error) : 'Reading the catalog…')]
    }
    this.fill()
    const listLines = this.list.render(width, Math.max(1, rows - 1))
    this.pointerLayout = { width, top: 1, rows: Math.max(0, Math.min(listLines.length, rows - 1)) }
    return [this.heading(width), ...listLines].slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }
}
