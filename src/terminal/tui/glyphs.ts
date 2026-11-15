// The one glyph set every surface draws, so a state reads the same on a page, in a picker and in
// the chat. Every glyph is one terminal cell wide; change a glyph here and every surface follows.
export const GLYPH = {
  ok: '✓',
  fail: '✗',
  warn: '⚠',
  idle: '○',
  live: '●',
  paused: '‖',
  stopped: '!',
  pointer: '❯',
  search: '⌕',
  up: '↑',
  down: '↓',
  sep: '·',
  ellipsis: '…',
  crumb: '›'
} as const

export type MarkTone = 'success' | 'warning' | 'error' | 'accent' | 'muted' | 'dim'

export interface StatusMark {
  char: string
  tone: MarkTone
}

/** A named state. A page asks for a meaning ("failed") and never picks a glyph itself. */
export type MarkState = 'done' | 'on' | 'off' | 'failed' | 'attention' | 'live' | 'waiting' | 'paused' | 'stopped'

const MARKS: Record<MarkState, StatusMark> = {
  done: { char: GLYPH.ok, tone: 'success' },
  on: { char: GLYPH.ok, tone: 'success' },
  off: { char: GLYPH.idle, tone: 'dim' },
  failed: { char: GLYPH.fail, tone: 'error' },
  attention: { char: GLYPH.warn, tone: 'warning' },
  live: { char: GLYPH.live, tone: 'accent' },
  waiting: { char: GLYPH.idle, tone: 'muted' },
  paused: { char: GLYPH.paused, tone: 'muted' },
  stopped: { char: GLYPH.stopped, tone: 'muted' }
}

export function statusMark(state: MarkState): StatusMark {
  return MARKS[state]
}
