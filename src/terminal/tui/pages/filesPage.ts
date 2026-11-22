// A person's files in one full-screen page: projects, then the folders and files inside one. Enter
// opens a folder or reads a text file; ctrl+u goes up a level. Writing, renaming and deleting are the
// App's, so the terminal browses and reads only. Spec Review, the first row of a project, compares and
// approves its planning files.
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui'

import type { TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'
import type { SpecChange, SpecComparison, SpecFileComparison, SpecRevision } from '../../../visualSpec/contracts'

export interface FileEntryView { name: string; path: string; kind: 'file' | 'directory' | 'symlink'; size: number }
export interface ProjectView { id: string; name: string; rootPath: string }
type FileContentView = { kind: 'text'; path: string; text: string } | { kind: 'binary' | 'too-large'; path: string; size: number }

export interface FilesPageOptions {
  theme(): Theme
  call: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  changed(): void
  showText(title: string, text: string): Promise<void>
  notify(text: string, level?: 'info' | 'warning' | 'error'): void
}

type Checkout = { id: string; path: string }
type RestorePreview = { target: string; token: string; changes: SpecChange[]; dirty: string[] }
type SpecAction = { id: string; label: string; detail?: string; run(): Promise<void> }
type Row = { kind: 'project'; project: ProjectView } | { kind: 'entry'; entry: FileEntryView } | { kind: 'spec'; action: SpecAction }

const TABS = [{ id: 'files', title: 'Files' }] as const

export class FilesPage implements TerminalPage {
  readonly presentation = 'fullscreen' as const
  private readonly list: FilterList<Row>
  private projects: ProjectView[] = []
  private project: ProjectView | null = null
  private path = ''
  private entries: FileEntryView[] = []
  private error: string | null = null
  private loading = false
  private review: { title: string; actions: SpecAction[] } | null = null
  private checkout: Checkout | null = null
  private base?: string
  private compare?: string

  constructor(private readonly options: FilesPageOptions) {
    this.list = new FilterList<Row>({
      theme: options.theme,
      search: 'always',
      rowGap: 0,
      empty: 'No projects yet. Add one in the App, then browse its files here.',
      onActivate: (row) => { if (row.data) void this.openRow(row.data) },
      onKey: (data) => {
        if (matchesKey(data, 'ctrl+u')) { void this.up(); return true }
        if (matchesKey(data, 'ctrl+r')) {
          if (this.loading) return true
          if (this.review) void this.openRow({ kind: 'spec', action: { id: 'refresh', label: 'Refresh review', run: () => this.checkout ? this.openComparison() : this.openCheckouts() } })
          else void this.load()
          return true
        }
        return false
      }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  tabs(): readonly TabInfo[] { return TABS }
  activeTab(): string { return 'files' }
  meta(): string | undefined { return this.review?.title ?? (this.project ? `${this.project.name}/${this.path}` : undefined) }
  hint(): string { return '↑↓ select · type to filter · enter open · ctrl+u up · ctrl+r refresh' }

  activate(): void {
    if (!this.projects.length && !this.loading) void this.load()
  }

  private rows(): ListRow<Row>[] {
    if (!this.project) {
      return this.projects.map((project) => ({
        id: `project:${project.id}`, label: project.name, detail: '', subtitle: project.rootPath, searchText: `${project.name} ${project.rootPath}`, data: { kind: 'project', project }
      }))
    }
    if (this.review) return this.review.actions.map(action => ({ id: `review:${action.id}`, label: action.label, detail: action.detail ?? '', subtitle: '', searchText: action.label, data: { kind: 'spec', action } }))
    const entries: ListRow<Row>[] = this.entries.map((entry) => ({
      id: `entry:${entry.path}`,
      label: entry.kind === 'directory' ? `${entry.name}/` : entry.name,
      detail: entry.kind === 'file' ? formatSize(entry.size) : entry.kind === 'symlink' ? 'link' : '',
      subtitle: entry.path,
      searchText: `${entry.name} ${entry.path}`,
      data: { kind: 'entry', entry }
    }))
    if (!this.path) entries.push({ id: 'spec-review', label: 'Spec Review', detail: '', subtitle: 'Compare and approve planning revisions', searchText: 'Spec Review', data: { kind: 'spec', action: { id: 'open', label: 'Spec Review', run: () => this.openCheckouts() } } })
    return entries
  }

  private async load(): Promise<void> {
    this.loading = true
    this.error = null
    this.options.changed()
    try {
      if (!this.project) {
        this.projects = await this.options.call<ProjectView[]>('terminal.files.projects')
      } else {
        this.entries = await this.options.call<FileEntryView[]>('terminal.files.list', { projectId: this.project.id, path: this.path })
      }
      this.list.setRows(this.rows())
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.loading = false
      this.options.changed()
    }
  }

  private async openRow(row: Row): Promise<void> {
    if (row.kind === 'spec') {
      if (this.loading) return
      this.loading = true
      try { await row.action.run() } catch (error) { this.options.notify(error instanceof Error ? error.message : String(error), 'error') }
      finally { this.loading = false; this.options.changed() }
      return
    }
    if (row.kind === 'project') {
      this.project = row.project
      this.path = ''
      await this.load()
      return
    }
    const entry = row.entry
    if (entry.kind === 'directory') {
      this.path = entry.path
      await this.load()
      return
    }
    await this.read(entry)
  }

  private async read(entry: FileEntryView): Promise<void> {
    try {
      const content = await this.options.call<FileContentView>('terminal.files.read', { projectId: this.project!.id, path: entry.path })
      if (content.kind === 'text') await this.options.showText(entry.name, content.text)
      else this.options.notify(content.kind === 'binary' ? `${entry.name} is a binary file (${formatSize(content.size)}); open it in the App.` : `${entry.name} is larger than the text limit (${formatSize(content.size)}); open it in the App.`, 'info')
    } catch (error) {
      this.options.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  private spec<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.options.call<T>(`terminal.visualSpec.${method}`, { projectId: this.project!.id, checkoutId: this.checkout?.id, ...args })
  }

  private async openCheckouts(): Promise<void> {
    this.checkout = null
    this.base = this.compare = undefined
    const list = await this.spec<Checkout[]>('checkouts')
    this.review = { title: 'Spec Review · Choose checkout', actions: list.map(item => ({ id: item.id, label: item.path, run: async () => { this.checkout = item; await this.openComparison() } })) }
  }

  private async openComparison(): Promise<void> {
    const args = { base: this.base, target: this.compare }
    const { revisions } = await this.spec<{ revisions: SpecRevision[] }>('history')
    const view = await this.spec<SpecComparison>('compare', args)
    const label = (id?: string | null) => id?.slice(0, 10) ?? 'first draft'
    const pick = (which: 'base' | 'compare') => async () => {
      this.review = { title: `Spec Review · Choose ${which === 'base' ? 'baseline' : 'comparison'}`, actions: [
        { id: 'default', label: which === 'base' ? 'Latest approval' : 'Working draft', run: async () => { this[which] = undefined; await this.openComparison() } },
        ...revisions.map(revision => ({ id: revision.id, label: `${label(revision.id)} · ${revision.approvedAt}`, run: async () => { this[which] = revision.id; await this.openComparison() } }))
      ] }
    }
    const actions: SpecAction[] = [
      { id: 'base', label: `Baseline: ${label(view.base)}`, run: pick('base') },
      { id: 'target', label: `Compare: ${view.target ? label(view.target) : 'working draft'}`, run: pick('compare') },
      ...view.changes.map(change => ({ id: change.path, label: `${change.kind} · ${change.path}`, run: async () => {
        if (change.path.endsWith('.excalidraw')) {
          await this.options.showText(change.path, change.frames.map(frame => `${frame.kind}: ${frame.name}`).join('\n') || 'No named frame changes could be summarized. Open the drawing in the App.')
        } else {
          const file = await this.spec<SpecFileComparison>('file', { ...args, path: change.path, token: view.token })
          await this.options.showText(change.path, textDelta(file))
        }
      } }))
    ]
    if (view.canApprove) actions.push({ id: 'approve', label: 'Approve working draft…', run: async () => {
      this.review = { title: 'Approve reviewed planning files?', actions: [
        { id: 'cancel', label: 'Cancel', run: () => this.openComparison() },
        { id: 'confirm', label: `Approve ${view.changes.length} planning file changes`, run: async () => { await this.spec('approve', { token: view.token }); this.options.notify('Spec version approved.'); await this.openComparison() } }
      ] }
    } })
    const restoreTarget = view.target ?? view.base
    if (restoreTarget) actions.push({ id: 'restore', label: `Preview restore of ${label(restoreTarget)}…`, run: async () => {
      const preview = await this.spec<RestorePreview>('previewRestore', { target: restoreTarget })
      const details = preview.changes.map(change => `${change.kind}: ${change.path}`).join('\n') || 'No files would change.'
      await this.options.showText(`Restore preview · ${preview.target.slice(0, 10)}`, `${this.checkout?.path ?? ''}\n\n${details}${preview.dirty.length ? `\n\nPut aside draft or staged edits: ${preview.dirty.join(', ')}.` : ''}`)
      if (preview.dirty.length || !preview.changes.length) return
      this.review = { title: 'Restore this version as a new draft?', actions: [
        { id: 'cancel', label: 'Cancel', run: () => this.openComparison() },
        { id: 'confirm', label: `Restore ${preview.changes.length} planning files`, run: async () => { await this.spec('restore', { target: preview.target, token: preview.token }); this.options.notify('Restored as a draft.'); this.base = this.compare = undefined; await this.openComparison() } }
      ] }
    } })
    this.review = { title: `Spec Review · ${this.checkout?.path ?? ''} · ${view.specRoot ? `${view.specRoot}/` : ''}specs`, actions }
  }

  private async up(): Promise<void> {
    if (this.loading) return
    if (this.review) { this.review = null; this.checkout = null; this.options.changed(); return }
    if (!this.project) return
    if (!this.path) { this.project = null; this.entries = []; this.list.setRows(this.rows()); this.options.changed(); return }
    const parts = this.path.split('/')
    parts.pop()
    this.path = parts.join('/')
    await this.load()
  }

  render(width: number, rows: number): string[] {
    this.list.setRows(this.rows())
    const body = Math.max(1, rows - (this.error ? 1 : 0))
    const output: string[] = []
    if (this.error) output.push(truncateToWidth(this.options.theme().fg('error', `Files could not be loaded: ${this.error}`), width, '…'))
    output.push(...this.list.render(width, body))
    return output.slice(0, Math.max(0, rows)).map((line) => truncateToWidth(line, width, ''))
  }

  handleInput(data: string): boolean {
    return this.list.handleInput(data)
  }
}

function textDelta({ before, after }: SpecFileComparison): string {
  const old = before?.split('\n') ?? []
  const next = after?.split('\n') ?? []
  let start = 0
  let end = 0
  while (start < Math.min(old.length, next.length) && old[start] === next[start]) start++
  while (end < Math.min(old.length, next.length) - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
  return [`Changes from line ${start + 1}`, ...old.slice(start, old.length - end).map(line => `- ${line}`), ...next.slice(start, next.length - end).map(line => `+ ${line}`)].join('\n')
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
