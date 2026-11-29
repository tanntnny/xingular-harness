// One live browser for one session: an isolated profile, numbered tabs, and the refs of each
// tab's latest snapshot. Calls run one at a time; the browser starts on first use and closes when
// the session ends or sits idle.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Browser, BrowserContext, Locator, Page } from 'playwright-core'

import { PRESENCE_KEY, PRESENCE_QUIET_SCRIPT, presenceCall } from '../presence/overlayScript'
import type { BrowserConfig } from './config'
import type { NetworkPolicy } from './network'
import type { BrowserPagePresence } from './tools'

/** Any name as a file or folder name: other characters become `_`. */
export const fileName = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 100) || '_'

export const VIEWPORT = { width: 1280, height: 800 }
export const ACTION_TIMEOUT_MS = 15_000
export const NAVIGATION_TIMEOUT_MS = 30_000

function isClosedBrowserError(error: unknown): boolean {
  return error instanceof Error && /Target page, context or browser has been closed|browser has been closed|context has been closed/i.test(error.message)
}

export interface Tab {
  id: string
  page: Page
  /** Bumped on every navigation of the tab's main frame: refs of an earlier generation are stale. */
  generation: number
  /** Refs of the latest snapshot, with the snapshot line that names each. */
  refs: Map<string, string>
  refsGeneration: number
}

export interface Download {
  tab: string
  path: string
  name: string
}

/** Opens a browser context; tests replace it. */
export type Launcher = (input: { profileDir: string | null; downloads: string; config: BrowserConfig }) => Promise<{ context: BrowserContext; browser: Browser | null; attached: boolean }>

export const launchBrowser: Launcher = async ({ profileDir, downloads, config }) => {
  const { chromium } = await import('playwright-core')
  if (config.cdpUrl) {
    // A browser a person runs: we open our own context in it and never close the browser itself.
    const browser = await chromium.connectOverCDP(config.cdpUrl)
    const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true })
    return { context, browser, attached: true }
  }
  const options = { headless: !config.headed, viewport: VIEWPORT, acceptDownloads: true, downloadsPath: downloads }
  const attempts: { channel?: string; executablePath?: string }[] = config.executablePath ? [{ executablePath: config.executablePath }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}]
  let last: unknown = null
  for (const attempt of attempts) {
    try {
      const context = profileDir
        ? await chromium.launchPersistentContext(profileDir, { ...options, ...attempt })
        : await (await chromium.launch({ ...options, ...attempt })).newContext({ viewport: VIEWPORT, acceptDownloads: true })
      return { context, browser: context.browser(), attached: false }
    } catch (error) {
      last = error
    }
  }
  throw new Error(`No browser could be started. Install Google Chrome, or run \`npx playwright install chromium\`. (${last instanceof Error ? last.message.split('\n')[0] : String(last)})`)
}

export interface BrowserSessionOptions {
  key: string
  /** The profile kept for this caller, or null for a throwaway one. */
  profileDir: string | null
  downloadsDir: string
  config: () => BrowserConfig
  network: NetworkPolicy
  launch: Launcher
  idleMs: number
  onIdle: () => void
}

export class BrowserSession {
  private closed = false
  private context: BrowserContext | null = null
  private browser: Browser | null = null
  private attached = false
  private starting: Promise<void> | null = null
  private readonly tabs = new Map<string, Tab>()
  private current: string | null = null
  private nextTab = 1
  private queue: Promise<unknown> = Promise.resolve()
  private idle: NodeJS.Timeout | null = null
  private temporaryProfile: string | null = null
  readonly downloads: Download[] = []
  /** Set when the kept profile was in use and a throwaway one was opened instead. */
  profileNote: string | null = null

  constructor(private readonly options: BrowserSessionOptions) {}

  /** The overlay is drawn only where a person can see the window: a headed browser or one they attached. */
  get presence(): BrowserPagePresence | null {
    const config = this.options.config()
    return config.headed || config.cdpUrl ? PAGE_PRESENCE : null
  }

