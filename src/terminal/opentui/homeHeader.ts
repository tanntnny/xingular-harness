import { visibleWidth } from '@earendil-works/pi-tui'

import { singleLine } from '../tui/status'

/** Bolt, the package's own welcome mascot: a small robot with an antenna and two eye slots. */
export const HOME_MASCOT: readonly string[] = [
  '  ▗▖  ',
  '▗████▖',
  '█▀██▀█',
  '▜████▛',
  ' ▘  ▝ '
]

const ICON_WIDTH = 6
const ICON_GAP = 3
/** Below this many columns the icon is dropped and the text lines stand alone. */
export const HOME_ICON_MIN_COLUMNS = 40

export interface HomeHeaderInput {
  /** Terminal width in columns. */
  columns: number
  productName: string
  version: string
  cwd: string
  /** The person's home folder, shown as `~`. */
  home: string
  model?: { name: string }
  thinking: string
  account?: string
  branch: string | null
  planMode: boolean
  remoteControl?: 'waiting' | 'connected' | null
  /** A newer version found on npm, or null. */
  update?: string | null
}

export interface HomeHeaderLayout {
  showIcon: boolean
  /** Columns left for the text column. */
  textWidth: number
  title: string
  version: string
  modelLine: string
  /** A mode shown after the model line in its own colour, or null. */
  modeTag: 'plan mode' | 'rc' | 'rc ●' | null
  placeLine: string
  /** Shown after the version when a newer one is available, e.g. ` → 2.3.7 available`. */
  updateNote: string
  /** The hint, split around its command so the command can be coloured. */
  hint: { before: string; command: '/help' | '/update'; after: string }
}

const HELP_HINTS = [
  { before: 'Ask anything, or ', after: ' for commands.' },
  { before: 'Ask anything, or ', after: '.' },
  { before: '', after: ' for commands' },
  { before: '', after: '' }
]

const UPDATE_HINTS = [
  { before: 'A new version is ready. Run ', after: ' to install it.' },
  { before: 'Run ', after: ' to install it.' },
  { before: '', after: ' to install' },
  { before: '', after: '' }
]

/** Cuts plain text to `width` columns with a trailing `…`; unlike pi-tui's helper it adds no escapes. */
function fit(text: string, width: number): string {
  if (width <= 0) return ''
  if (visibleWidth(text) <= width) return text
  let out = ''
  let used = 0
  for (const char of text) {
    const size = visibleWidth(char)
    if (used + size > width - 1) break
    out += char
    used += size
  }
  return `${out}…`
}

/** Shows the home folder as `~`. */
export function abbreviateHome(cwd: string, home: string): string {
  const path = singleLine(cwd)
  const base = home.replace(/\/+$/, '')
  if (!base) return path
  if (path === base) return '~'
  return path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path
}

/** Keeps the first folder and the last one, and elides the middle when the path is too wide. */
export function shortenPath(path: string, width: number): string {
  if (visibleWidth(path) <= width) return path
  const parts = path.split('/')
  const last = parts[parts.length - 1] || path
  if (parts.length > 2) {
    const head = parts[0] === '' ? `/${parts[1]}` : parts[0]
    const elided = `${head}/…/${last}`
    if (visibleWidth(elided) <= width) return elided
  }
  const tail = `…/${last}`
  return visibleWidth(tail) <= width ? tail : fit(last, width)
}

export function homeHeaderLayout(input: HomeHeaderInput): HomeHeaderLayout {
  // The root keeps one column of padding on each side; the header adds one more of inset.
  const available = Math.max(1, Math.floor(input.columns) - 3)
  const showIcon = input.columns >= HOME_ICON_MIN_COLUMNS
  const textWidth = Math.max(1, showIcon ? available - ICON_WIDTH - ICON_GAP : available)

  // Shorten the version (then drop it) before cutting the product name.
  const name = singleLine(input.productName)
  const fullVersion = singleLine(input.version)
  const version = [fullVersion, fullVersion.replace(/-.*$/, ''), '']
    .find(candidate => !candidate || visibleWidth(name) + candidate.length + 2 <= textWidth) ?? ''
  const title = fit(name, Math.max(1, textWidth - (version ? version.length + 2 : 0)))
  const update = singleLine(input.update ?? '')
  const used = visibleWidth(title) + (version ? version.length + 2 : 0)
  const updateNote = update
    ? [` → ${update} available`, ` → ${update}`].find(candidate => used + visibleWidth(candidate) <= textWidth) ?? ''
    : ''

  const modeTag = input.planMode
    ? 'plan mode'
    : input.remoteControl === 'connected' ? 'rc ●' : input.remoteControl === 'waiting' ? 'rc' : null
  const thinking = singleLine(input.thinking) || 'off'
  const account = singleLine(input.account ?? '')
  const model = singleLine(input.model?.name ?? '')
  const modelText = [model ? `${model} · thinking ${thinking}` : 'no model', account].filter(Boolean).join(' · ')
  const modelLine = fit(modelText, Math.max(1, textWidth - (modeTag ? modeTag.length + 3 : 0)))

  const branch = singleLine(input.branch ?? '')
  const branchPart = branch ? fit(` · ${branch}`, Math.max(0, Math.floor(textWidth / 3))) : ''
  const folder = shortenPath(abbreviateHome(input.cwd, input.home), Math.max(1, textWidth - visibleWidth(branchPart)))
  const placeLine = fit(`${folder}${branchPart}`, textWidth)

  const command = update ? '/update' : '/help'
  const hints = update ? UPDATE_HINTS : HELP_HINTS
  const chosen = hints.find(candidate => candidate.before.length + command.length + candidate.after.length <= textWidth) ?? hints[hints.length - 1]!
  const hint = { before: chosen.before, command, after: chosen.after } as const

  return { showIcon, textWidth, title, version, updateNote, modelLine, modeTag, placeLine, hint }
}
