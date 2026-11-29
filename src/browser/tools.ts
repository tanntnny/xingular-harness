// The browser tools. A page is read as an accessibility snapshot whose actionable elements carry
// refs (`e12`); an action names a ref from the latest snapshot of that tab. An action that would
// send, spend, delete, change an account or grant access asks the person, and is dropped if the
// page changed while they decided. Fields for passwords, card numbers and one-time codes are
// never filled: the person types those.
import type { ToolResult, ToolSpec } from '../tools/types'
import { askForAction, classifyAction, SENSITIVE_FIELD } from '../world/actions'
import type { NetworkPolicy } from './network'
import { untrusted } from '../world/untrusted'
import type { WorldContext } from '../world/world'
import { htmlToMarkdown } from '../web/markdown'
import { PAGE_CHARS } from '../web/tools'
import type { Download } from './session'
import type { ToolAttachmentRef } from '../sessions/contracts'
import type { PresenceKind } from '../presence/contracts'
import { presenceTargetLabel, presenceWhere } from '../presence/presence'

export { BROWSER_TOOL_NAMES, SNAPSHOT_LINES, SNAPSHOT_CHARS } from './contracts'
import { SNAPSHOT_LINES, SNAPSHOT_CHARS } from './contracts'
import { browserToolSpec } from './backend'

const message = (error: unknown): string => (error instanceof Error ? error.message.split('\n')[0] : String(error))
const isTimeout = (error: unknown): boolean => error instanceof Error && (error.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(error.message))
const UNKNOWN = 'Its outcome is unknown: take browser_snapshot before trying again, so nothing is clicked, sent or bought twice.'
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export interface BrowserToolElement {
  getAttribute(name: string): string | null
}

