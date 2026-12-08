/**
 * The Changes page (`/changes [scope] [path…]`): what changed in this session's folder, in one of
 * three scopes (uncommitted, the last turn, the branch). A file opens its unified diff; `c` comments on
 * the line under the cursor and `s` sends every comment as one message (specs/changes, changes-07).
 */
import type { Theme } from '@earendil-works/pi-coding-agent'
import { truncateToWidth } from '@earendil-works/pi-tui'

import type { ReviewComment } from '../../../sessions/contracts'
import type { ChangesDiff, ChangesStatus, DiffLine, Unavailable } from '../../../changes/service'
import { withReviewComments } from '../../../changes/reviewComments'
import type { TabInfo } from '../chrome'
import type { TerminalPage } from '../page'

export type ChangesPageScope = 'uncommitted' | 'turn' | 'branch'
export interface ChangesSelection { scope: ChangesPageScope; paths: string[]; turnId?: string }

export interface ChangesPageOptions {
  theme(): Theme
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  ui: { notify(message: string, type?: 'info' | 'warning' | 'error'): void; input(title: string, placeholder?: string): Promise<string | undefined> }
  /** Sends text as the person's next message. */
  send(text: string): Promise<void>
  changed(): void
  close?(): void
  scope?: ChangesPageScope
  paths?: string[]
  turnId?: string
}

const TABS: Record<ChangesPageScope, TabInfo> = {
  uncommitted: { id: 'uncommitted', title: 'Uncommitted' },
  turn: { id: 'turn', title: 'Last turn' },
  branch: { id: 'branch', title: 'Branch' }
}
const UNAVAILABLE: Record<string, string> = { 'not-git': 'Not a git folder.', 'no-base': 'No base branch to compare with.', 'no-snapshot': 'This turn has no snapshot.' }

/** Parses `/changes [scope] [path…]`. */
export function changesArguments(argument: string): { scope: ChangesPageScope; paths: string[] } {
  const words = argument.trim().split(/\s+/u).filter(Boolean)
  const first = words[0]
  const scope: ChangesPageScope = first === 'turn' || first === 'branch' || first === 'uncommitted' ? first : 'uncommitted'
  return { scope, paths: scope === first ? words.slice(1) : words }
}

export class ChangesPage implements TerminalPage {
  presentation = 'fullscreen' as const
  ownsNavigation = true
  focused = true
  private scope: ChangesPageScope
  private readonly paths: string[]
  private status: ChangesStatus | Unavailable | undefined
  private error: string | undefined
  private index = 0
  private diff: { path: string; diff: ChangesDiff; lines: Array<DiffLine & { header?: string }>; cursor: number } | null = null
  private readonly comments: ReviewComment[] = []

  constructor(private readonly options: ChangesPageOptions) {
    this.scope = options.scope ?? 'uncommitted'
    this.paths = options.paths ?? []
  }

  activate(): void { void this.reload() }
  tabs(): readonly TabInfo[] { return [TABS.uncommitted, TABS.turn, TABS.branch] }
  activeTab(): string { return this.scope }
  title(): string { return 'Changes' }
  meta(): string | undefined { return this.comments.length ? `${this.comments.length} comment${this.comments.length === 1 ? '' : 's'}` : undefined }
  selectTab(id: string): void { if (id in TABS) void this.switchScope(id as ChangesPageScope) }
  hint(): string {
    return this.diff
      ? '↑↓ line · c comment · s send comments · esc files'
      : '↑↓ file · enter diff · u uncommitted · t last turn · b branch · s send comments · esc close'
  }

  /** The comments waiting to be sent. */
  pending(): readonly ReviewComment[] { return this.comments }

  private targetScope() {
    return this.scope === 'turn' && this.options.turnId ? { turn: this.options.turnId } : this.scope
  }

  async reload(): Promise<void> {
    try {
      this.status = await this.options.call<ChangesStatus | Unavailable>('terminal.changes.status', { scope: this.targetScope(), ...(this.paths.length ? { paths: this.paths } : {}) })
      this.error = undefined
      this.index = Math.min(this.index, Math.max(0, this.files().length - 1))
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    }
    this.options.changed()
  }

  private files() { return this.status && 'files' in this.status ? this.status.files : [] }

  async switchScope(scope: ChangesPageScope): Promise<void> {
    this.scope = scope
    this.diff = null
    this.index = 0
    await this.reload()
  }

