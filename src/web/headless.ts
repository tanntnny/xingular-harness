// Foundation-owned Tier 2 headless browser engine: vendored Obscura (Rust + V8) with automatic
// headless Chromium (playwright-core) fallback. Never touches the person's visible browser tabs,
// saved logins, or persistent profiles.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import type { Browser, BrowserContext, Page } from 'playwright-core'

import type { BrowserConfig } from '../browser/config'
import { NetworkPolicy } from '../browser/network'
import { launchBrowser, VIEWPORT, type Launcher } from '../browser/session'
import { logDiagnostic } from '../core/bus'
import { htmlToMarkdown } from './markdown'
import { webAddress } from './safeRequest'

const execFileAsync = promisify(execFile)

export type HeadlessEngineKind = 'obscura' | 'chromium'
export type HeadlessEngineChoice = 'auto' | HeadlessEngineKind

export interface RenderedPage {
  url: string
  finalUrl: string
  title: string
  html: string
  markdown: string
  engine: HeadlessEngineKind
}

export interface HeadlessRenderer {
  /** Renders a strictly public URL with JavaScript enabled, no cookies, and SSRF enforcement. */
  renderPublicPage(url: string, options?: { timeoutMs?: number }): Promise<RenderedPage>
}

export interface HeadlessTabSnapshot {
  url: string
  title: string
  tree: string
  refs: Map<string, string>
  /** Whether refs came from Playwright ariaSnapshot or the in-page DOM fallback. */
  refMode: 'aria' | 'dom'
}

export interface HeadlessElementInfo {
  tag: string
  type: string
  name: string
  id: string
  autocomplete: string
  ariaLabel: string
  placeholder: string
}

export interface HeadlessTab {
  readonly id: string
  readonly engine: HeadlessEngineKind
  generation: number
  refs: Map<string, string>
  refsGeneration: number
  refMode: 'aria' | 'dom'
  url(): string
  title(): Promise<string>
  goto(url: string, timeoutMs?: number): Promise<{ status: number | null; url: string; title: string }>
  content(): Promise<string>
  snapshot(depth?: number): Promise<HeadlessTabSnapshot>
  screenshot(ref?: string): Promise<Buffer>
  elementInfo(ref: string): Promise<HeadlessElementInfo>
  click(ref: string, options?: { double?: boolean; button?: 'left' | 'right' | 'middle' }): Promise<void>
  type(ref: string, text: string, submit?: boolean): Promise<void>
  press(key: string): Promise<void>
  scroll(direction: 'up' | 'down', ref?: string): Promise<void>
  wait(options: { text?: string; ms?: number }): Promise<void>
  evaluate(expression: string): Promise<unknown>
  close(): Promise<void>
}

export interface HeadlessEngineOptions {
  /** Current browser config for `web_browse` network rules (allowPrivate, allowedDomains). */
  config: () => BrowserConfig
  /** Replaces Obscura binary discovery in tests. */
  obscuraBin?: string | null
  /** Replaces `obscura fetch` execution in tests. */
  runObscuraFetch?: (bin: string, args: string[], timeoutMs: number) => Promise<string>
  /** Replaces headless Chromium launch in tests. */
  launchChromium?: Launcher
  /** Replaces `web_browse` network policy in tests. */
  network?: NetworkPolicy
  /** Replaces public-only network policy for `web_fetch` fallback in tests. */
  publicNetwork?: NetworkPolicy
  idleMs?: number
}

const DEFAULT_IDLE_MS = 5 * 60_000
const FETCH_TIMEOUT_MS = 25_000
const DAEMON_READY_TIMEOUT_MS = 10_000
const MAX_FETCH_BUFFER = 8 * 1024 * 1024

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Locates the compiled Obscura binary from env, Harness dist, vendor target, or PATH. */
export function findObscuraBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.XAGENT_OBSCURA_BIN?.trim()
  if (explicit && isExecutable(explicit)) return explicit

  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(here, '..', '..', 'dist', 'bin', 'obscura'),
    resolve(here, '..', '..', '..', 'dist', 'bin', 'obscura'),
    resolve(here, '..', '..', 'bin', 'obscura'),
    resolve(here, 'bin', 'obscura'),
    resolve(here, '..', '..', 'vendor', 'obscura', 'target', 'release', 'obscura'),
    resolve(here, '..', '..', '..', 'vendor', 'obscura', 'target', 'release', 'obscura'),
    resolve(here, '..', '..', '..', 'Harness', 'dist', 'bin', 'obscura')
  ]
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate
  }

  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    const candidate = join(dir, 'obscura')
    if (isExecutable(candidate)) return candidate
  }
  return null
}

