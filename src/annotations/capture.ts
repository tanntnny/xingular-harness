// The terminal's capture surface for page notes (PROP-0017, PROP-0018, ADR-0108). A front end captures
// in one kind of target, the page bridge: a page or app window that loaded the bridge script the agent
// injected into the project (`page_notes_attach`). The person selects text, clicks an element, or
// inspects with the popover; the front end pulls what they did through the page helper.
import { randomUUID } from 'node:crypto'

import { NotesBridge, type BridgeInfo } from './bridge'
import { pageReply, type PageOperation, type ToolbarCommand, type ToolbarSyncState } from './pageScript'
import type { NoteApp, NoteTarget } from './store'

export interface CaptureEnvelope {
  url: string
  title: string
  documentId: string
  target: NoteTarget
}

export type CaptureTargetSpec = { kind: 'bridge'; name?: string | null }

export interface CaptureWindow {
  id: string
  url: string
  title: string
  current: boolean
}

/** One comment the person submitted in the inspector's popover. */
export interface InspectResult extends CaptureEnvelope {
  body: string
  action: 'save' | 'send'
}

export interface InspectState {
  /** False once the person or the page ended it. */
  active: boolean
  /** Whether the element picker is active (when false, clicks pass through for normal page routing). */
  pickActive?: boolean
  url: string
  title: string
  documentId: string
  result: InspectResult | null
  command?: ToolbarCommand | null
  /** The app the window belongs to, for the note's source. */
  app: NoteApp | null
}

/** A page that loaded the bridge script and is connected now. */
export interface LivePageTarget {
  id: string
  kind: 'bridge'
  title: string
  url: string
  windowId: string
}

export interface AnnotationCaptureOptions {
  stateDir: string
  bridge?: NotesBridge
  /** Milliseconds between checks while waiting for a page to connect; tests shorten it. */
  waitPollMs?: number
}

/** Pages that loaded the page bridge script. Every answer is page data the page could forge. */
class BridgeTarget {
  readonly kind = 'bridge' as const
  private current: string | null = null

  constructor(private readonly bridge: NotesBridge, readonly app: NoteApp) {}

  private window(): string {
    const windows = this.bridge.list()
    if (this.current && windows.some((window) => window.id === this.current)) return this.current
    this.current = windows.sort((left, right) => right.lastSeen - left.lastSeen)[0]?.id ?? null
    if (!this.current) throw new Error('No page has loaded the toolbar script yet. Inject it with page_notes_attach, then open or reload the page.')
    return this.current
  }

  evaluate(operation: PageOperation): Promise<unknown> {
    return this.bridge.call(this.window(), operation)
  }

  windows(): CaptureWindow[] {
    const current = this.bridge.list().length ? this.window() : null
    return this.bridge.list().map((window) => ({ id: window.id, url: window.url, title: window.title, current: window.id === current }))
  }

  select(id: string): void {
    if (!this.bridge.list().some((window) => window.id === id)) throw new Error(`There is no page ${id}.`)
    this.current = id
  }
}

export class AnnotationCapture {
  private readonly targets = new Map<string, BridgeTarget>()
  private readonly inspecting = new Map<string, { captureId: string; documentId: string | null; pickActive: boolean }>()
  readonly bridge: NotesBridge

  constructor(private readonly options: AnnotationCaptureOptions) {
    this.bridge = options.bridge ?? new NotesBridge({ stateDir: options.stateDir })
  }

  private target(key: string): BridgeTarget {
    const target = this.targets.get(key)
    if (!target) throw new Error('No page is attached. Call annotate_live_open first.')
    return target
  }

  private async call<T>(key: string, operation: PageOperation): Promise<T> {
    return pageReply<T>(await this.target(key).evaluate(operation))
  }

  /** What `key` captures in now, with the script a page loads to be captured. */
  describe(key: string): { kind: 'bridge'; attached: boolean; app: NoteApp | null; inspecting: boolean; pickActive?: boolean; bridge?: { snippet: string } } {
    const target = this.targets.get(key)
    const bridge = target ? this.bridge.current() : null
    const inspectState = this.inspecting.get(key)
    return {
      kind: 'bridge',
      attached: Boolean(target),
      app: target?.app ?? null,
      inspecting: Boolean(inspectState),
      ...(inspectState ? { pickActive: inspectState.pickActive } : {}),
      ...(bridge ? { bridge: { snippet: bridge.snippet } } : {})
    }
  }

  /** Starts the page bridge (once) and captures in the pages that load its script. */
  async attach(key: string, spec: CaptureTargetSpec = { kind: 'bridge' }): Promise<{ kind: 'bridge'; app: NoteApp | null; windows: CaptureWindow[]; bridge: BridgeInfo }> {
    if (spec.kind !== 'bridge') throw new Error('The only capture target is the page bridge.')
    const bridge = await this.bridge.start()
    const old = this.targets.get(key)
    const target = new BridgeTarget(this.bridge, { kind: 'bridge', name: (spec.name?.trim() || 'Page').slice(0, 200) })
    this.targets.set(key, target)
    if (old) this.inspecting.delete(key)
    return { kind: 'bridge', app: target.app, windows: target.windows(), bridge }
  }

  windows(key: string): CaptureWindow[] {
    return this.targets.get(key)?.windows() ?? []
  }

