// The shared artifact store in one full-screen page: every document, deck, sheet, design, data
// card, whiteboard and web page, readable as text. Enter opens the actions for one artifact; a
// text content file is edited in the person's own editor and saved as a new revision.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

import { ARTIFACT_TYPE_NAMES, type ArtifactComment, type ArtifactExport, type ArtifactRead, type ArtifactRecord, type ArtifactType } from '../../../artifacts/contracts'
import type { ShareView } from '../../../artifacts/share/service'
import type { TabInfo } from '../chrome'
import { FilterList, type ListRow } from '../list'
import type { TerminalPage } from '../page'
import { qrLines } from '../qr'

export interface ArtifactTypeInfo {
  type: ArtifactType
  label: string
  purpose: string
  main: string
  exports: { id: string; label: string; extension: string }[]
}

/** One row: an artifact. */
export type ArtifactsPageEntry = Pick<ArtifactRecord, 'id' | 'type' | 'title' | 'preview' | 'openComments' | 'revision' | 'updatedAt'> & { sharedWith?: string[] }

export interface ArtifactsPageOptions {
  theme(): Theme
  call: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  changed(): void
  showText(title: string, text: string): Promise<void>
  ui: {
    select(title: string, options: string[]): Promise<string | undefined>
    confirm(title: string, message: string): Promise<boolean>
    input(title: string, placeholder?: string): Promise<string | undefined>
    notify(text: string, level?: 'info' | 'warning' | 'error'): void
  }
  /** Opens a file in the person's editor and resolves once it closes. */
  edit?(path: string): Promise<void>
  cwd(): string
  initialQuery?: string
}

const ACTIONS = { read: 'Read', share: 'Share on network', stopShare: 'Stop sharing', edit: 'Edit a file in your editor', layouts: 'Slide layouts and themes', convert: 'Preview legacy slide conversion', comments: 'Comments', comment: 'Add a comment', export: 'Export', rename: 'Rename', duplicate: 'Duplicate', remove: 'Remove' } as const
const NEW_TAB = 'new'

function clean(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
}

const shared = (entry: ArtifactsPageEntry): boolean => Boolean(entry.sharedWith?.some((link) => link.startsWith('link:')))

export function formatComments(comments: readonly ArtifactComment[]): string {
  const roots = comments.filter((comment) => comment.threadId === null)
  if (!roots.length) return 'No comments.'
  return roots.map((root) => {
    const where = root.anchor ? [root.anchor.path, root.anchor.target, root.anchor.quote ? `"${clean(root.anchor.quote).slice(0, 160)}"` : ''].filter(Boolean).join(' · ') : ''
    const lines = [`${root.resolved ? '✓' : '●'} ${root.author.kind === 'agent' ? 'Agent' : 'You'} · ${root.createdAt.slice(0, 16).replace('T', ' ')}${where ? ` · ${where}` : ''}`, `  ${root.text}`]
    for (const reply of comments.filter((comment) => comment.threadId === root.id)) lines.push(`    ↳ ${reply.author.kind === 'agent' ? 'Agent' : 'You'}: ${reply.text}`)
    return lines.join('\n')
  }).join('\n\n')
}

export class ArtifactsPage implements TerminalPage {
  readonly presentation = 'fullscreen' as const
  private readonly list: FilterList<ArtifactsPageEntry>
  private artifacts: ArtifactsPageEntry[] = []
  private types: ArtifactTypeInfo[] = []
  private filter: ArtifactType | 'all' = 'all'
  private error: string | null = null
  private loading = false
  /** The share link being shown, in place of the list. */
  private sharing: { entry: ArtifactsPageEntry; share: ShareView } | null = null