/**
 * In-page accessible tree builder used when a CDP engine does not implement Playwright's internal
 * `ariaSnapshot({ mode: 'ai' })` (or as a fast, deterministic DOM ref fallback).
 */
const DOM_SNAPSHOT_SCRIPT = `(maxDepth) => {
  const refs = (window.__xagentHeadlessRefs = new Map());
  let nextId = 1;
  const lines = [];
  const INTERACTIVE = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'META', 'LINK', 'HEAD']);
  const visible = (el) => {
    if (!el || el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    try {
      const style = window.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    } catch {}
    return true;
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON') return 'button';
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SELECT') return 'combobox';
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'NAV') return 'navigation';
    if (tag === 'MAIN') return 'main';
    if (tag === 'FORM') return 'form';
    if (tag === 'IMG') return 'img';
    return null;
  };
  const labelOf = (el) => {
    const raw = el.getAttribute('aria-label')
      || el.getAttribute('placeholder')
      || el.getAttribute('alt')
      || el.getAttribute('title')
      || (el.tagName === 'INPUT' && el.value ? el.value : '')
      || (el.textContent || '');
    return raw.replace(/\\s+/g, ' ').trim().slice(0, 120);
  };
  const walk = (node, depth) => {
    if (lines.length >= 500) return;
    if (maxDepth && depth > maxDepth) return;
    if (node.nodeType !== 1) return;
    const el = node;
    if (SKIP.has(el.tagName) || !visible(el)) return;
    const role = roleOf(el);
    const interactive = INTERACTIVE.has(el.tagName)
      || el.getAttribute('tabindex') !== null
      || role === 'button' || role === 'link' || role === 'textbox' || role === 'combobox' || role === 'checkbox' || role === 'tab';
    if (role || interactive) {
      const label = labelOf(el);
      if (interactive || role === 'heading' || label) {
        let refPart = '';
        if (interactive) {
          const ref = 'e' + (nextId++);
          refs.set(ref, el);
          refPart = ' [ref=' + ref + ']';
        }
        const href = el.tagName === 'A' && el.getAttribute('href') ? ' (' + el.getAttribute('href').slice(0, 120) + ')' : '';
        const indent = '  '.repeat(Math.min(depth, 12));
        lines.push(indent + '- ' + (role || el.tagName.toLowerCase()) + (label ? ' ' + JSON.stringify(label) : '') + refPart + href);
        if (interactive && el.tagName !== 'FORM' && el.tagName !== 'NAV' && el.tagName !== 'MAIN') return;
      }
    }
    for (const child of el.children) walk(child, depth + (role ? 1 : 0));
  };
  if (document.body) walk(document.body, 0);
  return lines.join('\\n');
}`

interface ObscuraDaemon {
  allowPrivate: boolean
  process: ChildProcess
  wsUrl: string
  httpUrl: string
  readyDir: string
  browser: Browser | null
  idle: NodeJS.Timeout | null
}

async function defaultRunObscuraFetch(bin: string, args: string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(bin, args, {
    timeout: timeoutMs,
    maxBuffer: MAX_FETCH_BUFFER,
    env: { ...process.env, RUST_LOG: 'error' }
  })
  return stdout
}

