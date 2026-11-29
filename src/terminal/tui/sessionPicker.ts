import { stat } from 'node:fs/promises'
import type { SessionInfo, Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, stripTerminalSequences, type TuiMouseEventResult } from '@earendil-works/pi-tui'

import type { SessionStatusEntry } from '../../sessions/sessionStatus'
import { displayProjectName, singleLine } from './status'
import type { TerminalPage } from './page'
import { FilterList, type ListRow, type RowTone } from './list'
import type { TerminalMouseInput } from './mouse'
import { statusMark } from './glyphs'

const RELATIVE_TIME = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const TIME_UNITS: readonly [number, Intl.RelativeTimeFormatUnit][] = [
  [365 * 24 * 60 * 60 * 1000, 'year'],
  [30 * 24 * 60 * 60 * 1000, 'month'],
  [7 * 24 * 60 * 60 * 1000, 'week'],
  [24 * 60 * 60 * 1000, 'day'],
  [60 * 60 * 1000, 'hour'],
  [60 * 1000, 'minute'],
  [1000, 'second']
]

export function formatSessionRelativeTime(value: Date, now = Date.now()): string {
  const delta = value.getTime() - now
  if (!Number.isFinite(delta)) return 'unknown time'
  const absolute = Math.abs(delta)
  const unit = TIME_UNITS.find(([size]) => absolute >= size)
  return unit ? RELATIVE_TIME.format(Math.round(delta / unit[0]), unit[1]) : RELATIVE_TIME.format(0, 'second')
}

