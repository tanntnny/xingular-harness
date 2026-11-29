// User-facing web and browser capabilities are built-in World plugins. Their calls pass through
// the same gate as every other tool (page 13); Foundation owns shared policy and lifecycles.
import type { SecretStore } from '../accounts/secrets'
import type { CallerContext } from '../core/caller'
import * as attachments from '../plugins/attachments'
import { BUILTIN_PLUGIN_REGISTRY } from '../plugins/builtin'
import { settingValue } from '../plugins/firstParty'
import { contributionId } from '../plugins/identity'
import type { PluginDescriptor } from '../plugins/types'
import type { ActiveRun } from '../sessions/registry'
import { findRun } from '../sessions/runStore'
import type { ToolProvider, ToolSession, ToolSpec } from '../tools/types'
import type { BrowserExtensionStart, BrowserExtensionStatus } from '../browser/extension/bridge'
import { KEYLESS_SEARCH, WEB_PLUGIN, WEB_SETTINGS } from '../web/tools'
import { HeadlessEngine, type HeadlessEngineOptions } from '../web/headless'
import type { WebRequest } from '../web/safeRequest'
import { SEARCH_PROVIDERS } from '../web/search'
import { invalid } from '../core/errors'
import { readBrowserConfig, writeBrowserConfig, type BrowserConfig } from '../browser/config'
import { BROWSER_PLUGIN, createBrowserEngine, type BrowserEngine, type BrowserPartOptions } from '../browser/index'
import type { PresenceSink } from '../presence/presence'

/** What a world tool knows about the session calling it. */
export interface WorldContext {
  /** The run the call belongs to, when there is one; approvals go through it. */
  run: ActiveRun | null
  caller: CallerContext
  /** A person can answer an approval now (not a refinement, reflection or other unattended run). */
  attended: boolean
  /** The call comes from a child run. */
  subagent: boolean
  /** One key per live session: its browser, its pages. */
  sessionKey: string
  cwd: string
  /** Where a tool says what it is doing in a browser or on the desktop, so a person can see it. */
  presence?: PresenceSink
}

export interface WorldOptions {
  root: () => string
  stateDir: string
  secrets: SecretStore
  /** Replaces network reads in tests. */
  request?: WebRequest
  /** Replaces the browser's launcher and address check in tests. */
  browser?: Omit<BrowserPartOptions, 'stateDir'> | false
  /** Replaces the Tier 2 headless engine in tests, or `false` to disable it. */
  headless?: Omit<HeadlessEngineOptions, 'config'> | false
  /** Receives presence cues from the browser and desktop tools. */
  presence?: PresenceSink
  /** A host that supplies its own computer tools turns the generic desktop control off. */
  desktop?: false
  /** Enables the loopback extension bridge even when the host supplies its own isolated browser. */
  browserExtension?: { port?: number }
  /** The host application's own browser for a session, or null when it has none. See `BrowserPartOptions.host`. */
  browserHost?: BrowserPartOptions['host']
  /** Annotate live: session service and the injected page bridge. */
  annotations?: {
    live: () => import('../annotations/live/service').LiveAnnotate | null
    bridge: () => import('../annotations/bridge').NotesBridge
  }
}

/** A family of world tools, switched as one plugin. */
export interface WorldPart {
  plugin: PluginDescriptor
  tools(context: WorldContext): ToolSpec[]
  diagnostics?: import('../doctor/types').ProviderDiagnostics['diagnostics']
  /** A live session ended: let go of what it held. */
  release?(sessionKey: string): Promise<void>
  close?(): Promise<void>
}

const UNATTENDED = new Set(['probe', 'improver', 'reflection'])

export class World {
  readonly parts: WorldPart[] = []
  private readonly browserEngine: BrowserEngine | null
  private readonly headlessEngine: HeadlessEngine | null

  constructor(private readonly options: WorldOptions) {
    const disabled = options.browser === false
    this.browserEngine = disabled && !options.browserExtension ? null : createBrowserEngine({
      stateDir: options.stateDir,
      ...(disabled ? {} : options.browser),
      extensionPort: options.browserExtension?.port,
      host: options.browserHost,
      ...(options.presence ? { presence: options.presence } : {})
    })
    this.headlessEngine = options.headless === false ? null : new HeadlessEngine({
      config: () => readBrowserConfig(options.stateDir),
      ...(options.headless ?? {})
    })
    this.parts.push(...BUILTIN_PLUGIN_REGISTRY.worldParts({ options, setting: (pluginId, key) => this.setting(pluginId, key), browserEngine: disabled ? null : this.browserEngine, headlessEngine: this.headlessEngine }).filter((part) => !(options.desktop === false && part.plugin.id === 'desktop')))
  }

  add(part: WorldPart): void {
    this.parts.push(part)
  }

  get plugins(): PluginDescriptor[] {
    return this.parts.map((part) => part.plugin)
  }

  /** A number a person set on one of these plugins. */
  setting(pluginId: string, key: string): number {
    const descriptor = pluginId === WEB_PLUGIN.id ? { settings: WEB_SETTINGS } : this.parts.find((part) => part.plugin.id === pluginId)?.plugin
    const setting = descriptor?.settings?.find((candidate) => candidate.key === key)
    return setting ? settingValue(setting, attachments.load(this.options.root()).settings[pluginId]) : 0
  }