function parseReadyEndpoint(raw: string): { httpUrl: string; wsUrl: string } {
  try {
    const parsed = JSON.parse(raw) as { host?: unknown; port?: unknown; websocket_path?: unknown }
    if (typeof parsed.host === 'string' && typeof parsed.port === 'number') {
      const httpUrl = `http://${parsed.host}:${parsed.port}`
      const wsPath = typeof parsed.websocket_path === 'string' ? parsed.websocket_path : '/devtools/browser'
      return { httpUrl, wsUrl: `ws://${parsed.host}:${parsed.port}${wsPath}` }
    }
  } catch {
    // Plain host:port or URL fallback
  }
  const httpUrl = /^https?:\/\//.test(raw) ? raw : `http://${raw}`
  return { httpUrl, wsUrl: httpUrl.replace(/^http/, 'ws') }
}

async function waitForReadyFile(path: string, child: ChildProcess, timeoutMs: number): Promise<{ httpUrl: string; wsUrl: string }> {
  const deadline = Date.now() + timeoutMs
  let exited: string | null = null
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exited = `Obscura daemon exited early (code=${code ?? 'null'}, signal=${signal ?? 'null'}).`
  }
  child.once('exit', onExit)
  try {
    while (Date.now() < deadline) {
      if (exited) throw new Error(exited)
      if (existsSync(path)) {
        const raw = readFileSync(path, 'utf8').trim()
        if (raw) return parseReadyEndpoint(raw)
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error('Timed out waiting for Obscura CDP server to become ready.')
  } finally {
    child.off('exit', onExit)
  }
}

class CdpHeadlessTab implements HeadlessTab {
  generation = 0
  refs = new Map<string, string>()
  refsGeneration = -1
  refMode: 'aria' | 'dom' = 'aria'
  private closed = false

  constructor(
    readonly id: string,
    readonly engine: HeadlessEngineKind,
    private readonly page: Page,
    private readonly context: BrowserContext,
    private readonly ownsContext: boolean,
    private readonly network: NetworkPolicy
  ) {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) this.generation += 1
    })
  }

  url(): string {
    return this.page.url()
  }

  async title(): Promise<string> {
    try {
      return (await this.page.title()).trim()
    } catch {
      return ''
    }
  }

  async goto(address: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ status: number | null; url: string; title: string }> {
    const refusal = await this.network.refusal(address)
    if (refusal) throw new Error(refusal)
    const response = await this.page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await this.page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined)
    this.generation += 1
    return { status: response?.status() ?? null, url: this.page.url(), title: await this.title() }
  }

  async content(): Promise<string> {
    return this.page.content()
  }

  async snapshot(depth?: number): Promise<HeadlessTabSnapshot> {
    let tree = ''
    let refMode: 'aria' | 'dom' = 'aria'
    if (this.engine === 'chromium') {
      try {
        const raw = await (this.page as unknown as { ariaSnapshot(opts: { mode: 'ai'; depth?: number; timeout?: number }): Promise<string> })
          .ariaSnapshot({ mode: 'ai', ...(depth && depth > 0 ? { depth } : {}), timeout: 15_000 })
        if (raw && raw.trim()) tree = raw
      } catch {
        // Fall through to DOM snapshotter
      }
    }
    if (!tree) {
      refMode = 'dom'
      tree = await this.page.evaluate(`(${DOM_SNAPSHOT_SCRIPT})(${Number.isInteger(depth) && depth! > 0 ? depth : 0})`) as string
    }
    const refs = new Map<string, string>()
    for (const line of tree.split('\n')) {
      const ref = /\[ref=([a-z0-9]+)\]/i.exec(line)?.[1]
      if (ref) refs.set(ref, line.trim().replace(/^- /, '').slice(0, 240))
    }
    this.refs = refs
    this.refsGeneration = this.generation
    this.refMode = refMode
    return { url: this.url(), title: await this.title(), tree, refs, refMode }
  }

  async screenshot(ref?: string): Promise<Buffer> {
    if (ref && this.refMode === 'aria') {
      const locator = (this.page as unknown as { getByRef(id: string): { screenshot(opts: { type: 'jpeg'; quality: number }): Promise<Buffer> } }).getByRef(ref)
      return locator.screenshot({ type: 'jpeg', quality: 70 })
    }
    return this.page.screenshot({ type: 'jpeg', quality: 70 })
  }

  async elementInfo(ref: string): Promise<HeadlessElementInfo> {
    if (this.refMode === 'aria') {
      const locator = (this.page as unknown as {
        getByRef(id: string): { evaluate<T>(fn: (el: { tagName?: string; getAttribute(name: string): string | null }) => T): Promise<T> }
      }).getByRef(ref)
      return locator.evaluate((el) => ({
        tag: el.tagName?.toLowerCase() ?? '',
        type: el.getAttribute('type') ?? '',
        name: el.getAttribute('name') ?? '',
        id: el.getAttribute('id') ?? '',
        autocomplete: el.getAttribute('autocomplete') ?? '',
        ariaLabel: el.getAttribute('aria-label') ?? '',
        placeholder: el.getAttribute('placeholder') ?? ''
      }))
    }
    return this.page.evaluate(`((id) => {
      const el = window.__xagentHeadlessRefs?.get(id);
      if (!el) throw new Error('Ref ' + id + ' is no longer on the page. Take a fresh snapshot.');
      return {
        tag: (el.tagName || '').toLowerCase(),
        type: el.getAttribute('type') || '',
        name: el.getAttribute('name') || '',
        id: el.getAttribute('id') || '',
        autocomplete: el.getAttribute('autocomplete') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        placeholder: el.getAttribute('placeholder') || ''
      };
    })(${JSON.stringify(ref)})`) as Promise<HeadlessElementInfo>
  }

  async click(ref: string, options?: { double?: boolean; button?: 'left' | 'right' | 'middle' }): Promise<void> {
    if (this.refMode === 'aria') {
      const locator = (this.page as unknown as { getByRef(id: string): { click(o?: { button?: string }): Promise<void>; dblclick(o?: { button?: string }): Promise<void> } }).getByRef(ref)
      if (options?.double) await locator.dblclick({ button: options.button ?? 'left' })
      else await locator.click({ button: options?.button ?? 'left' })
      return
    }
    await this.page.evaluate(`(({ id, dbl }) => {
      const el = window.__xagentHeadlessRefs?.get(id);
      if (!el) throw new Error('Ref ' + id + ' is no longer on the page. Take a fresh snapshot.');
      el.scrollIntoView?.({ block: 'center' });
      if (dbl) el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      else el.click();
    })(${JSON.stringify({ id: ref, dbl: Boolean(options?.double) })})`)
  }

  async type(ref: string, value: string, submit?: boolean): Promise<void> {
    if (this.refMode === 'aria') {
      const locator = (this.page as unknown as { getByRef(id: string): { fill(v: string): Promise<void>; press(k: string): Promise<void> } }).getByRef(ref)
      await locator.fill(value)
      if (submit) await locator.press('Enter')
      return
    }
    await this.page.evaluate(`(({ id, text, enter }) => {
      const el = window.__xagentHeadlessRefs?.get(id);
      if (!el) throw new Error('Ref ' + id + ' is no longer on the page. Take a fresh snapshot.');
      el.focus?.();
      if ('value' in el) el.value = text;
      else el.textContent = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (enter) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        el.form?.requestSubmit?.();
      }
    })(${JSON.stringify({ id: ref, text: value, enter: Boolean(submit) })})`)
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key)
  }

  async scroll(direction: 'up' | 'down', ref?: string): Promise<void> {
    if (ref && this.refMode === 'aria') {
      const locator = (this.page as unknown as { getByRef(id: string): { scrollIntoViewIfNeeded(): Promise<void> } }).getByRef(ref)
      await locator.scrollIntoViewIfNeeded()
      return
    }
    if (ref) {
      await this.page.evaluate(`((id) => {
        window.__xagentHeadlessRefs?.get(id)?.scrollIntoView?.({ block: 'center' });
      })(${JSON.stringify(ref)})`)
      return
    }
    await this.page.evaluate(`window.scrollBy(0, ${direction === 'up' ? -640 : 640})`)
  }

  async wait(options: { text?: string; ms?: number }): Promise<void> {
    if (options.text) {
      await this.page.waitForFunction(`(document.body?.innerText ?? '').includes(${JSON.stringify(options.text)})`, undefined, { timeout: 20_000 })
    } else {
      await this.page.waitForTimeout(Math.min(10_000, Math.max(100, options.ms ?? 1_000)))
    }
  }

  async evaluate(expression: string): Promise<unknown> {
    return this.page.evaluate(expression)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.page.close().catch(() => undefined)
    if (this.ownsContext) await this.context.close().catch(() => undefined)
  }
}

