import { stripTerminalSequences, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

import type { MonitorSnapshot } from '../../monitor/monitors'
import { statusMark } from '../tui/glyphs'
import { getWorkingSpinnerFrames } from '../tui/workingStatus'

const MAX_VISIBLE_ROWS = 3
const GAP = '  '

export type MonitorTone = 'success' | 'warning' | 'error' | 'muted' | 'accent'

export interface MonitorRowView {
  id: string
  mark: string
  tone: MonitorTone
  tag: string
  title: string
  command: string
  detail: string | null
  parked: boolean
  status: 'running' | 'ended'
}

export interface MonitorsRosterView {
  rows: MonitorRowView[]
  overflow: string | null
}

export interface MonitorBadgeView {
  count: number
  label: string
  paused: boolean
}

export function monitorBadge(items: readonly MonitorSnapshot[] | undefined): MonitorBadgeView | null {
  if (!items?.length) return null
  const running = items.filter((item) => item.status === 'running')
  if (!running.length) return null
  const count = running.length
  return {
    count,
    label: count === 1 ? '1 Monitor' : `${count} Monitors`,
    paused: running.some((item) => item.parked)
  }
}

function cut(text: string, width: number): string {
  return stripTerminalSequences(truncateToWidth(text, width, '…'))
}

function safe(text: string): string {
  return stripTerminalSequences(text).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
}

function mark(item: MonitorSnapshot, frame: string): { mark: string; tone: MonitorTone; tag: string } {
  if (item.parked) {
    return { mark: '⏸', tone: 'accent', tag: 'paused' }
  }
  if (item.status === 'running') {
    return { mark: frame, tone: 'warning', tag: 'monitor' }
  }
  if (item.exitCode === 0) {
    return { mark: statusMark('done').char, tone: 'success', tag: 'ended' }
  }
  if (item.reason === 'stopped') {
    return { mark: statusMark('stopped').char, tone: 'muted', tag: 'stopped' }
  }
  if (item.reason === 'timeout') {
    return { mark: statusMark('stopped').char, tone: 'muted', tag: 'timed out' }
  }
  return { mark: statusMark('failed').char, tone: 'error', tag: 'failed' }
}

export function monitorsRoster(items: readonly MonitorSnapshot[], width: number, frame: string = getWorkingSpinnerFrames()[0] ?? ''): MonitorsRosterView | null {
  if (!items.length || width < 1) return null

  // Parked first, then running, then ended
  const ordered = [...items].sort((left, right) => {
    const leftWeight = left.parked ? 2 : left.status === 'running' ? 1 : 0
    const rightWeight = right.parked ? 2 : right.status === 'running' ? 1 : 0
    return rightWeight - leftWeight || left.startedAt.localeCompare(right.startedAt) || left.monitorId.localeCompare(right.monitorId)
  })

  const rows = ordered.slice(0, MAX_VISIBLE_ROWS).map((item): MonitorRowView => {
    const status = mark(item, frame)
    const tag = status.tag
    const title = safe(item.title) || safe(item.command) || 'Monitor'
    const command = safe(item.command)
    const rawDetail = item.lastLine
      ? safe(item.lastLine)
      : item.parked
        ? `waiting for ${item.match ? `match: ${item.match}` : 'exit'}`
        : command
    const used = 2 + visibleWidth(tag) + GAP.length + visibleWidth(title) + GAP.length
    const detail = cut(rawDetail, Math.max(1, width - used))
    return {
      id: item.monitorId,
      mark: status.mark,
      tone: status.tone,
      tag,
      title: cut(title, Math.max(1, Math.min(28, width - 4))),
      command: cut(command, Math.max(1, Math.min(40, width - 4))),
      detail: detail || null,
      parked: item.parked,
      status: item.status
    }
  })

  const overflow = ordered.length - rows.length
  return { rows, overflow: overflow > 0 ? cut(`+${overflow} more monitors`, width) : null }
}

export function monitorRowText(row: MonitorRowView): string {
  return [`${row.mark} ${row.tag}`, row.title, row.detail].filter(Boolean).join(GAP)
}