export interface BrowserToolLocator {
  click(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>
  dblclick(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>
  screenshot(options: { type: 'jpeg'; quality: number }): Promise<Buffer>
  evaluate<T>(callback: (element: BrowserToolElement) => T): Promise<T>
  fill(value: string): Promise<void>
  press(key: string): Promise<void>
  selectOption(values: string[]): Promise<string[]>
  scrollIntoViewIfNeeded(): Promise<void>
}

export interface BrowserToolPage {
  url(): string
  title(): Promise<string>
  refresh?(): Promise<void>
  goto(url: string, options?: { waitUntil?: 'domcontentloaded' }): Promise<{ status(): number } | null>
  goBack(options?: { waitUntil?: 'domcontentloaded' }): Promise<{ status(): number } | null>
  goForward(options?: { waitUntil?: 'domcontentloaded' }): Promise<{ status(): number } | null>
  reload(options?: { waitUntil?: 'domcontentloaded' }): Promise<{ status(): number } | null>
  close(): Promise<void>
  ariaSnapshot(options?: { mode: 'ai'; depth?: number; timeout?: number }): Promise<string>
  content(): Promise<string>
  screenshot(options: { type: 'jpeg'; quality: number }): Promise<Buffer>
  getByRef(ref: string): BrowserToolLocator
  evaluate<T = unknown>(expression: string): Promise<T>
  keyboard: { press(key: string): Promise<void> }
  mouse: { wheel(x: number, y: number): Promise<void> }
  waitForTimeout(ms: number): Promise<void>
  /**
   * A small image of the page that the host stored for the run's record (the App shows it in the transcript), or null when it
   * keeps none. It names the image only: the bytes never enter the run events, and the model is never given them.
   */
  preview?(): Promise<ToolAttachmentRef | null>
  getByText(text: string): { first(): { waitFor(options: { timeout: number }): Promise<void> } }
}

export interface BrowserToolTab {
  id: string
  page: BrowserToolPage
  generation: number
  refs: Map<string, string>
  refsGeneration: number
}

/**
 * How a backend that draws in the page itself shows the agent at work. The isolated browser has one;
 * the Brave extension and a host's browser draw their overlay as part of each operation instead.
 */
export interface BrowserPagePresence {
  /** Glides the agent cursor to the element and outlines it; resolves when it has arrived. Never throws. */
  point(tab: BrowserToolTab, locator: BrowserToolLocator, kind: PresenceKind, label: string): Promise<void>
  /** A page opened in the tab: the navigation sweep. Never throws. */
  navigated(tab: BrowserToolTab): Promise<void>
  /** Runs `work` with the overlay hidden, so a picture for the model never shows it. */
  hidden<T>(tab: BrowserToolTab, work: () => Promise<T>): Promise<T>
}

export interface BrowserToolSession {
  run<T>(work: () => Promise<T>): Promise<T>
  /** In-page presence, when this backend draws it from here. */
  readonly presence?: BrowserPagePresence | null
  tab(id?: string | null): Promise<BrowserToolTab>
  open(): Promise<BrowserToolTab>
  select(id: string): BrowserToolTab | Promise<BrowserToolTab>
  list(): { id: string; url: string; current: boolean }[]
  refresh?(): Promise<void>
  readonly network: NetworkPolicy
  readonly downloads: Download[]
  close(): Promise<void>
  readonly profileNote: string | null
  readonly started: boolean
}

async function where(tab: BrowserToolTab): Promise<string> {
  await tab.page.refresh?.()
  const title = await tab.page.title().catch(() => '')
  return `Tab ${tab.id}: ${tab.page.url()}${title ? ` — ${title}` : ''}`
}

/** An element named by a ref of the tab's latest snapshot. */
function element(tab: BrowserToolTab, ref: string): { locator: BrowserToolLocator; line: string } {
  const id = ref.trim().replace(/^@/, '').replace(/^ref=/, '')
  if (tab.refsGeneration !== tab.generation) throw new Error(`The page in ${tab.id} changed since its last snapshot. Take browser_snapshot again and use a ref from it.`)
  const line = tab.refs.get(id)
  if (!line) throw new Error(`There is no ref ${id} in the latest snapshot of ${tab.id}. Take browser_snapshot again.`)
  return { locator: tab.page.getByRef(id), line }
}

/** Asks the person when the action falls in a category that needs them; null when it may go ahead. */
async function approve(context: WorldContext, tool: string, tab: BrowserToolTab, target: string, args: Record<string, unknown>): Promise<string | null> {
  const verdict = classifyAction(target)
  if (!verdict) return null
  if (!context.attended || !context.run) return `Refused: this would ${verdict.reason}, and nobody can approve it in this run.`
  await tab.page.refresh?.()
  const before = { url: tab.page.url(), generation: tab.generation }
  let host = ''
  try {
    host = new URL(before.url).host
  } catch {
    host = before.url
  }
  const refusal = await askForAction({ run: context.run, tool, target: `${target}${host ? ` on ${host}` : ''}`, args, reason: verdict.reason })
  if (refusal) return refusal
  await tab.page.refresh?.()
  if (tab.page.url() !== before.url || tab.generation !== before.generation) return 'The page changed while waiting for approval, so nothing was done. Take browser_snapshot and decide again.'
  return null
}

function attendedOnly(context: WorldContext, tool: string): string | null {
  return context.attended && !context.subagent ? null : `${tool} acts on a page and needs a person present; in this run the browser can only open and read pages.`
}

export function browserTools(context: WorldContext, session: () => BrowserToolSession): ToolSpec[] {
  const act = (name: string, work: () => Promise<string | ToolResult>): Promise<string | ToolResult> =>
    session().run(async () => {
      try {
        return await work()
      } catch (error) {
        return isTimeout(error) ? `${name} timed out. ${UNKNOWN}` : `${name} failed: ${message(error)}`
      }
    })
  /** The result of an action that changed the page, with the host's stored image of it when there is one. */
  const withPreview = async (tab: BrowserToolTab, result: string): Promise<string | ToolResult> => {
    const preview = await tab.page.preview?.().catch(() => null)
    return preview ? { text: result, attachments: [preview] } : result
  }
  /** Says what the agent does in the tab while `work` runs, for the person watching. */
  const shown = async <T>(tab: BrowserToolTab, kind: PresenceKind, label: string, work: () => Promise<T>): Promise<T> => {
    const end = context.presence?.begin({ sessionId: context.sessionKey, runId: context.run?.runId ?? null, surface: 'browser', kind, label, where: presenceWhere(tab.page.url()) })
    let ok = false
    try {
      const result = await work()
      ok = true
      return result
    } finally {
      end?.(ok)
    }
  }
  /** Points the in-page overlay at the element first, when this backend draws it from here and the person wants it. */
  const point = async (tab: BrowserToolTab, locator: BrowserToolLocator, kind: PresenceKind, line: string): Promise<void> => {
    const presence = session().presence
    if (presence && context.presence?.enabled('browser')) await presence.point(tab, locator, kind, presenceTargetLabel(line))
  }
  const done = async (tab: BrowserToolTab, what: string): Promise<string | ToolResult> => {
    const downloads = session().downloads.filter((download) => download.tab === tab.id).splice(0).map((download) => download.path)
    return withPreview(tab, untrusted(`${what}\n${await where(tab)}${downloads.length ? `\nDownloaded: ${downloads.join(', ')}` : ''}\nTake browser_snapshot to see the page now.`))
  }

  return [
    {
      ...browserToolSpec('browser_navigate'),
      execute: (input) => act('browser_navigate', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const action = text(input.action) || 'open'
        const url = text(input.url).trim()
        if (action !== 'back' && action !== 'forward' && action !== 'reload') {
          if (!url) return 'Give the address to open.'
          const refusal = await session().network.refusal(url)
          if (refusal) return refusal
        }
        const failed = await shown(tab, 'navigate', action === 'open' ? presenceWhere(url) : action, async () => {
          if (action === 'back') await tab.page.goBack({ waitUntil: 'domcontentloaded' })
          else if (action === 'forward') await tab.page.goForward({ waitUntil: 'domcontentloaded' })
          else if (action === 'reload') await tab.page.reload({ waitUntil: 'domcontentloaded' })
          else {
            const response = await tab.page.goto(url, { waitUntil: 'domcontentloaded' })
            if (response && response.status() >= 400) return untrusted(`The page answered with status ${response.status()}.\n${await where(tab)}`)
          }
          if (context.presence?.enabled('browser')) await session().presence?.navigated(tab)
          return null
        })
        if (failed) return failed
        const note = session().profileNote
        return withPreview(tab, untrusted(`${await where(tab)}${note ? `\n${note}` : ''}\nTake browser_snapshot to see what is on it, or browser_read for its text.`))
      })
    },
    {
      ...browserToolSpec('browser_snapshot'),
      execute: (input) => act('browser_snapshot', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const depth = Number(input.depth)
        const snapshot = await tab.page.ariaSnapshot({ mode: 'ai', ...(Number.isInteger(depth) && depth > 0 ? { depth } : {}), timeout: 15_000 })
        tab.refs = new Map()
        for (const line of snapshot.split('\n')) {
          const ref = /\[ref=([a-z0-9]+)\]/i.exec(line)?.[1]
          if (ref) tab.refs.set(ref, line.trim().replace(/^- /, '').slice(0, 240))
        }
        tab.refsGeneration = tab.generation
        const lines = snapshot.split('\n')
        let shown = lines.slice(0, SNAPSHOT_LINES).join('\n')
        const cut = lines.length > SNAPSHOT_LINES || shown.length > SNAPSHOT_CHARS
        if (shown.length > SNAPSHOT_CHARS) shown = shown.slice(0, SNAPSHOT_CHARS)
        return untrusted(`${await where(tab)}\n\n${shown}${cut ? `\n\n(The snapshot was cut at ${SNAPSHOT_LINES} lines. Pass a smaller depth, scroll, or use browser_read for the text.)` : ''}`)
      })
    },
    {
      ...browserToolSpec('browser_read'),
      execute: (input) => act('browser_read', async () => {
        const tab = await session().tab(text(input.tab) || null)
        await tab.page.refresh?.()
        const { title, text: markdown } = htmlToMarkdown(await tab.page.content())
        const offset = Math.max(0, Math.floor(Number(input.offset)) || 0)
        const end = Math.min(markdown.length, offset + PAGE_CHARS)
        const more = end < markdown.length ? `\n\n(More: call browser_read with offset ${end}.)` : ''
        return untrusted(`Tab ${tab.id}: ${tab.page.url()}${title ? ` — ${title}` : ''}\nCharacters ${offset}–${end} of ${markdown.length}\n\n${markdown.slice(offset, end)}${more}`)
      })
    },
    {
      ...browserToolSpec('browser_screenshot'),
      execute: (input) => act('browser_screenshot', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const ref = text(input.ref)
        const take = (): Promise<Buffer> => ref ? element(tab, ref).locator.screenshot({ type: 'jpeg', quality: 70 }) : tab.page.screenshot({ type: 'jpeg', quality: 70 })
        const presence = session().presence
        const shot = presence ? await presence.hidden(tab, take) : await take()
        // A tab that is not painted (a hidden pane, a minimised window) captures nothing. An empty
        // image would be rejected by the provider on this request and every later one.
        if (!shot.length) throw new Error('The page could not be captured: the tab is not on screen. Use browser_snapshot or browser_read to see it.')
        return { text: untrusted(`Screenshot of ${ref ? `element ${ref} in ` : ''}${await where(tab)}`), image: { data: shot.toString('base64'), mimeType: 'image/jpeg' } }
      })
    },
    {
      ...browserToolSpec('browser_click'),
      execute: async (input) => attendedOnly(context, 'browser_click') ?? act('browser_click', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const { locator, line } = element(tab, text(input.ref))
        const refusal = await approve(context, 'browser_click', tab, line, input)
        if (refusal) return refusal
        const button = input.button === 'right' || input.button === 'middle' ? input.button : 'left'
        return shown(tab, 'click', presenceTargetLabel(line), async () => {
          await point(tab, locator, 'click', line)
          if (input.double === true) await locator.dblclick({ button })
          else await locator.click({ button })
          return done(tab, `Clicked ${line}.`)
        })
      })
    },
    {
      ...browserToolSpec('browser_type'),
      execute: async (input) => attendedOnly(context, 'browser_type') ?? act('browser_type', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const { locator, line } = element(tab, text(input.ref))
        const secret = SENSITIVE_FIELD.test(line) || await locator.evaluate(field => field.getAttribute('type') === 'password' || /cc-|one-time-code|current-password|new-password/.test(field.getAttribute('autocomplete') ?? '')).catch(() => false)
        if (secret) return 'That field takes a password, a card number or a code. Ask the user to fill it themselves.'
        if (input.submit === true) {
          const refusal = await approve(context, 'browser_type', tab, `submit ${line}`, { ...input, text: `[${text(input.text).length} characters]` })
          if (refusal) return refusal
        }
        return shown(tab, 'type', presenceTargetLabel(line), async () => {
          await point(tab, locator, 'type', line)
          await locator.fill(text(input.text))
          if (input.submit === true) await locator.press('Enter')
          return done(tab, `Typed ${text(input.text).length} characters into ${line}${input.submit === true ? ' and submitted' : ''}.`)
        })
      })
    },
    {
      ...browserToolSpec('browser_select'),
      execute: async (input) => attendedOnly(context, 'browser_select') ?? act('browser_select', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const { locator, line } = element(tab, text(input.ref))
        const values = Array.isArray(input.values) ? input.values.filter((value): value is string => typeof value === 'string') : []
        return shown(tab, 'select', presenceTargetLabel(line), async () => {
          await point(tab, locator, 'select', line)
          const chosen = await locator.selectOption(values)
          return done(tab, `Chose ${chosen.join(', ') || 'nothing'} in ${line}.`)
        })
      })
    },
    {
      ...browserToolSpec('browser_press'),
      execute: async (input) => attendedOnly(context, 'browser_press') ?? act('browser_press', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const key = text(input.key).trim()
        if (/(^|\+)Enter$/i.test(key)) {
          // Runs in the page: what has focus, and whether Enter there would send something.
          const focused = await tab.page.evaluate(`(() => {
            const node = document.activeElement
            if (!node) return ''
            const sends = node.tagName === 'TEXTAREA' || node.isContentEditable || !!node.closest('form')
            return sends ? 'submit ' + (node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.tagName.toLowerCase()) + ' form' : ''
          })()`).then((value) => String(value ?? '')).catch(() => '')
          if (focused) {
            const refusal = await approve(context, 'browser_press', tab, `${focused} (send)`, input)
            if (refusal) return refusal
          }
        }
        return shown(tab, 'press', key, async () => {
          await tab.page.keyboard.press(key)
          return done(tab, `Pressed ${key}.`)
        })
      })
    },
    {
      ...browserToolSpec('browser_scroll'),
      execute: (input) => act('browser_scroll', async () => {
        const tab = await session().tab(text(input.tab) || null)
        const target = text(input.ref) ? element(tab, text(input.ref)) : null
        const direction = input.direction === 'up' ? 'up' : 'down'
        return shown(tab, 'scroll', target ? presenceTargetLabel(target.line) : direction, async () => {
          if (target) {
            await target.locator.scrollIntoViewIfNeeded()
            await point(tab, target.locator, 'scroll', target.line)
          } else await tab.page.mouse.wheel(0, direction === 'up' ? -650 : 650)
          return withPreview(tab, untrusted(`Scrolled. ${await where(tab)}`))
        })
      })
    },
    {
      ...browserToolSpec('browser_wait'),
      execute: (input) => act('browser_wait', async () => {
        const tab = await session().tab(text(input.tab) || null)
        if (text(input.text)) {
          await tab.page.getByText(text(input.text)).first().waitFor({ timeout: 30_000 })
          return untrusted(`"${text(input.text)}" is on the page. ${await where(tab)}`)
        }
        await tab.page.waitForTimeout(Math.min(10_000, Math.max(1, Math.floor(Number(input.ms)) || 1000)))
        return untrusted(`Waited. ${await where(tab)}`)
      })
    },
    {
      ...browserToolSpec('browser_tabs'),
      execute: (input) => act('browser_tabs', async () => {
        const browser = session()
        if (input.op === 'new') {
          const url = text(input.url).trim()
          if (url) {
            const refusal = await browser.network.refusal(url)
            if (refusal) return refusal
          }
          const tab = await browser.open()
          if (url) await tab.page.goto(url, { waitUntil: 'domcontentloaded' })
          return untrusted(`Opened ${await where(tab)}`)
        }
        if (input.op === 'switch') return untrusted(`Now in ${await where(await browser.select(text(input.tab)))}`)
        if (input.op === 'close') {
          const tab = await browser.tab(text(input.tab) || null)
          await tab.page.close()
          return `Closed ${tab.id}.`
        }
        if (!browser.started) return 'No tabs are open yet. browser_navigate opens one.'
        await browser.refresh?.()
        return untrusted(browser.list().map((tab) => `${tab.current ? '*' : ' '} ${tab.id} ${tab.url}`).join('\n'))
      })
    }
  ]
}
