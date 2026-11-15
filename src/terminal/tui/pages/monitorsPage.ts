import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

import type { MonitorSnapshot } from '../../../monitor/monitors'
import { CHROME_PAD, padded, type TabInfo } from '../chrome'
import { statusMark } from '../glyphs'
import { FilterList, type ListRow, type RowTone } from '../list'
import type { TerminalPage } from '../page'
import { formatWorkingDuration, getWorkingSpinnerFrames, SPINNER_INTERVAL_MS, spinnerFrameAt } from '../workingStatus'

export interface MonitorsPageOptions {
  theme(): Theme
  snapshot(): readonly MonitorSnapshot[]
  stop?(monitorId: string): Promise<unknown>
  changed(): void
  now?(): number
}

const TABS = [{ id: 'monitors', title: 'Monitors' }] as const

function clean(value: string): string {
  return stripTerminalSequences(value).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
}

function monitorElapsed(item: MonitorSnapshot, now: number): string {
  const started = Date.parse(item.startedAt)
  if (!Number.isFinite(started)) return '0s'
  return formatWorkingDuration(Math.max(0, now - started))
}

function statusTag(item: MonitorSnapshot): string {
  if (item.parked) return 'paused'
  if (item.status === 'running') return 'running'
  if (item.exitCode === 0) return 'completed'
  if (item.reason === 'stopped') return 'stopped'
  if (item.reason === 'timeout') return 'timed out'
  return 'failed'
}

function statusGlyph(item: MonitorSnapshot, now: number): string {
  if (item.parked) return '⏸'
  if (item.status === 'running') {
    const started = Date.parse(item.startedAt)
    return spinnerFrameAt(now - (Number.isFinite(started) ? started : now), getWorkingSpinnerFrames(process.env.TERM), SPINNER_INTERVAL_MS)
  }
  if (item.exitCode === 0) return statusMark('done').char
  if (item.reason === 'stopped' || item.reason === 'timeout') return statusMark('stopped').char
  return statusMark('failed').char
}

function statusTone(item: MonitorSnapshot): RowTone {
  if (item.parked) return 'muted'
  if (item.status === 'running') return 'warning'
  if (item.exitCode === 0) return 'success'
  if (item.reason === 'stopped' || item.reason === 'timeout') return 'muted'
  return 'error'
}

function rowSubtitle(item: MonitorSnapshot, width: number, now: number): string {
  const available = Math.max(1, width - 2)
  const parts = [
    `$ ${clean(item.command)}`,
    item.match ? `match /${clean(item.match)}/` : '',
    monitorElapsed(item, now)
  ].filter(Boolean)
  return truncateToWidth(parts.join(' · '), available, '…')
}

export class MonitorsPage implements TerminalPage {
  presentation = 'fullscreen' as const
  private readonly list: FilterList<MonitorSnapshot>

  constructor(private readonly options: MonitorsPageOptions) {
    this.list = new FilterList({
      theme: options.theme,
      search: 'always',
      rowGap: 1,
      empty: 'No background monitors have started in the latest run',
      onKey: (data, row) => {
        if ((matchesKey(data, 'ctrl+x') || matchesKey(data, 'ctrl+c')) && row?.data?.status === 'running' && this.options.stop) {
          void this.options.stop(row.data.monitorId).then(() => this.options.changed())
          return true
        }
        return false
      }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  private summary?: string
  meta(): string | undefined { return this.summary }
  tabs(): readonly TabInfo[] { return TABS }
  activeTab(): string { return 'monitors' }
  hint(): string { return '↑↓ select · type to search · ctrl+x stop monitor' }

  private rows(width = 80, now = this.options.now?.() ?? Date.now()): ListRow<MonitorSnapshot>[] {
    const ordered = [...this.options.snapshot()].sort((left, right) => {
      const leftRank = left.parked ? 2 : left.status === 'running' ? 1 : 0
      const rightRank = right.parked ? 2 : right.status === 'running' ? 1 : 0
      return rightRank - leftRank || left.startedAt.localeCompare(right.startedAt) || left.monitorId.localeCompare(right.monitorId)
    })
    return ordered.map((item) => {
      const tag = statusTag(item)
      const title = clean(item.title) || clean(item.command) || 'Monitor'
      const glyph = statusGlyph(item, now)
      const tone = statusTone(item)
      const labelParts = [
        { text: `${glyph} `, tone },
        { text: tag, tone },
        { text: `  ${title}` }
      ]
      return {
        id: item.monitorId,
        label: labelParts.map((part) => part.text).join(''),
        labelParts,
        subtitle: rowSubtitle(item, width, now),
        searchText: `${tag} ${title} ${item.command} ${item.match ?? ''} ${item.lastLine ?? ''}`,
        data: item
      }
    })
  }

  render(width: number, rows: number): string[] {
    const now = this.options.now?.() ?? Date.now()
    const items = this.rows(width, now)
    this.list.setRows(items)
    const active = items.filter((item) => item.data?.status === 'running').length
    const selected = this.list.selected?.data
    this.summary = `${active} active · ${items.length} total`
    const bodyRows = Math.max(0, rows - 4)
    const listRows = Math.max(1, Math.min(this.list.height, Math.floor(bodyRows * 0.55)))
    const output = [...this.list.render(width, listRows), '']
    if (selected) {
      const theme = this.options.theme()
      const detailIndent = ' '.repeat(CHROME_PAD * 2)
      const detailLines = (text: string) => wrapTextWithAnsi(theme.fg('text', clean(text)), Math.max(1, width - detailIndent.length))
        .map((line) => `${detailIndent}${line}`)
      output.push('')
      output.push(padded(theme.fg('accent', 'Command'), width))
      output.push(...detailLines(selected.command))
      const waitDetail = selected.parked
        ? `paused (0 tok/s) · waiting for ${selected.match ? `match /${clean(selected.match)}/` : 'exit'}`
        : statusTag(selected)
      const statusFields = [
        waitDetail,
        selected.exitCode !== null ? `exit ${selected.exitCode}` : '',
        selected.match && !selected.parked ? `match /${clean(selected.match)}/` : '',
        monitorElapsed(selected, now)
      ].filter(Boolean)
      output.push(padded(theme.fg('muted', `Status: ${statusFields.join(' · ')}`), width))
      output.push(padded(theme.fg('accent', 'Recent output'), width))
      const recent = selected.lines?.length ? selected.lines.slice(-6) : selected.lastLine ? [selected.lastLine] : []
      if (recent.length) {
        for (const line of recent) output.push(...detailLines(line))
      } else {
        output.push(padded(`${' '.repeat(CHROME_PAD)}${theme.fg('muted', 'No output yet.')}`, width))
      }
    } else {
      output.push(padded(this.options.theme().fg('muted', 'The selected monitor’s command, status and output tail appear here.'), width))
    }
    return output.slice(0, Math.max(0, rows)).map((line) => truncateToWidth(line, width, ''))
  }

  handleInput(data: string): boolean {
    this.list.setRows(this.rows())
    if (matchesKey(data, 'enter')) return this.list.handleInput(data)
    if (this.list.handleInput(data)) {
      this.options.changed()
      return true
    }
    return false
  }
}