  async openFile(index = this.index): Promise<void> {
    const file = this.files()[index]
    if (!file) return
    const diff = await this.options.call<ChangesDiff | Unavailable>('terminal.changes.diff', { scope: this.targetScope(), path: file.path })
    if ('unavailable' in diff) { this.options.ui.notify(UNAVAILABLE[diff.unavailable] ?? diff.unavailable, 'warning'); return }
    const lines: Array<DiffLine & { header?: string }> = []
    for (const hunk of diff.hunks) {
      lines.push({ kind: 'context', text: '', header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@` })
      lines.push(...hunk.lines)
    }
    const first = lines.findIndex(line => !line.header)
    this.diff = { path: file.path, diff, lines, cursor: Math.max(0, first) }
    this.options.changed()
  }

  /** Comments on the line under the cursor. */
  async comment(text?: string): Promise<boolean> {
    const diff = this.diff
    const line = diff?.lines[diff.cursor]
    if (!diff || !line || line.header) return false
    const body = (text ?? await this.options.ui.input(`Comment on ${diff.path}:${line.newLine ?? line.oldLine}`, 'What should change?'))?.trim()
    if (!body) return false
    const side = line.kind === 'remove' ? 'old' : 'new'
    const number = (side === 'old' ? line.oldLine : line.newLine) ?? 1
    const scope: ReviewComment['scope'] = this.scope === 'turn' && this.status && 'scope' in this.status && typeof this.status.scope === 'object' ? this.status.scope : this.scope === 'branch' ? 'branch' : 'uncommitted'
    this.comments.push({ path: diff.path, scope, side, line: number, quote: line.text, text: body })
    this.options.changed()
    return true
  }

  /** Sends every comment as one message, then clears them. */
  async send(): Promise<boolean> {
    if (!this.comments.length) { this.options.ui.notify('No comments to send. Open a file and press c on a line.', 'info'); return false }
    const text = withReviewComments('', this.comments)
    await this.options.send(text)
    this.comments.length = 0
    this.options.close?.()
    return true
  }

  handleInput(data: string): boolean {
    if (data === 's') { void this.send(); return true }
    if (this.diff) {
      if (data === '\x1b') { this.diff = null; this.options.changed(); return true }
      if (data === '\x1b[A' || data === 'k') { this.moveCursor(-1); return true }
      if (data === '\x1b[B' || data === 'j') { this.moveCursor(1); return true }
      if (data === 'c') { void this.comment(); return true }
      return true
    }
    if (data === '\x1b') { this.options.close?.(); return true }
    if (data === 'u' || data === 't' || data === 'b') { void this.switchScope(data === 'u' ? 'uncommitted' : data === 't' ? 'turn' : 'branch'); return true }
    if (data === '\x1b[A' || data === 'k') { this.index = Math.max(0, this.index - 1); this.options.changed(); return true }
    if (data === '\x1b[B' || data === 'j') { this.index = Math.min(Math.max(0, this.files().length - 1), this.index + 1); this.options.changed(); return true }
    if (data === '\r' || data === '\n') { void this.openFile(); return true }
    return false
  }

  private moveCursor(step: number): void {
    const diff = this.diff
    if (!diff) return
    let next = diff.cursor
    do { next += step } while (next >= 0 && next < diff.lines.length && diff.lines[next]?.header)
    if (next >= 0 && next < diff.lines.length) diff.cursor = next
    this.options.changed()
  }

  render(width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (this.error) return [theme.fg('error', `Could not read changes: ${this.error}`)]
    if (!this.status) return [theme.fg('dim', 'Reading changes…')]
    if ('unavailable' in this.status) return [theme.fg('dim', UNAVAILABLE[this.status.unavailable] ?? this.status.unavailable)]
    const fit = (line: string) => truncateToWidth(line, width, '')
    if (this.diff) {
      const diff = this.diff
      const head = [theme.fg('accent', diff.path), diff.diff.board?.frames.length ? theme.fg('dim', `Frames: ${diff.diff.board.frames.map(frame => `${frame.name} (${frame.kind})`).join(', ')}`) : '']
        .filter(Boolean)
      if (diff.diff.binary) return [...head, theme.fg('dim', 'Binary file: no text diff.')].map(fit)
      if (diff.diff.truncated && !diff.lines.length) return [...head, theme.fg('dim', 'This file is too large to show.')].map(fit)
      const space = Math.max(1, rows - head.length)
      const start = Math.max(0, Math.min(diff.cursor - Math.floor(space / 2), diff.lines.length - space))
      const body = diff.lines.slice(start, start + space).map((line, offset) => {
        const at = start + offset
        if (line.header) return theme.fg('dim', line.header)
        const number = `${String(line.oldLine ?? '').padStart(4)} ${String(line.newLine ?? '').padStart(4)}`
        const mark = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '
        const commented = this.comments.some(comment => comment.path === diff.path && comment.line === (line.kind === 'remove' ? line.oldLine : line.newLine))
        const text = `${at === diff.cursor ? '›' : ' '}${commented ? '•' : ' '}${number} ${mark} ${line.text}`
        return line.kind === 'add' ? theme.fg('success', text) : line.kind === 'remove' ? theme.fg('error', text) : text
      })
      return [...head, ...body].map(fit)
    }
    const files = this.status.files
    const total = files.reduce((sum, file) => ({ add: sum.add + file.additions, del: sum.del + file.deletions }), { add: 0, del: 0 })
    const header = theme.fg('dim', `${files.length} file${files.length === 1 ? '' : 's'} changed (+${total.add} −${total.del})${this.status.since ? ' · since the turn started' : ''}${this.paths.length ? ` · ${this.paths.join(' ')}` : ''}`)
    if (!files.length) return [header, '', theme.fg('dim', 'No changes.')].map(fit)
    const list = files.map((file, index) => {
      const line = `${index === this.index ? '›' : ' '} ${file.status.padEnd(9)} ${file.path}${file.oldPath ? ` ← ${file.oldPath}` : ''}  ${file.binary ? 'binary' : `+${file.additions} −${file.deletions}`}`
      return index === this.index ? theme.fg('accent', line) : line
    })
    return [header, '', ...list].slice(0, rows).map(fit)
  }
}
