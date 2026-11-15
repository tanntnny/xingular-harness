// A person's files in one full-screen page: projects, then the folders and files inside one. Enter
// opens a folder or reads a text file; ctrl+u goes up a level. Writing, renaming and deleting are the
// App's, so the terminal browses and reads only.
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui'

import type { TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'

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

type Row = { kind: 'project'; project: ProjectView } | { kind: 'entry'; entry: FileEntryView }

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

  constructor(private readonly options: FilesPageOptions) {
    this.list = new FilterList<Row>({
      theme: options.theme,
      search: 'always',
      rowGap: 0,
      empty: 'No projects yet. Add one in the App, then browse its files here.',
      onActivate: (row) => { if (row.data) void this.openRow(row.data) },
      onKey: (data) => {
        if (matchesKey(data, 'ctrl+u')) { void this.up(); return true }
        if (matchesKey(data, 'ctrl+r')) { void this.load(); return true }
        return false
      }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  tabs(): readonly TabInfo[] { return TABS }
  activeTab(): string { return 'files' }
  meta(): string | undefined { return this.project ? `${this.project.name}/${this.path}` : undefined }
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
    return this.entries.map((entry) => ({
      id: `entry:${entry.path}`,
      label: entry.kind === 'directory' ? `${entry.name}/` : entry.name,
      detail: entry.kind === 'file' ? formatSize(entry.size) : entry.kind === 'symlink' ? 'link' : '',
      subtitle: entry.path,
      searchText: `${entry.name} ${entry.path}`,
      data: { kind: 'entry', entry }
    }))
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

  private async up(): Promise<void> {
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

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