/**
 * Manages Tier 2 headless rendering (`web_fetch` auto-fallback) and ephemeral background tabs
 * (`web_browse`), preferring the vendored Rust Obscura engine with automatic Chromium fallback.
 */
export class HeadlessEngine implements HeadlessRenderer {
  private readonly publicNetwork: NetworkPolicy
  private readonly browseNetwork: NetworkPolicy
  private readonly idleMs: number
  private readonly daemons = new Map<boolean, ObscuraDaemon>()
  private readonly daemonStarts = new Map<boolean, Promise<ObscuraDaemon>>()
  private readonly sessionTabs = new Map<string, Map<string, HeadlessTab>>()
  private chromiumBrowser: Browser | null = null
  private chromiumStarting: Promise<Browser> | null = null
  private chromiumIdle: NodeJS.Timeout | null = null
  private closed = false

  constructor(private readonly options: HeadlessEngineOptions) {
    this.publicNetwork = options.publicNetwork ?? new NetworkPolicy(() => ({
      ...options.config(),
      allowPrivate: false,
      allowedDomains: []
    }))
    this.browseNetwork = options.network ?? new NetworkPolicy(options.config)
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS
  }

  /** Path to the compiled Obscura binary, or null when only Chromium fallback is available. */
  obscuraBinary(): string | null {
    return this.options.obscuraBin !== undefined ? this.options.obscuraBin : findObscuraBinary()
  }