  constructor(private readonly options: ArtifactsPageOptions) {
    this.list = new FilterList<ArtifactsPageEntry>({
      theme: options.theme,
      search: 'always',
      rowGap: 0,
      empty: 'No artifacts yet. Press ctrl+n to make one, or ask the agent for a document, deck, sheet or page.',
      onActivate: (row) => { if (row.data) void this.attempt(() => this.actions(row.data!)) },
      onKey: (data, row) => {
        if (matchesKey(data, 'ctrl+n')) { void this.attempt(() => this.create()); return true }
        if (matchesKey(data, 'ctrl+d') && row?.data) { void this.attempt(() => this.remove(row.data!)); return true }
        if (matchesKey(data, 'ctrl+r')) { void this.load(); return true }
        if (matchesKey(data, 'tab')) { this.cycle(1); return true }
        if (matchesKey(data, 'shift+tab')) { this.cycle(-1); return true }
        return false
      }
    })
    if (options.initialQuery) this.list.setQuery(options.initialQuery)
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  tabs(): readonly TabInfo[] {
    return [{ id: 'all', title: 'All' }, ...ARTIFACT_TYPE_NAMES.map((type) => ({ id: type, title: this.label(type) }))]
  }
  activeTab(): string { return this.filter }
  meta(): string | undefined { return this.artifacts.length ? `${this.artifacts.length} saved` : undefined }
  hint(): string {
    if (this.sharing) return 's stop sharing · enter back'
    return '↑↓ select · type to search · tab type · enter actions · ctrl+n new · ctrl+d remove · ctrl+r refresh'
  }

  activate(): void {
    if (!this.artifacts.length && !this.loading) void this.load()
  }

  private label(type: ArtifactType): string {
    return this.types.find((entry) => entry.type === type)?.label ?? type
  }

  private cycle(step: number): void {
    const order: (ArtifactType | 'all')[] = ['all', ...ARTIFACT_TYPE_NAMES]
    this.filter = order[(order.indexOf(this.filter) + step + order.length) % order.length]!
    this.options.changed()
  }

  private rows(): ListRow<ArtifactsPageEntry>[] {
    return this.artifacts.filter((entry) => this.filter === 'all' || entry.type === this.filter).map((entry) => ({
      id: entry.id,
      label: `${entry.updatedAt.slice(0, 10)}  ${entry.title}`,
      detail: `${this.label(entry.type)}${shared(entry) ? ' · Shared' : ''}`,
      subtitle: [entry.openComments ? `${entry.openComments} open comment${entry.openComments === 1 ? '' : 's'}` : '', clean(entry.preview).slice(0, 160)].filter(Boolean).join(' · '),
      searchText: `${entry.title} ${entry.type} ${entry.preview} ${entry.id}`,
      data: entry
    }))
  }

  private async load(): Promise<void> {
    this.loading = true
    this.error = null
    this.options.changed()
    try {
      if (!this.types.length) this.types = await this.options.call<ArtifactTypeInfo[]>('terminal.artifacts.types')
      this.artifacts = await this.options.call<ArtifactsPageEntry[]>('terminal.artifacts.list', {})
      this.list.setRows(this.rows())
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.loading = false
      this.options.changed()
    }
  }

  private async attempt(work: () => Promise<void>): Promise<void> {
    try {
      await work()
    } catch (error) {
      this.options.ui.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  private async create(): Promise<void> {
    const labels = this.types.map((entry) => `${entry.label} · ${entry.purpose}`)
    const chosen = await this.options.ui.select('Make something new', labels)
    const type = this.types[labels.indexOf(chosen ?? NEW_TAB)]
    if (!type) return
    const title = (await this.options.ui.input(`${type.label} title`, 'Untitled'))?.trim()
    if (!title) return
    const record = await this.options.call<ArtifactRecord>('terminal.artifacts.create', { type: type.type, title })
    this.options.ui.notify(`Created ${type.label} "${record.title}".`, 'info')
    await this.load()
  }

  private async actions(entry: ArtifactsPageEntry): Promise<void> {
    const choice = await this.options.ui.select(`${entry.title} · ${this.label(entry.type)}`, [ACTIONS.read, ACTIONS.share, ...(shared(entry) ? [ACTIONS.stopShare] : []), ...(this.options.edit ? [ACTIONS.edit] : []), ...(entry.type === 'slides' ? [ACTIONS.layouts, ACTIONS.convert] : []), ACTIONS.comments, ACTIONS.comment, ACTIONS.export, ACTIONS.rename, ACTIONS.duplicate, ACTIONS.remove])
    if (choice === ACTIONS.read) {
      const digest = await this.options.call<{ text: string }>('terminal.artifacts.digest', { id: entry.id })
      await this.options.showText(entry.title, digest.text || '(empty)')
    } else if (choice === ACTIONS.share) {
      await this.share(entry)
    } else if (choice === ACTIONS.stopShare) {
      await this.stopSharing(entry)
    } else if (choice === ACTIONS.edit) {
      await this.edit(entry)
    } else if (choice === ACTIONS.layouts) {
      const discovery = await this.options.call<{ format: string }>('terminal.artifacts.slides.discovery')
      await this.options.showText('Slide layouts and themes', discovery.format)
    } else if (choice === ACTIONS.convert) {
      const preview = await this.options.call<{ revision: string; deck: unknown; remove: string[]; warnings: string[] }>('terminal.artifacts.slides.previewConversion', { id: entry.id })
      await this.options.showText('Conversion preview', `${preview.warnings.join('\n\n')}\n\n${JSON.stringify(preview.deck, null, 2)}`)
      if (!await this.options.ui.confirm('Save converted deck?', 'This replaces the current deck with the text-only proposal and creates a separate legacy copy.')) return
      const original = await this.options.call<ArtifactRead>('terminal.artifacts.read', { id: entry.id, revision: preview.revision })
      await this.options.call('terminal.artifacts.create', { type: 'slides', title: `${entry.title} (legacy copy)`, files: original.files.map((file) => file.text !== null ? { path: file.path, text: file.text } : { path: file.path, data: file.data ?? '' }) })
      await this.options.call('terminal.artifacts.update', { id: entry.id, files: [{ path: 'deck.json', text: `${JSON.stringify(preview.deck, null, 2)}\n` }], remove: preview.remove, expectedRevision: preview.revision, message: 'Convert legacy slides to structured text' })
      this.options.ui.notify('Saved converted deck as a new revision.', 'info')
      await this.load()
    } else if (choice === ACTIONS.comments) {
      await this.options.showText(`Comments · ${entry.title}`, formatComments(await this.options.call<ArtifactComment[]>('terminal.artifacts.comments.list', { id: entry.id })))
    } else if (choice === ACTIONS.comment) {
      const text = (await this.options.ui.input('Comment', 'What should change?'))?.trim()
      if (!text) return
      await this.options.call('terminal.artifacts.comments.add', { id: entry.id, text })
      await this.load()
    } else if (choice === ACTIONS.export) {
      await this.export(entry)
    } else if (choice === ACTIONS.rename) {
      const title = (await this.options.ui.input('Title', entry.title))?.trim()
      if (!title || title === entry.title) return
      await this.options.call('terminal.artifacts.rename', { id: entry.id, title })
      await this.load()
    } else if (choice === ACTIONS.duplicate) {
      await this.options.call('terminal.artifacts.duplicate', { id: entry.id })
      await this.load()
    } else if (choice === ACTIONS.remove) {
      await this.remove(entry)
    }
  }

  /** Shows the artifact's share link and QR code, making the link first if it has none. */
  private async share(entry: ArtifactsPageEntry): Promise<void> {
    const existing = (await this.options.call<ShareView[]>('terminal.artifacts.share.list', { id: entry.id })).find((share) => share.url)
    const share = existing ?? await this.options.call<ShareView>('terminal.artifacts.share.create', { id: entry.id })
    this.sharing = { entry, share }
    await this.load()
  }

  private async stopSharing(entry: ArtifactsPageEntry): Promise<void> {
    const shares = await this.options.call<ShareView[]>('terminal.artifacts.share.list', { id: entry.id })
    if (!shares.length) return
    if (!await this.options.ui.confirm(`Stop sharing ${entry.title}?`, shares.length === 1 ? 'Its link stops working at once.' : `Its ${shares.length} links stop working at once.`)) return
    for (const share of shares) await this.options.call('terminal.artifacts.share.stop', { shareId: share.shareId })
    if (this.sharing?.entry.id === entry.id) this.sharing = null
    this.options.ui.notify(`Stopped sharing ${entry.title}.`, 'info')
    await this.load()
  }

  private renderShare(width: number, rows: number): string[] {
    const theme = this.options.theme()
    const { entry, share } = this.sharing!
    const lines: string[] = [theme.bold(`Sharing ${clean(entry.title)}`)]
    lines.push(theme.fg('dim', share.interface === 'tailscale'
      ? 'Scan with a phone or iPad on the same Tailscale network, or open this link on it:'
      : 'Scan with a phone or iPad on the same Wi-Fi, or open this link on it:'))
    lines.push(share.url ? theme.fg('accent', share.url) : theme.fg('warning', 'No address of this kind right now. Join the network again to serve the link.'))
    lines.push(theme.fg('dim', share.interface === 'tailscale'
      ? 'Anyone on this network with the link can open it.'
      : 'Anyone on this network with the link can open it. On Wi-Fi the link is not encrypted; Tailscale is.'))
    if (share.url) {
      const qr = qrLines(share.url)
      const qrWidth = visibleWidth(qr[0] ?? '')
      if (qr.length <= rows - lines.length - 1 && qrWidth <= width) {
        lines.push('')
        const pad = ' '.repeat(Math.max(0, Math.floor((width - qrWidth) / 2)))
        for (const line of qr) lines.push(pad + line)
      } else lines.push('', theme.fg('dim', 'Make the terminal larger to show the QR code.'))
    }
    return lines.slice(0, Math.max(0, rows)).map((line) => truncateToWidth(line, width, ''))
  }

  private async edit(entry: ArtifactsPageEntry): Promise<void> {
    if (!this.options.edit) return
    const read = await this.options.call<ArtifactRead>('terminal.artifacts.read', { id: entry.id })
    const text = read.files.filter((file) => file.text !== null)
    if (!text.length) throw new Error('This artifact has no text file to edit.')
    const path = text.length === 1 ? text[0]!.path : await this.options.ui.select('Which file?', text.map((file) => file.path))
    const file = text.find((candidate) => candidate.path === path)
    if (!file) return
    const folder = mkdtempSync(join(tmpdir(), 'xagent-artifact-'))
    const target = join(folder, basename(file.path))
    let keep = false
    try {
      writeFileSync(target, file.text ?? '')
      await this.options.edit(target)
      const next = readFileSync(target, 'utf8')
      if (next === file.text) {
        this.options.ui.notify('No change.', 'info')
        return
      }
      await this.options.call('terminal.artifacts.update', { id: entry.id, files: [{ path: file.path, text: next }], expectedRevision: read.revision, message: `Edited ${file.path} in the terminal` })
      keep = false
      this.options.ui.notify(`Saved ${file.path} as a new revision.`, 'info')
      await this.load()
    } catch (error) {
      if (keep) throw new Error(`${error instanceof Error ? error.message : String(error)} Your unsaved edit is at ${target}.`)
      throw error
    } finally {
      if (!keep) rmSync(folder, { recursive: true, force: true })
    }
  }

  private async export(entry: ArtifactsPageEntry): Promise<void> {
    const formats = this.types.find((type) => type.type === entry.type)?.exports ?? []
    const labels = formats.map((format) => `${format.label} (.${format.extension})`)
    const chosen = await this.options.ui.select('Export as', labels)
    const format = formats[labels.indexOf(chosen ?? '')]
    if (!format) return
    const input = await this.options.ui.input('Folder or file path', this.options.cwd())
    const destination = input?.trim() || this.options.cwd()
    const written = await this.options.call<ArtifactExport>('terminal.artifacts.export', { id: entry.id, format: format.id, destination })
    this.options.ui.notify(`Exported to ${written.path}.`, 'info')
  }

  private async remove(entry: ArtifactsPageEntry): Promise<void> {
    if (!await this.options.ui.confirm(`Remove ${entry.title}?`, 'The artifact and its revisions move to trash.')) return
    await this.options.call('terminal.artifacts.remove', { id: entry.id })
    this.options.ui.notify(`Removed ${entry.title}.`, 'info')
    await this.load()
  }

  render(width: number, rows: number): string[] {
    if (this.sharing) return this.renderShare(width, rows)
    this.list.setRows(this.rows())
    const body = Math.max(1, rows - (this.error ? 1 : 0))
    const output: string[] = []
    if (this.error) output.push(truncateToWidth(this.options.theme().fg('error', `Artifacts could not be loaded: ${this.error}`), width, '…'))
    output.push(...this.list.render(width, body))
    return output.slice(0, Math.max(0, rows)).map((line) => truncateToWidth(line, width, ''))
  }

  handleInput(data: string): boolean {
    if (this.sharing) {
      if (matchesKey(data, 's')) void this.attempt(() => this.stopSharing(this.sharing!.entry))
      else if (matchesKey(data, 'enter') || matchesKey(data, 'escape') || matchesKey(data, 'q')) {
        this.sharing = null
        this.options.changed()
      }
      return true
    }
    return this.list.handleInput(data)
  }
}