export function formatSessionSize(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${unit === 0 ? Math.round(size) : size.toFixed(1)}${units[unit]}`
}

function safe(value: string): string {
  return stripTerminalSequences(value).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ')
}

/** What a row says about where its conversation stands; nothing for a saved one that is idle. */
export function sessionStatusBadge(entry: SessionStatusEntry | undefined): { text: string; tone: RowTone } | undefined {
  if (!entry) return undefined
  switch (entry.status) {
    case 'working': return { text: `${statusMark('live').char} working`, tone: 'warning' }
    case 'waiting_for_approval': return { text: `${statusMark('live').char} needs approval`, tone: 'accent' }
    case 'waiting_for_input': return { text: `${statusMark('live').char} needs answer`, tone: 'accent' }
    case 'paused': return { text: `${statusMark('paused').char} paused`, tone: 'accent' }
    case 'interrupted': return { text: `${statusMark('stopped').char} interrupted`, tone: 'muted' }
    case 'failed': return { text: `${statusMark('failed').char} failed`, tone: 'error' }
    // A finished reply that left todo items open says how many, so the person knows there is more (PROP-0053).
    case 'idle': return entry.openTodos
      ? { text: `${statusMark('waiting').char} ${entry.openTodos} todo${entry.openTodos === 1 ? '' : 's'} open`, tone: 'accent' }
      : entry.live ? { text: `${statusMark('waiting').char} open`, tone: 'dim' } : undefined
  }
}

export interface ResumeSessionsPageOptions {
  theme: () => Theme
  cwd(): string
  branch(): string | null
  listSessions(signal: AbortSignal): Promise<SessionInfo[]>
  /** Where each listed conversation stands, by native history id. Without it rows carry no status. */
  statuses?(nativeSessionIds: string[], signal: AbortSignal): Promise<SessionStatusEntry[]>
  /** Interrupts the reply a session is working on. Without it the page offers no pause. */
  pause?(entry: SessionStatusEntry): Promise<void>
  /** Interrupts and closes a session. Without it the page offers no end. */
  end?(entry: SessionStatusEntry): Promise<void>
  select(path: string, status?: SessionStatusEntry): void
  cancel(): void
  changed(): void
}

export class ResumeSessionsPage implements TerminalPage {
  readonly presentation = 'fullscreen' as const
  private readonly list: FilterList<string>
  private loading = false
  private loaded = false
  private disposed = false
  private error: string | undefined
  private abort?: AbortController
  private readonly statusByPath = new Map<string, SessionStatusEntry>()
  private readonly titleByPath = new Map<string, string>()
  /** The row Ctrl+E was pressed on; a second press ends it. */
  private ending: string | undefined
  private notice: string | undefined

  constructor(private readonly options: ResumeSessionsPageOptions) {
    this.list = new FilterList<string>({
      theme: options.theme,
      search: 'always',
      rowGap: 1,
      empty: 'No saved sessions in this project',
      onCancel: options.cancel,
      onActivate: row => {
        if (!row.data) return
        const status = this.statusByPath.get(row.data)
        if (status) options.select(row.data, status)
        else options.select(row.data)
      },
      onKey: (data, row) => this.key(data, row)
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  tabs() { return [{ id: 'sessions', title: 'Resume session' }] }
  activeTab(): string { return 'sessions' }
  hint(): string {
    if (this.ending) return 'Press Ctrl+E again to end this session · any other key cancels'
    if (this.notice) return this.notice
    const actions = [this.options.pause ? 'Ctrl+P pause' : '', this.options.end ? 'Ctrl+E end' : ''].filter(Boolean)
    return ['↑/↓ select', 'type to search', 'Enter resume', ...actions].join(' · ')
  }

  activate(): void {
    if (this.loaded || this.loading || this.disposed) return
    this.abort = new AbortController()
    void this.load(this.abort.signal)
  }

  dispose(): void {
    this.disposed = true
    this.abort?.abort()
  }

  private async load(signal: AbortSignal, quiet = false): Promise<void> {
    if (!quiet) {
      this.loading = true
      this.options.changed()
    }
    try {
      const sessions = await this.options.listSessions(signal)
      const branch = singleLine(this.options.branch() ?? '') || '—'
      // A status that cannot be read leaves the list as it was: the rows still resume.
      const statuses = await this.options.statuses?.(sessions.map(session => session.id), signal).catch(() => [] as SessionStatusEntry[]) ?? []
      const statusById = new Map(statuses.map(entry => [entry.nativeSessionId, entry]))
      this.statusByPath.clear()
      this.titleByPath.clear()
      const rows = await Promise.all(sessions.map(async session => {
        let bytes: number | undefined
        try { bytes = (await stat(session.path)).size }
        catch { /* A removed or unreadable file remains selectable and shows an unknown size. */ }
        const title = session.name?.trim() || session.firstMessage.trim() || session.id
        const project = displayProjectName(session.cwd || this.options.cwd())
        const modified = formatSessionRelativeTime(session.modified)
        const subtitle = `${modified} · ${project}:${branch} · ${formatSessionSize(bytes)}`
        const status = statusById.get(session.id)
        if (status) this.statusByPath.set(session.path, status)
        this.titleByPath.set(session.path, singleLine(title))
        const badge = sessionStatusBadge(status)
        return {
          id: session.path,
          label: singleLine(title),
          subtitle,
          ...(badge ? { detail: badge.text, tone: badge.tone } : {}),
          searchText: `${title} ${session.firstMessage} ${session.id} ${subtitle}${badge ? ` ${badge.text}` : ''}`,
          data: session.path
        } satisfies ListRow<string>
      }))
      if (this.disposed || signal.aborted) return
      this.list.setRows(rows)
      this.error = undefined
    } catch (error) {
      if (!this.disposed && !signal.aborted) this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.loaded = true
      this.loading = false
      if (!this.disposed) this.options.changed()
    }
  }

  /** Ctrl+P pauses the selected session's reply; Ctrl+E twice ends the session. */
  private key(data: string, row: ListRow<string> | undefined): boolean {
    const pause = Boolean(this.options.pause) && matchesKey(data, 'ctrl+p')
    const end = Boolean(this.options.end) && matchesKey(data, 'ctrl+e')
    const armed = this.ending
    this.notice = undefined
    if (!pause && !end) {
      // Any other key, including one that types in the search, withdraws a pending end.
      if (armed) { this.ending = undefined; this.options.changed() }
      return false
    }
    this.ending = undefined
    const status = row?.data ? this.statusByPath.get(row.data) : undefined
    if (pause) {
      if (!status?.activeRunId) this.say('Nothing is running in this session.')
      else void this.act(row!.data!, status, 'pause')
    } else if (!status?.live) {
      this.say('This session is not open.')
    } else if (armed === row?.data) {
      void this.act(row!.data!, status, 'end')
    } else {
      this.ending = row!.data
    }
    this.options.changed()
    return true
  }

  private say(message: string): void {
    this.notice = message
    this.options.changed()
  }

  private async act(path: string, status: SessionStatusEntry, action: 'pause' | 'end'): Promise<void> {
    const title = this.titleByPath.get(path) ?? path
    try {
      await (action === 'pause' ? this.options.pause : this.options.end)?.(status)
      if (this.disposed) return
      this.notice = action === 'pause' ? `Paused “${title}”. Enter continues it.` : `Ended “${title}”.`
    } catch (error) {
      if (this.disposed) return
      this.notice = error instanceof Error ? error.message : String(error)
    }
    this.options.changed()
    // The reply settles a moment after the interrupt; reading again shows it paused.
    if (!this.disposed) await this.load((this.abort ??= new AbortController()).signal, true)
  }

  handleInput(data: string): boolean {
    if (!this.list.handleInput(data)) return false
    this.options.changed()
    return true
  }

  handleMouse(event: TerminalMouseInput): TuiMouseEventResult | undefined {
    const result = this.list.handleMouse(event)
    if (result?.render) this.options.changed()
    return result
  }

  render(width: number, rows: number): string[] {
    if (width < 1 || rows < 1) return []
    const theme = this.options.theme()
    if (this.error) return [theme.fg('error', `Could not read saved sessions: ${safe(this.error)}`)]
    if (this.loading || !this.loaded) return [theme.fg('dim', 'Loading saved sessions…')]
    return this.list.render(width, rows)
  }
}