  /** Strictly public-only JS render used by `web_fetch` when static HTML needs JavaScript. */
  async renderPublicPage(address: string, options?: { timeoutMs?: number }): Promise<RenderedPage> {
    const url = webAddress(address)
    const refusal = await this.publicNetwork.refusal(url.href)
    if (refusal) throw new Error(refusal)
    const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS

    const bin = this.obscuraBinary()
    if (bin) {
      try {
        const timeoutSecs = String(Math.max(5, Math.ceil(timeoutMs / 1000)))
        const runFetch = this.options.runObscuraFetch ?? defaultRunObscuraFetch
        // No --allow-private-network flag: Obscura enforces SSRF blocking in Rust as defense-in-depth.
        const html = await runFetch(bin, ['fetch', url.href, '--dump', 'html', '--wait-until', 'networkidle2', '--timeout', timeoutSecs, '--quiet'], timeoutMs + 5_000)
        const { title, text } = htmlToMarkdown(html)
        if (text.trim().length >= 40) {
          return { url: url.href, finalUrl: url.href, title, html, markdown: text, engine: 'obscura' }
        }
        logDiagnostic('obscura fetch returned sparse text; falling back to headless chromium', new Error('empty markdown'), { url: `${url.origin}${url.pathname}` })
      } catch (error) {
        logDiagnostic('obscura fetch failed; falling back to headless chromium', error, { url: `${url.origin}${url.pathname}` })
      }
    }

    return this.renderPublicWithChromium(url.href, timeoutMs)
  }

  private async renderPublicWithChromium(address: string, timeoutMs: number): Promise<RenderedPage> {
    const tab = await this.openTabWithEngine('chromium', this.publicNetwork, 'fetch')
    try {
      const landed = await tab.goto(address, timeoutMs)
      const html = await tab.content()
      const { title, text } = htmlToMarkdown(html)
      return {
        url: address,
        finalUrl: landed.url || address,
        title: title || landed.title,
        html,
        markdown: text,
        engine: 'chromium'
      }
    } finally {
      await tab.close()
    }
  }