  /** The pages connected to the bridge now, most recently seen first. */
  pages(): LivePageTarget[] {
    return this.bridge.list()
      .sort((left, right) => right.lastSeen - left.lastSeen)
      .map((window) => ({ id: `bridge:${window.id}`, kind: 'bridge' as const, title: (window.title || window.url || 'Connected page').slice(0, 120), url: window.url, windowId: window.id }))
  }

  /**
   * Waits until at least one page has connected to the bridge, `stopped` returns true, or `timeoutMs`
   * passes. Returns the pages connected then (empty on a timeout).
   */
  async waitForPages(timeoutMs: number, stopped: () => boolean = () => false): Promise<LivePageTarget[]> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const pages = this.pages()
      const left = deadline - Date.now()
      if (pages.length || stopped() || left <= 0) return pages
      await new Promise((resolve) => setTimeout(resolve, Math.min(this.options.waitPollMs ?? 250, left)))
    }
  }

  /** Switches to another page; an inspector there starts again. */
  async selectWindow(key: string, id: string): Promise<void> {
    const inspecting = this.inspecting.has(key)
    const pickActive = this.inspecting.get(key)?.pickActive ?? true
    if (inspecting) await this.stopInspect(key).catch(() => undefined)
    this.target(key).select(id)
    if (inspecting) await this.inspect(key, { pickActive })
  }

  identity(key: string): Promise<{ url: string; title: string; documentId: string }> {
    return this.call(key, { operation: 'identity' })
  }

  /** Starts listening for the person's selection or click. Returns the id `capture` takes. */
  async begin(key: string, kind: 'text' | 'element'): Promise<{ captureId: string }> {
    this.inspecting.delete(key)
    const captureId = randomUUID()
    await this.call(key, { operation: 'begin', kind, captureId })
    return { captureId }
  }

  /** What the person selected, or null when nothing is selected yet. */
  capture(key: string, captureId: string): Promise<CaptureEnvelope | null> {
    return this.call(key, { operation: 'capture', captureId })
  }

  async cancel(key: string, captureId?: string): Promise<void> {
    if (!this.targets.has(key)) return
    await this.call(key, { operation: 'cancel', ...(captureId ? { captureId } : {}) })
  }

  /** Turns on the floating bottom toolbar and inspector in the current page. */
  async inspect(key: string, options: { pickActive?: boolean; sync?: ToolbarSyncState } = {}): Promise<{ captureId: string }> {
    const captureId = randomUUID()
    const pickActive = options.pickActive ?? true
    await this.call(key, { operation: 'begin', kind: 'inspect', captureId, pickActive, ...(options.sync ? { sync: options.sync } : {}) })
    const identity = await this.identity(key).catch(() => null)
    this.inspecting.set(key, { captureId, documentId: identity?.documentId ?? null, pickActive })
    return { captureId }
  }

  /** Toggles the element picker on/off while keeping the floating bottom toolbar mounted in the page. */
  async setPick(key: string, pickActive: boolean): Promise<{ active: boolean; pickActive: boolean }> {
    const state = this.inspecting.get(key)
    if (!state) {
      if (!pickActive) return { active: false, pickActive: false }
      await this.inspect(key, { pickActive: true })
      return { active: true, pickActive: true }
    }
    const result = await this.call<{ active: boolean; pickActive: boolean }>(key, { operation: 'setPick', pickActive })
    state.pickActive = result.pickActive
    return result
  }

  /** Pushes queued notes and Before/After review state into the floating bottom toolbar. */
  async sync(key: string, sync: ToolbarSyncState): Promise<void> {
    if (!this.inspecting.has(key) || !this.targets.has(key)) return
    await this.call(key, { operation: 'sync', sync }).catch(() => undefined)
  }

  async stopInspect(key: string): Promise<void> {
    const state = this.inspecting.get(key)
    this.inspecting.delete(key)
    if (state && this.targets.has(key)) await this.call(key, { operation: 'cancel', captureId: state.captureId }).catch(() => undefined)
  }

  /**
   * The next comment or toolbar command the person submitted, if any. A new document (a reload, a
   * route link) loses the toolbar; it is mounted again there with its `pickActive` state preserved.
   */
  async next(key: string, sync?: ToolbarSyncState): Promise<InspectState> {
    const target = this.target(key)
    const state = this.inspecting.get(key)
    if (!state) throw new Error('The inspector is off.')
    const reply = await target.evaluate({ operation: 'next', captureId: state.captureId, ...(sync ? { sync } : {}) })
    const value = pageReply<Omit<InspectState, 'app'>>(reply)
    if (value.active && typeof value.pickActive === 'boolean') state.pickActive = value.pickActive
    if (!value.active && this.inspecting.get(key) === state && value.documentId !== state.documentId) {
      await target.evaluate({ operation: 'begin', kind: 'inspect', captureId: state.captureId, pickActive: state.pickActive, ...(sync ? { sync } : {}) })
      state.documentId = value.documentId
      return { ...value, active: true, pickActive: state.pickActive, result: null, command: null, app: target.app }
    }
    if (!value.active) this.inspecting.delete(key)
    return { ...value, app: target.app }
  }

  async toast(key: string, text: string): Promise<void> {
    await this.call(key, { operation: 'toast', text: text.slice(0, 200) })
  }

  async release(key: string): Promise<void> {
    this.targets.delete(key)
    this.inspecting.delete(key)
  }

  async close(): Promise<void> {
    this.targets.clear()
    this.inspecting.clear()
    await this.bridge.close()
  }
}
