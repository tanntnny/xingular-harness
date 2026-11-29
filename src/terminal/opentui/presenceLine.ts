// Agent presence in the terminal: running browser and desktop tools glow blue, and a line above the
// composer says what the agent is doing there ("◉ Clicking button “Go” · example.com"). The words
// come from the Harness's presence cues; until one arrives, from the tool's own arguments.
import { PRESENCE_VERBS, type PresenceKind } from '../../presence/contracts'
import { ansiLabel } from './ansi'

const PRESENCE_TOOL = /^(browser|desktop)_/u
/** How long the line stays after the action ends, so a quick click is still seen. */
export const PRESENCE_LINGER_MS = 2_000
/** One breath of the glow, dim to bright and back. */
export const PRESENCE_GLOW_PERIOD_MS = 1_600

export function isPresenceTool(name: string): boolean {
  return PRESENCE_TOOL.test(name)
}

const TOOL_KINDS: Record<string, PresenceKind> = {
  browser_navigate: 'navigate', browser_click: 'click', browser_type: 'type', browser_select: 'select', browser_press: 'press', browser_scroll: 'scroll',
  desktop_click: 'click', desktop_type: 'type', desktop_set_value: 'type', desktop_select: 'select', desktop_toggle: 'toggle', desktop_scroll: 'scroll', desktop_press: 'press'
}

/** The words for one browser or desktop call's arguments, shown on its row instead of raw JSON. */
export function presenceToolSummary(name: string, args: unknown): string | undefined {
  if (!isPresenceTool(name)) return undefined
  const value = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const text = (key: string): string => typeof value[key] === 'string' ? (value[key] as string).trim() : ''
  const action = name.slice(name.indexOf('_') + 1)
  const ref = text('ref')
  const app = text('app')
  const inApp = app ? ` in ${app}` : ''
  const length = (key: string): string => `${Array.from(text(key)).length} characters`
  const parts: Record<string, () => string> = {
    navigate: () => text('url') || text('action') || 'open',
    click: () => `${ref}${value.double === true ? ' (double)' : ''}${value.button === 'right' ? ' (right)' : ''}`,
    type: () => ref ? `${length('text')} into ${ref}${value.submit === true ? ', then submit' : ''}` : length('text'),
    set_value: () => `${length('value')} into ${ref}`,
    select: () => `${Array.isArray(value.values) ? value.values.filter((item) => typeof item === 'string').join(', ') : text('option')} in ${ref}`,
    press: () => `${text('key') || text('keys')}${inApp}`,
    scroll: () => ref ? `${text('direction') || 'to'} ${ref}`.trim() : text('direction') || 'down',
    toggle: () => ref,
    snapshot: () => app || text('tab') || '',
    find: () => [text('role'), text('name'), text('text')].filter(Boolean).join(' ') + inApp,
    windows: () => app,
    screenshot: () => app || ref || text('tab'),
    wait: () => text('text') ? `for “${text('text')}”` : typeof value.ms === 'number' ? `${value.ms} ms` : text('element') || text('window'),
    tabs: () => [text('op') || 'list', text('url') || text('tab')].filter(Boolean).join(' '),
    read: () => text('tab'),
    apps: () => ''
  }
  const summary = parts[action]?.() ?? ''
  return ansiLabel(summary, 100)
}

/** The verb a running tool stands for, before its cue arrives. */
export function presenceToolKind(name: string): PresenceKind | null {
  return TOOL_KINDS[name] ?? null
}

/** 0 at the dimmest, 1 at the brightest, breathing with time. */
export function presenceGlow(nowMs: number): number {
  const phase = (nowMs % PRESENCE_GLOW_PERIOD_MS) / PRESENCE_GLOW_PERIOD_MS
  return (1 - Math.cos(phase * Math.PI * 2)) / 2
}

export interface PresenceCueView {
  phase: 'start' | 'end'
  kind: PresenceKind
  label: string
  where: string
  ok?: boolean
}

/** The line above the composer, or null when nothing is happening in a browser or on the desktop. */
export function presenceLineText(input: { cue: PresenceCueView | null; cueAt: number; running: readonly string[]; now: number }): string | null {
  const { cue } = input
  const fresh = cue && (cue.phase === 'start' || input.now - input.cueAt <= PRESENCE_LINGER_MS)
  if (cue && fresh) {
    const verb = cue.phase === 'end' ? (cue.ok === false ? 'Could not finish' : 'Done') : PRESENCE_VERBS[cue.kind]
    const what = cue.phase === 'end' && cue.ok !== false ? `${PRESENCE_VERBS[cue.kind].toLowerCase()} ${cue.label}`.trim() : cue.label
    return [`${verb}${what ? ` ${what}` : ''}`, cue.where].filter(Boolean).join(' · ')
  }
  const tool = input.running.find((name) => presenceToolKind(name))
  if (!tool) return null
  return `${PRESENCE_VERBS[presenceToolKind(tool)!]}${tool.startsWith('browser_') ? ' in the browser' : ' on the desktop'}`
}