  /** Opens or retrieves a named ephemeral background tab for `web_browse` in one session. */
  async tabFor(sessionKey: string, name: string, preferred: HeadlessEngineChoice = 'auto'): Promise<HeadlessTab> {
    if (this.closed) throw new Error('The headless browser engine has closed.')
    let tabs = this.sessionTabs.get(sessionKey)
    if (!tabs) {
      tabs = new Map()
      this.sessionTabs.set(sessionKey, tabs)
    }
    const existing = tabs.get(name)
    if (existing && (preferred === 'auto' || existing.engine === preferred)) return existing
    if (existing) {
      await existing.close()
      tabs.delete(name)
    }
    const created = await this.openBrowseTab(name, preferred)
    tabs.set(name, created)
    return created
  }

  async closeTab(sessionKey: string, name: string): Promise<boolean> {
    const tabs = this.sessionTabs.get(sessionKey)
    const tab = tabs?.get(name)
    if (!tab) return false
    tabs!.delete(name)
    await tab.close()
    return true
  }

  async replaceWithChromium(sessionKey: string, name: string): Promise<HeadlessTab> {
    await this.closeTab(sessionKey, name)
    return this.tabFor(sessionKey, name, 'chromium')
  }

  private async openBrowseTab(id: string, preferred: HeadlessEngineChoice): Promise<HeadlessTab> {
    const wantObscura = preferred === 'obscura' || (preferred === 'auto' && this.obscuraBinary() !== null)
    if (wantObscura) {
      try {
        return await this.openTabWithEngine('obscura', this.browseNetwork, id)
      } catch (error) {
        if (preferred === 'obscura') throw error
        logDiagnostic('obscura browse tab failed; falling back to headless chromium', error, { tab: id })
      }
    }
    return this.openTabWithEngine('chromium', this.browseNetwork, id)
  }

