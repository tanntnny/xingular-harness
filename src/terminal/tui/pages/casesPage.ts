// Saved session cases in one full-screen page: the library, its notes, and the frozen transcript.
// Enter reads a case; ctrl+d moves it to trash; ctrl+r reloads. Saving stays a slash command, so
// the person's note is always part of the request.
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui'

import { CASE_TRANSCRIPT_MAX, type CaseRead, type CaseSummary } from '../../../cases/contracts'
import type { TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'

export interface CasesPageOptions {
  theme(): Theme
  call: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  changed(): void
  showText(title: string, text: string): Promise<void>
  confirm(title: string, message: string): Promise<boolean>
  notify(text: string, level?: 'info' | 'warning' | 'error'): void
  initialQuery?: string
}

const TABS = [{ id: 'cases', title: 'Cases' }] as const

function clean(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
}

function oneLine(value: string, limit: number): string {
  const text = clean(value)
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text
}

export class CasesPage implements TerminalPage {
  readonly presentation = 'fullscreen' as const
  private readonly list: FilterList<CaseSummary>
  private cases: CaseSummary[] = []
  private error: string | null = null
  private loading = false

  constructor(private readonly options: CasesPageOptions) {
    this.list = new FilterList<CaseSummary>({
      theme: options.theme,
      search: 'always',
      rowGap: 0,
      empty: 'No saved cases yet. Save one in a conversation with /session-meta:save <note>.',
      onActivate: (row) => { if (row.data) void this.open(row.data) },
      onKey: (data, row) => {
        if (matchesKey(data, 'ctrl+d') && row?.data) { void this.remove(row.data); return true }
        if (matchesKey(data, 'ctrl+r')) { void this.load(); return true }
        return false
      }
    })
    if (options.initialQuery) this.list.setQuery(options.initialQuery)
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  tabs(): readonly TabInfo[] { return TABS }
  activeTab(): string { return 'cases' }
  meta(): string | undefined { return this.cases.length ? `${this.cases.length} saved` : undefined }
  hint(): string { return '↑↓ select · type to search · enter read · ctrl+d remove · ctrl+r refresh' }

  activate(): void {
    if (!this.cases.length && !this.loading) void this.load()
  }

  private rows(): ListRow<CaseSummary>[] {
    return this.cases.map((entry) => {
      const date = entry.createdAt.slice(0, 10)
      const status = [entry.lastStatus, entry.lastStop ? `(${entry.lastStop})` : ''].filter(Boolean).join(' ')
      return {
        id: entry.id,
        label: `${date}  ${entry.title}`,
        detail: `${entry.runs} run${entry.runs === 1 ? '' : 's'}`,
        subtitle: [entry.projectName ?? 'No project', status, entry.tags.length ? `#${entry.tags.join(' #')}` : '', oneLine(entry.note, 160)].filter(Boolean).join(' · '),
        searchText: `${entry.title} ${entry.note} ${entry.tags.join(' ')} ${entry.projectName ?? ''} ${entry.id}`,
        data: entry
      }
    })
  }

  private async load(): Promise<void> {
    this.loading = true
    this.error = null
    this.options.changed()
    try {
      this.cases = await this.options.call<CaseSummary[]>('terminal.cases.list', { limit: 200 })
      this.list.setRows(this.rows())
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.loading = false
      this.options.changed()
    }
  }

  private async open(entry: CaseSummary): Promise<void> {
    try {
      const read = await this.options.call<CaseRead>('terminal.cases.read', { id: entry.id, offset: 0, limit: CASE_TRANSCRIPT_MAX })
      await this.options.showText(entry.title, read.transcript)
    } catch (error) {
      this.options.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  private async remove(entry: CaseSummary): Promise<void> {
    try {
      if (!await this.options.confirm(`Remove ${entry.title}?`, 'The case note and its frozen transcript move to trash. The run records stay.')) return
      await this.options.call('terminal.cases.remove', { id: entry.id })
      this.options.notify(`Removed ${entry.title}. Its runs are unchanged.`, 'info')
      await this.load()
    } catch (error) {
      this.options.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  render(width: number, rows: number): string[] {
    this.list.setRows(this.rows())
    const body = Math.max(1, rows - (this.error ? 1 : 0))
    const output: string[] = []
    if (this.error) output.push(truncateToWidth(this.options.theme().fg('error', `Cases could not be loaded: ${this.error}`), width, '…'))
    output.push(...this.list.render(width, body))
    return output.slice(0, Math.max(0, rows)).map((line) => truncateToWidth(line, width, ''))
  }

  handleInput(data: string): boolean {
    return this.list.handleInput(data)
  }
}
