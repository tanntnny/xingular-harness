// OpenCode's terminal palette, carried by the Harness's own product name.
import { PRESENCE_BLUE } from '../../presence/palette'
import { SELECTION_COLORS } from '../tui/selection'

export interface OpenTuiTheme {
  background: string
  panel: string
  /** The translucent layer that dims the console behind a centered page dialog. */
  scrim: string
  border: string
  borderFocus: string
  text: string
  muted: string
  dim: string
  /** The shared selected-row field and its two text tones. */
  selectionBg: string
  selectionText: string
  selectionMuted: string
  questionSelectedBg: string
  questionActionBg: string
  questionActionText: string
  primary: string
  accent: string
  /** Color for a keyboard-focused question choice. */
  questionFocus: string
  success: string
  warning: string
  error: string
  /** The composer's Bash mode marker and rules; the command body keeps the normal text color. */
  bashMode: string
  /** The composer's rules while plan mode is on. */
  planMode: string
  /** Image and pasted-text labels in the composer and in sent messages. */
  attachment: string
  purple: string
  cyan: string
  /** Filled blue-purple badge shown in front of the working verb row while monitors run. */
  monitorBadgeBg: string
  monitorBadgeFg: string
  /** Code string literals and numbers keep their own tones, so the status palette does not recolour code. */
  syntaxString: string
  syntaxNumber: string
  /** Agent presence: the blue a running browser or desktop tool breathes between, and its line's text. */
  presenceDim: string
  presenceBright: string
  presenceText: string
}

export const opentuiTheme: OpenTuiTheme = {
  background: '#0b0b0d',
  panel: '#111114',
  scrim: '#0b0b0d99',
  border: '#2a2a31',
  borderFocus: '#3a3a44',
  text: '#e6e6e9',
  muted: '#999999',
  dim: '#5c5c66',
  selectionBg: SELECTION_COLORS.dark.background,
  selectionText: SELECTION_COLORS.dark.text,
  selectionMuted: SELECTION_COLORS.dark.muted,
  questionSelectedBg: '#193322',
  questionActionBg: '#35754a',
  questionActionText: '#f7fff8',
  primary: '#ca7c5e',
  accent: '#b3b9f4',
  questionFocus: '#d5d8f9',
  success: '#6cb86e',
  warning: '#f5c344',
  error: '#ed7482',
  bashMode: '#00ff88',
  planMode: '#b3b9f4',
  attachment: '#b3b9f4',
  purple: '#c6a0f6',
  cyan: '#8bd5ca',
  monitorBadgeBg: '#5b5bd6',
  monitorBadgeFg: '#f4f4f8',
  syntaxString: '#a6da95',
  syntaxNumber: '#eed49f',
  presenceDim: PRESENCE_BLUE[700],
  presenceBright: PRESENCE_BLUE[300],
  presenceText: PRESENCE_BLUE[400]
}

/** The colour of an agent profile's name (PROP-0029); an unknown name falls back to the accent. */
export function profileColor(theme: OpenTuiTheme, name: string): string {
  switch (name) {
    case 'blue': return theme.accent
    case 'green': return theme.success
    case 'yellow': return theme.warning
    case 'red': return theme.error
    case 'magenta': return '#f5bde6'
    case 'cyan': return theme.cyan
    case 'orange': return theme.primary
    case 'purple': return theme.purple
    case 'main': return theme.primary
    default: return theme.accent
  }
}

export function blendHexColor(from: string, to: string, amount: number): string {
  const start = /^#([\da-f]{6})$/iu.exec(from)?.[1]
  const end = /^#([\da-f]{6})$/iu.exec(to)?.[1]
  if (!start || !end) return from

  const weight = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0
  const channels = [0, 2, 4].map(offset => {
    const first = Number.parseInt(start.slice(offset, offset + 2), 16)
    const second = Number.parseInt(end.slice(offset, offset + 2), 16)
    return Math.round(first + (second - first) * weight).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

export function composerRuleColor(
  theme: OpenTuiTheme,
  mode: { bash: boolean; plan: boolean; overlay: boolean }
): string {
  if (mode.bash) return theme.bashMode
  if (mode.plan) return theme.planMode
  return mode.overlay ? theme.border : theme.dim
}

export function noticeColor(theme: OpenTuiTheme, type: string): string {
  if (type === 'error') return theme.error
  if (type === 'warning') return theme.warning
  return theme.muted
}

/** A flagged cache hit rate in the status bar: yellow below the warning threshold, red below the critical one. */
export function cacheHitColor(theme: OpenTuiTheme, level: 'warning' | 'critical'): string {
  return level === 'critical' ? theme.error : theme.warning
}

/** The colour of a running browser or desktop tool at one point of its glow (0 dim, 1 bright). */
export function presenceColor(theme: OpenTuiTheme, glow: number): string {
  return blendHexColor(theme.presenceDim, theme.presenceBright, glow)
}

export function toolColor(theme: OpenTuiTheme, status: 'running' | 'ok' | 'error' | 'pending'): string {
  if (status === 'error') return theme.error
  if (status === 'running') return theme.warning
  if (status === 'pending') return theme.dim
  return theme.success
}

export function thinkingLevelColor(theme: OpenTuiTheme, level: string): string {
  if (level === 'off') return theme.dim
  if (level === 'minimal' || level === 'low') return theme.muted
  if (level === 'medium') return theme.accent
  return theme.primary
}