  private async openTabWithEngine(engine: HeadlessEngineKind, network: NetworkPolicy, id: string): Promise<HeadlessTab> {
    if (engine === 'obscura') {
      const allowPrivate = network === this.browseNetwork && this.options.config().allowPrivate
      const daemon = await this.ensureObscuraDaemon(allowPrivate)
      const { chromium } = await import('playwright-core')
      if (!daemon.browser || !daemon.browser.isConnected()) {
        daemon.browser = await chromium.connectOverCDP(daemon.httpUrl)
      }
      const context = daemon.browser.contexts()[0] ?? await daemon.browser.newContext({ viewport: VIEWPORT })
      const page = await context.newPage()
      this.touchDaemon(daemon)
      return new CdpHeadlessTab(id, 'obscura', page, context, false, network)
    }

    const browser = await this.ensureChromiumBrowser()
    const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: false })
    await context.route('**/*', async (route) => {
      const refusal = await network.refusal(route.request().url())
      if (refusal) await route.abort('blockedbyclient')
      else await route.continue()
    })
    const page = await context.newPage()
    this.touchChromium()
    return new CdpHeadlessTab(id, 'chromium', page, context, true, network)
  }

  private async ensureObscuraDaemon(allowPrivate: boolean): Promise<ObscuraDaemon> {
    const existing = this.daemons.get(allowPrivate)
    if (existing && existing.process.exitCode === null && !existing.process.killed) {
      this.touchDaemon(existing)
      return existing
    }
    const pending = this.daemonStarts.get(allowPrivate)
    if (pending) return pending

    const starting = (async () => {
      const bin = this.obscuraBinary()
      if (!bin) throw new Error('Obscura binary is not installed.')
      const readyDir = join(tmpdir(), `xagent-obscura-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
      mkdirSync(readyDir, { recursive: true })
      const readyFile = join(readyDir, 'ready')
      const args = [
        ...(allowPrivate ? ['--allow-private-network'] : []),
        'serve',
        '--host', '127.0.0.1',
        '--port', '0',
        '--ready-file', readyFile,
        '--quiet'
      ]
      const child = spawn(bin, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, RUST_LOG: 'error' }
      })
      child.unref?.()
      let endpoint: { httpUrl: string; wsUrl: string }
      try {
        endpoint = await waitForReadyFile(readyFile, child, DAEMON_READY_TIMEOUT_MS)
      } catch (error) {
        child.kill('SIGTERM')
        rmSync(readyDir, { recursive: true, force: true })
        throw error
      }
      const daemon: ObscuraDaemon = {
        allowPrivate,
        process: child,
        wsUrl: endpoint.wsUrl,
        httpUrl: endpoint.httpUrl,
        readyDir,
        browser: null,
        idle: null
      }
      child.once('exit', () => {
        if (this.daemons.get(allowPrivate) === daemon) this.daemons.delete(allowPrivate)
        if (daemon.idle) clearTimeout(daemon.idle)
        rmSync(daemon.readyDir, { recursive: true, force: true })
      })
      this.daemons.set(allowPrivate, daemon)
      this.touchDaemon(daemon)
      return daemon
    })()

    this.daemonStarts.set(allowPrivate, starting)
    try {
      return await starting
    } finally {
      this.daemonStarts.delete(allowPrivate)
    }
  }

  private touchDaemon(daemon: ObscuraDaemon): void {
    if (daemon.idle) clearTimeout(daemon.idle)
    daemon.idle = setTimeout(() => void this.stopDaemon(daemon), this.idleMs)
    daemon.idle.unref?.()
  }

  private async stopDaemon(daemon: ObscuraDaemon): Promise<void> {
    if (this.daemons.get(daemon.allowPrivate) === daemon) this.daemons.delete(daemon.allowPrivate)
    if (daemon.idle) clearTimeout(daemon.idle)
    await daemon.browser?.close().catch(() => undefined)
    if (daemon.process.exitCode === null && !daemon.process.killed) daemon.process.kill('SIGTERM')
    rmSync(daemon.readyDir, { recursive: true, force: true })
  }

  private async ensureChromiumBrowser(): Promise<Browser> {
    if (this.chromiumBrowser && this.chromiumBrowser.isConnected()) {
      this.touchChromium()
      return this.chromiumBrowser
    }
    this.chromiumStarting ??= (async () => {
      const launch = this.options.launchChromium ?? launchBrowser
      const launched = await launch({
        profileDir: null,
        downloads: join(tmpdir(), 'xagent-headless-downloads'),
        config: { ...this.options.config(), backend: 'isolated', cdpUrl: null, headed: false }
      })
      const browser = launched.browser
      if (!browser) throw new Error('Headless Chromium did not return a browser handle.')
      // We open per-call contexts on `browser`, so close the unused initial context.
      await launched.context.close().catch(() => undefined)
      browser.once('disconnected', () => {
        if (this.chromiumBrowser === browser) this.chromiumBrowser = null
      })
      this.chromiumBrowser = browser
      this.touchChromium()
      return browser
    })()
    try {
      return await this.chromiumStarting
    } finally {
      this.chromiumStarting = null
    }
  }

  private touchChromium(): void {
    if (this.chromiumIdle) clearTimeout(this.chromiumIdle)
    this.chromiumIdle = setTimeout(() => void this.stopChromium(), this.idleMs)
    this.chromiumIdle.unref?.()
  }

  private async stopChromium(): Promise<void> {
    if (this.chromiumIdle) clearTimeout(this.chromiumIdle)
    this.chromiumIdle = null
    const browser = this.chromiumBrowser
    this.chromiumBrowser = null
    await browser?.close().catch(() => undefined)
  }

  async release(sessionKey: string): Promise<void> {
    const tabs = this.sessionTabs.get(sessionKey)
    if (!tabs) return
    this.sessionTabs.delete(sessionKey)
    await Promise.all([...tabs.values()].map((tab) => tab.close()))
  }

  async close(): Promise<void> {
    this.closed = true
    const allTabs = [...this.sessionTabs.values()].flatMap((map) => [...map.values()])
    this.sessionTabs.clear()
    await Promise.all([
      ...allTabs.map((tab) => tab.close()),
      ...[...this.daemons.values()].map((daemon) => this.stopDaemon(daemon)),
      this.stopChromium()
    ])
  }
}
