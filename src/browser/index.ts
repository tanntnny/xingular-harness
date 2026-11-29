// Foundation owns the isolated browser engine; the Browser plugin exposes its user-facing tools.
import { rmSync } from 'node:fs'
import { join } from 'node:path'

import type { PluginDescriptor } from '../plugins/types'
import type { WorldContext, WorldPart } from '../world/world'
import type { ToolSpec } from '../tools/types'
import { readBrowserConfig, savedBrowserBackend } from './config'
import { browserDiagnostic } from './diagnostics'
import { NetworkPolicy } from './network'
import { BrowserSession, fileName, launchBrowser, type Launcher } from './session'
import type { BrowserToolSession } from './tools'
import { BrowserExtensionBridge } from './extension/bridge'
import { BraveBrowserSession, RemoteBrowserSession, type RemoteBrowser } from './extension/session'
import { browserBackendTools, type BrowserBackend } from './backend'
import { BROWSER_TOOL_NAMES, browserTools } from './tools'
import type { PresenceSink } from '../presence/presence'

export const BROWSER_PLUGIN: PluginDescriptor = {
  id: 'browser',
  title: 'Browser',
  description: 'The browser backend selected by the person: an isolated Harness profile or the connected Brave profile. Brave exposes only normal tabs on sites explicitly allowed in the extension, never Incognito; a disconnect refuses calls and never switches backends. Sending, buying, deleting, account changes and granting access always ask you.',
  manage: 'tools',
  switchable: { on: true },
  // Its tools are listed in the World group, which the Web plugin owns.
  tools: BROWSER_TOOL_NAMES.map((name) => ({ name }))
}

/** A browser closes after this long without a call. */
export const IDLE_MS = 15 * 60_000

export interface BrowserPartOptions {
  stateDir: string
  launch?: Launcher
  /** Replaces the address check in tests. */
  network?: NetworkPolicy
  idleMs?: number
  extensionPort?: number
  /**
   * The embedding application's own browser for this run, or null when it has none here. It answers the same named
   * operations as the Brave extension, so every safety rule of the browser tools applies to it unchanged.
   */
  host?: (context: WorldContext) => RemoteBrowser | null
  /** Whether the person wants the in-page presence overlay; on when no sink is given. */
  presence?: PresenceSink
}

/** What a run whose chosen browser is the host's gets when the host is not connected: every call refuses, and nothing else answers. */
const HOST_UNAVAILABLE: BrowserBackend = {
  id: 'host',
  unsupported: () => "The built-in browser belongs to the application that is not running this session. Choose the isolated or Brave browser in Browser settings; the browser does not switch by itself.",
  execute: async () => ''
}

const HOST_NOTE = "This is the person's own built-in browser, signed in as they are. Their private tabs are never listed. What you do here happens in tabs they can see."


/** Foundation-owned isolated browser engine. Plugin tools receive sessions through this interface. */
export interface BrowserEngine {
  sessions: Map<string, BrowserToolSession>
  extension: BrowserExtensionBridge
  diagnostics: NonNullable<WorldPart['diagnostics']>
  tools(context: WorldContext): ToolSpec[]
  toolsForSession(session: import('../tools/types').ToolSession, context: WorldContext): ToolSpec[]
  release(sessionKey: string): Promise<void>
  close(): Promise<void>
}