  /** Every world tool for a context, with the plugin each belongs to. */
  tools(context: WorldContext, on: (pluginId: string, tool: string) => boolean): ToolSpec[] {
    const withPresence = context.presence || !this.options.presence ? context : { ...context, presence: this.options.presence }
    return this.parts.flatMap((part) => part.tools(withPresence).filter((tool) => on(part.plugin.id, tool.name)))
  }

  /**
   * Whether the run's frozen capability set lets a world tool through. An empty resolved set means
   * nothing is switched on and nothing passes (INV-CAP-1); only a set marked `unfiltered`, from a
   * host that resolves no contributions, passes everything.
   */
  private allowed(session: ToolSession): (pluginId: string, tool: string) => boolean {
    if (session.capabilities.unfiltered === true) return () => true
    const contributions = new Set(session.capabilities.contributions)
    return (pluginId, tool) => contributions.has(contributionId(pluginId, 'tool', tool))
  }

  /** The provider an SDK session asks: only tools whose plugin is on for the caller. */
  provider(): ToolProvider {
    const provider: ToolProvider = (session) => {
      const record = findRun(this.options.root(), session.run.runId)
      return this.tools(
        { run: session.run, caller: session.caller, attended: !UNATTENDED.has(record?.trigger ?? ''), subagent: session.depth > 0 || record?.relation === 'subagent', sessionKey: session.run.sessionId, cwd: session.cwd },
        this.allowed(session)
      )
    }
    provider.diagnostics = async context => (await Promise.all(this.parts.map(part => part.diagnostics?.(context) ?? []))).flat()
    return provider
  }

  /** Which search services have a key, and whether keyless search is on. Never the keys. */
  async searchStatus(): Promise<{ id: string; title: string; ready: boolean }[]> {
    return Promise.all(SEARCH_PROVIDERS.map(async (provider) => ({
      id: provider.id,
      title: provider.title,
      ready: provider.key ? Boolean(await this.options.secrets.get(provider.key)) : this.setting(WEB_PLUGIN.id, KEYLESS_SEARCH) === 1
    })))
  }

  /** Saves or forgets a search service's key. */
  async setSearchKey(providerId: string, key: string | null): Promise<void> {
    const provider = SEARCH_PROVIDERS.find((candidate) => candidate.id === providerId && candidate.key)
    if (!provider?.key) throw invalid(`Search keys are kept for ${SEARCH_PROVIDERS.filter((candidate) => candidate.key).map((candidate) => candidate.id).join(', ')}.`)
    if (key === null) await this.options.secrets.delete(provider.key)
    else if (!key.trim() || /\s/.test(key.trim())) throw invalid('A key is one word with no spaces.')
    else await this.options.secrets.set(provider.key, key.trim())
  }

  browserConfig(): BrowserConfig {
    return readBrowserConfig(this.options.stateDir)
  }

  async configureBrowser(change: Partial<BrowserConfig>): Promise<BrowserConfig> {
    const before = this.browserConfig()
    const next = writeBrowserConfig(this.options.stateDir, change)
    if (before.backend === 'brave' && next.backend === 'isolated') await this.browserEngine?.extension.stop()
    return next
  }

  browserExtensionStatus(): BrowserExtensionStatus {
    if (!this.browserEngine) throw invalid('The Brave browser bridge is not enabled by this host.')
    return this.browserEngine.extension.status()
  }

  browserExtensionStart(): Promise<BrowserExtensionStart> {
    if (!this.browserEngine) return Promise.reject(invalid('The Brave browser bridge is not enabled by this host.'))
    return this.browserEngine.extension.start()
  }

  browserExtensionStop(): Promise<BrowserExtensionStatus> {
    if (!this.browserEngine) return Promise.reject(invalid('The Brave browser bridge is not enabled by this host.'))
    return this.browserEngine.extension.stop()
  }

  /** Browser tools for a host provider that supplies its own tool registration surface. */
  browserToolsForSession(session: ToolSession): ToolSpec[] {
    if (!this.browserEngine) return []
    const record = findRun(this.options.root(), session.run.runId)
    const allowed = this.allowed(session)
    return this.browserEngine.toolsForSession(session, {
      run: session.run,
      caller: session.caller,
      attended: !UNATTENDED.has(record?.trigger ?? ''),
      subagent: session.depth > 0 || record?.relation === 'subagent',
      sessionKey: session.run.sessionId,
      cwd: session.cwd,
      ...(this.options.presence ? { presence: this.options.presence } : {})
    }).filter((tool) => allowed(BROWSER_PLUGIN.id, tool.name))
  }

  async release(sessionKey: string): Promise<void> {
    await Promise.all([...this.parts.map((part) => part.release?.(sessionKey)), this.browserEngine?.release(sessionKey), this.headlessEngine?.release(sessionKey)])
  }

  async close(): Promise<void> {
    await Promise.all([...this.parts.map((part) => part.close?.()), this.browserEngine?.close(), this.headlessEngine?.close()])
  }
}