  /** Runs `work` after every earlier call of this session has finished. */
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    this.touch()
    return next
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.options.onIdle(), this.options.idleMs)
    this.idle.unref?.()
  }

  private async start(): Promise<void> {
    if (this.closed) throw new Error('The browser session has ended.')
    if (this.context) return
    this.starting ??= (async () => {
      mkdirSync(this.options.downloadsDir, { recursive: true })
      let launched: Awaited<ReturnType<Launcher>>
      try {
        launched = await this.options.launch({ profileDir: this.options.profileDir, downloads: this.options.downloadsDir, config: this.options.config() })
      } catch (error) {
        // Another session holds the kept profile: work in a throwaway one rather than wait.
        if (!this.options.profileDir || !/ProcessSingleton|already in use|lock/i.test(String(error))) throw error
        this.temporaryProfile = mkdtempSync(join(tmpdir(), `harness-browser-${fileName(this.options.key)}-`))
        launched = await this.options.launch({ profileDir: this.temporaryProfile, downloads: this.options.downloadsDir, config: this.options.config() })
        this.profileNote = 'The saved browser profile is in use by another session, so this one started without its sign-ins.'
      }
      this.context = launched.context
      this.browser = launched.browser
      this.attached = launched.attached
      const context = launched.context
      context.on('close', () => this.forget(context))
      launched.browser?.on('disconnected', () => this.forget(context))
      context.setDefaultTimeout(ACTION_TIMEOUT_MS)
      context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS)
      await context.route('**/*', async (route) => {
        const refusal = await this.options.network.refusal(route.request().url())
        if (refusal) await route.abort('blockedbyclient')
        else await route.continue()
      })
      context.on('page', (page) => this.adopt(page))
      for (const page of context.pages()) this.adopt(page)
    })()
    try {
      await this.starting
      if (this.closed) throw new Error('The browser session has ended.')
    } finally {
      this.starting = null
    }
  }

  private adopt(page: Page): Tab {
    const existing = [...this.tabs.values()].find((tab) => tab.page === page)
    if (existing) return existing
    const tab: Tab = { id: `t${this.nextTab++}`, page, generation: 0, refs: new Map(), refsGeneration: -1 }
    this.tabs.set(tab.id, tab)
    this.current ??= tab.id
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) tab.generation += 1
    })
    page.on('close', () => {
      this.tabs.delete(tab.id)
      if (this.current === tab.id) this.current = this.tabs.keys().next().value ?? null
    })
    page.on('download', (download) => {
      const name = fileName(download.suggestedFilename() || 'download')
      const path = join(this.options.downloadsDir, `${Date.now()}-${name}`)
      void download.saveAs(path).then(() => this.downloads.push({ tab: tab.id, path, name })).catch(() => undefined)
    })
    return tab
  }

  private forget(context: BrowserContext): void {
    if (this.context !== context) return
    this.context = null
    this.browser = null
    this.attached = false
    this.tabs.clear()
    this.current = null
  }

  /** A tab by id, or the current one, starting the browser and opening a first tab when needed. */
  async tab(id?: string | null): Promise<Tab> {
    await this.start()
    if (id) {
      const tab = this.tabs.get(id)
      if (!tab) throw new Error(`There is no tab ${id}. browser_tabs lists them.`)
      return tab
    }
    if (this.current && this.tabs.has(this.current)) return this.tabs.get(this.current)!
    return this.open()
  }

  async open(): Promise<Tab> {
    let lastClosedError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.start()
      const context = this.context
      if (!context) continue
      try {
        const page = await context.newPage()
        if (this.context !== context) {
          await page.close().catch(() => undefined)
          continue
        }
        const tab = this.adopt(page)
        this.current = tab.id
        return tab
      } catch (error) {
        if (attempt !== 0 || !isClosedBrowserError(error)) throw error
        lastClosedError = error
        this.forget(context)
        await context.close().catch(() => undefined)
      }
    }
    throw lastClosedError ?? new Error('The browser closed while opening a page.')
  }

  select(id: string): Tab {
    const tab = this.tabs.get(id)
    if (!tab) throw new Error(`There is no tab ${id}.`)
    this.current = id
    return tab
  }

  list(): { id: string; url: string; current: boolean }[] {
    return [...this.tabs.values()].map((tab) => ({ id: tab.id, url: tab.page.url(), current: tab.id === this.current }))
  }

  /** What pages in this browser may reach. */
  get network(): NetworkPolicy {
    return this.options.network
  }

  get currentId(): string | null {
    return this.current
  }

  get started(): boolean {
    return this.context !== null
  }

  async close(): Promise<void> {
    this.closed = true
    await this.starting?.catch(() => undefined)
    if (this.idle) clearTimeout(this.idle)
    const { context, browser, attached } = this
    this.context = null
    this.browser = null
    this.tabs.clear()
    this.current = null
    await context?.close().catch(() => undefined)
    // An attached browser belongs to a person: only our context goes.
    if (!attached) await browser?.close().catch(() => undefined)
    if (this.temporaryProfile) rmSync(this.temporaryProfile, { recursive: true, force: true })
    this.temporaryProfile = null
  }
}

/** Runs the overlay's source in the page as one expression: installed once, quiet until the agent acts. */
const INSTALL = `(() => { ${PRESENCE_QUIET_SCRIPT}; return true })()`

const pageOf = (tab: { page: unknown }): Page => tab.page as Page

/** The in-page overlay of the isolated browser. Drawing never fails an action: every error is dropped. */
const PAGE_PRESENCE: BrowserPagePresence = {
  point: async (tab, locator, kind, label) => {
    try {
      await pageOf(tab).evaluate(INSTALL)
      await (locator as unknown as Locator).evaluate(
        (element, arg) => {
          const api = (globalThis as Record<symbol, { point?(target: unknown, kind: string, label: string): Promise<void> } | undefined>)[Symbol.for(arg.key)]
          return api?.point?.(element, arg.kind, arg.label)
        },
        { key: PRESENCE_KEY, kind, label },
        { timeout: 3_000 }
      )
    } catch {
      // The page navigated or closed under the cursor: the action itself decides what happened.
    }
  },
  navigated: async (tab) => {
    try {
      await pageOf(tab).evaluate(INSTALL)
      await pageOf(tab).evaluate(presenceCall('navigate'))
    } catch {
      // nothing to draw on
    }
  },
  hidden: async (tab, work) => {
    await pageOf(tab).evaluate(presenceCall('hide')).catch(() => undefined)
    try {
      return await work()
    } finally {
      await pageOf(tab).evaluate(presenceCall('show')).catch(() => undefined)
    }
  }
}
