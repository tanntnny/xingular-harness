import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

import { PI_SURFACE } from '../../../variant/surface'
import type { MenuUi } from '../../pluginMenu'
import { safeText, type TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'
import type { TerminalMouseInput } from '../mouse'
import { renderDiffs } from '../variantCommands'

const SECTIONS = [
  { id: 'components', title: 'Components' },
  { id: 'versions', title: 'Versions' },
  { id: 'refinements', title: 'Refinements' },
  { id: 'experiences', title: 'Variant library' }
] as const

type VariantState = { scope: string | null; pinned: string | null; head: string | null }
type FileState = { path: string; state: 'inherited' | 'pinned' | 'removed' | 'injected' | 'baseChanged'; component: string | null }
type FilesInfo = { space: string | null; files: FileState[]; needsRebase: boolean; message: string | null }

/** How one component reads on the Variant page: the strongest state among its files. */
export function componentState(files: readonly FileState[], component: string): string {
  const own = files.filter(file => file.component === component)
  if (!own.length) return 'Empty'
  if (own.some(file => file.state === 'baseChanged')) return 'Base changed'
  if (own.some(file => file.state === 'pinned' || file.state === 'injected')) return own.every(file => file.state === 'injected') ? 'Added' : 'Pinned'
  if (own.every(file => file.state === 'removed')) return 'Removed'
  return 'Inherited'
}
type VersionEntry = { fingerprint: string; source: { kind: string; label?: string }; createdAt: string; tags: string[] }
type RefinementRow = { id: string; status: string; startedAt: string; endedAt: string | null; usd: number; errors: string[]; guidance?: string | null; selection: { chosenLabel: string; why: string } | null; running?: boolean }
type LibraryEntry = { task: string; label: string; runId: string; cue: string | null; inventory: string }
type LibraryArea = { area: string; entries: LibraryEntry[]; legacyEntries?: LibraryEntry[] }
type Row = { id: string; label: string; detail: string; description: string; kind: 'component' | 'version' | 'refinement' | 'experience' | 'legacy'; value: unknown }
type Call = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>

export interface VariantPageOptions {
  theme: () => Theme
  call: Call
  ui: MenuUi
  changed(): void
  manageVersions(): Promise<void>
  compareVersions(from: string, to: string): Promise<void>
  refine(argument: string): Promise<void>
  showText(title: string, text: string): Promise<void>
}

/** Read-only component browser; version changes and refinement keep their existing guarded flows. */
export class VariantPage implements TerminalPage {
  readonly presentation = 'fullscreen'
  private section: typeof SECTIONS[number]['id'] = 'components'
  private state?: VariantState
  private versions: VersionEntry[] = []
  private files: FilesInfo | null = null
  private refinements: RefinementRow[] = []
  private library: LibraryArea[] = []
  private error?: string
  private busy = false
  private disposed = false
  private readonly list: FilterList<Row>

  constructor(private readonly options: VariantPageOptions) {
    this.list = new FilterList<Row>({
      theme: options.theme,
      search: 'always',
      empty: 'Nothing is available in this Variant section yet.',
      onActivate: row => { void this.open(row.data) }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }
  tabs(): readonly TabInfo[] { return SECTIONS }
  activeTab(): string { return this.section }
  hint(): string {
    if (this.section === 'components') return this.list.query ? 'Enter inspect · Esc clear' : `Enter inspect · v versions · r refine${this.files?.space ? ' · f reset to Foundation' : ''} · type to search`
    if (this.section === 'versions') return this.list.query ? 'Enter version actions · Esc clear' : 'Enter version actions · type to search'
    if (this.section === 'refinements') return this.list.query ? 'Enter review · Esc clear' : 'Enter review · r start refinement · type to search'
    return this.list.query ? 'Enter inspect experience · Esc clear' : 'Enter inspect experience · type to search'
  }
  activate(): void { void this.load() }
  dispose(): void { this.disposed = true }
  selectTab(id: string): void {
    if (this.busy || !SECTIONS.some(section => section.id === id)) return
    this.section = id as typeof this.section
    this.fill()
    this.options.changed()
  }

  private async load(): Promise<void> {
    try {
      const state = await this.options.call<VariantState>('terminal.variant.state')
      this.state = state
      if (state.scope) {
        const [lineage, refinements, library] = await Promise.all([
          this.options.call<{ entries: VersionEntry[] }>('terminal.variant.lineage'),
          this.options.call<{ refinements: RefinementRow[] }>('terminal.refine.list'),
          this.options.call<LibraryArea[]>('terminal.refine.library')
        ])
        this.versions = lineage.entries
        this.refinements = refinements.refinements
        this.library = library
        this.files = await this.options.call<FilesInfo>('terminal.variant.files').catch(() => null)
      } else {
        this.versions = []
        this.refinements = []
        this.library = []
        this.files = null
      }
      this.error = undefined
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    }
    if (this.disposed) return
    this.fill()
    this.options.changed()
  }

  private rows(): ListRow<Row>[] {
    const state = this.state
    if (this.section === 'components') return PI_SURFACE.components.map(component => {
      const current = state?.pinned && state.pinned === state.head ? 'Current version' : state?.pinned ? 'Pinned for this chat' : 'No saved version'
      const fileState = this.files?.space ? ` · ${componentState(this.files.files, component.id)}` : ''
      return {
        id: component.id,
        label: `c${component.index} · ${component.title}`,
        detail: `${component.reach === 'always' ? 'Every request' : component.reach === 'onDemand' ? 'On demand' : component.reach === 'ownContext' ? 'Its own context' : 'Tool loop'} · ${current}${fileState}`,
        group: component.group,
        searchText: `${component.title} ${component.description} ${component.path} c${component.index}`,
        data: { id: component.id, label: component.title, detail: component.path, description: component.description, kind: 'component', value: component }
      }
    })
    if (this.section === 'versions') return this.versions.map(version => ({
      id: version.fingerprint,
      label: `${version.fingerprint.slice(0, 8)}${version.tags.length ? ` · ${version.tags.join(', ')}` : ''}`,
      detail: `${version.fingerprint === state?.head ? 'Latest saved' : version.source.kind}${version.fingerprint === state?.pinned ? ' · Running here' : ''} · ${version.createdAt.slice(0, 16).replace('T', ' ')}`,
      searchText: `${version.fingerprint} ${version.tags.join(' ')} ${version.source.kind} ${version.source.label ?? ''}`,
      data: { id: version.fingerprint, label: version.fingerprint, detail: version.source.kind, description: version.createdAt, kind: 'version', value: version }
    }))
    if (this.section === 'refinements') return this.refinements.map(refinement => ({
      id: refinement.id,
      label: refinement.id,
      detail: `${refinement.running ? 'Running' : refinement.status}${refinement.selection ? ` · selected ${refinement.selection.chosenLabel}` : ''}`,
      searchText: `${refinement.id} ${refinement.status} ${refinement.guidance ?? ''}`,
      data: { id: refinement.id, label: refinement.id, detail: refinement.status, description: refinement.guidance ?? 'No focus supplied.', kind: 'refinement', value: refinement }
    }))
    return this.library.flatMap(area => [
      ...area.entries.map(entry => ({
        id: `${area.area}/${entry.task}`, label: entry.label || entry.task,
        detail: `${area.area} · ${entry.inventory}`,
        searchText: `${area.area} ${entry.task} ${entry.label} ${entry.cue ?? ''} ${entry.inventory}`,
        data: { id: `${area.area}/${entry.task}`, label: entry.label || entry.task, detail: area.area, description: entry.cue ?? 'Adopted refinement experience.', kind: 'experience' as const, value: { area: area.area, task: entry.task, archive: false } }
      })),
      ...(area.legacyEntries ?? []).map(entry => ({
        id: `legacy/${area.area}/${entry.task}`, label: `Legacy · ${entry.label || entry.task}`,
        detail: `${area.area} · adoption status unknown · preserved archive`,
        searchText: `${area.area} ${entry.task} ${entry.label} ${entry.cue ?? ''} legacy archive`,
        data: { id: `legacy/${area.area}/${entry.task}`, label: `Legacy · ${entry.label || entry.task}`, detail: area.area, description: entry.cue ?? 'Older experience preserved for review; adoption status is unknown.', kind: 'legacy' as const, value: { area: area.area, task: entry.task, archive: true } }
      }))
    ])
  }

  private fill(): void { this.list.setRows(this.rows()) }

  private async open(row?: Row): Promise<void> {
    if (!row || this.busy) return
    if (row.kind === 'component') { await this.inspectComponent(row); return }
    if (row.kind === 'version') { await this.options.manageVersions(); await this.load(); return }
    if (row.kind === 'refinement') {
      const refinement = row.value as RefinementRow
      await this.options.refine(refinement.status === 'ok' ? `review ${refinement.id}` : `status ${refinement.id}`)
      await this.load()
      return
    }
    const item = row.value as { area: string; task: string; archive: boolean }
    const result = await this.options.call<{ experience: string | null; variant: Record<string, string> }>('terminal.refine.libraryEntry', { area: item.area, task: item.task, ...(item.archive ? { archive: true } : {}) })
    const files = Object.entries(result.variant).sort(([a], [b]) => a.localeCompare(b))
    const selection = await this.options.ui.select('Inspect library entry', ['Experience notes', ...files.map(([path]) => path), ...(item.archive && files.length ? ['Recover archived variant'] : [])])
    if (!selection) return
    if (selection === 'Recover archived variant') {
      if (!await this.options.ui.confirm('Recover archived variant?', 'Creates a new saved variant version. The archive remains unchanged, and this conversation keeps its pinned version.')) return
      const recovered = await this.options.call<{ fingerprint: string }>('terminal.refine.recoverLegacy', { area: item.area, task: item.task })
      this.options.ui.notify(`Recovered version ${recovered.fingerprint}.`, 'info')
    } else if (selection === 'Experience notes') await this.options.showText(`${row.label} · ${item.area}`, result.experience ?? 'No experience notes were saved for this entry.')
    else {
      const file = files.find(([path]) => path === selection)
      if (file) await this.options.showText(file[0], file[1])
    }
  }

  private async inspectComponent(row: Row): Promise<void> {
    const snapshot = await this.options.call<{ items: { id: string; section: string; name: string; description: string }[] }>('terminal.browser.snapshot')
    const prefix = `c${(row.value as typeof PI_SURFACE.components[number]).index} ·`
    const files = snapshot.items.filter(item => item.section === 'variant' && item.description.startsWith(prefix))
    if (!files.length) {
      await this.options.showText(`${row.label} · ${row.detail}`, `${row.description}\n\nNo files are saved in this component yet.`)
      return
    }
    if (this.state?.pinned && this.state.head && this.state.pinned !== this.state.head) {
      const choice = await this.options.ui.select(row.label, ['Read pinned component', 'Compare pinned and latest saved versions'])
      if (!choice) return
      if (choice === 'Compare pinned and latest saved versions') {
        const result = await this.options.call<{ files: { path: string; before: string | null; after: string | null }[] }>('terminal.variant.compare', { from: this.state.pinned, to: this.state.head })
        const paths = new Set(files.map(file => file.name))
        await this.options.showText(`${row.label} · pinned → latest`, renderDiffs(result.files.filter(file => paths.has(file.path))))
        return
      }
    }
    const contents = await Promise.all(files.map(async item => {
      const result = await this.options.call<{ content: string }>('terminal.browser.read', { id: item.id })
      return `━━ ${item.name}\n${result.content}`
    }))
    await this.options.showText(`${row.label} · ${row.detail}`, contents.join('\n\n'))
  }

  /** Makes the selected component's Foundation files inherit their default again, after a confirm (fv-08). */
  private async resetToFoundation(): Promise<void> {
    const row = this.list.selected?.data
    if (!row || row.kind !== 'component' || !this.files) return
    const paths = this.files.files.filter(file => file.component === row.id && file.state !== 'inherited' && file.state !== 'injected').map(file => file.path)
    if (!paths.length) { this.options.ui.notify(`${row.label} already follows the Foundation.`, 'info'); return }
    if (!await this.options.ui.confirm(`Reset ${row.label} to the Foundation?`, `${paths.join(', ')} will take the Foundation default again, as a new version. Restore the current version to undo.`)) return
    try {
      await this.options.call('terminal.variant.reset', { paths })
      this.options.ui.notify(`${row.label} now follows the Foundation. New conversations use it; this one keeps its version until you switch.`, 'info')
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    }
    await this.load()
  }

  handleMouse(event: TerminalMouseInput) { return this.list.handleMouse(event) }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) {
      if (!this.list.query) {
        const index = SECTIONS.findIndex(section => section.id === this.section)
        const delta = matchesKey(data, 'shift+tab') ? -1 : 1
        this.selectTab(SECTIONS[(index + delta + SECTIONS.length) % SECTIONS.length]!.id)
      }
      return true
    }
    if (!this.list.query && this.section === 'components' && matchesKey(data, 'v')) {
      this.section = 'versions'; this.fill(); this.options.changed(); return true
    }
    if (!this.list.query && this.section === 'components' && this.files?.space && matchesKey(data, 'f')) {
      void this.resetToFoundation(); return true
    }
    if (!this.list.query && matchesKey(data, 'r')) {
      void this.options.refine(''); return true
    }
    return this.list.handleInput(data)
  }

  render(width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (!this.state) return [theme.fg(this.error ? 'error' : 'dim', this.error ? `Could not load Variant: ${this.error}` : 'Loading Variant…')]
    const rebase = this.files?.needsRebase ? ' · needs rebase: the head no longer builds with this Foundation' : ''
    const heading = `${this.state.pinned?.slice(0, 8) ?? 'none'} running · ${this.state.head?.slice(0, 8) ?? 'no saved version'} latest${rebase}`
    const header = wrapTextWithAnsi(safeText(heading), width).slice(0, 1)
    const lines = this.list.render(width, Math.max(1, rows - header.length - 1))
    if (this.section === 'components') lines.unshift(...header)
    return lines.slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }
}
