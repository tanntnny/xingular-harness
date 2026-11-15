import type { TuiMouseEventResult } from '@earendil-works/pi-tui'

import type { TabInfo } from './chrome'
import type { TerminalMouseInput } from './mouse'

export interface TerminalPage {
  presentation?: 'centered' | 'fullscreen'
  ownsNavigation?: boolean
  selectTab?(id: string): void
  tabs(): readonly TabInfo[]
  /** The page's name, drawn in accent before its tabs. Defaults to the only tab's title. */
  title?(): string
  /** A dim note at the right of the header, such as a count. */
  meta?(): string | undefined
  /** What the page is waiting for, when it is: the overlay draws it with a spinner and the time it has taken (INV-TUI-9). */
  working?(): string | undefined
  activeTab(): string
  render(width: number, rows: number): string[]
  handleInput(data: string): boolean
  handleMouse?(event: TerminalMouseInput): TuiMouseEventResult | undefined
  hint(): string
  focused?: boolean
  activate?(): void
  dispose?(): void
}
