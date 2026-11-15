/**
 * The Permissions page: Full Permission, then every tool with whether a call needs asking.
 * The state lives in the local Harness state through the runtime's `permissions` calls.
 */
import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

import type { TabInfo } from '../chrome'
import { statusMark } from '../glyphs'
import type { TerminalPage } from '../page'
import { FilterList, type ListRow } from '../list'
import type { TerminalMouseInput } from '../mouse'
import type { TerminalPermissionState } from '../runtime'
import { toolApprovalGroup, toolGroupGrant } from '../../../sessions/toolGroups'

export interface PermissionsPageOptions {
  theme: () => Theme
  permissions(): Promise<TerminalPermissionState>
  setFullPermission(enabled: boolean): Promise<void>
  setGlobalTool(tool: string, allowed: boolean): Promise<void>
  /** The tools this session has switched on. */
  activeTools(): string[]
  confirm(title: string, message: string): Promise<boolean>
  notify(message: string, type?: string): void
  changed(): void
}

const SECTIONS = [
  { id: 'overview', title: 'Overview' },
  { id: 'tools', title: 'Tools' }
] as const
const FULL = 'full'
const OUTSIDE = 'outside-workspace'
const NOTE = 'Applies to future approvals only. Hard denials and disabled tools still apply.'
const FULL_WARNING = 'Automatically approve eligible future requests in every Pi terminal session sharing this local Harness state. Hard denials and disabled tools still apply; human-only requests stay manual unless the host explicitly opts them in. Requests already waiting are not approved.'

export class PermissionsPage implements TerminalPage {
  private state: TerminalPermissionState | undefined
  private section: typeof SECTIONS[number]['id'] = 'overview'
  private error: string | undefined
  private busy = false
  private disposed = false
  private readonly list: FilterList<string>

  constructor(private readonly options: PermissionsPageOptions) {
    this.list = new FilterList<string>({
      theme: options.theme, search: 'always', empty: 'No tools to show',
      onActivate: row => { void this.toggle(row.id) },
      onToggle: row => { void this.toggle(row.id) }
    })
  }

  get focused(): boolean { return this.list.focused }
  set focused(value: boolean) { this.list.focused = value }

  activate(): void { void this.reload() }
  dispose(): void { this.disposed = true }
  tabs(): readonly TabInfo[] { return SECTIONS }
  activeTab(): string { return this.section }
  hint(): string { return this.list.query ? 'Enter toggle · Esc clear' : 'Space or Enter toggle · type to search' }

  private async reload(): Promise<void> {
    try {
      this.state = await this.options.permissions()
      this.error = undefined
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    }
    if (this.disposed) return
    this.fill()
    this.options.changed()
  }

  private fill(): void {
    this.list.setRows(this.rows())
  }

  private rows(): ListRow<string>[] {
    const state = this.state
    if (!state) return []
    if (this.section === 'overview') {
      return [
        { id: FULL, label: 'Full Permission', group: 'Mode', detail: state.full ? 'ON' : 'OFF', tone: state.full ? 'warning' : 'muted', searchText: 'full permission approve everything' },
        { id: OUTSIDE, label: 'Outside-project writes', group: 'Saved permissions', detail: state.outsideWorkspace ? 'ON' : 'OFF', tone: state.outsideWorkspace ? 'warning' : 'muted', searchText: 'outside project workspace writes' }
      ]
    }
    const granted = new Set(state.globalTools)
    const active = this.options.activeTools()
    const groups = new Set(active.map(toolApprovalGroup))
    for (const target of granted) groups.add(target.startsWith('group:') ? target.slice(6) : toolApprovalGroup(target))
    return [...groups].sort((a, b) => a.localeCompare(b)).map(name => {
      const enabled = granted.has(toolGroupGrant(name))
      const legacy = [...granted].some(target => !target.startsWith('group:') && toolApprovalGroup(target) === name)
      return {
        id: 'group:' + name, label: name + '_*', group: active.some(tool => toolApprovalGroup(tool) === name) ? 'Tools in this session' : 'Granted, not active here',
        detail: enabled ? `${statusMark('on').char} allowed everywhere` : legacy ? 'some tools allowed' : `${statusMark('off').char} asks each time`,
        tone: enabled ? 'success' : 'muted',
        searchText: [name, ...active.filter(tool => toolApprovalGroup(tool) === name)].join(' ')
      }
    })
  }

  private async toggle(id: string): Promise<void> {
    if (this.busy || !this.state) return
    this.busy = true
    try {
      if (id === FULL) {
        const desired = !this.state.full
        const latest = await this.options.permissions()
        if (latest.full !== desired && (!desired || await this.options.confirm('Enable Full Permission?', FULL_WARNING))) await this.options.setFullPermission(desired)
      } else if (id === OUTSIDE) {
        const desired = !this.state.outsideWorkspace
        const latest = await this.options.permissions()
        if (Boolean(latest.outsideWorkspace) !== desired && (!desired || await this.options.confirm('Allow outside-project writes?', 'Allow eligible filesystem writes outside every project across sessions sharing this local Harness state. Hard denials and restricted modes still apply.'))) {
          await this.options.setGlobalTool('permission:outside-workspace', desired)
        }
      } else {
        const group = id.slice('group:'.length)
        if (!group) return
        const target = toolGroupGrant(group)
        const hasLegacy = this.state.globalTools.some(item => !item.startsWith('group:') && toolApprovalGroup(item) === group)
        const desired = !this.state.globalTools.includes(target) && !hasLegacy
        const latest = await this.options.permissions()
        if (latest.globalTools.includes(target) !== desired) {
          if (desired && !await this.options.confirm('Allow tool group?', `Always allow ${group}_* tools, including tools added to this group later, in future eligible requests. Other safety restrictions still apply.`)) return
          await this.options.setGlobalTool(target, desired)
        }
        if (!desired) {
          for (const legacy of latest.globalTools.filter(item => !item.startsWith('group:') && toolApprovalGroup(item) === group)) await this.options.setGlobalTool(legacy, false)
        }
      }
    } catch (error) {
      this.options.notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.busy = false
    }
    await this.reload()
  }

  handleMouse(event: TerminalMouseInput) {
    return this.list.handleMouse(event)
  }

  handleInput(data: string): boolean {
    if (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab')) {
      if (!this.list.query) {
        this.section = this.section === 'overview' ? 'tools' : 'overview'
        this.fill()
      }
      return true
    }
    return this.list.handleInput(data)
  }

  render(width: number, rows: number): string[] {
    const theme = this.options.theme()
    if (width < 1 || rows < 1) return []
    if (!this.state) return [theme.fg(this.error ? 'error' : 'dim', this.error ? `Could not read permissions: ${this.error}` : 'Reading permissions…')]
    const note = this.section === 'overview' && rows >= 8 ? wrapTextWithAnsi(NOTE, width).slice(0, 2) : []
    const lines = this.list.render(width, Math.max(1, rows - (note.length ? note.length + 1 : 0)))
    if (note.length) lines.push('', ...note.map(line => theme.fg('dim', line)))
    return lines.slice(0, rows).map(line => truncateToWidth(line, width, ''))
  }
}
