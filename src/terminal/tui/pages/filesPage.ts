// A person's files in one full-screen page: browse, read or open a checked text edit.
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui'

import { safeText, type TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'
import { readFile as readDraft, type FileContent, type FileWriteResult } from '../../../files/projectFiles'

export interface FileEntryView { name: string; path: string; kind: 'file' | 'directory' | 'symlink'; size: number }
export interface ProjectView { id: string; name: string; rootPath: string }

export interface FilesPageOptions {
  theme(): Theme
  call: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  changed(): void
  showText(title: string, text: string): Promise<void>
  edit?(file: string): Promise<void>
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
  private notice: { text: string; tone: 'muted' | 'success' | 'error' } | null = null
  private loading = false

  constructor(private readonly options: FilesPageOptions) {
    this.list = new FilterList<Row>({
      theme: options.theme,
      search: 'always',
      rowGap: 0,
      empty: 'No projects yet. Add one in the App, then browse its files here.',
      onActivate: (row) => { if (row.data) void this.openRow(row.data) },
      onKey: (data, row) => {
        if (matchesKey(data, 'ctrl+u')) { void this.up(); return true }
        if (matchesKey(data, 'ctrl+r')) {
          if (this.loading) return true
          void this.load()
          return true
        }
        if (matchesKey(data, 'ctrl+e') && this.options.edit) {
          const entry = row?.data
          if (entry?.kind === 'entry' && entry.entry.kind !== 'directory') void this.openFile(entry.entry, true)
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
  meta(): string | undefined { return this.project ? `${this.project.name}/${this.path}` : undefined }
  hint(): string {
    const row = this.list.selected?.data
    const action = this.options.edit && row?.kind === 'entry' && row.entry.kind !== 'directory' ? 'Enter read / ctrl+e edit' : 'Enter open'
    return `${action} · ↑↓ select · ctrl+u back · ctrl+r refresh · type to filter`
  }

  activate(): void {
    if (!this.projects.length && !this.loading) void this.load()
  }

  private rows(): ListRow<Row>[] {
    if (!this.project) {
      return this.projects.map((project) => ({
        id: `project:${project.id}`, label: project.name, detail: '', subtitle: project.rootPath, searchText: `${project.name} ${project.rootPath}`, data: { kind: 'project', project }
      }))
    }
    const entries: ListRow<Row>[] = this.entries.map((entry) => ({
      id: `entry:${entry.path}`,
      label: entry.kind === 'directory' ? `${entry.name}/` : entry.name,
      detail: entry.kind === 'file' ? formatSize(entry.size) : entry.kind === 'symlink' ? 'link' : '',
      subtitle: entry.path,
      searchText: `${entry.name} ${entry.path}`,
      data: { kind: 'entry', entry }
    }))
    return entries
  }

  private async load(): Promise<void> {
    this.loading = true
    this.error = null
    this.notice = null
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
    if (this.loading) return
    this.notice = null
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
    await this.openFile(entry, false)
  }

  private async openFile(entry: FileEntryView, editing: boolean): Promise<void> {
    if (!this.project || this.loading) return
    const params = { projectId: this.project.id, path: entry.path }
    this.notice = null
    this.loading = true
    try {
      const content = await this.options.call<FileContent>('terminal.files.read', params)
      if (content.kind !== 'text') {
        const detail = content.kind === 'binary' ? 'is a binary file' : 'is larger than the text limit'
        this.notice = { text: `${entry.name} ${detail} (${formatSize(content.size)}).`, tone: 'muted' }
      } else if (editing && this.options.edit) {
        if (await this.editText(params, content, this.options.edit)) {
          await this.load()
          this.notice = { text: `Saved ${params.path}.`, tone: 'success' }
        }
      } else {
        await this.options.showText(entry.name, content.text)
      }
    } catch (error) {
      this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'error' }
    } finally {
      this.loading = false
      this.options.changed()
    }
  }

  private async editText(params: { projectId: string; path: string }, content: Extract<FileContent, { kind: 'text' }>, edit: NonNullable<FilesPageOptions['edit']>): Promise<boolean> {
    if (!content.revision) throw new Error('The file read did not include a revision. Reopen it with an up-to-date Harness before editing.')
    const folder = await mkdtemp(join(await realpath(tmpdir()), 'xagent-source-edit-'))
    const name = basename(params.path)
    const file = join(folder, name)
    let keep = false
    try {
      await writeFile(file, content.text, { mode: 0o600 })
      let editorError: unknown
      try { await edit(file) } catch (error) { editorError = error }
      keep = true
      try {
        const draft = readDraft(folder, name)
        if (draft.kind === 'text' && draft.text === content.text) {
          keep = false
        } else {
          if (editorError) throw editorError
          if (draft.kind !== 'text') throw new Error('The edited copy is binary or exceeds the 2 MiB text limit.')
          await this.options.call<FileWriteResult>('terminal.files.write', { ...params, text: draft.text, expectedRevision: content.revision })
          keep = false
          return true
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        keep = await lstat(file).then(() => true, () => false)
        if (keep) await this.options.showText('File not saved', `${message}\n\nYour edited copy is kept at:\n${file}\n\nReopen the source and review it before applying your edits.`)
        else this.notice = { text: `File not saved: ${message}`, tone: 'error' }
        return false
      }
      if (editorError) throw editorError
      this.notice = { text: 'No change.', tone: 'muted' }
      return false
    } finally {
      if (!keep) await rm(folder, { recursive: true, force: true })
    }
  }

  private async up(): Promise<void> {
    if (this.loading) return
    this.notice = null
    if (!this.project) return
    if (!this.path) { this.project = null; this.entries = []; this.list.setRows(this.rows()); this.options.changed(); return }
    const parts = this.path.split('/')
    parts.pop()
    this.path = parts.join('/')
    await this.load()
  }

  render(width: number, rows: number): string[] {
    this.list.setRows(this.rows())
    const output: string[] = []
    if (this.error) output.push(truncateToWidth(this.options.theme().fg('error', `Files could not be loaded: ${safeText(this.error)}`), width, '…'))
    if (this.notice) output.push(truncateToWidth(this.options.theme().fg(this.notice.tone === 'muted' ? 'dim' : this.notice.tone, safeText(this.notice.text)), width, '…'))
    output.push(...this.list.render(width, Math.max(1, rows - output.length)))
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
