import type { Theme } from '@earendil-works/pi-coding-agent'
import { matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TUI, type TuiMouseEventResult } from '@earendil-works/pi-tui'

import { CENTER_DIALOG_PAD, CHROME_PAD, centerDialogContentWidth, centerDialogFrame, centerDialogChromeRows, contentWidth, pageBodyRows, pageFrame, pageHeader, tabAt, type PageHeader } from './chrome'
import { centeredDialogHost, dialogFits, pageRows } from './dialogGeometry'
import type { TerminalMouseInput } from './mouse'
import type { TerminalPage } from './page'
import { getWorkingSpinnerFrames, spinnerFrameAt } from './workingStatus'

const WORKING_REPAINT_MS = 100
const WORKING_SHOW_AFTER_MS = 250

export interface PageOverlayOptions {
  page: TerminalPage
  tui: TUI
  theme: () => Theme
  close(): void
  changed(): void
}

interface PointerLayout {
  header: PageHeader
  /** The first header row on screen, after the top padding or accent rule. */
  headerTop: number
  bodyStart: number
  contentX: number
  contentWidth: number
}

export class PageOverlay implements Component, Focusable {
  private focusedValue = false
  private disposed = false
  private pointerLayout?: PointerLayout
  private activated = false
  private workingSince: number | null = null
  private workingTimer?: ReturnType<typeof setInterval>

  constructor(readonly options: PageOverlayOptions) {
    // A page may open a dialog as it starts. It starts once its own overlay is showing, so the dialog
    // lands above it; a host that never reports mounting still starts it on the next turn.
    const fallback = setTimeout(() => this.mounted(), 0)
    fallback.unref?.()
  }

  /** The host shows this overlay now: the page starts. */
  mounted(): void {
    if (this.activated || this.disposed) return
    this.activated = true
    this.options.page.activate?.()
  }

  get page(): TerminalPage { return this.options.page }
  get focused(): boolean { return this.focusedValue }
  set focused(value: boolean) {
    this.focusedValue = value
    if (this.options.page.focused !== undefined) this.options.page.focused = value
  }

  invalidate(): void {}

  private centered(): boolean {
    return this.page.presentation !== 'fullscreen' && centeredDialogHost(this.options.tui) && dialogFits(this.options.tui.terminal.columns, this.options.tui.terminal.rows)
  }

  handleMouse(event: TerminalMouseInput): TuiMouseEventResult | undefined {
    if (this.disposed) return undefined
    if (event.type === 'wheel') {
      const layout = this.pointerLayout
      if (layout && event.y >= layout.bodyStart) {
        const handled = this.page.handleMouse?.({ ...event, x: event.x - layout.contentX, y: event.y - layout.bodyStart })
        if (handled?.handled) return handled
      }
      const key = event.wheelDelta !== undefined && event.wheelDelta < 0 ? '\x1b[5~' : '\x1b[6~'
      this.handleInput(key)
      return { handled: true, render: true }
    }
    if (event.type !== 'click' || event.button !== 'left') return undefined
    const layout = this.pointerLayout
    if (!layout) return undefined
    const tabs = this.options.page.tabs()
    const tabX = event.x - layout.contentX
    const onHeader = event.y >= layout.headerTop && event.y < layout.headerTop + layout.header.rows
    if (onHeader && tabs.length > 1) {
      const tabIndex = tabAt(layout.header, tabX, event.y - layout.headerTop)
      const current = tabs.findIndex(tab => tab.id === this.options.page.activeTab())
      const target = tabIndex ?? (tabX < layout.contentWidth / 2
        ? (current - 1 + tabs.length) % tabs.length
        : (current + 1) % tabs.length)
      if (this.page.selectTab) {
        this.page.selectTab(tabs[target]!.id)
        return { handled: true, render: true }
      }
      const delta = (target - Math.max(0, current) + tabs.length) % tabs.length
      const reverse = (Math.max(0, current) - target + tabs.length) % tabs.length
      const direction = delta <= reverse ? '\t' : '\x1b[Z'
      const steps = Math.min(delta, reverse)
      for (let index = 0; index < steps; index += 1) this.options.page.handleInput(direction)
      return { handled: true, render: true }
    }
    if (event.y < layout.bodyStart) return undefined
    return this.options.page.handleMouse?.({ ...event, x: tabX, y: event.y - layout.bodyStart })
  }

