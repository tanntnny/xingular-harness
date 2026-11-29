// Agent presence: what the agent is doing in a browser or on the desktop, said as it happens so a
// person can see it. A cue is presentation, not history: it travels as a notice, is never written
// to a run record, and a frontend that misses one loses nothing.

export type PresenceSurface = 'browser' | 'desktop'
export type PresenceKind = 'click' | 'type' | 'select' | 'press' | 'scroll' | 'navigate' | 'toggle' | 'focus'
export type PresencePhase = 'start' | 'end'

/** A rectangle in CSS pixels of the page's viewport, or in screen points (top-left origin) for the desktop. */
export interface PresenceTarget {
  x: number
  y: number
  width: number
  height: number
  space: 'viewport' | 'screen'
}

export interface PresenceCue {
  type: 'presence.cue'
  sessionId: string
  runId: string | null
  surface: PresenceSurface
  phase: PresencePhase
  kind: PresenceKind
  /** What is acted on, one short line, already cleaned of control characters. */
  label: string
  /** The site's host or the app's name. */
  where: string
  target?: PresenceTarget
  ok?: boolean
}

/** Which surfaces show presence effects, kept on this device in `<state dir>/presence.json`. */
export interface PresenceConfig {
  /** The overlay in browser pages: edge glow, agent cursor, ripple and target highlight. */
  browser: boolean
  /** The overlay on the screen while the agent operates desktop apps. */
  desktop: boolean
  /** The terminal's blue glow on browser and desktop tool rows and its presence line. */
  terminal: boolean
}

export const DEFAULT_PRESENCE_CONFIG: PresenceConfig = { browser: true, desktop: true, terminal: true }

export const PRESENCE_LABEL_MAX = 80

/** Page and app text is untrusted: one line, no control characters, short. */
export function presenceLabel(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  return line.length > PRESENCE_LABEL_MAX ? `${line.slice(0, PRESENCE_LABEL_MAX - 1)}…` : line
}

/** The words a frontend shows for a kind: "Clicking", "Typing". */
export const PRESENCE_VERBS: Record<PresenceKind, string> = {
  click: 'Clicking',
  type: 'Typing',
  select: 'Choosing',
  press: 'Pressing a key',
  scroll: 'Scrolling',
  navigate: 'Opening',
  toggle: 'Toggling',
  focus: 'Looking at'
}