export function createBrowserEngine(options: BrowserPartOptions): BrowserEngine {
  const sessions = new Map<string, BrowserToolSession>()
  const owners = new Map<string, string>()
  const diagnosticKeys = new Set<string>()
  const config = () => readBrowserConfig(options.stateDir)
  const network = options.network ?? new NetworkPolicy(config)
  const presence = (): boolean => options.presence?.enabled('browser') ?? true
  const extension = new BrowserExtensionBridge({ stateDir: options.stateDir, port: options.extensionPort })
  const releaseExact = async (key: string): Promise<void> => {
    const session = sessions.get(key)
    sessions.delete(key)
    owners.delete(key)
    await session?.close()
    if (diagnosticKeys.delete(key)) rmSync(join(options.stateDir, 'browser', 'downloads', fileName(key)), { recursive: true, force: true })
  }
  const sessionFor = (context: WorldContext, backend: 'isolated' | 'brave' | 'host'): BrowserToolSession => {
    const key = `${backend}:${context.sessionKey}`
    let session = sessions.get(key)
    if (!session) {
      owners.set(key, context.sessionKey)
      if (context.caller.surface === 'doctor') {
        diagnosticKeys.add(key)
        session = new BrowserSession({
          key,
          profileDir: null,
          downloadsDir: join(options.stateDir, 'browser', 'downloads', fileName(key)),
          config: () => ({ ...config(), backend: 'isolated', cdpUrl: null, headed: false }),
          network,
          launch: options.launch ?? launchBrowser,
          idleMs: options.idleMs ?? IDLE_MS,
          onIdle: () => void releaseExact(key)
        })
      } else if (backend === 'host') {
        const driver = options.host?.(context)
        if (!driver) throw new Error('The host has no browser for this session.')
        session = new RemoteBrowserSession({ bridge: driver, network, idleMs: options.idleMs ?? IDLE_MS, onIdle: () => void releaseExact(key), profileNote: HOST_NOTE, idPrefix: 'w', remoteName: 'built-in browser', tabName: 'Built-in browser tab', presence })
      } else if (backend === 'brave') {
        session = new BraveBrowserSession({ bridge: extension, network, idleMs: options.idleMs ?? IDLE_MS, onIdle: () => void releaseExact(key), presence })
      } else {
        const owner = context.caller.agentId ?? context.caller.projectId ?? 'default'
        session = new BrowserSession({
          key,
          profileDir: join(options.stateDir, 'browser', 'profiles', fileName(owner)),
          downloadsDir: join(options.stateDir, 'browser', 'downloads', fileName(key)),
          config,
          network,
          launch: options.launch ?? launchBrowser,
          idleMs: options.idleMs ?? IDLE_MS,
          onIdle: () => void releaseExact(key)
        })
      }
      sessions.set(key, session)
    }
    return session
  }
  const toolsForContext = (context: WorldContext): ToolSpec[] => {
    // Nothing saved: the host's browser when it has one, else the isolated one. Once a person chooses, that is final.
    const wanted = context.caller.surface === 'doctor' ? 'isolated' : savedBrowserBackend(options.stateDir) ?? (options.host?.(context) ? 'host' : 'isolated')
    if (wanted === 'host' && !options.host?.(context)) return browserBackendTools(HOST_UNAVAILABLE)
    const session = sessionFor(context, wanted)
    return browserTools(context, () => session)
  }
  const release = async (sessionKey: string): Promise<void> => {
    const keys = [...owners.entries()].filter(([, owner]) => owner === sessionKey).map(([key]) => key)
    await Promise.all(keys.map(releaseExact))
  }
  return {
    diagnostics: () => [browserDiagnostic(config)],
    sessions,
    extension,
    tools: toolsForContext,
    toolsForSession: (_session, context) => toolsForContext(context),
    release,
    close: async () => {
      await Promise.all([...sessions.keys()].map(releaseExact))
      await extension.close()
    }
  }
}

/** Plugin adapter that exposes the Foundation engine's checked browser tools to a session. */
export function browserPluginPart(engine: BrowserEngine): WorldPart {
  return { plugin: BROWSER_PLUGIN, diagnostics: engine.diagnostics, tools: context => engine.tools(context) }
}

/** Combined adapter retained for direct browser tests and embedders that construct a WorldPart. */
export function browserPart(options: BrowserPartOptions): WorldPart & Pick<BrowserEngine, 'sessions' | 'release' | 'close'> {
  const engine = createBrowserEngine(options)
  return { ...browserPluginPart(engine), sessions: engine.sessions, release: engine.release, close: engine.close }
}