  handleInput(data: string): void {
    if (this.disposed) return
    if (matchesKey(data, 'ctrl+c')) {
      this.options.close()
      return
    }
    const centered = this.centered()
    const tabs = this.options.page.tabs()
    const input = centered && tabs.length > 1 && !this.options.page.ownsNavigation
      ? matchesKey(data, 'right') ? '\t' : matchesKey(data, 'left') ? '\x1b[Z' : data
      : data
    if (this.options.page.handleInput(input)) {
      this.options.changed()
      return
    }
    if (matchesKey(data, 'escape')) this.options.close()
  }

  /** The hint at the foot: the page's own keys, the tab keys, and how to leave, cut to fit. */
  private footer(width: number, tabs: readonly { id: string }[]): string {
    const page = this.options.page
    const pageHint = page.hint()
    const returnsToPage = pageHint.split(' · ').includes('Esc back')
    const escapeHint = page.ownsNavigation ? 'Esc back/close' : returnsToPage ? 'Esc back' : 'Esc close'
    const fullFooter = page.ownsNavigation ? `${escapeHint} · ${pageHint}` : [
      pageHint,
      tabs.length > 1 ? 'Tab sections' : '',
      returnsToPage ? '' : escapeHint
    ].filter(Boolean).join(' · ')
    const primaryHint = pageHint.split(' · ')[0] ?? ''
    const compactFooter = [
      primaryHint,
      !page.ownsNavigation && tabs.length > 1 ? 'Tab/⇧Tab' : '',
      escapeHint
    ].filter(Boolean).join(' · ')
    const navigationFooter = [!page.ownsNavigation && tabs.length > 1 ? 'Tab/⇧Tab' : '', escapeHint].filter(Boolean).join(' · ')
    if (visibleWidth(fullFooter) <= width) return fullFooter
    if (visibleWidth(compactFooter) <= width) return compactFooter
    return visibleWidth(navigationFooter) <= width ? navigationFooter : escapeHint
  }

  render(width: number): string[] {
    if (this.disposed) return []
    const page = this.options.page
    const rows = page.presentation === 'fullscreen' ? this.options.tui.terminal.rows : pageRows(this.options.tui)
    const tabs = page.tabs()
    if (width < 1 || rows < 1 || !tabs.length) return []
    const theme = this.options.theme()
    const centered = this.centered()
    const inner = centered ? centerDialogContentWidth(width) : contentWidth(width)
    const title = page.title?.() ?? (tabs.length === 1 ? tabs[0]!.title : '')
    const base = { title, tabs, activeId: page.activeTab(), width: inner, theme }
    // The header's row count does not depend on its meta, so the body is sized first and the meta read after it renders.
    const headerRows = pageHeader(base).rows
    const body = page.render(inner, centered ? Math.max(0, rows - centerDialogChromeRows(headerRows)) : pageBodyRows(rows, headerRows))
    const header = pageHeader({ ...base, meta: page.meta?.() })
    // The wait leads the foot, which every page shows (a header note only fits a one-tab page).
    const waiting = this.workingMeta()
    const hint = this.footer(inner, tabs)
    const footer = waiting ? truncateToWidth(`${theme.fg('accent', waiting)}  ${hint}`, inner, '') : hint
    this.pointerLayout = {
      header,
      headerTop: 1,
      bodyStart: header.rows + 2,
      contentX: centered ? CENTER_DIALOG_PAD : CHROME_PAD,
      contentWidth: inner
    }
    if (centered) return centerDialogFrame({ header, body, footer, width, rows, theme })
    return pageFrame({ header, body, footer, width, rows, theme })
  }

  /** The spinner, label and elapsed time of what the page waits for; the overlay repaints while there is one. */
  private workingMeta(): string | undefined {
    const label = this.page.working?.()
    if (!label) {
      this.workingSince = null
      if (this.workingTimer) { clearInterval(this.workingTimer); this.workingTimer = undefined }
      return undefined
    }
    this.workingSince ??= Date.now()
    if (!this.workingTimer) {
      this.workingTimer = setInterval(() => { if (!this.disposed) this.options.changed() }, WORKING_REPAINT_MS)
      this.workingTimer.unref?.()
    }
    const elapsed = Date.now() - this.workingSince
    // A quick call never flashes a row.
    if (elapsed < WORKING_SHOW_AFTER_MS) return undefined
    return `${spinnerFrameAt(elapsed, getWorkingSpinnerFrames(process.env.TERM))} ${label}${elapsed >= 3000 ? ` ${Math.floor(elapsed / 1000)}s` : ''}`
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.workingTimer) { clearInterval(this.workingTimer); this.workingTimer = undefined }
    this.options.page.dispose?.()
  }
}
